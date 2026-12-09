import { CloudError, type Owner } from './model';
import type { CloudStore, ResourceRow } from './store';
import type { KubernetesConnection } from './kubernetes';
import { workloadName } from './templates';
import { serviceName } from './services';

type Connection = Pick<KubernetesConnection, 'get' | 'call'>;
type Connect = (id: string) => Promise<{ connection: Connection } | undefined>;

// Resolve ownership before selecting a virtual API. No caller-supplied namespace,
// endpoint, selector or container may expand this boundary.
export class ResourceDiagnostics {
  private readonly store: Pick<CloudStore, 'get'>;
  private readonly connect: Connect;
  constructor(store: Pick<CloudStore, 'get'>, connect: Connect) {
    this.store = store;
    this.connect = connect;
  }

  private async target(owner: Owner, id: string) {
    const resource = await this.store.get(owner, id);
    if (['Deleted', 'Deleting'].includes(resource.phase))
      throw new CloudError(
        409,
        'Resource is being deleted or has been deleted',
      );
    const guest = await this.connect(
      resource.kind === 'environment' ? resource.id : resource.environment_id!,
    );
    if (!guest) throw new CloudError(503, 'Environment API is unavailable');
    return { resource, connection: guest.connection };
  }

  private selector(resource: ResourceRow) {
    const name =
      resource.kind === 'service'
        ? serviceName(resource.id)
        : workloadName(resource.id);
    const label = resource.kind === 'service' ? 'service' : 'application';
    return {
      name,
      value: `app=${name},homelab-cloud/${label}-id=${resource.id}`,
    };
  }

  private async pods(connection: Connection, resource: ResourceRow) {
    const selector = encodeURIComponent(this.selector(resource).value);
    const result = await connection.get(
      `/api/v1/namespaces/default/pods?labelSelector=${selector}&limit=100`,
    );
    if (!result || !Array.isArray(result.items) || result.metadata?.continue)
      throw new CloudError(
        503,
        'Workload inventory is unavailable or too large',
      );
    // Also check the returned objects; do not depend only on a query selector.
    const { name } = this.selector(resource);
    const label = `homelab-cloud/${
      resource.kind === 'service' ? 'service' : 'application'
    }-id`;
    return result.items.filter(
      (pod: any) =>
        pod.metadata?.namespace === 'default' &&
        pod.metadata?.labels?.app === name &&
        pod.metadata?.labels?.[label] === resource.id,
    );
  }

  async health(owner: Owner, id: string) {
    // Authorization and deletion errors must propagate rather than becoming health.
    const resource = await this.store.get(owner, id);
    if (['Deleted', 'Deleting'].includes(resource.phase))
      throw new CloudError(
        409,
        'Resource is being deleted or has been deleted',
      );
    const checkedAt = new Date().toISOString();
    try {
      const { connection } = await this.target(owner, id);
      if (resource.kind === 'environment') {
        await connection.call('GET', '/readyz');
        return {
          checkedAt,
          state: 'Reachable',
          scope: 'Virtual Kubernetes API',
          pods: [],
        };
      }
      const { name } = this.selector(resource);
      const kind = resource.kind === 'service' ? 'statefulsets' : 'deployments';
      const [controller, objects] = await Promise.all([
        connection.get(`/apis/apps/v1/namespaces/default/${kind}/${name}`),
        this.pods(connection, resource),
      ]);
      const pods = objects.map((pod: any) => ({
        name: pod.metadata.name,
        phase: pod.status?.phase ?? 'Unknown',
        terminating: Boolean(pod.metadata.deletionTimestamp),
        ready:
          !pod.metadata.deletionTimestamp &&
          Boolean(
            pod.status?.conditions?.some(
              (condition: any) =>
                condition.type === 'Ready' && condition.status === 'True',
            ),
          ),
        containers: (pod.status?.containerStatuses ?? []).map(
          (container: any) => ({
            name: container.name,
            ready: container.ready === true,
            restarts: container.restartCount ?? 0,
            reason:
              container.state?.waiting?.reason ??
              container.state?.terminated?.reason,
            previousReason: container.lastState?.terminated?.reason,
          }),
        ),
      }));
      // Completed/failed Pods can remain after replacement or node maintenance.
      // Keep their history/log selection visible without counting them as current
      // replicas. Pending/running unready replacements still degrade health.
      const isCurrent = (pod: (typeof pods)[number]) =>
        !pod.terminating && !['Succeeded', 'Failed'].includes(pod.phase);
      pods.sort(
        (a: any, b: any) => Number(isCurrent(b)) - Number(isCurrent(a)),
      );
      const currentPods = pods.filter(isCurrent);
      const desired = controller?.spec?.replicas ?? 1;
      const ready = currentPods.filter((pod: any) => pod.ready).length;
      const active = currentPods.length;
      const current =
        controller &&
        controller.status?.observedGeneration >=
          controller.metadata?.generation;
      const healthy =
        current &&
        ready === desired &&
        active === desired &&
        (controller.status?.readyReplicas ?? 0) >= desired &&
        (kind === 'statefulsets'
          ? (controller.status?.updatedReplicas ?? 0) >= desired
          : (controller.status?.updatedReplicas ?? 0) >= desired &&
            (controller.status?.availableReplicas ?? 0) >= desired);
      return {
        checkedAt,
        state: !controller
          ? 'Missing'
          : desired === 0
          ? 'Stopped'
          : healthy
          ? 'Healthy'
          : 'Degraded',
        scope:
          'Kubernetes workload readiness; not an application-level protocol check',
        desiredReplicas: desired,
        readyReplicas: ready,
        pods,
      };
    } catch (error) {
      if (error instanceof CloudError && [404, 409].includes(error.status))
        throw error;
      return {
        checkedAt,
        state: 'Unavailable',
        scope: 'Live observation failed; provisioning status is separate',
        pods: [],
      };
    }
  }

  async logs(owner: Owner, id: string, podName: unknown, previous: unknown) {
    // Validate only after owner lookup so a foreign ID remains a uniform 404.
    const { resource, connection } = await this.target(owner, id);
    if (resource.kind === 'environment')
      throw new CloudError(409, 'Choose an application or service for logs');
    if (
      typeof podName !== 'string' ||
      podName.length > 253 ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(podName) ||
      (previous !== undefined && previous !== 'true' && previous !== 'false')
    )
      throw new CloudError(400, 'Select a workload Pod and valid log mode');
    const pods = await this.pods(connection, resource);
    if (!pods.some((pod: any) => pod.metadata.name === podName))
      throw new CloudError(404, 'Workload Pod not found');
    const container = resource.kind === 'service' ? 'service' : 'application';
    try {
      const text = await connection.call(
        'GET',
        `/api/v1/namespaces/default/pods/${encodeURIComponent(
          podName,
        )}/log?container=${container}&tailLines=200&limitBytes=32768&sinceSeconds=3600&timestamps=true&previous=${
          previous === 'true'
        }`,
      );
      const value = typeof text === 'string' ? text : JSON.stringify(text);
      const bounded =
        Buffer.byteLength(value) <= 32768
          ? value
          : Buffer.from(value).subarray(0, 32765).toString('utf8');
      return {
        checkedAt: new Date().toISOString(),
        pod: podName,
        container,
        previous: previous === 'true',
        tailLines: 200,
        limitBytes: 32768,
        sinceSeconds: 3600,
        text: bounded,
      };
    } catch {
      throw new CloudError(
        503,
        'Logs are unavailable; the container may not have started or have previous logs',
      );
    }
  }
}
