import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const {
  registryProject,
  PrivateRegistry,
  ownedRegistryRepository,
  registryScanSummary,
} = await import('../packages/backend/src/cloud/registry.ts');
const { applicationManifests } = await import(
  '../packages/backend/src/cloud/templates.ts'
);
const tenant = 'group:default/t-' + 'a'.repeat(40);
test('registry identity cannot choose another project, namespace or URL', () => {
  assert.equal(registryProject(tenant), 't-' + 'a'.repeat(40));
  for (const value of [
    'group:default/admin',
    tenant + '/../other',
    'https://evil',
    undefined,
  ])
    assert.throws(() => registryProject(value));
});
test('foreign-labelled registry Secret fails closed before returning credentials', async () => {
  const service = new PrivateRegistry(
    {},
    {
      get: async () => ({
        metadata: { annotations: { 'homelab-cloud/tenant-ref': 'foreign' } },
        data: { state: 'e30=' },
      }),
    },
  );
  await assert.rejects(
    service.credentials({ tenantRef: tenant, userRef: 'owner' }),
    /ownership mismatch/,
  );
});
test('private registry applications request the dedicated pull Secret; public images retain their original contract', () => {
  const input = {
    kind: 'application',
    name: 'test',
    image: 'registry.homelab.infra/t-test/app:v1',
    port: 8080,
    environmentId: '11111111-1111-4111-8111-111111111111',
  };
  assert.deepEqual(
    applicationManifests(input.environmentId, input)[0].spec.template.spec
      .imagePullSecrets,
    [{ name: 'homelab-registry' }],
  );
  input.image = 'ghcr.io/example/app:v1';
  assert.equal(
    applicationManifests(input.environmentId, input)[0].spec.template.spec
      .imagePullSecrets,
    undefined,
  );
});

test('registry setup resumes persisted ownership and push credentials after a later failure', async () => {
  const secrets = new Map();
  const host = {
    get: async path => secrets.get(path.split('/').at(-1)),
    call: async (_method, _path, secret) => {
      assert.ok(!secrets.has(secret.metadata.name));
      secrets.set(secret.metadata.name, secret);
    },
  };
  const trx = () => ({ insert: async () => {} });
  trx.raw = async () => {};
  const db = () => ({ where: () => ({ first: async () => undefined }) });
  db.transaction = async fn => fn(trx);
  const store = { ensureTenant: async () => {}, db };
  const service = new PrivateRegistry(store, host);
  const owner = { tenantRef: tenant, userRef: 'owner' };
  let projectCreated = 0,
    pushCreated = 0,
    pullAttempted = 0;
  service.call = async (method, path, body) => {
    if (path.startsWith('/projects?'))
      return projectCreated
        ? [{ name: registryProject(tenant), metadata: { public: 'false' } }]
        : [];
    if (path === '/projects') {
      assert.ok(secrets.has('workspace-' + 'a'.repeat(40) + '-pending'));
      projectCreated++;
      return null;
    }
    if (path === '/robots') {
      assert.equal(body.duration, 90);
      if (body.name === 'pull' && ++pullAttempted === 1)
        throw new Error('temporary failure');
      if (body.name === 'push') pushCreated++;
      return { id: body.name, name: body.name, secret: 'private' };
    }
    if (path.includes('/repositories')) return [];
    throw new Error('Unexpected call');
  };
  await assert.rejects(service.enable(owner), /temporary failure/);
  assert.equal((await service.inventory(owner)).enabled, false);
  assert.equal((await service.enable(owner)).enabled, true);
  assert.equal(projectCreated, 1);
  assert.equal(pushCreated, 1);
});

