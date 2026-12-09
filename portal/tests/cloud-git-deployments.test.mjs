import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const {
  gitDeploymentInput,
  deliveryObjects,
  tenantFluxObjects,
  GitDeployments,
} = await import('../packages/backend/src/cloud/git-deployments.ts');
const input = {
  name: 'my-project',
  environmentId: '134f7458-5b45-4e25-a44e-43a93682c231',
  repository: 'ssh://git@github.com/owner/project.git',
  revision: 'main',
  path: 'deploy',
  mode: 'manifests',
  namespace: 'my-app',
};
test('Git input rejects arbitrary endpoints, traversal, credentials and reserved namespaces', () => {
  assert.equal(gitDeploymentInput(input).repository, input.repository);
  for (const patch of [
    { repository: 'https://192.0.2.10/repo.git' },
    { repository: 'ssh://git@github.com/owner/../repo.git' },
    { repository: 'https://token@github.com/o/r.git' },
    { path: '../secrets' },
    { path: '/etc' },
    { revision: 'main..other' },
    { namespace: 'kube-system' },
    { namespace: 'griffin-delivery' },
    { privateKey: 'not accepted' },
  ])
    assert.throws(() => gitDeploymentInput({ ...input, ...patch }));
});
test('Git resources are namespaced, non-pruning and use only generated owned key references', () => {
  const objects = deliveryObjects('a'.repeat(32), input);
  assert.equal(objects.application.spec.prune, false);
  assert.equal(
    objects.source.spec.secretRef.name,
    objects.application.metadata.name,
  );
  assert.equal(objects.application.spec.targetNamespace, 'my-app');
  const helm = deliveryObjects('b'.repeat(32), { ...input, mode: 'helm' });
  assert.equal(helm.application.kind, 'HelmRelease');
  assert.equal(
    helm.application.spec.chart.spec.sourceRef.name,
    helm.source.metadata.name,
  );
});
test('reconcilers carry only virtual API identities with no host access and bounded resources', () => {
  const objects = tenantFluxObjects(input.environmentId),
    deployments = objects.filter(o => o.kind === 'Deployment');
  assert.equal(deployments.length, 3);
  for (const d of deployments) {
    const s = d.spec.template.spec;
    assert(!s.hostNetwork && !s.hostPID);
    assert(!s.priorityClassName);
    assert(!s.volumes?.some(v => v.hostPath));
    for (const c of s.containers) {
      assert.equal(c.securityContext.allowPrivilegeEscalation, false);
      assert.equal(c.resources.limits.cpu, '100m');
      assert.deepEqual(c.securityContext.capabilities.drop, ['ALL']);
    }
  }
  assert(
    objects
      .filter(o => o.kind === 'ClusterRoleBinding')
      .every(o => o.subjects.every(s => s.namespace === 'griffin-delivery')),
  );
});
test('foreign Git lifecycle requests are denied before virtual API access', async () => {
  let connected = false;
  const where = { first: async () => undefined };
  const db = () => ({ where: () => where });
  db.transaction = async fn =>
    fn(Object.assign(() => ({}), { raw: async () => {} }));
  // Override only workspace access through a personal tenant fixture using an in-memory SQL facade.
  const service = new GitDeployments({ db }, async () => {
    connected = true;
  });
  service.owned = async () => {
    throw Object.assign(new Error('not found'), { status: 404 });
  };
  const owner = {
    userRef: 'user:default/u-' + 'a'.repeat(40),
    tenantRef: 'group:default/t-' + 'a'.repeat(40),
  };
  await assert.rejects(
    () => service.action(owner, 'foreign', 'sync'),
    e => e.status === 404,
  );
  assert.equal(connected, false);
});
test(
  'real database bounds simultaneous Git enrollment and scopes lifecycle ownership',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const { default: knex } = await import('knex');
    const { randomUUID } = await import('node:crypto');
    const { CloudStore } = await import(
      '../packages/backend/src/cloud/store.ts'
    );
    const u = new URL(process.env.CLOUD_TEST_DATABASE_URL),
      admin = knex({ client: 'pg', connection: u.toString() }),
      name = 'git_test_' + randomUUID().replaceAll('-', '');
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
          userRef: 'user:default/u-' + 'a'.repeat(40),
          tenantRef: 'group:default/t-' + 'a'.repeat(40),
        },
        other = {
          userRef: 'user:default/u-' + 'b'.repeat(40),
          tenantRef: 'group:default/t-' + 'b'.repeat(40),
        };
      await store.ensureTenant(owner);
      await store.ensureTenant(other);
      await db('cloud_resources').insert({
        id: input.environmentId,
        tenant_ref: owner.tenantRef,
        kind: 'environment',
        name: 'test',
        spec: '{}',
        phase: 'Ready',
      });
      let connected = false;
      const service = new GitDeployments(store, async () => {
        connected = true;
      });
      await service.migrate();
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => service.create(owner, input)),
      );
      assert.equal(results.filter(x => x.status === 'fulfilled').length, 2);
      assert(
        results
          .filter(x => x.status === 'rejected')
          .every(x => x.reason.status === 409),
      );
      const id = results.find(x => x.status === 'fulfilled').value.id;
      for (const action of ['sync', 'pause', 'resume', 'disconnect'])
        await assert.rejects(
          () => service.action(other, id, action),
          e => e.status === 404,
        );
      assert.equal(connected, false);
      await service.action(owner, id, 'pause');
      assert.equal(
        (await db('cloud_git_deployments').where({ id }).first()).desired,
        'Paused',
      );
      assert.equal((await service.inventory(other)).deployments.length, 0);
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ??', [name]);
      await admin.destroy();
    }
  },
);
