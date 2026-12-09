import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { CloudWorker } = await import('../packages/backend/src/cloud/worker.ts');
const { CloudError } = await import('../packages/backend/src/cloud/model.ts');
const id = '12345678-1234-4234-8234-123456789abc';
const environmentId = '22345678-1234-4234-8234-123456789abc';
const repository = 'git@github.com:owner/griffin-tenants.git';
const owner = {
  userRef: `user:default/u-${'a'.repeat(40)}`,
  tenantRef: `group:default/t-${'a'.repeat(40)}`,
};
function fixture(action = 'create', kind = 'environment') {
  const op = {
    id,
    resource_id: id,
    tenant_ref: owner.tenantRef,
    generation: 1,
    action,
    created_at: new Date(),
    git_revision: null,
  };
  const resource = {
    id,
    tenant_ref: owner.tenantRef,
    kind,
    name: 'project',
    generation: 1,
    environment_id: kind === 'application' ? environmentId : null,
    spec:
      kind === 'application'
        ? {
            kind,
            name: 'project',
            environmentId,
            image: 'example/web:1',
            port: 8080,
          }
        : { kind, name: 'project' },
  };
  const settled = [];
  const publications = [];
  const store = {
    exclusive: async work => work(),
    readyEnvironments: async () => [],
    claim: async () => op,
    current: async () => resource,
    owner: async () => owner,
    settle: async (...args) => settled.push(args),
  };
  const git = {
    publish: async (files, _op, _owner, current) => {
      assert.equal(await current(), Boolean(await store.current()));
      publications.push(files);
      return 'revision';
    },
  };
  const host = { get: async () => undefined };
  return { op, resource, settled, publications, store, git, host };
}
test('known registry ownership conflicts stop with an actionable public error', async () => {
  const f = fixture('update', 'application');
  f.store.owner = async () => {
    throw new CloudError(
      409,
      'Choose a namespace without an unmanaged homelab-registry Secret',
    );
  };
  await new CloudWorker(f.store, f.git, f.host, repository).tick();
  assert.equal(f.settled.at(-1)[1], 'Failed');
  assert.equal(f.settled.at(-1)[2], 'Error');
  assert.match(f.settled.at(-1)[4], /not managed by Griffin.*before retrying/);
  assert.equal(f.publications.length, 0);
});

test('transient registry failures keep retrying without exposing their response', async () => {
  const f = fixture('update', 'application');
  f.store.owner = async () => {
    throw new CloudError(503, 'private-upstream-response');
  };
  await new CloudWorker(f.store, f.git, f.host, repository).tick();
  assert.equal(f.settled.at(-1)[1], 'Reconciling');
  assert.equal(
    f.settled.at(-1)[4],
    'Waiting for the platform controller; retrying automatically.',
  );
});

test('unrecognized conflict bodies remain private rather than entering operation status', async () => {
  const f = fixture('update', 'application');
  f.store.owner = async () => {
    throw new CloudError(409, 'private-credential-marker');
  };
  await new CloudWorker(f.store, f.git, f.host, repository).tick();
  assert.equal(f.settled.at(-1)[1], 'Reconciling');
  assert.ok(!JSON.stringify(f.settled).includes('private-credential-marker'));
});
test('first environment publication bootstraps its scoped reader before reading credentials', async () => {
  const f = fixture();
  let credentialReads = 0;
  await new CloudWorker(f.store, f.git, f.host, repository, async () => {
    credentialReads++;
    throw new Error('RBAC not ready');
  }).tick();
  assert.equal(credentialReads, 0);
  const manifest = JSON.parse(f.publications[0][`root/env-${id}.json`]);
  assert.ok(
    manifest.items.some(
      item =>
        item.kind === 'Role' &&
        item.metadata.name === 'console-environment-reader',
    ),
  );
  assert.equal(f.settled[0][1], 'Reconciling');
  assert.equal(f.settled[0][2], 'Provisioning');
});

