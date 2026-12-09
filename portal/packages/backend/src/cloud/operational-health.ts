import { recoveryObservation } from './recovery-health';
import type { KubernetesConnection } from './kubernetes';

type Host = Pick<KubernetesConnection, 'get'>;
const namespaces = new Set([
  'kube-system',
  'argocd',
  'physical-portal',
  'physical-authentik',
  'traefik',
  'local-path-storage',
  'physical-observability',
  'physical-logging',
  'physical-node-metrics',
  'kubevirt',
  'cdi',
  'physical-compute',
  'physical-monitoring',
  'physical-registry',
  'physical-dns',
  'cert-manager',
  'physical-runners',
  'physical-runner-system',
  'physical-tenant-runners',
  'physical-tenant-runner-system',
]);
async function list(host: Host, path: string): Promise<any[]> {
  const result = await host.get(`${path}?limit=1000`);
  if (!Array.isArray(result?.items) || result.metadata?.continue)
    throw new Error('Incomplete operational inventory');
  return result.items;
}
export function controllerObservation(item: any, kind: string) {
  const status = item.status ?? {};
  const desired =
    kind === 'DaemonSet'
      ? status.desiredNumberScheduled
      : item.spec?.replicas ?? 1;
  const ready =
    kind === 'DaemonSet' ? status.numberReady ?? 0 : status.readyReplicas ?? 0;
  const updated =
    kind === 'DaemonSet'
      ? status.updatedNumberScheduled ?? 0
      : status.updatedReplicas ?? 0;
  const current =
    typeof item.metadata?.generation === 'number' &&
    status.observedGeneration >= item.metadata.generation;
  return {
    name: item.metadata.name,
    namespace: item.metadata.namespace,
    kind,
    desired: desired ?? null,
    ready,
    updated,
    state:
      desired === undefined
        ? 'Unknown'
        : !current || ready !== desired || updated !== desired
        ? 'Degraded'
        : desired === 0
        ? 'Stopped'
        : 'Ready',
    reasons: (status.conditions ?? [])
      .filter(
        (c: any) =>
          (c.type === 'Available' && c.status === 'False') ||
          (c.type === 'Progressing' && c.status === 'False') ||
          (c.type === 'ReplicaFailure' && c.status === 'True'),
      )
      .map((c: any) => String(c.reason ?? c.type).slice(0, 160)),
  };
}
export function applicationObservation(item: any) {
  const status = item.status ?? {};
  const conditions = (status.conditions ?? []).map((c: any) => ({
    type: String(c.type).slice(0, 80),
    message: String(c.message ?? '').slice(0, 1200),
  }));
  const errors = conditions.some((c: any) => /Error$/.test(c.type));
  return {
    name: item.metadata.name,
    sync: status.sync?.status ?? 'Unknown',
    health: status.health?.status ?? 'Unknown',
    revision: status.sync?.revision ?? null,
    reconciledAt: status.reconciledAt ?? null,
    operation: status.operationState?.phase ?? null,
    state:
      errors || ['Failed', 'Error'].includes(status.operationState?.phase)
        ? 'Error'
        : status.sync?.status === 'Synced' &&
          status.health?.status === 'Healthy'
        ? 'Ready'
        : 'Degraded',
    conditions,
  };
}
// Each source reports its own failure. A missing permission never becomes a healthy empty list.
export async function operationalHealth(host: Host) {
  const [applications, controllers, nodes, recovery] = await Promise.allSettled(
    [
      list(host, '/apis/argoproj.io/v1alpha1/namespaces/argocd/applications'),
      Promise.all(
        ['deployments', 'statefulsets', 'daemonsets'].map(kind =>
          list(host, `/apis/apps/v1/${kind}`).then(items =>
            items
              .filter(i => namespaces.has(i.metadata?.namespace))
              .map(i =>
                controllerObservation(
                  i,
                  (
                    {
                      deployments: 'Deployment',
                      statefulsets: 'StatefulSet',
                      daemonsets: 'DaemonSet',
                    } as Record<string, string>
                  )[kind],
                ),
              ),
          ),
        ),
      ).then(groups => groups.flat()),
      list(host, '/api/v1/nodes'),
      host.get(
        '/api/v1/namespaces/physical-portal/configmaps/griffin-recovery-status',
      ),
    ],
  );
  return {
    checkedAt: new Date().toISOString(),
    recovery:
      recovery.status === 'fulfilled'
        ? recoveryObservation(recovery.value)
        : { ...recoveryObservation(null), available: false },
    gitops: {
      available: applications.status === 'fulfilled',
      applications:
        applications.status === 'fulfilled'
          ? applications.value.map(applicationObservation)
          : [],
    },
    controllers: {
      available: controllers.status === 'fulfilled',
      items: controllers.status === 'fulfilled' ? controllers.value : [],
    },
    pressure: {
      available: nodes.status === 'fulfilled',
      nodes:
        nodes.status === 'fulfilled'
          ? nodes.value.map(n => ({
              name: n.metadata.name,
              conditions: ['DiskPressure', 'MemoryPressure', 'PIDPressure'].map(
                type => {
                  const condition = n.status?.conditions?.find(
                    (c: any) => c.type === type,
                  );
                  return {
                    type,
                    status: condition?.status ?? 'Unknown',
                    reason: condition?.reason ?? null,
                  };
                },
              ),
            }))
          : [],
    },
  };
}
