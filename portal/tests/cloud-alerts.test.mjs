import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { AlertService, alertFacts } = await import(
  '../packages/backend/src/cloud/alerts.ts'
);
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const good = value => ({ status: 'fulfilled', value });
const bad = { status: 'rejected', reason: Error('sensitive raw failure') };
test('alert conditions distinguish unavailable observations and do not invent recovery from missing metrics', () => {
  const facts = alertFacts(bad, bad);
  assert.equal(facts.filter(f => f.active).length, 2);
  assert(!JSON.stringify(facts).includes('sensitive raw failure'));
  const capacity = {
    nodes: [
      {
        ready: true,
        cpuNanoCores: null,
        memoryBytes: null,
        allocatableCpuNano: '100',
        allocatableMemoryBytes: '100',
      },
    ],
  };
  const missing = alertFacts(
    good(capacity),
    good({
      components: [{ namespace: 'argocd', name: 'GitOps', state: 'Degraded' }],
    }),
  );
  assert(missing.find(f => f.key === 'nodes/metrics-missing').active);
  assert(!missing.some(f => f.key === 'capacity/cpu-high'));
  assert.equal(
    missing.find(f => f.key === 'component/argocd').severity,
    'critical',
  );
  capacity.nodes[0].cpuNanoCores = '95';
  capacity.nodes[0].memoryBytes = '91';
  const high = alertFacts(good(capacity), good({ components: [] }));
  assert(high.find(f => f.key === 'capacity/cpu-high').active);
  assert(high.find(f => f.key === 'capacity/memory-high').active);
});
test(
  'PostgreSQL: sustained alerts persist transitions, require continuous observations and recover without altering usage data',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
    const admin = knex({
      client: 'pg',
      connection: connection.toString(),
      pool: { min: 0, max: 2 },
    });
    const name = `homelab_alerts_${randomBytes(8).toString('hex')}`;
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      connection.pathname = `/${name}`;
      db = knex({
        client: 'pg',
        connection: connection.toString(),
        pool: { min: 0, max: 4 },
      });
      await new CloudStore(db).migrate();
      const alerts = new AlertService(db);
      await Promise.all([alerts.migrate(), alerts.migrate()]);
      const fact = {
        key: 'component/test',
        active: true,
        severity: 'critical',
        summary: 'Readiness failed',
        holdMs: 180000,
      };
      const at = n => new Date(Date.parse('2026-10-20T12:00:00Z') + n * 60000);
      await alerts.observe([fact], at(0));
      assert.equal((await alerts.status()).alerts[0].state, 'Pending');
      for (const minute of [1, 2, 3]) await alerts.observe([fact], at(minute));
      assert.equal((await alerts.status()).alerts[0].state, 'Firing');
      await new AlertService(db).observe([{ ...fact, active: false }], at(4));
      const resolved = await alerts.status();
      assert.equal(resolved.alerts[0].state, 'Resolved');
      assert.equal(resolved.events.length, 3);
      assert.equal(
        new Date(resolved.alerts[0].first_seen).toISOString(),
        at(0).toISOString(),
      );
      await alerts.observe([{ ...fact, active: false }], at(5));
      assert.equal((await alerts.status()).events.length, 3);
      await alerts.observe([fact], at(6));
      assert.equal((await alerts.status()).alerts[0].state, 'Pending');
      await alerts.observe([fact], at(10));
      assert.equal((await alerts.status()).alerts[0].state, 'Pending');
      assert.equal(
        new Date((await alerts.status()).alerts[0].first_seen).toISOString(),
        at(10).toISOString(),
      );
      assert.equal((await db('cloud_resources')).length, 0);
      await alerts.observe([{ ...fact, active: false }], at(11));
      await alerts.observe([], new Date('2026-11-01T12:00:00Z'));
      assert.equal((await alerts.status()).events.length, 0);
      assert.equal((await alerts.status()).alerts.length, 0);
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);
