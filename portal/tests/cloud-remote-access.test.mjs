import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
const { accessInput, connectorObjects, RemoteAccess } = await import(
  '../packages/backend/src/cloud/remote-access.ts'
);
const id = randomUUID(),
  resource = randomUUID();
const row = {
  id,
  resource_id: resource,
  tenant_ref: 'group:default/t-' + 'a'.repeat(40),
  mode: 'private',
};
const target = {
  namespace: 'tenant-' + '1'.repeat(32),
  service: 'owned-app-x-default-x-environment',
  selector: { app: 'owned-app' },
  port: 8080,
  http: true,
};
test('remote access rejects address injection, public databases and unconfirmed public applications', () => {
  const good = { resourceId: resource, kind: 'application', mode: 'private' };
  assert.deepEqual(accessInput(good), good);
  for (const patch of [
    { address: 'kubernetes.default.svc' },
    { port: 6443 },
    { resourceId: '../admin' },
    { tenantRef: 'other' },
    { mode: 'public' },
    { kind: 'vm', mode: 'public', confirmPublic: true },
    { kind: 'service', mode: 'public', confirmPublic: true },
  ])
    assert.throws(() => accessInput({ ...good, ...patch }));
  assert.equal(
    accessInput({ ...good, mode: 'public', confirmPublic: true }).mode,
    'public',
  );
});
test('connectors are stopped, rootless, tokenless, credential-isolated and have scale-only portal delegation', () => {
  const objects = connectorObjects(row, target);
  const deploy = objects.find(o => o.kind === 'Deployment');
  assert.equal(deploy.spec.replicas, 0);
  const pod = deploy.spec.template.spec;
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.securityContext.runAsNonRoot, true);
  assert(!pod.hostNetwork && !pod.hostPID);
  assert.equal(
    pod.containers[0].securityContext.allowPrivilegeEscalation,
    false,
  );
  assert.deepEqual(pod.containers[0].securityContext.capabilities.drop, [
    'ALL',
  ]);
  const env = Object.fromEntries(
    pod.containers[0].env.map(e => [e.name, e.value ?? e.valueFrom]),
  );
  assert.equal(env.TS_USERSPACE, 'true');
  assert.equal(env.TS_KUBE_SECRET, '');
  assert.equal(env.TS_EXTRA_ARGS, '--accept-routes=false');
  assert.equal(env.TS_AUTHKEY.secretKeyRef.name, 'access-' + id);
  assert(!objects.some(o => o.kind === 'Secret'));
  const role = objects.find(o => o.kind === 'Role');
  for (const rule of role.rules) {
    assert.deepEqual(rule.resourceNames, ['access-' + id]);
    assert(!rule.verbs.includes('create') && !rule.verbs.includes('patch'));
    if (rule.verbs.includes('update'))
      assert.deepEqual(rule.resources, ['deployments/scale']);
  }
});
test('private connectors never enable Funnel; public HTTP has one exact host and TCP has one exact destination', () => {
  const config = r =>
    JSON.parse(
      connectorObjects(r, target).find(o => o.kind === 'ConfigMap').data[
        'serve.json'
      ],
    );
  assert(!config(row).AllowFunnel);
  const pub = config({ ...row, mode: 'public' });
  assert.deepEqual(pub.AllowFunnel, { '${TS_CERT_DOMAIN}:443': true });
  assert.equal(
    pub.Web['${TS_CERT_DOMAIN}:443'].Handlers['/'].Proxy,
    'http://owned-app-x-default-x-environment.' +
      target.namespace +
      '.svc.cluster.local:8080',
  );
  const tcp = connectorObjects(row, { ...target, port: 22, http: false });
  const serve = JSON.parse(
    tcp.find(o => o.kind === 'ConfigMap').data['serve.json'],
  );
  assert.deepEqual(serve, {
    TCP: {
      22: {
        TCPForward: `${target.service}.${target.namespace}.svc.cluster.local:22`,
      },
    },
  });
});
test('connector firewall permits only DNS, relay transport and the exact owned target/port', () => {
  const objects = connectorObjects(row, target);
  const policy = objects.find(o => o.kind === 'NetworkPolicy').spec;
  assert.deepEqual(policy.ingress, []);
  assert.equal(policy.egress.length, 3);
  assert.deepEqual(
    policy.egress[1].to[0].podSelector.matchLabels,
    target.selector,
  );
  assert.deepEqual(policy.egress[1].ports, [{ port: 8080, protocol: 'TCP' }]);
  const internet = policy.egress[2];
  assert(internet.to[0].ipBlock.except.includes('192.168.0.0/16'));
  assert(internet.to[0].ipBlock.except.includes('10.0.0.0/8'));
  assert(internet.to[0].ipBlock.except.includes('100.64.0.0/10'));
  assert(!internet.ports.some(p => [22, 6443, 50000, 5432].includes(p.port)));
  const allow = objects.find(o => o.kind === 'CiliumNetworkPolicy');
  assert.equal(allow.metadata.namespace, target.namespace);
  assert.equal(
    allow.spec.ingress[0].fromEndpoints[0].matchLabels[
      'k8s:griffin.io/access-id'
    ],
    id,
  );
});
test(
  'PostgreSQL: ownership, capacity, safe enrollment, firewall shutdown and disable after deletion',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const { CloudStore } = await import(
      '../packages/backend/src/cloud/store.ts'
    );
    const { NetworkControls } = await import(
      '../packages/backend/src/cloud/network-controls.ts'
    );
    const url = new URL(process.env.CLOUD_TEST_DATABASE_URL),
      admin = knex({ client: 'pg', connection: url.toString() });
    const database = 'remote_' + randomUUID().replaceAll('-', '');
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [database]);
      url.pathname = '/' + database;
      db = knex({
        client: 'pg',
        connection: url.toString(),
        pool: { min: 0, max: 12 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      const a = {
        userRef: 'user:default/u-' + 'a'.repeat(40),
        tenantRef: row.tenant_ref,
      };
      const b = {
        userRef: 'user:default/u-' + 'b'.repeat(40),
        tenantRef: 'group:default/t-' + 'b'.repeat(40),
      };
      await store.ensureTenant(a);
      await store.ensureTenant(b);
      const env = await store.create(
        a,
        { kind: 'environment', name: 'remote-test' },
        'remote-env-create',
      );
      await db('cloud_resources')
        .where({ id: env.resource_id })
        .update({ phase: 'Ready' });
      const app = await store.create(
        a,
        {
          kind: 'application',
          name: 'web',
          environmentId: env.resource_id,
          port: 8080,
          image: 'nginx:alpine',
        },
        'remote-app-create',
      );
      await db('cloud_resources')
        .where({ id: app.resource_id })
        .update({ phase: 'Ready' });
      const appId = app.resource_id,
        namespace = 'tenant-' + env.resource_id.replaceAll('-', ''),
        workload = 'app-' + appId.replaceAll('-', '').slice(0, 20);
      let deployment,
        changes = [];
      const host = {
        get: async path =>
          path.endsWith('/services')
            ? {
                items: [
                  {
                    metadata: {
                      namespace,
                      name: workload + '-x-default-x-environment',
                      labels: {
                        'homelab-cloud/application-id': appId,
                        'vcluster.loft.sh/managed-by': 'environment',
                      },
                      annotations: {
                        'vcluster.loft.sh/object-name': workload,
                        'vcluster.loft.sh/object-namespace': 'default',
                      },
                    },
                    spec: {
                      type: 'ClusterIP',
                      selector: { app: workload },
                      ports: [{ port: 8080, targetPort: 'http' }],
                    },
                  },
                ],
              }
            : path.endsWith('/scale')
            ? {
                apiVersion: 'autoscaling/v1',
                kind: 'Scale',
                spec: { replicas: deployment?.spec.replicas ?? 0 },
              }
            : deployment,
        call: async (method, path, body) => {
          changes.push({ method, path, body });
          deployment.spec.replicas = body.spec.replicas;
        },
      };
      await new NetworkControls(store, host).migrate();
      const remote = new RemoteAccess(store, host);
      await remote.migrate();
      const input = { resourceId: appId, kind: 'application', mode: 'private' };
      await assert.rejects(remote.change(b, input), { status: 404 });
      const requested = await remote.change(a, input);
      const duplicateRequests = await Promise.all(
        Array.from({ length: 8 }, () => remote.change(a, input)),
      );
      assert(duplicateRequests.every(r => r.id === requested.id));
      const occupied = [randomUUID(), randomUUID()];
      await db('cloud_remote_access').insert(
        occupied.map(id => ({
          id,
          resource_id: randomUUID(),
          kind: 'application',
          tenant_ref: b.tenantRef,
          mode: 'private',
          phase: 'AwaitingSetup',
        })),
      );
      await assert.rejects(remote.change(a, input), { status: 409 });
      await db('cloud_remote_access').whereIn('id', occupied).delete();
      await remote.reconcile();
      assert.equal(
        (await remote.inventory(a)).connections[0].phase,
        'AwaitingSetup',
      );
      assert.equal((await remote.inventory(b)).connections.length, 0);
      assert.equal(changes.length, 0);
      const plan = await remote.plan(requested.id);
      deployment = plan.objects.find(o => o.kind === 'Deployment');
      deployment.spec.replicas = 1;
      deployment.status = { replicas: 1 };
      deployment.metadata.annotations['griffin.io/enrolling-until'] = new Date(
        Date.now() - 1000,
      ).toISOString();
      await remote.reconcile();
      assert.equal(
        deployment.spec.replicas,
        0,
        'expired unverified enrollment stops',
      );
      deployment.metadata.generation = 1;
      deployment.metadata.annotations[
        'griffin.io/hostname'
      ] = `access-${requested.id}.tailtest.ts.net`;
      deployment.metadata.annotations['griffin.io/enrollment-verified'] =
        'true';
      deployment.status = { readyReplicas: 0, observedGeneration: 1 };
      await remote.reconcile();
      assert.equal(deployment.spec.replicas, 1);
      deployment.status = {
        replicas: 1,
        readyReplicas: 1,
        observedGeneration: 1,
      };
      await remote.reconcile();
      assert.equal(
        (await remote.inventory(a)).connections[0].phase,
        'Connected',
      );
      await db('cloud_network_controls').insert({
        environment_id: env.resource_id,
        tenant_ref: a.tenantRef,
        spec: JSON.stringify({
          internet: true,
          householdIngress: false,
          projects: [],
        }),
      });
      await remote.reconcile();
      assert.equal(deployment.spec.replicas, 0);
      assert.equal(
        (await remote.inventory(a)).connections[0].phase,
        'Stopping',
      );
      deployment.status = {
        replicas: 0,
        readyReplicas: 0,
        observedGeneration: 1,
      };
      await remote.reconcile();
      assert.equal((await remote.inventory(a)).connections[0].phase, 'Blocked');
      await db('cloud_resources')
        .where({ id: appId })
        .update({ phase: 'Deleted' });
      await remote.change(a, { ...input, mode: 'workspace' });
      await remote.reconcile();
      assert.equal(
        (await remote.inventory(a)).connections[0].phase,
        'Disabled',
      );
      assert(
        changes.every(c => c.method === 'PUT' && c.path.endsWith('/scale')),
      );
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [database]);
      await admin.destroy();
    }
  },
);
