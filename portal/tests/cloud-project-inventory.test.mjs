import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { projectInventory, projectObject } = await import(
  '../packages/backend/src/cloud/project-inventory.ts'
);
test('foreign project inventory is rejected before selecting virtual credentials', async () => {
  let connected = false;
  await assert.rejects(
    () =>
      projectInventory(
        {
          get: async () => {
            throw Object.assign(new Error('not found'), { status: 404 });
          },
        },
        async () => {
          connected = true;
        },
        {},
        'foreign',
      ),
    e => e.status === 404,
  );
  assert.equal(connected, false);
});
test('inventory returns safe workload fields and cannot leak Secret, environment or annotation contents', () => {
  const row = projectObject('StatefulSet', {
    metadata: {
      name: 'my-db',
      namespace: 'project',
      annotations: { password: 'never expose' },
    },
    spec: {
      replicas: 1,
      template: {
        spec: {
          containers: [
            {
              image: 'example/db:v1',
              env: [{ name: 'PASSWORD', value: 'never expose' }],
            },
          ],
        },
      },
    },
    status: { readyReplicas: 1 },
  });
  assert.equal(row.state, '1/1 ready');
  assert.equal(row.source, 'External');
  assert.deepEqual(row.images, ['example/db:v1']);
  assert(!JSON.stringify(row).includes('never expose'));
});
test('inventory queries only fixed APIs in the owned Ready environment and refuses truncated lists', async () => {
  const paths = [];
  let paged = false;
  const store = {
    get: async () => ({ id: 'owned', kind: 'environment', phase: 'Ready' }),
  };
  const connect = async id => {
    assert.equal(id, 'owned');
    return {
      connection: {
        get: async path => {
          paths.push(path);
          return {
            metadata: paged ? { continue: 'more' } : {},
            items: [
              { metadata: { name: 'custom', namespace: 'project' } },
              { metadata: { name: 'system', namespace: 'kube-system' } },
            ],
          };
        },
      },
    };
  };
  const result = await projectInventory(store, connect, {}, 'owned');
  assert.equal(result.objects.length, 7);
  assert(paths.every(p => p.endsWith('?limit=200') && !p.includes('secret')));
  paged = true;
  await assert.rejects(
    () => projectInventory(store, connect, {}, 'owned'),
    e => e.status === 503,
  );
});

test('topology links matching namespaces and declared configuration without leaking values', async () => {
  const { projectTopology } = await import(
    '../packages/backend/src/cloud/project-inventory.ts'
  );
  const workload = ns => ({
    metadata: {
      name: 'api',
      namespace: ns,
      labels: {
        'homelab-cloud/application-id': '11111111-1111-4111-8111-111111111111',
      },
    },
    spec: {
      replicas: 1,
      template: {
        metadata: { labels: { app: 'api' } },
        spec: {
          containers: [
            {
              image: 'example/api:v1',
              envFrom: [{ configMapRef: { name: 'settings' } }],
              env: [{ name: 'PASSWORD', value: 'never expose' }],
            },
          ],
          volumes: [{ persistentVolumeClaim: { claimName: 'data' } }],
        },
      },
    },
    status: { readyReplicas: 1 },
  });
  const graph = projectTopology([
    { kind: 'Deployment', objects: [workload('one'), workload('two')] },
    {
      kind: 'Service',
      objects: [
        {
          metadata: { name: 'api', namespace: 'one' },
          spec: { selector: { app: 'api' }, ports: [{ port: 8080 }] },
        },
      ],
    },
    {
      kind: 'PersistentVolumeClaim',
      objects: [
        {
          metadata: { name: 'data', namespace: 'one' },
          spec: { resources: { requests: { storage: '1Gi' } } },
          status: { phase: 'Bound' },
        },
      ],
    },
    {
      kind: 'ConfigMap',
      objects: [
        {
          metadata: { name: 'settings', namespace: 'one' },
          data: { password: 'never expose' },
        },
      ],
    },
  ]);
  assert(
    graph.edges.some(
      e =>
        e.from === 'Service/one/api' &&
        e.to === 'Deployment/one/api' &&
        e.relationship === 'selects',
    ),
  );
  assert(
    !graph.edges.some(
      e => e.from === 'Service/one/api' && e.to === 'Deployment/two/api',
    ),
  );
  assert(
    graph.edges.some(
      e =>
        e.to === 'PersistentVolumeClaim/one/data' &&
        e.relationship === 'mounts',
    ),
  );
  assert(
    graph.edges.some(
      e =>
        e.to === 'ConfigMap/one/settings' &&
        e.relationship === 'reads configuration',
    ),
  );
  assert.equal(
    graph.nodes[0].consoleResourceId,
    '11111111-1111-4111-8111-111111111111',
  );
  assert(!JSON.stringify(graph).includes('never expose'));
});

test('topology reports display truncation and never includes dangling relationships', async () => {
  const { projectTopology } = await import(
    '../packages/backend/src/cloud/project-inventory.ts'
  );
  const graph = projectTopology([
    {
      kind: 'ConfigMap',
      objects: Array.from({ length: 65 }, (_, i) => ({
        metadata: { name: `config-${i}`, namespace: 'owned' },
      })),
    },
  ]);
  assert.equal(graph.nodes.length, 60);
  assert.equal(graph.totalNodes, 65);
  assert.equal(graph.truncated, true);
  const ids = new Set(graph.nodes.map(n => n.id));
  assert(graph.edges.every(e => ids.has(e.from) && ids.has(e.to)));
});

test('standalone Pods appear but controller-owned replicas do not duplicate workloads', async () => {
  const { projectTopology } = await import(
    '../packages/backend/src/cloud/project-inventory.ts'
  );
  const pod = {
    metadata: { name: 'shell', namespace: 'project', labels: { app: 'shell' } },
    spec: { containers: [{ image: 'busybox' }] },
    status: { phase: 'Running' },
  };
  const graph = projectTopology([
    {
      kind: 'Pod',
      objects: [
        pod,
        {
          ...pod,
          metadata: {
            ...pod.metadata,
            name: 'replica',
            ownerReferences: [{ kind: 'ReplicaSet', name: 'deployment-rs' }],
          },
        },
      ],
    },
    {
      kind: 'Service',
      objects: [
        {
          metadata: { name: 'shell', namespace: 'project' },
          spec: { selector: { app: 'shell' } },
        },
      ],
    },
  ]);
  assert(graph.nodes.some(n => n.id === 'Pod/project/shell'));
  assert(!graph.nodes.some(n => n.id === 'Pod/project/replica'));
  assert(
    graph.edges.some(
      e => e.to === 'Pod/project/shell' && e.relationship === 'selects',
    ),
  );
});

test('managed workload identity is read from the actual Pod-template label location', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const row = projectObject('Deployment', {
    metadata: { name: 'application', namespace: 'default' },
    spec: {
      template: {
        metadata: { labels: { 'homelab-cloud/application-id': id } },
        spec: { containers: [] },
      },
    },
  });
  assert.equal(row.source, 'Console-labelled');
  assert.equal(row.consoleResourceId, id);
});
