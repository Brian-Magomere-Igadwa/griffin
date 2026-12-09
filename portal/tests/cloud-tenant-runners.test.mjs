import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { seal, unseal, eligibleRepository, authorizationUrl } = await import(
  '../packages/backend/src/cloud/runner-github.ts'
);
const { TenantRunners } = await import(
  '../packages/backend/src/cloud/tenant-runners.ts'
);
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const owner = c => ({
  userRef: `user:default/u-${c.repeat(40)}`,
  tenantRef: `group:default/t-${c.repeat(40)}`,
});
test('runner tokens are authenticated, tenant-bound ciphertext and OAuth uses PKCE', () => {
  const key = randomBytes(32),
    value = seal({ access_token: 'example-private-value' }, key, 'tenant-a');
  assert(!value.includes('example-private-value'));
  assert.equal(
    unseal(value, key, 'tenant-a').access_token,
    'example-private-value',
  );
  assert.throws(() => unseal(value, key, 'tenant-b'));
  assert.throws(() => unseal(value, randomBytes(32), 'tenant-a'));
  const url = new URL(
    authorizationUrl('client', 'https://cloud.example', 'state', 'verifier'),
  );
  assert.equal(url.origin, 'https://github.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert(!url.searchParams.has('code_verifier'));
  const repo = {
    id: 1,
    private: true,
    full_name: 'owner/repo',
    permissions: { admin: true },
  };
  assert(eligibleRepository(repo));
  for (const patch of [
    { private: false },
    { permissions: { admin: false } },
    { full_name: '../invalid/path' },
    { archived: true },
  ])
    assert(!eligibleRepository({ ...repo, ...patch }));
});
test(
  'PostgreSQL: tenant runner ownership, callback replay, repository collision and revocation survive concurrent worker activity',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL),
      admin = knex({
        client: 'pg',
        connection: connection.toString(),
        pool: { min: 0, max: 2 },
      }),
      name = 'runner_test_' + randomBytes(8).toString('hex');
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      connection.pathname = '/' + name;
      db = knex({
        client: 'pg',
        connection: connection.toString(),
        pool: { min: 0, max: 16 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      const a = owner('a'),
        b = owner('b');
      await store.ensureTenant(a);
      await store.ensureTenant(b);
      const objects = new Map(),
        authority = {},
        calls = [];
      const host = {
        get: async path =>
          path.includes('/pods?') || path.includes('/ephemeralrunners?')
            ? { items: [] }
            : objects.get(path),
        call: async (method, path, body) => {
          const key = path.split('?')[0];
          calls.push({ method, path: key });
          if (key.endsWith('/configmaps/runner-authorizations')) {
            for (const [k, v] of Object.entries(body.data))
              if (v === null) delete authority[k];
              else authority[k] = v;
            return;
          }
          if (method === 'PATCH') {
            if (body?.kind === 'AutoscalingRunnerSet') {
              assert.equal(
                body.metadata.labels['app.kubernetes.io/version'],
                '0.15.1',
              );
              body.metadata.generation = 1;
              body.status = { observedGeneration: 1, phase: 'Running' };
            }
            objects.set(key, body);
          }
          if (method === 'DELETE') objects.delete(key);
        },
      };
      let revoked = false,
        temporarilyUnavailable = false,
        refreshes = 0,
        collision = false,
        hold,
        entered;
      const github = async (path, token, body) => {
        if (path === '/login/oauth/access_token') {
          if (body.grant_type === 'refresh_token') refreshes++;
          return {
            access_token: body.code === 'code-b' ? 'token-b' : 'token-a',
            refresh_token: 'refresh-example',
            expires_in: 28800,
          };
        }
        if (temporarilyUnavailable && token === 'token-a' && path === '/user')
          throw new Error('Transient GitHub outage');
        if (path.includes('/actions/runners?')) return { runners: [] };
        if (path === '/user')
          return {
            id: token === 'token-b' ? 2 : 1,
            login: token === 'token-b' ? 'user-b' : 'user-a',
          };
        if (path.startsWith('/user/installations?'))
          return {
            total_count: 1,
            installations: [{ id: 10, app_id: 5451997 }],
          };
        if (path.startsWith('/user/installations/10/repositories?')) {
          if (hold && token === 'token-a') {
            entered();
            await hold;
            hold = undefined;
          }
          const id = token === 'token-b' && !collision ? 2 : 1;
          return {
            total_count: 1,
            repositories:
              revoked && token === 'token-a'
                ? []
                : [
                    {
                      id,
                      private: true,
                      full_name: 'owner/repo-' + id,
                      permissions: { admin: true },
                    },
                  ],
          };
        }
        throw Error('Unexpected API path');
      };
      const service = new TenantRunners(
        store,
        host,
        'https://cloud.example',
        github,
      );
      service.config = async () => ({
        app_id: 5451997,
        client_id: 'example-client',
        client_secret: 'example-secret',
        key: Buffer.alloc(32, 1),
      });
      await service.migrate();
      const first = await service.start(a);
      await assert.rejects(
        () => service.callback(first.state, 'wrong-cookie', 'code-a'),
        e => e.status === 403,
      );
      await service.callback(first.state, first.state, 'code-a');
      await assert.rejects(
        () => service.callback(first.state, first.state, 'code-a'),
        e => e.status === 403,
      );
      const second = await service.start(b);
      await service.callback(second.state, second.state, 'code-b');
      await assert.rejects(
        () => service.enable(a, { repositoryId: '999' }),
        e => e.status === 403,
      );
      await service.enable(a, { repositoryId: '1' });
      collision = true;
      await assert.rejects(
        () => service.enable(b, { repositoryId: '1' }),
        e => e.status === 409,
      );
      collision = false;
      await service.enable(b, { repositoryId: '2' });
      await service.reconcile();
      assert.equal(Object.keys(authority).length, 2);
      let inventory = await service.inventory(a);
      assert.equal(inventory.pool.repository, 'owner/repo-1');
      assert(!JSON.stringify(inventory).includes('token-a'));
      assert(!JSON.stringify(inventory).includes('owner/repo-2'));
      const serialized = JSON.stringify(await db('cloud_runner_connections'));
      assert(!serialized.includes('token-a'));
      assert(!serialized.includes('refresh-example'));
      // Expiring user tokens are refreshed automatically without reconnecting.
      const saved = await db('cloud_runner_connections')
        .where({ tenant_ref: a.tenantRef })
        .first();
      const context = a.tenantRef + '|' + a.userRef;
      const oldToken = unseal(
        saved.encrypted_token,
        Buffer.alloc(32, 1),
        context,
      );
      oldToken.expires_at = Date.now() - 1;
      await db('cloud_runner_connections')
        .where({ tenant_ref: a.tenantRef })
        .update({
          encrypted_token: seal(oldToken, Buffer.alloc(32, 1), context),
        });
      await service.reconcile();
      assert.equal(refreshes, 1);
      assert.equal((await service.inventory(a)).pool.state, 'Active');
      temporarilyUnavailable = true;
      await service.reconcile();
      assert.equal((await service.inventory(a)).pool.state, 'Blocked');
      assert.equal(Object.keys(authority).length, 1);
      temporarilyUnavailable = false;
      await service.reconcile();
      assert.equal(
        (await service.inventory(a)).pool.state,
        'Active',
        'Fully reverified pools recover after a transient outage',
      );
      assert.equal(Object.keys(authority).length, 2);
      assert.equal(
        refreshes,
        1,
        'Recovery must reuse the persisted refreshed token',
      );
      revoked = true;
      await service.reconcile();
      assert.equal((await service.inventory(a)).pool.state, 'Blocked');
      assert.equal(Object.keys(authority).length, 1);
      assert.equal((await service.inventory(b)).pool.state, 'Active');
      await service.reconcile();
      assert.equal(
        (await service.inventory(a)).pool.state,
        'Blocked',
        'Revoked repository access cannot auto-resume',
      );
      assert.equal(Object.keys(authority).length, 1);
      revoked = false;
      await service.resume(a);
      let release;
      hold = new Promise(r => (release = r));
      let signal;
      const waiting = new Promise(r => (signal = r));
      entered = signal;
      const worker = service.reconcile();
      await waiting;
      const disconnect = service.disconnect(a);
      release();
      await Promise.all([worker, disconnect]);
      assert.equal((await service.inventory(a)).connection, null);
      assert.equal((await service.inventory(a)).pool, null);
      assert.equal(Object.keys(authority).length, 1);
      await service.reconcile();
      assert.equal(Object.keys(authority).length, 1);
      assert.equal(
        [...objects.keys()].filter(p => p.includes('/secrets/')).length,
        1,
        'Disconnected workspace credential must be removed',
      );
      const old = await service.start(a);
      await service.disconnect(a);
      await assert.rejects(
        () => service.callback(old.state, old.state, 'code-a'),
        e => e.status === 403,
      );
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ??', [name]);
      await admin.destroy();
    }
  },
);

test('disconnect retains ARC credentials until local finalizers and remote registration cleanup complete', async () => {
  const calls = [],
    objects = new Map();
  const pool = {
    id: '11111111-1111-1111-1111-111111111111',
    tenant_ref: owner('a').tenantRef,
    user_ref: owner('a').userRef,
    repository: 'owner/repo',
  };
  const name = 'tenant-' + pool.id.replaceAll('-', '');
  const prefix = '/api/v1/namespaces/physical-tenant-runners';
  const setPath =
    '/apis/actions.github.com/v1alpha1/namespaces/physical-tenant-runners/autoscalingrunnersets/' +
    name;
  const secretPath = `${prefix}/secrets/${name}-github`;
  objects.set(setPath, { metadata: { name } });
  objects.set(secretPath, { metadata: { name: name + '-github' } });
  const store = { db: () => ({ where: () => ({ update: async () => {} }) }) };
  store.db.fn = { now: () => new Date() };
  const host = {
    get: async path => (path.includes('?') ? { items: [] } : objects.get(path)),
    call: async (method, path, body) => {
      calls.push({ method, path, body });
      if (method === 'DELETE' && path === secretPath) objects.delete(path);
      // Simulate an asynchronously finalizing runner set: DELETE is not completion.
    },
  };
  let remote = [{ name: name + '-runner-example' }];
  const service = new TenantRunners(
    store,
    host,
    'https://cloud.example',
    async () => ({ runners: remote }),
  );
  service.token = async () => 'example-token';
  assert.equal(
    await service.stop(pool, 'Disconnecting', 'Disconnecting'),
    false,
  );
  assert(objects.has(secretPath));
  assert(
    calls.find(c => c.path.endsWith('/configmaps/runner-authorizations')).body
      .data[name] === null,
  );
  objects.delete(setPath);
  assert.equal(
    await service.stop(pool, 'Disconnecting', 'Disconnecting'),
    false,
  );
  assert(
    objects.has(secretPath),
    'An asynchronous ARC unregistration still needs its credential',
  );
  remote = [{ name: 'unrelated-runner' }];
  assert.equal(
    await service.stop(pool, 'Disconnecting', 'Disconnecting'),
    true,
  );
  assert(!objects.has(secretPath));
  assert(
    !calls.some(
      c => c.method === 'DELETE' && c.path.includes('unrelated-runner'),
    ),
  );
});