test('capacity update readiness waits for enforced Kubernetes quota and rechecks racing resource allocations', async () => {
  const { budgetHard } = await import(
    '../packages/backend/src/cloud/budget-model.ts'
  );
  const f = fixture('update');
  const namespace = `tenant-${id.replace(/-/g, '')}`;
  const old = { cpuMillicores: 1000, memoryMiB: 2048, storageGiB: 10 };
  const desired = { ...old, cpuMillicores: 1500 };
  f.resource.spec.budget = desired;
  let quota = {
    spec: { hard: budgetHard(old) },
    status: {
      hard: budgetHard(old),
      used: {
        'requests.cpu': '400m',
        'requests.memory': '1Gi',
        'requests.storage': '2Gi',
      },
    },
  };
  f.host.call = async () => ({});
  f.host.get = async path => {
    if (path.includes('/resourcequotas/')) return quota;
    if (path === `/api/v1/namespaces/${namespace}`)
      return { metadata: { uid: 'namespace-uid' } };
    if (path.includes('/applications/'))
      return {
        status: { sync: { status: 'Synced' }, health: { status: 'Healthy' } },
      };
    if (path.includes('/ingresses/')) return { spec: {} };
    if (path.includes('/ciliumnetworkpolicies/')) return { spec: {} };
    return undefined;
  };
  const guests = async () => ({
    namespace,
    server: `https://environment.${namespace}.svc:443`,
    ca: '-----BEGIN CERTIFICATE-----\npublic-test-ca',
    encodedCa: 'test',
    token: 'fake-virtual-token',
    connection: { call: async () => 'ok' },
  });
  const worker = new CloudWorker(f.store, f.git, f.host, repository, guests);
  await worker.tick();
  assert.equal(f.settled.at(-1)[1], 'Reconciling');
  const published = JSON.parse(f.publications.at(-1)[`root/env-${id}.json`]);
  assert.equal(
    published.items.find(m => m.kind === 'ResourceQuota').spec.hard[
      'requests.cpu'
    ],
    '1500m',
  );
  quota.spec.hard = budgetHard(desired);
  await worker.tick();
  assert.equal(f.settled.at(-1)[1], 'Reconciling');
  quota.status.hard = budgetHard(desired);
  await worker.tick();
  assert.equal(f.settled.at(-1)[1], 'Succeeded');
  const count = f.publications.length;
  quota.status.used['requests.cpu'] = '1600m';
  await worker.tick();
  assert.equal(f.settled.at(-1)[1], 'Reconciling');
  assert.equal(f.publications.length, count);
});
test('superseded operations cannot publish desired state', async () => {
  const f = fixture();
  f.store.current = async () => undefined;
  await new CloudWorker(f.store, f.git, f.host, repository).tick();
  assert.equal(f.publications.length, 0);
  assert.equal(f.settled[0][1], 'Superseded');
});
test('application deletion preserves source while Argo finalizers are active', async () => {
  const f = fixture('delete', 'application');
  f.host.get = async () => ({ metadata: { deletionTimestamp: new Date() } });
  await new CloudWorker(f.store, f.git, f.host, repository).tick();
  assert.deepEqual(f.publications, [{ [`root/app-${id}.json`]: null }]);
  assert.equal(f.settled[0][2], 'Deleting');
  f.host.get = async () => undefined;
  f.publications.length = 0;
  await new CloudWorker(f.store, f.git, f.host, repository).tick();
  assert.equal(f.publications[1][`workloads/${id}/manifest.json`], null);
  assert.equal(f.settled.at(-1)[2], 'Deleted');
});
test('credential and subprocess failures never enter client-visible status', async () => {
  const f = fixture();
  f.op.git_revision = 'already-published';
  f.op.created_at = new Date(Date.now() - 31 * 60_000);
  await new CloudWorker(f.store, f.git, f.host, repository, async () => {
    throw new Error('private-token-do-not-leak');
  }).tick();
  assert.equal(f.settled[0][1], 'Failed');
  assert.equal(f.settled[0][2], 'Error');
  assert.ok(!JSON.stringify(f.settled).includes('private-token'));
});

test('upgrading a ready environment retains its public API route in the first publication', async () => {
  const f = fixture('update');
  const namespace = `tenant-${id.replace(/-/g, '')}`;
  f.host.call = async () => ({});
  f.host.get = async path => {
    if (path === `/api/v1/namespaces/${namespace}`)
      return { metadata: { uid: 'namespace-uid' } };
    if (path.includes('/applications/'))
      return {
        status: { sync: { status: 'Synced' }, health: { status: 'Healthy' } },
      };
    if (path.includes('/ingresses/')) return { spec: {} };
    if (path.includes('/ciliumnetworkpolicies/'))
      return { spec: { egress: [] } };
    return undefined;
  };
  const guests = async () => ({
    namespace,
    server: `https://environment.${namespace}.svc:443`,
    ca: '-----BEGIN CERTIFICATE-----\npublic-test-ca',
    encodedCa: 'test',
    token: 'fake-virtual-token',
    connection: { call: async () => 'ok' },
  });
  await new CloudWorker(f.store, f.git, f.host, repository, guests).tick();
  const manifest = JSON.parse(f.publications[0][`root/env-${id}.json`]);
  assert.ok(manifest.items.some(item => item.kind === 'Ingress'));
  assert.equal(f.settled[0][1], 'Succeeded');
});

