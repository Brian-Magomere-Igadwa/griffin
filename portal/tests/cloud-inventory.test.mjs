import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { storageInventory, networkInventory } = await import(
  '../packages/backend/src/cloud/inventory.ts'
);
const { namespaceFor } = await import(
  '../packages/backend/src/cloud/templates.ts'
);
const environment = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'family-project',
  tenant_ref: 'group:default/family',
  phase: 'Ready',
};
const namespace = namespaceFor(environment.id);
function hostFor(objects) {
  return {
    get: async path => {
      assert(path.endsWith('?limit=1000'));
      const items = objects[path.split('?')[0]];
      assert(items, `Unexpected inventory ${path}`);
      return { items };
    },
  };
}
test('storage reports real ownership, retention and capacity without leaking CSI credentials, annotations or local paths', async () => {
  const host = hostFor({
    '/api/v1/persistentvolumes': [
      {
        metadata: {
          name: 'retained-db',
          annotations: { private: 'DO NOT RETURN' },
        },
        spec: {
          capacity: { storage: '1Gi' },
          claimRef: { namespace, name: 'db' },
          persistentVolumeReclaimPolicy: 'Retain',
          storageClassName: 'local-path',
          local: { path: '/private/host/path' },
          csi: { volumeAttributes: { secret: 'DO NOT RETURN' } },
          nodeAffinity: {
            required: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    {
                      key: 'kubernetes.io/hostname',
                      operator: 'In',
                      values: ['worker-node-1'],
                    },
                  ],
                },
              ],
            },
          },
        },
        status: { phase: 'Released' },
      },
    ],
    '/api/v1/persistentvolumeclaims': [
      {
        metadata: { namespace, name: 'pending' },
        spec: { resources: { requests: { storage: '2Gi' } } },
        status: { phase: 'Pending' },
      },
    ],
    '/apis/storage.k8s.io/v1/storageclasses': [
      {
        metadata: { name: 'local-path' },
        provisioner: 'rancher.io/local-path',
        reclaimPolicy: 'Retain',
        volumeBindingMode: 'WaitForFirstConsumer',
        parameters: { secret: 'DO NOT RETURN' },
      },
    ],
  });
  const result = await storageInventory(host, [environment]);
  assert.equal(result.volumes[0].capacityBytes, '1073741824');
  assert.equal(result.volumes[0].ownership.tenantRef, environment.tenant_ref);
  assert.equal(result.volumes[0].phase, 'Released');
  assert.deepEqual(result.volumes[0].nodes, ['worker-node-1']);
  assert.equal(result.claims[0].requestedBytes, '2147483648');
  assert(!JSON.stringify(result).includes('DO NOT RETURN'));
  assert(!JSON.stringify(result).includes('/private/host/path'));
});
test('networking returns route metadata and declared boundaries without raw config or service selectors', async () => {
  const host = hostFor({
    '/apis/networking.k8s.io/v1/ingresses': [
      {
        metadata: {
          name: 'app',
          namespace,
          annotations: { secret: 'DO NOT RETURN' },
        },
        spec: {
          rules: [
            {
              host: 'project.homelab.infra',
              http: {
                paths: [{ path: '/', backend: { service: { name: 'app' } } }],
              },
            },
          ],
          tls: [
            { hosts: ['project.homelab.infra'], secretName: 'DO NOT RETURN' },
          ],
        },
      },
    ],
    '/api/v1/services': [
      { metadata: { name: 'private', namespace }, spec: { type: 'ClusterIP' } },
      {
        metadata: { name: 'gateway', namespace: 'traefik' },
        spec: {
          type: 'NodePort',
          ports: [{ port: 443, nodePort: 30443 }],
          selector: { private: 'DO NOT RETURN' },
        },
      },
    ],
    '/apis/networking.k8s.io/v1/networkpolicies': [
      {
        metadata: { name: 'default-deny', namespace },
        spec: { podSelector: {}, policyTypes: ['Ingress', 'Egress'] },
      },
    ],
  });
  const result = await networkInventory(host, [environment]);
  assert.equal(result.services.length, 1);
  assert.equal(result.services[0].ports[0].nodePort, 30443);
  assert.equal(result.services[0].ownership.type, 'Platform');
  assert.equal(result.ingresses[0].ownership.environment, 'family-project');
  assert.deepEqual(result.ingresses[0].tlsHosts, ['project.homelab.infra']);
  assert.equal(result.policies[0].selectsAllPods, true);
  assert(!JSON.stringify(result).includes('DO NOT RETURN'));
});
test('incomplete inventories remain errors instead of misleading healthy empty lists', async () => {
  for (const inventory of [storageInventory, networkInventory]) {
    await assert.rejects(
      inventory(
        { get: async () => ({ items: [], metadata: { continue: 'more' } }) },
        [],
      ),
      { status: 503 },
    );
  }
});
