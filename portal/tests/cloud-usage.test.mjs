import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const {
  quantity,
  podRequests,
  cost,
  splitPeriod,
  billingMonth,
  requireAdministrator,
  demoRateCard,
  UsageService,
} = await import('../packages/backend/src/cloud/usage.ts');
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const { validateInput } = await import(
  '../packages/backend/src/cloud/model.ts'
);
const owner = letter => ({
  userRef: `user:default/u-${letter.repeat(40)}`,
  tenantRef: `group:default/t-${letter.repeat(40)}`,
});
test('quantities retain fractional CPU, binary bytes and decimal exponent precision', () => {
  assert.equal(quantity('125m', 1000000000n), 125000000n);
  assert.equal(quantity('0.000000001', 1000000000n), 1n);
  assert.equal(quantity('1.5Gi'), 1610612736n);
  assert.equal(quantity('123456Ki'), 126418944n);
  assert.equal(quantity('1e3'), 1000n);
  assert.equal(quantity('1E3'), 1000n);
  for (const input of ['-1', 'NaN', 'Infinity', '1e999', '1MiB', '', null])
    assert.throws(() => quantity(input));
});
test('scheduling reservations include restartable init containers, init peak, overhead and pod requests', () => {
  const container = (cpu, extra = {}) => ({
    resources: { requests: { cpu } },
    ...extra,
  });
  const pod = {
    spec: {
      containers: [container('100m'), container('200m')],
      initContainers: [
        container('100m', { restartPolicy: 'Always' }),
        container('1'),
      ],
      overhead: { cpu: '10m' },
    },
  };
  assert.equal(podRequests(pod, 'cpu'), 1110000000n);
  pod.spec.resources = { requests: { cpu: '2' } };
  assert.equal(podRequests(pod, 'cpu'), 2010000000n);
});
test('billing is integer reproducible, UTC month split, and rejects caller-chosen admin identities', () => {
  assert.deepEqual(
    cost(1000000000n, 1073741824n, 1073741824n, 3600000, demoRateCard),
    { cpu: '100000000', memory: '10000000', storage: '1000000' },
  );
  assert.deepEqual(
    splitPeriod(
      Date.parse('2026-10-31T23:59:30Z'),
      Date.parse('2026-11-01T00:00:30Z'),
    ),
    [
      { month: '2026-10', milliseconds: 30000 },
      { month: '2026-11', milliseconds: 30000 },
    ],
  );
  assert.throws(() => billingMonth('2026-13'), { status: 400 });
  assert.throws(() => billingMonth(['2026-10']), { status: 400 });
  assert.throws(() => requireAdministrator(owner('b'), [owner('a').userRef]), {
    status: 403,
  });
  requireAdministrator(owner('a'), [owner('a').userRef]);
});
test(
  'PostgreSQL: sampled billing survives restart, isolates tenants, deduplicates replicas, skips gaps, and freezes rates',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
    const admin = knex({
      client: 'pg',
      connection: connection.toString(),
      pool: { min: 0, max: 2 },
    });
    const name = `homelab_cloud_usage_${randomBytes(8).toString('hex')}`;
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      connection.pathname = `/${name}`;
      db = knex({
        client: 'pg',
        connection: connection.toString(),
        pool: { min: 0, max: 10 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      const env = await store.create(
        owner('a'),
        validateInput('environment', { name: 'usage-a' }),
        'usage-create-a',
      );
      const envB = await store.create(
        owner('b'),
        validateInput('environment', { name: 'usage-b' }),
        'usage-create-b',
      );
      const environment = {
        id: env.resource_id,
        tenant_ref: owner('a').tenantRef,
      };
      const service = new UsageService(db, {});
      await Promise.all([service.migrate(), service.migrate()]);
      const data = {
        cpu: 1000000000n,
        memory: 1073741824n,
        storage: 1073741824n,
        details: { source: 'test' },
      };
      await service.record(environment, data, new Date('2026-10-31T23:59:00Z'));
      assert.equal(
        (await service.bill(owner('a'), '2026-10')).totalNanoCredits,
        '0',
      );
      await Promise.all(
        Array.from({ length: 4 }, () =>
          service.record(environment, data, new Date('2026-11-01T00:00:00Z')),
        ),
      );
      assert.equal((await db('cloud_usage_samples')).length, 2);
      assert.equal(
        (await service.bill(owner('a'), '2026-10')).totalNanoCredits,
        '1849998',
      );
      assert.equal(
        (await service.bill(owner('b'), '2026-10')).totalNanoCredits,
        '0',
      );
      assert.equal((await service.usage(owner('b'))).samples.length, 0);
      const second = new UsageService(
        db,
        {},
        {
          ...demoRateCard,
          version: 'demo-v2',
          cpu: { ...demoRateCard.cpu, nanoCredits: '200000000' },
        },
      );
      await second.migrate();
      await second.record(environment, data, new Date('2026-11-01T00:01:00Z'));
      assert.equal(
        (await second.bill(owner('a'), '2026-11')).totalNanoCredits,
        '3516665',
      );
      assert.equal(
        (await second.bill(owner('a'), '2026-10')).rates[0].card.cpu
          .nanoCredits,
        '100000000',
      );
      await second.record(environment, data, new Date('2026-11-01T00:04:00Z'));
      assert.equal(
        (await second.bill(owner('a'), '2026-11')).totalNanoCredits,
        '3516665',
      );
      await second.record(environment, data, new Date('2026-10-31T22:00:00Z'));
      assert.equal((await db('cloud_usage_samples')).length, 4);
      await assert.rejects(
        new UsageService(
          db,
          {},
          { ...demoRateCard, cpu: { ...demoRateCard.cpu, nanoCredits: '1' } },
        ).migrate(),
        /Rate version/,
      );
      await db('cloud_resources')
        .where({ id: env.resource_id })
        .update({ phase: 'Deleted' });
      await second.record(environment, data, new Date('2026-11-01T00:05:00Z'));
      assert.equal((await db('cloud_usage_samples')).length, 4);
      assert.equal((await second.usage(owner('a'))).samples.length, 0);
      assert.equal(
        (await second.bill(owner('a'), '2026-10')).totalNanoCredits,
        '1849998',
      );
      // Fresh/stale/incomplete metrics must not become a billable zero or cross tenant record.
      const namespace = `tenant-${envB.resource_id.replaceAll('-', '')}`;
      const host = {
        get: async path =>
          path.includes('/metrics.k8s.io/')
            ? { items: [] }
            : path.endsWith('/pods')
            ? {
                items: [
                  {
                    metadata: { name: 'missing', namespace },
                    status: { phase: 'Running' },
                    spec: { containers: [] },
                  },
                ],
              }
            : { items: [] },
      };
      await new UsageService(db, host).collect();
      assert.equal((await service.usage(owner('b'))).samples.length, 0);
    } finally {
      await db?.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);
