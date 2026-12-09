import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { operationalHealth, applicationObservation, controllerObservation } =
  await import('../packages/backend/src/cloud/operational-health.ts');
const { alertFacts } = await import('../packages/backend/src/cloud/alerts.ts');
test('Argo errors override apparently healthy state without returning manifests or credentials', () => {
  const app = applicationObservation({
    metadata: { name: 'physical-portal' },
    spec: { source: { password: 'secret' } },
    status: {
      sync: { status: 'Synced', revision: 'abc' },
      health: { status: 'Healthy' },
      conditions: [
        { type: 'ComparisonError', message: 'manifest generation deadline' },
      ],
    },
  });
  assert.equal(app.state, 'Error');
  assert.equal(app.conditions[0].type, 'ComparisonError');
  assert(!JSON.stringify(app).includes('secret'));
  assert.equal(
    applicationObservation({
      metadata: { name: 'x' },
      status: { sync: { status: 'Synced' }, health: { status: 'Healthy' } },
    }).state,
    'Ready',
  );
});
test('controller health requires current generation and desired updated replicas', () => {
  const item = {
    metadata: { name: 'api', namespace: 'physical-portal', generation: 2 },
    spec: { replicas: 2 },
    status: { observedGeneration: 2, readyReplicas: 1, updatedReplicas: 1 },
  };
  assert.equal(controllerObservation(item, 'Deployment').state, 'Degraded');
  item.status.readyReplicas = 2;
  item.status.updatedReplicas = 2;
  assert.equal(controllerObservation(item, 'Deployment').state, 'Ready');
  item.status.observedGeneration = 1;
  assert.equal(controllerObservation(item, 'Deployment').state, 'Degraded');
});
test('unavailable sources remain explicit and pressure/errors become sustained alert facts', async () => {
  const operations = await operationalHealth({
    get: async path => {
      if (path.includes('argoproj'))
        return {
          items: [
            {
              metadata: { name: 'root' },
              status: {
                conditions: [{ type: 'ComparisonError', message: 'timeout' }],
              },
            },
          ],
        };
      if (path.includes('statefulsets')) throw Error('denied');
      if (path.includes('/nodes'))
        return {
          items: [
            {
              metadata: { name: 'cp' },
              status: {
                conditions: [{ type: 'DiskPressure', status: 'True' }],
              },
            },
          ],
        };
      return { items: [] };
    },
  });
  assert.equal(operations.controllers.available, false);
  assert.equal(operations.gitops.applications[0].state, 'Error');
  const facts = alertFacts(
    { status: 'rejected' },
    { status: 'fulfilled', value: { components: [], operations } },
  );
  assert(facts.find(f => f.key === 'gitops/root').active);
  assert(facts.find(f => f.key === 'pressure/cp/DiskPressure').active);
  assert(
    facts.find(f => f.key === 'operations/controllers-unavailable').active,
  );
});
