import { workspaceActions } from './workspaces';
import type { Knex } from 'knex';
import { CloudError } from './model';
import type { KubernetesConnection } from './kubernetes';
import { namespaceFor } from './templates';
import { quantity } from './usage';
type Environment = {
  id: string;
  name: string;
  tenant_ref: string;
  tenant_label?: string | null;
};
export async function workloadInventory(
  host: Pick<KubernetesConnection, 'get'>,
  environments: Environment[],
  now = new Date(),
) {
  const [pods, metrics] = await Promise.all([
    host.get('/api/v1/pods?limit=1000'),
    host
      .get('/apis/metrics.k8s.io/v1beta1/pods?limit=1000')
      .catch(() => undefined),
  ]);
  if (!Array.isArray(pods?.items) || pods.metadata?.continue)
    throw new CloudError(
      503,
      'Workload inventory is unavailable or exceeds its bounded limit',
    );
  const metricsAvailable =
    Array.isArray(metrics?.items) && !metrics.metadata?.continue;
  const workloads = pods.items
    .filter(
      (p: any) =>
        !['Succeeded', 'Failed'].includes(p.status?.phase) &&
        !p.metadata.deletionTimestamp,
    )
    .map((p: any) => {
      const metric = metricsAvailable
        ? metrics.items.find(
            (m: any) =>
              m.metadata.namespace === p.metadata.namespace &&
              m.metadata.name === p.metadata.name,
          )
        : undefined;
      const stamp = Date.parse(metric?.timestamp);
      const age = now.getTime() - stamp;
      const started = Date.parse(
        p.status?.startTime ?? p.metadata.creationTimestamp,
      );
      const fresh =
        Number.isFinite(age) &&
        age >= -10000 &&
        age <= 120000 &&
        (!Number.isFinite(started) || stamp >= started - 10000) &&
        metric?.containers?.length > 0;
      function sum(key: string, scale = 1n) {
        if (!fresh) return null;
        try {
          return metric.containers
            .reduce(
              (n: bigint, c: any) => n + quantity(c.usage?.[key], scale),
              0n,
            )
            .toString();
        } catch {
          return null;
        }
      }
      const env = environments.find(
        e => namespaceFor(e.id) === p.metadata.namespace,
      );
      return {
        name: p.metadata.name,
        namespace: p.metadata.namespace,
        node: p.spec?.nodeName ?? null,
        phase: p.status?.phase ?? 'Unknown',
        ready:
          p.status?.conditions?.some(
            (c: any) => c.type === 'Ready' && c.status === 'True',
          ) ?? false,
        cpuNanoCores: sum('cpu', 1000000000n),
        memoryBytes: sum('memory'),
        measuredAt: fresh ? metric.timestamp : null,
        tenantRef: env?.tenant_ref ?? null,
        workspaceLabel: env?.tenant_label ?? null,
        environment: env?.name ?? null,
      };
    });
  workloads.sort((a: any, b: any) => {
    const x = BigInt(a.memoryBytes ?? '-1'),
      y = BigInt(b.memoryBytes ?? '-1');
    return x === y ? a.name.localeCompare(b.name) : x > y ? -1 : 1;
  });
  return { checkedAt: now.toISOString(), metricsAvailable, workloads };
}
export async function platformActivity(db: Knex) {
  const operations = await db('cloud_operations as o')
    .join('cloud_resources as r', 'r.id', 'o.resource_id')
    .join('cloud_tenants as t', 't.tenant_ref', 'o.tenant_ref')
    .select(
      'o.id',
      'o.actor_ref',
      'o.resource_id',
      'o.action',
      'o.phase',
      'o.created_at',
      'o.updated_at',
      'o.git_revision',
      'o.attempts',
      'r.name as resourceName',
      'r.kind as resourceKind',
      'r.status_message as statusMessage',
      'o.tenant_ref as tenantRef',
      't.display_label as workspaceLabel',
    )
    .orderBy('o.updated_at', 'desc')
    .limit(100);
  const events = await db('cloud_admin_actions')
    .whereIn('action', [
      'WorkspaceLabelChanged',
      'WorkspaceQuotaChanged',
      'EnvironmentBudgetChanged',
      'RegistryEnabled',
      'VirtualMachineCreated',
      'VirtualMachine-start',
      'VirtualMachine-stop',
      'VirtualMachine-reboot',
      'VirtualMachine-delete',
      'ArtifactBucketCreated',
      'ArtifactUploaded',
      'ArtifactDeleted',
      ...workspaceActions,
    ])
    .select('id', 'actor_ref', 'target_ref', 'action', 'details', 'created_at')
    .orderBy('created_at', 'desc')
    .limit(100);
  return {
    checkedAt: new Date().toISOString(),
    operations,
    events: events.map(e => ({
      id: e.id,
      actorRef: e.actor_ref,
      tenantRef: e.target_ref,
      action: e.action,
      artifact: e.action.startsWith('Artifact')
        ? {
            resourceId: e.details?.resourceId,
            bucket: e.details?.bucket,
            key: e.details?.key,
            bytes: e.details?.bytes,
          }
        : undefined,
      environmentId:
        e.action === 'EnvironmentBudgetChanged'
          ? e.details?.environmentId
          : undefined,
      previousBudget:
        e.action === 'EnvironmentBudgetChanged'
          ? e.details?.previousBudget
          : undefined,
      budget:
        e.action === 'EnvironmentBudgetChanged' ? e.details?.budget : undefined,
      memberRef: workspaceActions.includes(e.action)
        ? e.details?.userRef
        : undefined,
      previousRole: workspaceActions.includes(e.action)
        ? e.details?.previousRole
        : undefined,
      role: workspaceActions.includes(e.action) ? e.details?.role : undefined,
      previousQuota:
        e.action === 'WorkspaceQuotaChanged'
          ? e.details?.previousQuota
          : undefined,
      quota:
        e.action === 'WorkspaceQuotaChanged' ? e.details?.quota : undefined,
      previousLabel: e.details?.previous ?? null,
      label: e.details?.label ?? null,
      createdAt: e.created_at,
    })),
  };
}
