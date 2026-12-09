import type { Knex } from 'knex';
import { createHash, randomUUID } from 'node:crypto';
import { CloudError, type Owner } from './model';
import type { KubernetesConnection } from './kubernetes';
import { namespaceFor } from './templates';

// Quantities are converted without binary floating point before accounting.
export function quantity(value: unknown, scale = 1n): bigint {
  if (typeof value !== 'string' || value.length > 64)
    throw new Error('Invalid quantity');
  const match =
    /^(\d+)(?:\.(\d+))?(n|u|m|k|K|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei|[eE][+-]?\d+)?$/.exec(
      value,
    );
  if (!match) throw new Error('Invalid quantity');
  const fraction = match[2] ?? '';
  const suffix = match[3] ?? '';
  const decimal: Record<string, number> = {
    n: -9,
    u: -6,
    m: -3,
    k: 3,
    K: 3,
    M: 6,
    G: 9,
    T: 12,
    P: 15,
    E: 18,
  };
  let numerator = BigInt(match[1] + fraction) * scale;
  let denominator = 10n ** BigInt(fraction.length);
  if (suffix.endsWith('i'))
    numerator *= 1024n ** BigInt('KMGTPE'.indexOf(suffix[0]) + 1);
  else {
    const exponent =
      suffix.startsWith('e') || /^E[+-]?\d/.test(suffix)
        ? Number(suffix.slice(1))
        : decimal[suffix] ?? 0;
    if (!Number.isInteger(exponent) || Math.abs(exponent) > 30)
      throw new Error('Invalid quantity exponent');
    if (exponent >= 0) numerator *= 10n ** BigInt(exponent);
    else denominator *= 10n ** BigInt(-exponent);
  }
  return (numerator + denominator - 1n) / denominator;
}

export const demoRateCard = {
  version: 'demo-2026-10-v1',
  currency: 'DEMO credits',
  cpu: { unit: 'core-hour', nanoCredits: '100000000' },
  memory: { unit: 'GiB-hour', nanoCredits: '10000000' },
  storage: { unit: 'allocated-GiB-hour', nanoCredits: '1000000' },
};
export type RateCard = typeof demoRateCard;
export function validateRateCard(card: RateCard) {
  if (
    !/^[a-zA-Z0-9._-]{1,64}$/.test(card.version) ||
    card.currency !== 'DEMO credits'
  )
    throw new Error('Invalid demo rate card');
  for (const key of ['cpu', 'memory', 'storage'] as const) {
    if (
      card[key].unit !== demoRateCard[key].unit ||
      !/^\d{1,15}$/.test(card[key].nanoCredits)
    )
      throw new Error('Invalid demo rate');
  }
  return {
    version: card.version,
    currency: card.currency,
    cpu: { unit: card.cpu.unit, nanoCredits: card.cpu.nanoCredits },
    memory: { unit: card.memory.unit, nanoCredits: card.memory.nanoCredits },
    storage: { unit: card.storage.unit, nanoCredits: card.storage.nanoCredits },
  };
}
export function isAdministrator(owner: Owner, allowed: readonly string[]) {
  return allowed.includes(owner.userRef);
}
export function requireAdministrator(owner: Owner, allowed: readonly string[]) {
  if (!isAdministrator(owner, allowed))
    throw new CloudError(403, 'Platform administrator access required');
}
export function billingMonth(value: unknown, now = new Date()) {
  const month = value === undefined ? now.toISOString().slice(0, 7) : value;
  if (typeof month !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month))
    throw new CloudError(400, 'Use a UTC billing month in YYYY-MM format');
  return month;
}
export function splitPeriod(start: number, end: number) {
  const periods: { month: string; milliseconds: number }[] = [];
  for (let cursor = start; cursor < end; ) {
    const date = new Date(cursor);
    const stop = Math.min(
      end,
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
    );
    periods.push({
      month: date.toISOString().slice(0, 7),
      milliseconds: stop - cursor,
    });
    cursor = stop;
  }
  return periods;
}
export function cost(
  nanoCores: bigint,
  bytes: bigint,
  storage: bigint,
  milliseconds: number,
  rate: RateCard,
) {
  const ms = BigInt(milliseconds);
  return {
    cpu: (
      (nanoCores * ms * BigInt(rate.cpu.nanoCredits)) /
      (1000000000n * 3600000n)
    ).toString(),
    memory: (
      (bytes * ms * BigInt(rate.memory.nanoCredits)) /
      (1073741824n * 3600000n)
    ).toString(),
    storage: (
      (storage * ms * BigInt(rate.storage.nanoCredits)) /
      (1073741824n * 3600000n)
    ).toString(),
  };
}