test(
  'PostgreSQL: push rotation persists retryable revocation, preserves pull access and denies foreign actors',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const { default: knex } = await import('knex');
    const { randomUUID } = await import('node:crypto');
    const { CloudStore } = await import(
      '../packages/backend/src/cloud/store.ts'
    );
    const u = new URL(process.env.CLOUD_TEST_DATABASE_URL),
      admin = knex({ client: 'pg', connection: u.toString() }),
      name = 'registry_test_' + randomUUID().replaceAll('-', '');
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      u.pathname = '/' + name;
      db = knex({
        client: 'pg',
        connection: u.toString(),
        pool: { min: 0, max: 10 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      const owner = {
        tenantRef: tenant,
        userRef: 'user:default/u-' + 'a'.repeat(40),
      };
      await store.ensureTenant(owner);
      const secrets = new Map(),
        mutations = [];
      const host = {
        get: async p => secrets.get(p.split('/').at(-1)),
        call: async (method, path, value) => {
          mutations.push(method);
          assert.equal(method, 'POST');
          assert(!secrets.has(value.metadata.name));
          secrets.set(value.metadata.name, value);
        },
      };
      const service = new PrivateRegistry(store, host);
      await service.migrate();
      await service.save(tenant, '', {
        project: registryProject(tenant),
        push: { id: 1, name: 'old', secret: 'fixture-old' },
        pull: { id: 2, name: 'pull', secret: 'fixture-pull' },
      });
      let next = 3,
        failOld = true;
      const active = new Set([1, 2]);
      service.call = async (method, path, body) => {
        if (method === 'POST' && path === '/robots') {
          assert.equal(body.permissions[0].namespace, registryProject(tenant));
          assert.equal(body.duration, 90);
          const id = next++;
          active.add(id);
          return {
            id,
            name: 'new-' + id,
            secret: 'fixture-new-' + id,
            expires_at: 2000000000,
          };
        }
        if (method === 'DELETE') {
          const id = Number(path.split('/').at(-1));
          if (id === 1 && failOld) throw Error('temporary outage');
          active.delete(id);
          return;
        }
        if (path.includes('/repositories')) return [];
        throw Error('Unexpected request');
      };
      const result = await service.managePush(owner, 'rotate');
      assert.equal(result.pushCredential.revocationPending, true);
      assert.equal((await service.credentials(owner)).username, 'new-3');
      assert(active.has(1));
      assert.equal((await service.state(tenant)).pull.secret, 'fixture-pull');
      failOld = false;
      await service.managePush(owner, 'retry');
      assert(!active.has(1));
      assert.equal(next, 4, 'Retry must not generate another credential');
      await assert.rejects(
        () => service.managePush({ ...owner, userRef: 'foreign' }, 'revoke'),
        e => e.status === 403,
      );
      assert(active.has(3));
      await service.managePush(owner, 'revoke');
      assert(!active.has(3));
      assert(active.has(2));
      await assert.rejects(
        () => service.credentials(owner),
        e => e.status === 409,
      );
      await service.managePush(owner, 'rotate');
      assert.equal((await service.credentials(owner)).username, 'new-4');
      assert(active.has(4));
      assert(
        mutations.every(m => m === 'POST'),
        'Lifecycle needs no broader Secret write permissions',
      );
      await assert.rejects(
        () => service.renewPull({ ...owner, userRef: 'foreign' }),
        e => e.status === 403,
      );
      let propagationFails = true;
      service.syncPull = async () => {
        if (propagationFails)
          throw new Error('Environment temporarily unavailable');
        assert.equal(
          (await service.pullState(tenant, await service.state(tenant))).robot
            .name,
          'new-5',
        );
        assert(active.has(2), 'Do not retire old access before propagation');
      };
      await assert.rejects(
        () => service.renewPull(owner),
        /temporarily unavailable/,
      );
      assert(active.has(2));
      assert(active.has(5));
      assert.equal(
        (await service.inventory(owner)).pullCredential.renewalPending,
        true,
      );
      propagationFails = false;
      await service.renewPull(owner);
      assert(!active.has(2));
      assert(active.has(5));
      assert.equal(next, 6, 'Retry must reuse the persisted replacement');
      assert.equal(
        (await service.inventory(owner)).pullCredential.renewalPending,
        false,
      );
      const requests = [];
      service.call = async (method, path) => {
        requests.push({ method, path });
        if (method === 'GET') return { digest: 'sha256:' + 'a'.repeat(64) };
        return null;
      };
      await service.scan(owner, {
        repository: registryProject(tenant) + '/owned',
        digest: 'sha256:' + 'a'.repeat(64),
      });
      await assert.rejects(
        () =>
          service.scan(owner, {
            repository: registryProject(tenant) + '/owned',
            digest: 'sha256:' + 'b'.repeat(64),
          }),
        e => e.status === 429,
      );
      assert.equal(requests.filter(r => r.method === 'POST').length, 1);
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ??', [name]);
      await admin.destroy();
    }
  },
);

test('scan repository paths cannot escape the owner project and unknown scans are not clean', () => {
  const project = registryProject(tenant);
  assert(
    ownedRegistryRepository(tenant, project + '/nested/app').path.includes(
      'nested%252Fapp',
    ),
  );
  for (const name of [
    'other/app',
    project + '/../foreign',
    project + '/x//y',
    project + '/%2e%2e',
  ])
    assert.throws(() => ownedRegistryRepository(tenant, name));
  const scan = registryScanSummary({ digest: 'sha256:example' }).scan;
  assert.equal(scan.status, 'Not scanned');
  assert.equal(scan.total, null);
  assert.equal(
    registryScanSummary({
      scan_overview: {
        report: { scan_status: 'Success', summary: { total: 2 } },
      },
    }).scan.total,
    2,
  );
});
