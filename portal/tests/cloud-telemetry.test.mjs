import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { TelemetryService, historyWindow, historyPoints, platformHealth } =
  await import('../packages/backend/src/cloud/telemetry.ts');
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const { UsageService } = await import('../packages/backend/src/cloud/usage.ts');
const { validateInput } = await import(
  '../packages/backend/src/cloud/model.ts'
);
const owner = c => ({
  userRef: `user:default/u-${c.repeat(40)}`,
  tenantRef: `group:default/t-${c.repeat(40)}`,
});
test('history has bounded windows, explicit gaps and never sums incomplete scope', () => {
  for (const [input, minutes] of [
    [undefined, 60],
    ['1h', 60],
    ['6h', 360],
    ['24h', 1440],
  ])
    assert.equal(historyWindow(input), minutes);
  for (const input of ['7d', ['1h'], {}, '24h;DROP TABLE x'])
    assert.throws(() => historyWindow(input), { status: 400 });
  const now = new Date('2026-10-20T12:00:00Z');
  const points = historyPoints(
    [
      {
        time: now,
        cpu: '100',
        memory: '200',
        cpu_limit: '1000',
        memory_limit: '2000',
        observed: '1',
        expected: '2',
        observations: '1',
      },
    ],
    60,
    now,
  );
  assert.equal(points.length, 13);
  assert(points.every(p => p.cpuNanoCores === null));
  const complete = historyPoints(
    [
      {
        time: now,
        cpu: '100',
        memory: '200',
        cpu_limit: '1000',
        memory_limit: '2000',
        observed: '2',
        expected: '2',
        observations: '2',
      },
    ],
    60,
    now,
  );
  assert.equal(complete.at(-1).cpuNanoCores, '100');
  assert.equal(complete[0].observations, 0);
});
test('platform health exposes selected readiness metadata, no pod secrets, and rejects incomplete inventory', async () => {
  const health = await platformHealth({
    get: async () => ({
      items: [
        {
          metadata: { name: 'repo-server', namespace: 'argocd' },
          spec: {
            nodeName: 'node-a',
            containers: [{ env: [{ value: 'DO NOT RETURN' }] }],
          },
          status: {
            phase: 'Pending',
            conditions: [],
            containerStatuses: [
              {
                restartCount: 3,
                state: { waiting: { reason: 'ImagePullBackOff' } },
              },
            ],
          },
        },
      ],
    }),
  });
  const gitops = health.components.find(c => c.namespace === 'argocd');
  assert.equal(gitops.state, 'Degraded');
  assert.deepEqual(gitops.workloads[0].reasons, ['ImagePullBackOff']);
  assert(!JSON.stringify(health).includes('DO NOT RETURN'));
  assert.equal(
    health.components.find(c => c.namespace === 'physical-portal').state,
    'Unknown',
  );
  await assert.rejects(
    platformHealth({
      get: async () => ({ items: [], metadata: { continue: 'next' } }),
    }),
    { status: 503 },
  );
});
test(
  'PostgreSQL: history persists, isolates tenants, preserves missing samples and prunes only node telemetry',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
    const admin = knex({
      client: 'pg',
      connection: connection.toString(),
      pool: { min: 0, max: 2 },
    });
    const name = `homelab_telemetry_${randomBytes(8).toString('hex')}`;
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      connection.pathname = `/${name}`;
      db = knex({
        client: 'pg',
        connection: connection.toString(),
        pool: { min: 0, max: 4 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      const a = await store.create(
        owner('a'),
        validateInput('environment', { name: 'history-a' }),
        'history-create-a',
      );
      const b = await store.create(
        owner('b'),
        validateInput('environment', { name: 'history-b' }),
        'history-create-b',
      );
      const usage = new UsageService(db, {});
      await usage.migrate();
      const now = new Date('2026-10-20T12:00:00Z');
      const data = {
        cpu: 100000000n,
        memory: 1000000n,
        storage: 0n,
        details: {},
      };
      await usage.record(
        { id: a.resource_id, tenant_ref: owner('a').tenantRef },
        data,
        now,
      );
      await usage.record(
        { id: b.resource_id, tenant_ref: owner('b').tenantRef },
        { ...data, cpu: 900000000n },
        now,
      );
      const telemetry = new TelemetryService(db);
      await telemetry.migrate();
      assert.equal(
        (await telemetry.history(owner('a'), 60, now)).points.at(-1)
          .cpuNanoCores,
        '100000000',
      );
      assert.equal(
        (await telemetry.history(owner('b'), 60, now)).points.at(-1)
          .cpuNanoCores,
        '900000000',
      );
      const node = {
        name: 'node-a',
        cpuNanoCores: '100',
        memoryBytes: '200',
        allocatableCpuNano: '1000',
        allocatableMemoryBytes: '2000',
      };
      await telemetry.recordNodes([node], new Date('2026-10-01T12:00:00Z'));
      await telemetry.recordNodes(
        [node, { ...node, name: 'node-b', cpuNanoCores: null }],
        now,
      );
      assert.equal((await db('cloud_node_observations')).length, 2);
      assert.equal(
        (await telemetry.history(undefined, 60, now)).points.at(-1)
          .cpuNanoCores,
        null,
      );
      const restarted = new TelemetryService(db);
      assert.equal(
        (await restarted.history(owner('a'), 60, now)).points.at(-1)
          .cpuNanoCores,
        '100000000',
      );
      assert.equal((await db('cloud_usage_samples')).length, 2);
      await db('cloud_resources')
        .where({ id: a.resource_id })
        .update({
          spec: JSON.stringify({
            kind: 'environment',
            name: 'history-a',
            budget: { cpuMillicores: 1500, memoryMiB: 3072, storageGiB: 15 },
          }),
        });
      const changedBudget = (
        await restarted.history(owner('a'), 60, now)
      ).points.at(-1);
      assert.equal(Number(changedBudget.cpuLimitNano), 1500000000);
      assert.equal(Number(changedBudget.memoryLimitBytes), 3072 * 1048576);
      assert.equal(
        Number(
          (await restarted.history(owner('b'), 60, now)).points.at(-1)
            .cpuLimitNano,
        ),
        1000000000,
      );
      await db('cloud_resources')
        .where({ id: a.resource_id })
        .update({ phase: 'Deleted' });
      assert(
        (await telemetry.history(owner('a'), 60, now)).points.every(
          p => p.cpuNanoCores === null,
        ),
      );
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);