export function podRequests(pod: any, resource: 'cpu' | 'memory') {
  const get = (container: any) =>
    quantity(
      container.resources?.requests?.[resource] ?? '0',
      resource === 'cpu' ? 1000000000n : 1n,
    );
  let sidecars = 0n,
    initPeak = 0n;
  for (const container of pod.spec?.initContainers ?? []) {
    const current = get(container);
    if (container.restartPolicy === 'Always') sidecars += current;
    const request =
      container.restartPolicy === 'Always' ? sidecars : sidecars + current;
    if (request > initPeak) initPeak = request;
  }
  const running = (pod.spec?.containers ?? []).reduce(
    (sum: bigint, container: any) => sum + get(container),
    sidecars,
  );
  let result = running > initPeak ? running : initPeak;
  if (pod.spec?.resources?.requests?.[resource])
    result = quantity(
      pod.spec.resources.requests[resource],
      resource === 'cpu' ? 1000000000n : 1n,
    );
  return (
    result +
    quantity(
      pod.spec?.overhead?.[resource] ?? '0',
      resource === 'cpu' ? 1000000000n : 1n,
    )
  );
}

export class UsageService {
  readonly db: Knex;
  readonly host: KubernetesConnection;
  readonly rate: RateCard;
  constructor(
    db: Knex,
    host: KubernetesConnection,
    rate: RateCard = demoRateCard,
  ) {
    this.db = db;
    this.host = host;
    this.rate = validateRateCard(rate);
  }
  async migrate() {
    await this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741926)');
      await trx.raw(`
        CREATE TABLE IF NOT EXISTS cloud_rate_cards (version text PRIMARY KEY, card jsonb NOT NULL, hash text NOT NULL);
        CREATE TABLE IF NOT EXISTS cloud_usage_samples (
          id uuid PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref),
          environment_id uuid NOT NULL REFERENCES cloud_resources(id), sampled_at timestamptz NOT NULL,
          cpu_nano numeric(30,0) NOT NULL, memory_bytes numeric(30,0) NOT NULL, storage_bytes numeric(30,0) NOT NULL,
          coverage_ms integer NOT NULL, details jsonb NOT NULL, rate_version text NOT NULL REFERENCES cloud_rate_cards(version),
          UNIQUE(environment_id, sampled_at)
        );
        CREATE INDEX IF NOT EXISTS cloud_usage_owner_time ON cloud_usage_samples(tenant_ref, sampled_at);
        CREATE TABLE IF NOT EXISTS cloud_billing_lines (
          sample_id uuid NOT NULL REFERENCES cloud_usage_samples(id), tenant_ref text NOT NULL,
          month text NOT NULL, rate_version text NOT NULL REFERENCES cloud_rate_cards(version),
          coverage_ms integer NOT NULL, cpu_nano numeric(30,0) NOT NULL,
          memory_nano numeric(30,0) NOT NULL, storage_nano numeric(30,0) NOT NULL,
          PRIMARY KEY(sample_id,month)
        );
        CREATE INDEX IF NOT EXISTS cloud_billing_owner_month ON cloud_billing_lines(tenant_ref,month);
      `);
      const hash = createHash('sha256')
        .update(JSON.stringify(this.rate))
        .digest('hex');
      await trx('cloud_rate_cards')
        .insert({ version: this.rate.version, card: this.rate, hash })
        .onConflict('version')
        .ignore();
      const saved = await trx('cloud_rate_cards')
        .where({ version: this.rate.version })
        .first();
      if (saved.hash !== hash)
        throw new Error(
          'Rate version already exists with different values; choose a new version',
        );
    });
  }

  async record(
    environment: { id: string; tenant_ref: string },
    data: { cpu: bigint; memory: bigint; storage: bigint; details: unknown },
    at: Date,
  ) {
    const sampled = new Date(Math.floor(at.getTime() / 60000) * 60000);
    await this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741926)');
      if (
        await trx('cloud_usage_samples')
          .where({ environment_id: environment.id, sampled_at: sampled })
          .first()
      )
        return;
      const previous = await trx('cloud_usage_samples')
        .where({ environment_id: environment.id })
        .orderBy('sampled_at', 'desc')
        .first();
      if (
        previous &&
        new Date(previous.sampled_at).getTime() >= sampled.getTime()
      )
        return;
      const resource = await trx('cloud_resources')
        .where({
          id: environment.id,
          tenant_ref: environment.tenant_ref,
          kind: 'environment',
        })
        .whereNotIn('phase', ['Deleted', 'Deleting'])
        .forShare()
        .first();
      if (!resource) return;
      const delta = previous
        ? sampled.getTime() - new Date(previous.sampled_at).getTime()
        : 0;
      // First sample and nonconsecutive sampling gaps establish a new baseline, with no backfill.
      const coverage = delta > 0 && delta <= 90000 ? delta : 0;
      const id = randomUUID();
      await trx('cloud_usage_samples').insert({
        id,
        tenant_ref: environment.tenant_ref,
        environment_id: environment.id,
        sampled_at: sampled,
        cpu_nano: data.cpu.toString(),
        memory_bytes: data.memory.toString(),
        storage_bytes: data.storage.toString(),
        coverage_ms: coverage,
        details: JSON.stringify(data.details),
        rate_version: this.rate.version,
      });
      for (const period of splitPeriod(
        sampled.getTime() - coverage,
        sampled.getTime(),
      )) {
        // Right-hand sampled estimate. Persist source quantities and exact rate version for reproduction.
        const amount = cost(
          data.cpu,
          data.memory,
          data.storage,
          period.milliseconds,
          this.rate,
        );
        await trx('cloud_billing_lines').insert({
          sample_id: id,
          tenant_ref: environment.tenant_ref,
          month: period.month,
          rate_version: this.rate.version,
          coverage_ms: period.milliseconds,
          cpu_nano: amount.cpu,
          memory_nano: amount.memory,
          storage_nano: amount.storage,
        });
      }
    });
  }

  async collect() {
    const environments = await this.db('cloud_resources')
      .where({ kind: 'environment' })
      .whereNotIn('phase', ['Deleted', 'Deleting']);
    for (const environment of environments) {
      try {
        const namespace = namespaceFor(environment.id);
        const [pods, metrics, pvcs] = await Promise.all([
          this.host.get(`/api/v1/namespaces/${namespace}/pods`),
          this.host.get(
            `/apis/metrics.k8s.io/v1beta1/namespaces/${namespace}/pods`,
          ),
          this.host.get(
            `/api/v1/namespaces/${namespace}/persistentvolumeclaims`,
          ),
        ]);
        if (!pods || !metrics || !pvcs) continue;
        const active = pods.items.filter(
          (pod: any) => !['Succeeded', 'Failed'].includes(pod.status?.phase),
        );
        let cpu = 0n,
          memory = 0n;
        const measuredAt: string[] = [];
        const now = new Date();
        for (const pod of active) {
          const metric = metrics.items.find(
            (item: any) =>
              item.metadata.name === pod.metadata.name &&
              item.metadata.namespace === namespace,
          );
          const age = now.getTime() - Date.parse(metric?.timestamp);
          if (
            !metric ||
            !metric.containers?.length ||
            !Number.isFinite(age) ||
            age < -10000 ||
            age > 120000
          )
            throw new Error('Incomplete metrics');
          measuredAt.push(metric.timestamp);
          for (const container of metric.containers) {
            cpu += quantity(container.usage.cpu, 1000000000n);
            memory += quantity(container.usage.memory);
          }
        }
        if (!active.length) continue;
        const storage = pvcs.items
          .filter((pvc: any) => pvc.status?.phase === 'Bound')
          .reduce(
            (sum: bigint, pvc: any) =>
              sum + quantity(pvc.status.capacity?.storage ?? '0'),
            0n,
          );
        await this.record(
          environment,
          {
            cpu,
            memory,
            storage,
            details: {
              source: 'metrics.k8s.io/v1beta1',
              method: 'right-hand sampled estimate',
              podCount: active.length,
              measuredAt: measuredAt.sort()[0],
              requestedCpuNano: active
                .reduce(
                  (sum: bigint, pod: any) => sum + podRequests(pod, 'cpu'),
                  0n,
                )
                .toString(),
              requestedMemoryBytes: active
                .reduce(
                  (sum: bigint, pod: any) => sum + podRequests(pod, 'memory'),
                  0n,
                )
                .toString(),
            },
          },
          now,
        );
      } catch {
        /* Missing or inaccessible measurements remain missing, never zero-filled or billed. */
      }
    }
  }

  async usage(owner: Owner) {
    const rows = await this.db.raw(
      `SELECT DISTINCT ON (s.environment_id) s.* FROM cloud_usage_samples s JOIN cloud_resources r ON r.id=s.environment_id WHERE s.tenant_ref=? AND r.phase NOT IN ('Deleted','Deleting') ORDER BY s.environment_id,s.sampled_at DESC`,
      [owner.tenantRef],
    );
    return {
      source: 'metrics.k8s.io/v1beta1',
      cadenceSeconds: 60,
      staleAfterSeconds: 120,
      samples: rows.rows.map((row: any) => ({
        environmentId: row.environment_id,
        sampledAt: row.sampled_at,
        cpuNanoCores: row.cpu_nano,
        memoryBytes: row.memory_bytes,
        allocatedStorageBytes: row.storage_bytes,
        coverageMs: row.coverage_ms,
        details: row.details,
        stale: Date.now() - new Date(row.sampled_at).getTime() > 120000,
      })),
    };
  }
  async bill(owner: Owner, month: string) {
    const lines: {
      rate_version: string;
      cpuNanoCredits: string;
      memoryNanoCredits: string;
      storageNanoCredits: string;
      environmentCoverageMs: string;
    }[] = await this.db('cloud_billing_lines')
      .where({ tenant_ref: owner.tenantRef, month })
      .select('rate_version')
      .sum({
        cpuNanoCredits: 'cpu_nano',
        memoryNanoCredits: 'memory_nano',
        storageNanoCredits: 'storage_nano',
        environmentCoverageMs: 'coverage_ms',
      })
      .groupBy('rate_version');
    const rates = lines.length
      ? await this.db('cloud_rate_cards')
          .whereIn(
            'version',
            lines.map(row => row.rate_version),
          )
          .select('version', 'card')
      : [];
    return {
      month,
      timezone: 'UTC',
      simulated: true,
      currency: 'DEMO credits',
      method:
        'Sampled estimate; missing intervals are not billed. Storage is allocated capacity, not disk usage.',
      nanoCreditsPerCredit: '1000000000',
      lines,
      rates,
      currentRate: this.rate,
      unmetered: ['object storage', 'network transfer', 'VIPs'],
      totalNanoCredits: lines
        .reduce(
          (sum, row) =>
            sum +
            BigInt(row.cpuNanoCredits as string) +
            BigInt(row.memoryNanoCredits as string) +
            BigInt(row.storageNanoCredits as string),
          0n,
        )
        .toString(),
    };
  }
  async capacity() {
    const [nodes, metrics, pods, tenants] = await Promise.all([
      this.host.get('/api/v1/nodes'),
      this.host.get('/apis/metrics.k8s.io/v1beta1/nodes'),
      this.host.get('/api/v1/pods'),
      this.db('cloud_resources as r')
        .join('cloud_tenants as t', 't.tenant_ref', 'r.tenant_ref')
        .where({ 'r.kind': 'environment' })
        .whereNotIn('r.phase', ['Deleted', 'Deleting'])
        .select(
          'r.id',
          'r.tenant_ref',
          'r.name',
          'r.phase',
          't.display_label as tenant_label',
        ),
    ]);
    if (!nodes || !metrics || !pods)
      throw new CloudError(503, 'Capacity measurements are unavailable');
    return {
      sampledAt: new Date().toISOString(),
      nodes: nodes.items.map((node: any) => {
        const measurement = metrics.items.find(
          (item: any) => item.metadata.name === node.metadata.name,
        );
        const age = Date.now() - Date.parse(measurement?.timestamp);
        const assigned = pods.items.filter(
          (pod: any) =>
            pod.spec.nodeName === node.metadata.name &&
            !['Succeeded', 'Failed'].includes(pod.status?.phase),
        );
        return {
          name: node.metadata.name,
          role:
            node.metadata.labels?.['node-role.kubernetes.io/control-plane'] !==
            undefined
              ? 'Control plane'
              : 'Worker',
          address:
            node.status.addresses?.find((a: any) => a.type === 'InternalIP')
              ?.address ?? null,
          operatingSystem: node.status.nodeInfo?.osImage ?? null,
          kubernetesVersion: node.status.nodeInfo?.kubeletVersion ?? null,
          activePods: assigned.length,
          tenantPods: assigned.filter((p: any) =>
            tenants.some(e => namespaceFor(e.id) === p.metadata.namespace),
          ).length,
          otherPods: assigned.filter(
            (p: any) =>
              !tenants.some(e => namespaceFor(e.id) === p.metadata.namespace),
          ).length,
          ready: node.status.conditions.some(
            (condition: any) =>
              condition.type === 'Ready' && condition.status === 'True',
          ),
          allocatableCpuNano: quantity(
            node.status.allocatable.cpu,
            1000000000n,
          ).toString(),
          allocatableMemoryBytes: quantity(
            node.status.allocatable.memory,
          ).toString(),
          requestedCpuNano: assigned
            .reduce(
              (sum: bigint, pod: any) => sum + podRequests(pod, 'cpu'),
              0n,
            )
            .toString(),
          requestedMemoryBytes: assigned
            .reduce(
              (sum: bigint, pod: any) => sum + podRequests(pod, 'memory'),
              0n,
            )
            .toString(),
          measuredAt: measurement?.timestamp ?? null,
          cpuNanoCores:
            Number.isFinite(age) && age >= -10000 && age <= 120000
              ? quantity(measurement.usage.cpu, 1000000000n).toString()
              : null,
          memoryBytes:
            Number.isFinite(age) && age >= -10000 && age <= 120000
              ? quantity(measurement.usage.memory).toString()
              : null,
        };
      }),
      environments: await Promise.all(
        tenants.map(async environment => ({
          ...environment,
          usage:
            (await this.db('cloud_usage_samples')
              .where({ environment_id: environment.id })
              .orderBy('sampled_at', 'desc')
              .first()) ?? null,
        })),
      ),
    };
  }
}
