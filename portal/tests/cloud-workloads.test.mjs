import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { workloadInventory } = await import(
  '../packages/backend/src/cloud/workloads.ts'
);
const { namespaceFor } = await import(
  '../packages/backend/src/cloud/templates.ts'
);
const now = new Date('2026-10-20T12:00:00Z');
const environment = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'production',
  tenant_ref: 'group:default/example',
  tenant_label: 'Family lab',
};
function pod(name, namespace = 'physical-portal') {
  return {
    metadata: {
      name,
      namespace,
      creationTimestamp: '2026-10-20T10:00:00Z',
      annotations: { secret: 'DO NOT RETURN' },
    },
    spec: {
      nodeName: 'node-a',
      containers: [{ env: [{ value: 'DO NOT RETURN' }] }],
    },
    status: {
      phase: 'Running',
      conditions: [{ type: 'Ready', status: 'True' }],
    },
  };
}
function metric(name, namespace, memory, timestamp = now.toISOString()) {
  return {
    metadata: { name, namespace },
    timestamp,
    containers: [{ usage: { cpu: '125m', memory } }],
  };
}
test('workloads show scoped ownership and actual usage, omit raw pod config and sort by measured memory', async () => {
  const namespace = namespaceFor(environment.id);
  const host = {
    get: async path =>
      path.startsWith('/api/v1/pods')
        ? { items: [pod('platform'), pod('tenant', namespace)] }
        : {
            items: [
              metric('platform', 'physical-portal', '10Mi'),
              metric('tenant', namespace, '1Gi'),
            ],
          },
  };
  const result = await workloadInventory(host, [environment], now);
  assert.equal(result.workloads[0].name, 'tenant');
  assert.equal(result.workloads[0].workspaceLabel, 'Family lab');
  assert.equal(result.workloads[0].cpuNanoCores, '125000000');
  assert.equal(result.workloads[0].memoryBytes, '1073741824');
  assert(!JSON.stringify(result).includes('DO NOT RETURN'));
});
test('missing, stale and previous-incarnation metrics stay unavailable while readiness remains inspectable', async () => {
  const newer = pod('newer');
  newer.metadata.creationTimestamp = now.toISOString();
  const pods = [pod('stale'), newer, pod('missing')];
  const host = {
    get: async path =>
      path.startsWith('/api/v1/pods')
        ? { items: pods }
        : {
            items: [
              metric('stale', 'physical-portal', '1Gi', '2026-10-20T11:57:00Z'),
              metric('newer', 'physical-portal', '1Gi', '2026-10-20T11:59:30Z'),
            ],
          },
  };
  const result = await workloadInventory(host, [], now);
  assert(
    result.workloads.every(
      w => w.cpuNanoCores === null && w.memoryBytes === null,
    ),
  );
  assert(result.workloads.every(w => w.ready));
  const unavailable = await workloadInventory(
    {
      get: async path => {
        if (path.startsWith('/api/v1/pods')) return { items: pods };
        throw Error('metrics unavailable');
      },
    },
    [],
    now,
  );
  assert.equal(unavailable.metricsAvailable, false);
  assert.equal(unavailable.workloads.length, 3);
  await assert.rejects(
    workloadInventory(
      { get: async () => ({ items: [], metadata: { continue: 'more' } }) },
      [],
      now,
    ),
    { status: 503 },
  );
});
