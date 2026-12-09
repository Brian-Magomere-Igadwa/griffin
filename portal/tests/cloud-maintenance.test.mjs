import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { maintenanceJob, maintenanceReady, Maintenance } = await import(
  '../packages/backend/src/cloud/maintenance.ts'
);
const id = '134f7458-5b45-4e25-a44e-43a93682c231';
test('maintenance jobs pin one non-root command and never receive Kubernetes tokens or host access', () => {
  const j = maintenanceJob(id, 'worker-node-1'),
    p = j.spec.template.spec,
    c = p.containers[0];
  assert.equal(j.spec.backoffLimit, 0);
  assert.equal(p.automountServiceAccountToken, false);
  assert.equal(p.restartPolicy, 'Never');
  assert.equal(c.args[5], '192.0.2.11');
  assert.equal(c.args[6], 'reboot');
  assert.equal(c.args[7], '--wait=false');
  assert.equal(c.securityContext.readOnlyRootFilesystem, true);
  assert.equal(c.volumeMounts[0].readOnly, true);
  assert(!p.hostNetwork && !p.hostPID);
  assert.throws(() => maintenanceJob(id, 'foreign'));
  assert.throws(() => maintenanceJob('bad', 'worker-node-1'));
});
test('preflight fails closed for incomplete recovery, unhealthy nodes, active VMs and expired identity', () => {
  const nodes = ['control-plane-1', 'worker-node-1'].map((name, i) => ({
    metadata: { name },
    status: {
      addresses: [
        { type: 'InternalIP', address: i ? '192.0.2.11' : '192.0.2.10' },
      ],
      conditions: [
        'Ready',
        'DiskPressure',
        'MemoryPressure',
        'PIDPressure',
      ].map(type => ({ type, status: type === 'Ready' ? 'True' : 'False' })),
    },
  }));
  const operations = {
    gitops: { available: true, applications: [{ state: 'Ready' }] },
    recovery: { available: true, backupState: 'Ready', restoreState: 'Ready' },
  };
  const credential = {
    data: { enabled: 'true', expiresAt: '2026-11-10T00:00:00Z' },
  };
  const now = Date.parse('2026-10-26T20:00:00Z');
  assert(
    maintenanceReady(operations, nodes, [], credential, now).every(
      c => c.passed,
    ),
  );
  assert(
    maintenanceReady(operations, nodes, [{}], credential, now).some(
      c => !c.passed,
    ),
  );
  assert(
    maintenanceReady(operations, nodes, [], null, now).some(c => !c.passed),
  );
  operations.recovery.backupState = 'Unknown';
  assert(
    maintenanceReady(operations, nodes, [], credential, now).some(
      c => !c.passed,
    ),
  );
});
test('invalid reboot confirmation is rejected before database or cluster access', async () => {
  const m = new Maintenance({}, {});
  for (const input of [
    { target: 'foreign' },
    {
      target: 'worker-node-1',
      confirmation: 'worker-node-1',
      acceptInterruption: false,
    },
  ])
    await assert.rejects(
      () =>
        m.reboot(
          'user:default/u-1111111111111111111111111111111111111111',
          input,
        ),
      e => e.status === 400,
    );
});
test(
  'PostgreSQL: concurrent admin reboot requests submit only one job and observations never resend it',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const { default: knex } = await import('knex');
    const { randomBytes } = await import('node:crypto');
    const url = new URL(process.env.CLOUD_TEST_DATABASE_URL),
      name = 'maintenance_' + randomBytes(6).toString('hex');
    const admin = knex({ client: 'pg', connection: url.toString() });
    await admin.raw('CREATE DATABASE ??', [name]);
    url.pathname = '/' + name;
    const db = knex({ client: 'pg', connection: url.toString() });
    try {
      const { CloudStore } = await import(
        '../packages/backend/src/cloud/store.ts'
      );
      const store = new CloudStore(db);
      await store.migrate();
      let boot = 'before',
        submitted = 0;
      const m = new Maintenance(store, {
        get: async path =>
          path.startsWith('/api/v1/nodes/')
            ? {
                status: {
                  nodeInfo: { bootID: boot },
                  conditions: [{ type: 'Ready', status: 'True' }],
                },
              }
            : { status: { succeeded: 1 } },
        call: async () => {
          submitted++;
        },
      });
      await m.migrate();
      m.inventory = async () => ({
        checks: [{ passed: true }],
        nodes: [],
        history: [],
      });
      const input = {
        target: 'worker-node-1',
        confirmation: 'worker-node-1',
        acceptInterruption: true,
      };
      const result = await Promise.allSettled([
        m.reboot(
          'user:default/u-1111111111111111111111111111111111111111',
          input,
        ),
        m.reboot(
          'user:default/u-1111111111111111111111111111111111111111',
          input,
        ),
      ]);
      assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(submitted, 1);
      await m.reconcile();
      assert.equal((await db('cloud_maintenance').first()).phase, 'Observing');
      boot = 'after';
      await m.reconcile();
      await m.reconcile();
      assert.equal((await db('cloud_maintenance').first()).phase, 'Completed');
      assert.equal(submitted, 1);
    } finally {
      await db.destroy();
      await admin.raw('DROP DATABASE ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);
