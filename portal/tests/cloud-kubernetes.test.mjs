import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { guestConnection, KubernetesConnection } = await import(
  '../packages/backend/src/cloud/kubernetes.ts'
);
const id = '12345678-1234-4234-8234-123456789abc';
const namespace = `tenant-${id.replace(/-/g, '')}`;
const server = `https://environment.${namespace}.svc:443`;
const config = cluster => ({
  clusters: [{ cluster }],
  users: [{ user: { token: 'virtual-cluster-test-token' } }],
});
const publicCa = Buffer.from('test-public-ca').toString('base64');
const host = value => ({
  get: async path => {
    assert.equal(
      path,
      `/api/v1/namespaces/${namespace}/secrets/environment-access`,
    );
    return {
      data: { config: Buffer.from(JSON.stringify(value)).toString('base64') },
    };
  },
});
test('tenant access accepts only its generated API endpoint and TLS trust material', async () => {
  assert.throws(
    () => new KubernetesConnection('http://host', '', async () => 'token'),
  );
  const valid = config({ server, 'certificate-authority-data': publicCa });
  const guest = await guestConnection(host(valid), id);
  assert.equal(guest.server, server);
  assert.equal(guest.token, 'virtual-cluster-test-token');
  await assert.rejects(
    guestConnection(
      host(
        config({
          server: 'https://kubernetes.default.svc',
          'certificate-authority-data': publicCa,
        }),
      ),
      id,
    ),
  );
  await assert.rejects(
    guestConnection(
      host(
        config({
          server,
          'insecure-skip-tls-verify': true,
          'certificate-authority-data': publicCa,
        }),
      ),
      id,
    ),
  );
  await assert.rejects(guestConnection(host(config({ server })), id));
  await assert.rejects(
    guestConnection(
      host({
        ...valid,
        users: [{ user: { 'client-key-data': 'not-allowed' } }],
      }),
      id,
    ),
  );
  await assert.rejects(guestConnection(host(valid), '../../kube-system'));
  assert.equal(
    await guestConnection({ get: async () => undefined }, id),
    undefined,
  );
});

const { selectApplicationService } = await import(
  '../packages/backend/src/cloud/kubernetes.ts'
);
const { workloadName } = await import(
  '../packages/backend/src/cloud/templates.ts'
);
test('gateway selects only the generated curated service, never a same-label decoy or external service', () => {
  const name = workloadName(id);
  const valid = {
    metadata: {
      name: `${name}-x-default-x-environment`,
      namespace,
      labels: {
        'homelab-cloud/application-id': id,
        'vcluster.loft.sh/managed-by': 'environment',
      },
      annotations: {
        'vcluster.loft.sh/object-name': name,
        'vcluster.loft.sh/object-namespace': 'default',
      },
    },
    spec: {
      type: 'ClusterIP',
      clusterIP: '10.96.1.2',
      selector: { app: name },
      ports: [{ port: 8080, targetPort: 'http' }],
    },
  };
  const decoy = structuredClone(valid);
  decoy.metadata.name = 'aaa-gateway-probe';
  assert.equal(
    selectApplicationService([decoy, valid], id, namespace, 8080),
    valid,
  );
  for (const mutate of [
    s => {
      s.metadata.namespace = 'other-tenant';
    },
    s => {
      s.spec.type = 'ExternalName';
    },
    s => {
      s.spec.externalIPs = ['192.0.2.10'];
    },
    s => {
      delete s.spec.selector;
    },
    s => {
      s.metadata.annotations['vcluster.loft.sh/object-name'] = 'decoy';
    },
    s => {
      s.spec.ports[0].port = 8443;
    },
  ]) {
    const unsafe = structuredClone(valid);
    mutate(unsafe);
    assert.equal(
      selectApplicationService([unsafe], id, namespace, 8080),
      undefined,
    );
  }
});
