import type { Knex } from 'knex';
import { CloudError, limits, type Owner } from './model';
import type { KubernetesConnection } from './kubernetes';

export function historyWindow(value: unknown): number {
  if (value === undefined || value === '1h') return 60;
  if (value === '6h') return 360;
  if (value === '24h') return 1440;
  throw new CloudError(400, 'Choose a history window of 1h, 6h or 24h');
}
export function historyPoints(rows: any[], minutes: number, now: Date) {
  const end = Math.floor(now.getTime() / 300000) * 300000;
  const byTime = new Map(rows.map(row => [new Date(row.time).getTime(), row]));
  return Array.from({ length: minutes / 5 + 1 }, (_, index) => {
    const time = end - minutes * 60000 + index * 300000;
    const row = byTime.get(time);
    const complete =
      row &&
      Number(row.observed) > 0 &&
      Number(row.observed) === Number(row.expected);
    return {
      time: new Date(time).toISOString(),
      cpuNanoCores: complete ? row.cpu : null,
      memoryBytes: complete ? row.memory : null,
      cpuLimitNano: complete ? row.cpu_limit : null,
      memoryLimitBytes: complete ? row.memory_limit : null,
      observations: Number(row?.observations ?? 0),
    };
  });
}
const components = [
  ['kube-system', 'Kubernetes & networking'],
  ['argocd', 'GitOps'],
  ['physical-portal', 'Cloud console'],
  ['physical-authentik', 'Identity'],
  ['traefik', 'HTTPS gateway'],
  ['local-path-storage', 'Storage provisioner'],
  ['physical-observability', 'Retained logs'],
  ['physical-monitoring', 'Platform monitoring'],
  ['physical-registry', 'Private registry'],
  ['physical-dns', 'Household DNS'],
  ['cert-manager', 'Certificate management'],
  ['physical-runners', 'Actions runner jobs'],
  ['physical-runner-system', 'Actions runner controller'],
  ['physical-tenant-runners', 'Tenant Actions jobs'],
  ['physical-tenant-runner-system', 'Tenant Actions controller'],
] as const;
export async function platformHealth(host: Pick<KubernetesConnection, 'get'>) {
  const inventory = await host.get('/api/v1/pods?limit=1000');
  if (!inventory?.items || inventory.metadata?.continue)
    throw new CloudError(
      503,
      'Platform workload inventory is unavailable or too large',
    );
  return {
    checkedAt: new Date().toISOString(),
    components: components.map(([namespace, name]) => {
      const pods = inventory.items.filter(
        (p: any) =>
          p.metadata.namespace === namespace &&
          !['Succeeded', 'Failed'].includes(p.status?.phase) &&
          !p.metadata.deletionTimestamp,
      );
      const workloads = pods.map((p: any) => ({
        name: p.metadata.name,
        node: p.spec?.nodeName ?? null,
        ready:
          p.status?.conditions?.some(
            (c: any) => c.type === 'Ready' && c.status === 'True',
          ) ?? false,
        phase: p.status?.phase ?? 'Unknown',
        restarts: (p.status?.containerStatuses ?? []).reduce(
          (n: number, c: any) => n + (c.restartCount ?? 0),
          0,
        ),
        reasons: [
          ...new Set(
            (p.status?.containerStatuses ?? []).flatMap((c: any) =>
              c.state?.waiting?.reason
                ? [c.state.waiting.reason]
                : c.state?.terminated?.reason
                ? [c.state.terminated.reason]
                : [],
            ),
          ),
        ],
      }));
      return {
        name,
        namespace,
        state: !pods.length
          ? 'Unknown'
          : workloads.every((p: any) => p.ready)
          ? 'Ready'
          : 'Degraded',
        workloads,
      };
    }),
  };
}
export class TelemetryService {
  readonly db: Knex;
  constructor(db: Knex) {
    this.db = db;
  }
  async migrate() {
    await this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741927)');
      await trx.raw(`CREATE TABLE IF NOT EXISTS cloud_node_observations (
      node_name text NOT NULL, sampled_at timestamptz NOT NULL,
      cpu_nano numeric(30,0), memory_bytes numeric(30,0),
      cpu_limit numeric(30,0) NOT NULL, memory_limit numeric(30,0) NOT NULL,
      PRIMARY KEY(node_name, sampled_at));
      CREATE INDEX IF NOT EXISTS cloud_node_observations_time ON cloud_node_observations(sampled_at);`);
    });
  }
  async recordNodes(nodes: any[], now = new Date()) {
    const sampled = new Date(Math.floor(now.getTime() / 60000) * 60000);
    if (!nodes.length) return;
    await this.db.transaction(async trx => {
      await trx('cloud_node_observations')
        .insert(
          nodes.map(n => ({
            node_name: n.name,
            sampled_at: sampled,
            cpu_nano: n.cpuNanoCores,
            memory_bytes: n.memoryBytes,
            cpu_limit: n.allocatableCpuNano,
            memory_limit: n.allocatableMemoryBytes,
          })),
        )
        .onConflict(['node_name', 'sampled_at'])
        .ignore();
      await trx('cloud_node_observations')
        .where('sampled_at', '<', new Date(now.getTime() - 7 * 86400000))
        .delete();
    });
  }
  async history(owner: Owner | undefined, minutes: number, now = new Date()) {
    const start = new Date(
      Math.floor(now.getTime() / 300000) * 300000 - minutes * 60000,
    );
    let rows;
    if (owner) {
      rows = await this.db.raw(
        `WITH active AS (
        SELECT id,coalesce((spec->'budget'->>'cpuMillicores')::numeric, ?) * 1000000 AS cpu_limit,
          coalesce((spec->'budget'->>'memoryMiB')::numeric, ?) * 1048576 AS memory_limit
        FROM cloud_resources WHERE tenant_ref=? AND kind='environment' AND phase NOT IN ('Deleted','Deleting')
      ), buckets AS (
        SELECT to_timestamp(floor(extract(epoch from sampled_at)/300)*300) AS time, environment_id,
          round(avg(cpu_nano)) AS cpu, round(avg(memory_bytes)) AS memory, count(*) AS observations
        FROM cloud_usage_samples WHERE tenant_ref=? AND environment_id IN (SELECT id FROM active) AND sampled_at>=? AND sampled_at<=?
        GROUP BY time,environment_id
      ) SELECT time,sum(cpu)::text AS cpu,sum(memory)::text AS memory,count(*) AS observed,
        (SELECT count(*) FROM active) AS expected,sum(observations) AS observations,
        (SELECT sum(cpu_limit) FROM active)::text AS cpu_limit,
        (SELECT sum(memory_limit) FROM active)::text AS memory_limit
        FROM buckets GROUP BY time ORDER BY time`,
        [
          limits.environment.cpuMillicores,
          limits.environment.memoryMiB,
          owner.tenantRef,
          owner.tenantRef,
          start,
          now,
        ],
      );
    } else {
      rows = await this.db.raw(
        `WITH buckets AS (
        SELECT to_timestamp(floor(extract(epoch from sampled_at)/300)*300) AS time,node_name,
          round(avg(cpu_nano)) AS cpu,round(avg(memory_bytes)) AS memory,
          round(avg(cpu_limit)) AS cpu_limit,round(avg(memory_limit)) AS memory_limit,count(*) AS observations,
          bool_and(cpu_nano IS NOT NULL AND memory_bytes IS NOT NULL) AS complete
        FROM cloud_node_observations WHERE sampled_at>=? AND sampled_at<=? GROUP BY time,node_name
      ) SELECT time,sum(cpu)::text AS cpu,sum(memory)::text AS memory,
        sum(cpu_limit)::text AS cpu_limit,sum(memory_limit)::text AS memory_limit,
        count(*) FILTER (WHERE complete) AS observed,count(*) AS expected,sum(observations) AS observations
        FROM buckets GROUP BY time ORDER BY time`,
        [start, now],
      );
    }
    return {
      source: 'Stored metrics observations',
      bucketSeconds: 300,
      minutes,
      sampledAt: now.toISOString(),
      points: historyPoints(rows.rows, minutes, now),
      allocation: owner
        ? 'Current configured budgets across active environments; pending changes may not yet be enforced'
        : 'Observed node allocatable capacity',
    };
  }
}
