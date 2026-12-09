import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { artifactBucket, artifactKey, selectArtifactPod, ArtifactService } =
  await import('../packages/backend/src/cloud/artifacts.ts');
const { artifactAccess, namespaceFor } = await import(
  '../packages/backend/src/cloud/templates.ts'
);
const id = '11111111-1111-4111-8111-111111111111',
  environment = '22222222-2222-4222-8222-222222222222';
function pod() {
  return {
    metadata: {
      namespace: namespaceFor(environment),
      name: 'svc-11111111111141118111-0-x-default-x-environment',
      labels: {
        'homelab-cloud/service-id': id,
        'vcluster.loft.sh/managed-by': 'environment',
      },
      annotations: {
        'vcluster.loft.sh/object-name': 'svc-11111111111141118111-0',
        'vcluster.loft.sh/object-namespace': 'default',
      },
    },
    spec: {},
    status: {
      podIP: '10.245.1.10',
      conditions: [{ type: 'Ready', status: 'True' }],
    },
  };
}
test('artifact endpoint requires the exact owned synced Pod, never guest service/endpoints or caller host', () => {
  assert.equal(selectArtifactPod([pod()], id, environment), '10.245.1.10');
  for (const mutate of [
    p => (p.metadata.namespace = 'argocd'),
    p => (p.metadata.name = 'forged'),
    p => (p.metadata.labels['vcluster.loft.sh/managed-by'] = 'evil'),
    p =>
      (p.metadata.annotations['vcluster.loft.sh/object-namespace'] = 'foreign'),
    p => (p.spec.hostNetwork = true),
    p => (p.status.podIP = '127.0.0.1:9000'),
    p => (p.status.conditions = []),
  ]) {
    const p = pod();
    mutate(p);
    assert.throws(() => selectArtifactPod([p], id, environment), {
      status: 503,
    });
  }
});
test('artifact route denies foreign resources before connecting or consuming credentials', async () => {
  let connected = false;
  const service = new ArtifactService(
    {
      get: async () => {
        throw Object.assign(Error('Resource not found'), { status: 404 });
      },
    },
    {
      get: async () => {
        connected = true;
      },
    },
  );
  await assert.rejects(service.buckets({ userRef: 'a', tenantRef: 'a' }, id), {
    status: 404,
  });
  assert.equal(connected, false);
});
test('artifact keys/buckets are bounded and gateway access grants only the S3 port to the portal service account', () => {
  assert.equal(artifactBucket('build-outputs'), 'build-outputs');
  assert.equal(artifactKey('builds/hello world.bin'), 'builds/hello world.bin');
  for (const value of [
    'a',
    'UPPER',
    'bucket/other',
    'other.example',
    {},
    'a'.repeat(64),
  ])
    assert.throws(() => artifactBucket(value), { status: 400 });
  for (const value of ['', {}, 'key\nvalue', 'x'.repeat(1025)])
    assert.throws(() => artifactKey(value), { status: 400 });
  const policy = artifactAccess(id, environment);
  assert.equal(policy.metadata.namespace, namespaceFor(environment));
  assert.equal(
    policy.spec.endpointSelector.matchLabels['k8s:homelab-cloud/service-id'],
    id,
  );
  assert.deepEqual(policy.spec.ingress[0].toPorts[0].ports, [
    { port: '8333', protocol: 'TCP' },
  ]);
  assert.equal(
    policy.spec.ingress[0].fromEndpoints[0].matchLabels[
      'k8s:io.cilium.k8s.policy.serviceaccount'
    ],
    'portal-provisioner',
  );
});
