import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { LogSearch, logInput, logQuery } = await import(
  '../packages/backend/src/cloud/logs.ts'
);
const a = '11111111-1111-4111-8111-111111111111',
  b = '22222222-2222-4222-8222-222222222222';
const owner = { userRef: 'a', tenantRef: 'a' };
test('log search resolves tenant ownership before querying and rejects namespace overrides', async () => {
  let queried = false;
  const service = new LogSearch(
    {
      get: async (o, id) => {
        assert.equal(o, owner);
        if (id === b)
          throw Object.assign(Error('Resource not found'), { status: 404 });
        return { id: a, environment_id: b, kind: 'application' };
      },
    },
    async () => {
      queried = true;
      return { status: 'success', data: { resultType: 'streams', result: [] } };
    },
  );
  await assert.rejects(service.search(owner, { resource: b }), { status: 404 });
  assert.equal(queried, false);
  await assert.rejects(
    service.search(owner, { resource: a, namespace: 'argocd' }),
    { status: 400 },
  );
  assert.equal(queried, false);
  assert.equal((await service.search(owner, { resource: a })).lines.length, 0);
  assert.equal(queried, true);
});
test('literal searches cannot inject LogQL and backend scope is checked again', async () => {
  const text = '"} | json | tenant="other';
  assert.equal(
    logQuery('tenant-a', a, text),
    `{namespace="tenant-a",resource_id="${a}"} |= ${JSON.stringify(text)}`,
  );
  const service = new LogSearch(
    { get: async () => ({ id: a, environment_id: b, kind: 'service' }) },
    async () => ({
      status: 'success',
      data: {
        resultType: 'streams',
        result: [
          { stream: { namespace: 'argocd' }, values: [['100', 'foreign']] },
        ],
      },
    }),
  );
  await assert.rejects(service.search(owner, { resource: a }), { status: 503 });
  for (const input of [
    { window: '7d' },
    { search: ['bad'] },
    { query: '{namespace=~".*"}' },
    { search: 'x'.repeat(201) },
  ])
    assert.throws(() => logInput(input), { status: 400 });
});
test('platform logs require a bounded namespace and return searchable history without pod dependence', async () => {
  let requested;
  const service = new LogSearch({}, async path => {
    requested = new URL('http://local' + path);
    return {
      status: 'success',
      data: {
        resultType: 'streams',
        result: [
          {
            stream: {
              namespace: 'argocd',
              pod: 'deleted-pod',
              container: 'repo',
            },
            values: [['1000000000', 'failure']],
          },
        ],
      },
    };
  });
  const result = await service.search(undefined, {
    namespace: 'argocd',
    search: 'failure',
    window: '24h',
  });
  assert.equal(result.lines[0].pod, 'deleted-pod');
  assert.equal(result.retentionHours, 24);
  assert.equal(requested.searchParams.get('limit'), '200');
  await assert.rejects(service.search(undefined, { namespace: 'tenant-any' }), {
    status: 400,
  });
});
