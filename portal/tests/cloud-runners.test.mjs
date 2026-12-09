import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { runnerInventory } = await import(
  '../packages/backend/src/cloud/runners.ts'
);
test('runner inventory reads only registered platform namespace and excludes JIT secrets', async () => {
  const paths = [];
  const result = await runnerInventory({
    get: async path => {
      paths.push(path);
      return {
        items: path.includes('/autoscalingrunnersets')
          ? [
              {
                metadata: { name: 'griffin-platform', generation: 2 },
                spec: {
                  githubConfigUrl: 'https://github.com/owner/repo',
                  githubConfigSecret: 'do-not-expose',
                  minRunners: 0,
                  maxRunners: 1,
                },
                status: { observedGeneration: 2, phase: 'Running' },
              },
            ]
          : [
              {
                metadata: { name: 'job-1' },
                spec: { jitConfig: 'do-not-expose' },
                status: { phase: 'Running', token: 'do-not-expose' },
              },
            ],
      };
    },
  });
  assert(paths.every(p => p.includes('/namespaces/physical-runners/')));
  assert(!JSON.stringify(result).includes('do-not-expose'));
  assert.equal(result.pools[0].repository, 'https://github.com/owner/repo');
  assert.equal(result.runners[0].state, 'Running');
  assert.equal(result.tenantEnrollment, 'not-enabled');
});
test('missing permissions and truncated runner lists do not become healthy idle pools', async () => {
  const result = await runnerInventory({
    get: async path => {
      if (path.includes('/autoscalingrunnersets')) throw Error('denied');
      return { items: [], metadata: { continue: 'more' } };
    },
  });
  assert.equal(result.poolsAvailable, false);
  assert.equal(result.runnersAvailable, false);
});