test('application readiness waits for the actual curated route and published port policy', async () => {
  const f = fixture('update', 'application');
  const namespace = `tenant-${environmentId.replace(/-/g, '')}`;
  const name = `app-${id.replace(/-/g, '').slice(0, 20)}`;
  const serviceName = `${name}-x-default-x-environment`;
  let routeTarget = 'aaa-gateway-probe';
  let policyPresent = false;
  const service = {
    metadata: {
      name: serviceName,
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
  f.host.get = async path => {
    if (path.includes('/services?')) return { items: [service] };
    if (path.includes('/applications/'))
      return {
        status: { sync: { status: 'Synced' }, health: { status: 'Healthy' } },
      };
    if (path.includes('/ingresses/'))
      return {
        spec: {
          rules: [
            {
              host: path.endsWith('-named')
                ? `app-${id.replaceAll('-', '')}.apps.homelab.infra`
                : undefined,
              http: {
                paths: [
                  {
                    path: path.endsWith('-named') ? '/' : `/apps/${id}`,
                    backend: {
                      service: { name: routeTarget, port: { number: 8080 } },
                    },
                  },
                ],
              },
            },
          ],
        },
      };
    if (path.includes('/ciliumnetworkpolicies/') && policyPresent)
      return {
        spec: {
          endpointSelector: {
            matchLabels: { 'k8s:homelab-cloud/application-id': id },
          },
          ingress: [{ toPorts: [{ ports: [{ port: '8080' }] }] }],
        },
      };
    return undefined;
  };
  const guests = async () => ({
    namespace,
    connection: {
      get: async () => ({
        metadata: { generation: 2 },
        spec: {
          template: { spec: { containers: [{ image: 'example/web:1' }] } },
        },
        status: { observedGeneration: 2, updatedReplicas: 1, readyReplicas: 1 },
      }),
    },
  });
  const worker = new CloudWorker(f.store, f.git, f.host, repository, guests);
  await worker.tick();
  assert.equal(f.settled.at(-1)[1], 'Reconciling');
  routeTarget = serviceName;
  await worker.tick();
  assert.equal(f.settled.at(-1)[1], 'Reconciling');
  policyPresent = true;
  await worker.tick();
  assert.equal(f.settled.at(-1)[1], 'Succeeded');
});

test('service publication keeps credentials outside Git and waits for observed StatefulSet readiness', async () => {
  const f = fixture('create', 'service');
  f.resource.environment_id = environmentId;
  f.resource.spec = {
    kind: 'service',
    name: 'database',
    environmentId,
    engine: 'postgresql',
  };
  let ready = false;
  const secret = {
    metadata: {
      labels: {
        'homelab-cloud/service-id': id,
        'homelab-cloud/service-engine': 'postgresql',
      },
    },
    data: {
      username: Buffer.from('cloud').toString('base64'),
      password: Buffer.from('a'.repeat(64)).toString('base64'),
      accessKey: Buffer.from('b'.repeat(32)).toString('base64'),
    },
  };
  const connection = {
    get: async path =>
      path.includes('/secrets/')
        ? secret
        : {
            metadata: { generation: 2 },
            status: { observedGeneration: ready ? 2 : 1, readyReplicas: 1 },
          },
  };
  f.host.get = async path =>
    path.includes('/applications/')
      ? {
          status: { sync: { status: 'Synced' }, health: { status: 'Healthy' } },
        }
      : { spec: { ingress: [] } };
  const worker = new CloudWorker(
    f.store,
    f.git,
    f.host,
    repository,
    async () => ({ connection }),
  );
  await worker.tick();
  assert.equal(f.settled.at(-1)[2], 'Provisioning');
  assert(!JSON.stringify(f.publications).includes('a'.repeat(64)));
  assert(!JSON.stringify(f.publications).includes('stringData'));
  ready = true;
  await worker.tick();
  assert.equal(f.settled.at(-1)[2], 'Ready');
});
test('service deletion removes desired state after child finalization without deleting retained credentials or volumes', async () => {
  const f = fixture('delete', 'service');
  f.resource.environment_id = environmentId;
  f.resource.spec = {
    kind: 'service',
    name: 'cache',
    environmentId,
    engine: 'valkey',
  };
  let present = true;
  f.host.get = async () =>
    present ? { metadata: { deletionTimestamp: new Date() } } : undefined;
  const worker = new CloudWorker(
    f.store,
    f.git,
    f.host,
    repository,
    async () => {
      throw Error('Deletion must not mutate guest credentials or volumes');
    },
  );
  await worker.tick();
  assert.equal(f.settled.at(-1)[2], 'Deleting');
  assert.equal(f.publications.length, 1);
  present = false;
  await worker.tick();
  assert.equal(f.settled.at(-1)[2], 'Deleted');
  assert.equal(f.publications.at(-1)[`workloads/${id}/manifest.json`], null);
});
