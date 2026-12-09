import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
export type AlertFact = {
  key: string;
  active: boolean;
  severity: 'warning' | 'critical';
  summary: string;
  holdMs: number;
};
export function alertFacts(
  capacity: PromiseSettledResult<any>,
  health: PromiseSettledResult<any>,
): AlertFact[] {
  const facts: AlertFact[] = [];
  const add = (
    key: string,
    active: boolean,
    summary: string,
    severity: 'warning' | 'critical' = 'warning',
    holdMs = 180000,
  ) => facts.push({ key, active, summary, severity, holdMs });
  add(
    'monitor/capacity-unavailable',
    capacity.status === 'rejected',
    'Node capacity observations are unavailable',
  );
  add(
    'monitor/health-unavailable',
    health.status === 'rejected',
    'Platform pod readiness cannot be observed',
  );
  if (capacity.status === 'fulfilled') {
    const nodes = capacity.value.nodes;
    add(
      'nodes/not-ready',
      !nodes.length || nodes.some((n: any) => !n.ready),
      'One or more observed nodes are not Ready',
      'critical',
      120000,
    );
    const complete =
      nodes.length > 0 &&
      nodes.every(
        (n: any) => n.cpuNanoCores !== null && n.memoryBytes !== null,
      );
    add(
      'nodes/metrics-missing',
      !complete,
      'Fresh CPU or memory observations are missing for a node',
    );
    if (complete) {
      const ratio = (value: string, limit: string) => {
        const used = nodes.reduce(
          (n: bigint, row: any) => n + BigInt(row[value]),
          0n,
        );
        const available = nodes.reduce(
          (n: bigint, row: any) => n + BigInt(row[limit]),
          0n,
        );
        return available > 0n && used * 100n >= available * 90n;
      };
      add(
        'capacity/cpu-high',
        ratio('cpuNanoCores', 'allocatableCpuNano'),
        'Observed cluster CPU utilization is at least 90%',
        'warning',
      );
      add(
        'capacity/memory-high',
        ratio('memoryBytes', 'allocatableMemoryBytes'),
        'Observed cluster memory utilization is at least 90%',
        'critical',
      );
    }
  }
  if (health.status === 'fulfilled') {
    const gateway = health.value.gateway;
    if (gateway) {
      add(
        'gateway/unavailable',
        gateway.state !== 'Ready',
        'Canonical HTTPS gateway readiness is unavailable or failing',
        'critical',
      );
      for (const [kind, certificate] of [
        ['root', gateway.root],
        ['leaf', gateway.certificate],
      ] as const) {
        if (!certificate) continue;
        add(
          `gateway/${kind}-expiry`,
          certificate.daysRemaining <= 30,
          `${
            kind === 'root' ? 'Trusted root' : 'Gateway'
          } certificate expires within 30 days`,
          certificate.daysRemaining <= 7 ? 'critical' : 'warning',
        );
      }
    }
    const operations = health.value.operations;
    if (operations) {
      if (operations.recovery) {
        add(
          'recovery/backup-stale',
          operations.recovery.backupState !== 'Ready',
          'Off-node platform backup evidence is missing or older than 24 hours',
        );
        add(
          'recovery/sql-restore-stale',
          operations.recovery.restoreState !== 'Ready',
          'Portal/identity SQL restore evidence is missing or older than seven days',
        );
      }
      for (const [key, source] of Object.entries(operations)) {
        if (key === 'checkedAt') continue;
        add(
          `operations/${key}-unavailable`,
          !(source as any).available,
          `${key} observations are unavailable`,
        );
      }
      for (const app of operations.gitops.applications) {
        add(
          `gitops/${app.name}`,
          app.state !== 'Ready',
          `GitOps ${app.name}: ${app.sync} / ${app.health}${
            app.state === 'Error' ? ' with reconciliation errors' : ''
          }`,
          app.state === 'Error' ? 'critical' : 'warning',
        );
      }
      for (const controller of operations.controllers.items) {
        add(
          `controller/${controller.namespace}/${controller.kind}/${controller.name}`,
          !['Ready', 'Stopped'].includes(controller.state),
          `${controller.kind} ${controller.namespace}/${controller.name}: ${
            controller.ready
          }/${controller.desired ?? '?'} ready`,
          'critical',
        );
      }
      for (const node of operations.pressure.nodes) {
        for (const condition of node.conditions) {
          add(
            `pressure/${node.name}/${condition.type}`,
            condition.status !== 'False',
            `${node.name}: ${condition.type} ${condition.status}`,
            condition.status === 'True' ? 'critical' : 'warning',
          );
        }
      }
    }
    for (const component of health.value.components) {
      add(
        `component/${component.namespace}`,
        component.state !== 'Ready',
        `${component.name}: ${
          component.state === 'Unknown'
            ? 'no active pods observed'
            : 'one or more observed pods are not Ready'
        }`,
        component.state === 'Unknown' ? 'warning' : 'critical',
      );
    }
  }
  return facts;
}
export class AlertService {
  readonly db: Knex;
  constructor(db: Knex) {
    this.db = db;
  }
  async migrate() {
    await this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741928)');
      await trx.raw(`CREATE TABLE IF NOT EXISTS cloud_platform_alerts (
      key text PRIMARY KEY,severity text NOT NULL,summary text NOT NULL,state text NOT NULL,
      first_seen timestamptz NOT NULL,last_seen timestamptz NOT NULL,hold_ms integer NOT NULL
    );CREATE TABLE IF NOT EXISTS cloud_platform_alert_events (
      id uuid PRIMARY KEY,key text NOT NULL,severity text NOT NULL,summary text NOT NULL,state text NOT NULL,created_at timestamptz NOT NULL
    );CREATE INDEX IF NOT EXISTS cloud_platform_alert_events_time ON cloud_platform_alert_events(created_at);`);
    });
  }
  async observe(facts: AlertFact[], now = new Date()) {
    await this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741928)');
      for (const fact of facts) {
        const prior = await trx('cloud_platform_alerts')
          .where({ key: fact.key })
          .first();
        if (!prior && !fact.active) continue;
        if (prior && new Date(prior.last_seen).getTime() > now.getTime())
          continue;
        const continuous =
          prior &&
          prior.state !== 'Resolved' &&
          prior.summary === fact.summary &&
          prior.severity === fact.severity &&
          now.getTime() - new Date(prior.last_seen).getTime() <= 120000;
        const first =
          !fact.active && prior
            ? new Date(prior.first_seen)
            : continuous
            ? new Date(prior.first_seen)
            : now;
        const state = !fact.active
          ? 'Resolved'
          : now.getTime() - first.getTime() >= fact.holdMs
          ? 'Firing'
          : 'Pending';
        const row = {
          key: fact.key,
          severity: fact.severity,
          summary: fact.summary,
          state,
          first_seen: first,
          last_seen: now,
          hold_ms: fact.holdMs,
        };
        await trx('cloud_platform_alerts')
          .insert(row)
          .onConflict('key')
          .merge();
        if (prior?.state !== state)
          await trx('cloud_platform_alert_events').insert({
            id: randomUUID(),
            key: fact.key,
            severity: fact.severity,
            summary: fact.summary,
            state,
            created_at: now,
          });
      }
      await trx('cloud_control_state')
        .insert({
          name: 'platform-alert-evaluated-at',
          value: now.toISOString(),
        })
        .onConflict('name')
        .merge();
      const cutoff = new Date(now.getTime() - 7 * 86400000);
      await trx('cloud_platform_alert_events')
        .where('created_at', '<', cutoff)
        .delete();
      await trx('cloud_platform_alerts')
        .where({ state: 'Resolved' })
        .where('last_seen', '<', cutoff)
        .delete();
    });
  }
  async status() {
    const pulse = await this.db('cloud_control_state')
      .where({ name: 'platform-alert-evaluated-at' })
      .first();
    return {
      checkedAt: new Date().toISOString(),
      evaluatedAt: pulse?.value ?? null,
      alerts: await this.db('cloud_platform_alerts')
        .orderBy('last_seen', 'desc')
        .limit(100),
      events: await this.db('cloud_platform_alert_events')
        .orderBy('created_at', 'desc')
        .limit(100),
    };
  }
}
