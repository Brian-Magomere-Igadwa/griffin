import type { KubernetesConnection } from './kubernetes';
const namespace = 'physical-runners';
// Read only this registered platform pool; never return JIT configuration or credentials.
export async function runnerInventory(
  host: Pick<KubernetesConnection, 'get'>,
  tenantEnabled = false,
) {
  const namespaces = tenantEnabled
    ? [namespace, 'physical-tenant-runners']
    : [namespace];
  const read = async (path: string) => {
    const result = await host.get(`${path}?limit=200`);
    if (!Array.isArray(result?.items) || result.metadata?.continue)
      throw new Error('Runner inventory incomplete');
    return result.items;
  };
  const [pools, runners] = await Promise.allSettled(
    ['autoscalingrunnersets', 'ephemeralrunners'].map(async kind =>
      (
        await Promise.all(
          namespaces.map(ns =>
            read(`/apis/actions.github.com/v1alpha1/namespaces/${ns}/${kind}`),
          ),
        )
      ).flat(),
    ),
  );
  return {
    checkedAt: new Date().toISOString(),
    poolsAvailable: pools.status === 'fulfilled',
    runnersAvailable: runners.status === 'fulfilled',
    tenantEnrollment: tenantEnabled ? 'enabled' : 'not-enabled',
    pools:
      pools.status === 'fulfilled'
        ? pools.value.map((p: any) => ({
            name: p.metadata.name,
            namespace: p.metadata.namespace ?? namespace,
            tenantRef:
              p.metadata.annotations?.['homelab-cloud/tenant-ref'] ?? null,
            repository:
              /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(
                p.spec?.githubConfigUrl ?? '',
              )
                ? p.spec.githubConfigUrl
                : null,
            minimum: p.spec?.minRunners ?? 0,
            maximum: p.spec?.maxRunners ?? null,
            state:
              p.status?.observedGeneration >= p.metadata.generation
                ? p.status?.phase ?? 'Unknown'
                : 'Reconciling',
          }))
        : [],
    runners:
      runners.status === 'fulfilled'
        ? runners.value.map((r: any) => ({
            name: r.metadata.name,
            pool:
              r.metadata.labels?.['actions.github.com/scale-set-name'] ?? null,
            namespace: r.metadata.namespace ?? namespace,
            state: r.status?.phase ?? 'Unknown',
            createdAt: r.metadata.creationTimestamp ?? null,
            finished:
              r.status?.ready === false &&
              ['Succeeded', 'Failed'].includes(r.status?.phase),
          }))
        : [],
  };
}
