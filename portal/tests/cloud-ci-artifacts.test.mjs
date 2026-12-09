import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT, exportJWK, createLocalJWKSet } from 'jose';
const { verifyWorkflow, workflowScope, ciArtifactAudience, CiArtifacts } =
  await import('../packages/backend/src/cloud/ci-artifacts.ts');
const pool = { repository_id: '123', repository: 'owner/private' };
const target = { git_ref: 'refs/heads/main' };
const claims = {
  repository_id: '123',
  repository: 'owner/private',
  repository_visibility: 'private',
  runner_environment: 'self-hosted',
  ref: 'refs/heads/main',
  sub: 'repo:owner/private:ref:refs/heads/main',
  event_name: 'workflow_dispatch',
  run_id: '456',
  run_attempt: '1',
};
test('CI artifact identity requires signed, fresh tokens with exact issuer and audience', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'fixture';
  jwk.alg = 'RS256';
  const keys = createLocalJWKSet({ keys: [jwk] });
  const signed = async (patch = {}) =>
    new SignJWT({
      ...claims,
      iss: 'https://token.actions.githubusercontent.com',
      aud: ciArtifactAudience,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      ...patch,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
      .sign(privateKey);
  assert.equal(
    (await verifyWorkflow(await signed(), keys)).repository_id,
    '123',
  );
  for (const patch of [
    { aud: 'other' },
    { iss: 'https://attacker.example' },
    { exp: 1 },
    { iat: 1 },
  ])
    await assert.rejects(async () => verifyWorkflow(await signed(patch), keys));
  const token = await signed();
  await assert.rejects(() =>
    verifyWorkflow(token.slice(0, -10) + 'wrong', keys),
  );
});
test('CI storage claims deny foreign repos, public repos, PRs, branches and hosted jobs', () => {
  assert.equal(workflowScope(claims, pool, target), 'ci/123/456/1');
  for (const patch of [
    { repository_id: '999' },
    { repository: 'other/private' },
    { repository_visibility: 'public' },
    { runner_environment: 'github-hosted' },
    { ref: 'refs/heads/other' },
    { sub: 'repo:other/private:ref:refs/heads/main' },
    { event_name: 'pull_request' },
    { run_id: '../escape' },
  ])
    assert.throws(() => workflowScope({ ...claims, ...patch }, pool, target));
});
test('CI uploads reject unsafe names and oversized bodies before verification', async () => {
  let checked = false;
  const service = new CiArtifacts({}, {}, async () => {
    checked = true;
    return claims;
  });
  for (const [name, body] of [
    ['../escape', Buffer.from('x')],
    ['valid', Buffer.alloc(8 * 1024 * 1024 + 1)],
  ])
    await assert.rejects(() => service.publish('token', name, body));
  assert.equal(checked, false);
});

test(
  'PostgreSQL: CI publishing follows workspace ownership, fresh authorization and explicit disable',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const { default: knex } = await import('knex');
    const { randomUUID } = await import('node:crypto');
    const { CloudStore } = await import(
      '../packages/backend/src/cloud/store.ts'
    );
    const { TenantRunners } = await import(
      '../packages/backend/src/cloud/tenant-runners.ts'
    );
    const url = new URL(process.env.CLOUD_TEST_DATABASE_URL),
      admin = knex({ client: 'pg', connection: url.toString() }),
      name = 'ci_artifact_' + randomUUID().replaceAll('-', '');
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      url.pathname = '/' + name;
      db = knex({
        client: 'pg',
        connection: url.toString(),
        pool: { min: 0, max: 8 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      const a = {
          tenantRef: 'group:default/t-' + 'a'.repeat(40),
          userRef: 'user:default/u-' + 'a'.repeat(40),
        },
        b = {
          tenantRef: 'group:default/t-' + 'b'.repeat(40),
          userRef: 'user:default/u-' + 'b'.repeat(40),
        };
      await store.ensureTenant(a);
      await store.ensureTenant(b);
      await new TenantRunners(store, {}, 'https://cloud.example').migrate();
      const resource = randomUUID(),
        poolId = randomUUID(),
        uploads = [];
      await db('cloud_resources').insert({
        id: resource,
        tenant_ref: a.tenantRef,
        kind: 'service',
        name: 'owned-s3',
        spec: JSON.stringify({ engine: 's3' }),
        phase: 'Ready',
      });
      await db('cloud_runner_pools').insert({
        id: poolId,
        tenant_ref: a.tenantRef,
        user_ref: a.userRef,
        repository_id: '123',
        repository: 'owner/private',
        installation_id: '1',
        state: 'Active',
        verified_at: db.fn.now(),
      });
      const service = new CiArtifacts(
        store,
        {
          buckets: async () => ({ buckets: [{ name: 'builds' }] }),
          upload: async (actor, id, bucket, key, body) => {
            uploads.push({ actor, id, bucket, key });
            return { bucket, key, bytes: body.length };
          },
        },
        async () => claims,
      );
      await service.migrate();
      const spec = {
        serviceId: resource,
        bucket: 'builds',
        gitRef: 'refs/heads/main',
      };
      await assert.rejects(
        () => service.configure(b, spec),
        e => e.status === 404,
      );
      await service.configure(a, spec);
      assert.equal((await service.inventory(b)).target, null);
      const result = await service.publish(
        'valid',
        'report.txt',
        Buffer.from('hello'),
      );
      assert.equal(result.key, 'ci/123/456/1/report.txt');
      assert.equal(uploads[0].id, resource);
      assert.deepEqual(uploads[0].actor, a);
      await db('cloud_runner_pools')
        .where({ id: poolId })
        .update({ state: 'Disconnecting' });
      await assert.rejects(
        () => service.publish('valid', 'report2.txt', Buffer.from('x')),
        e => e.status === 403,
      );
      await db('cloud_runner_pools')
        .where({ id: poolId })
        .update({
          state: 'Active',
          verified_at: new Date(Date.now() - 180000),
        });
      await assert.rejects(
        () => service.publish('valid', 'report3.txt', Buffer.from('x')),
        e => e.status === 403,
      );
      await db('cloud_runner_pools')
        .where({ id: poolId })
        .update({ verified_at: db.fn.now() });
      await service.disable(a);
      await assert.rejects(
        () => service.publish('valid', 'report4.txt', Buffer.from('x')),
        e => e.status === 403,
      );
      assert.equal(uploads.length, 1);
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ??', [name]);
      await admin.destroy();
    }
  },
);

test('immutable GitHub subjects remain bound to the exact repository ID, owner ID and branch', () => {
  const immutable = {
    ...claims,
    repository_owner_id: '789',
    sub: 'repo:owner@789/private@123:ref:refs/heads/main',
  };
  assert.equal(workflowScope(immutable, pool, target), 'ci/123/456/1');
  for (const patch of [
    { repository_owner_id: '999' },
    { sub: 'repo:owner@789/private@999:ref:refs/heads/main' },
    { sub: 'repo:owner@789/private@123:ref:refs/heads/other' },
  ])
    assert.throws(() =>
      workflowScope({ ...immutable, ...patch }, pool, target),
    );
});
