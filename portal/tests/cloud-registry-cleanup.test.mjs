import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { cleanupCandidates, RegistryCleanup } = await import(
  '../packages/backend/src/cloud/registry-cleanup.ts'
);
const hash = n => 'sha256:' + n.toString(16).padStart(64, '0');
const now = Date.parse('2026-10-27T12:00:00Z');
const artifact = (n, extra = {}) => ({
  digest: hash(n),
  tags: [],
  push_time: new Date(now - n * 86400000).toISOString(),
  size: 100,
  ...extra,
});
test('cleanup retains newest ten, tagged releases, recent artifacts and protected runtime digests', () => {
  const all = Array.from({ length: 15 }, (_, n) => artifact(n));
  all[10].tags = [{ name: 'production' }];
  all[11].tags = null; // Harbor represents untagged artifacts as null too.
  all[13].push_time = 'invalid';
  assert.deepEqual(
    cleanupCandidates(all, new Set([hash(12)]), now).map(a => a.digest),
    [hash(11), hash(14)],
  );
  assert.deepEqual(cleanupCandidates(all.slice(0, 8), new Set(), now), []);
});
test('cleanup will not infer untagged status from a missing tags field', () => {
  const all = Array.from({ length: 11 }, (_, n) => artifact(n));
  delete all[10].tags;
  assert.equal(cleanupCandidates(all, new Set(), now).length, 0);
});
test('cleanup rejects a missing explicit confirmation before calling any dependency', async () => {
  const service = new RegistryCleanup(
    {},
    () => {
      throw Error('must not contact Harbor');
    },
    () => {
      throw Error('must not obtain credentials');
    },
  );
  await assert.rejects(
    service.apply({}, { repository: 'foreign/app' }),
    e => e.status === 400,
  );
});
const owner = {
  tenantRef: 'group:default/t-' + 'a'.repeat(40),
  userRef: 'user:default/u-' + 'a'.repeat(40),
};
const repository = 't-' + 'a'.repeat(40) + '/app';
function storeFixture(resources) {
  return {
    db: table => ({
      where() {
        return this;
      },
      first: async () =>
        table === 'cloud_tenants' ? { user_ref: owner.userRef } : undefined,
      whereNot: async () => resources,
    }),
  };
}
test('foreign repository rejected before Harbor calls or environment credential acquisition', async () => {
  const service = new RegistryCleanup(
    storeFixture([]),
    async () => {
      throw Error('must not call Harbor');
    },
    async () => {
      throw Error('must not acquire credentials');
    },
  );
  await assert.rejects(
    service.preview(owner, 't-' + 'b'.repeat(40) + '/app'),
    e => e.status === 403,
  );
});
test('custom-controller image references block application even when old untagged candidates exist', async () => {
  let deletions = 0;
  const service = new RegistryCleanup(
    storeFixture([
      { id: 'env', kind: 'environment', phase: 'Ready', spec: {} },
    ]),
    async method => {
      if (method === 'DELETE') deletions++;
      return Array.from({ length: 11 }, (_, n) =>
        artifact(n, {
          push_time: new Date(
            Date.parse('2020-01-20') - n * 86400000,
          ).toISOString(),
        }),
      );
    },
    async () => ({
      connection: {
        get: async path => ({
          items: path.includes('customresourcedefinitions')
            ? [{ metadata: { name: 'custom.example' } }]
            : [],
          metadata: {},
        }),
      },
    }),
  );
  const preview = await service.preview(owner, repository);
  assert.equal(preview.candidates.length, 1);
  assert(preview.blockers.some(b => b.includes('custom resource definitions')));
  await assert.rejects(
    service.apply(owner, {
      repository,
      previewId: preview.previewId,
      confirm: 'DELETE_UNTAGGED_IMAGES',
    }),
    e => e.status === 409,
  );
  assert.equal(deletions, 0);
});
test('truncated workload inventory fails closed before artifact deletion', async () => {
  let harborRequests = 0;
  const service = new RegistryCleanup(
    storeFixture([
      { id: 'env', kind: 'environment', phase: 'Ready', spec: {} },
    ]),
    async () => {
      harborRequests++;
      return [];
    },
    async () => ({
      connection: {
        get: async () => ({ items: [], metadata: { continue: 'more' } }),
      },
    }),
  );
  await assert.rejects(
    service.preview(owner, repository),
    e => e.status === 503,
  );
  assert.equal(harborRequests, 0);
});
