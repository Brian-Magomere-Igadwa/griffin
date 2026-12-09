import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { serviceCredentials, serviceManifests, serviceCatalog } = await import(
  '../packages/backend/src/cloud/services.ts'
);
const { validateInput } = await import(
  '../packages/backend/src/cloud/model.ts'
);
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const id = '12345678-1234-4234-8234-123456789abc';
const input = engine =>
  validateInput('service', { name: 'database', environmentId: id, engine });
test('service admission accepts only curated engines and rejects ownership, credentials, images and resource overrides', () => {
  for (const engine of Object.keys(serviceCatalog))
    assert.equal(input(engine).engine, engine);
  for (const extra of [
    { engine: 'shell' },
    { image: 'evil:latest' },
    { password: 'chosen' },
    { tenantRef: 'other' },
    { storageGiB: 1000 },
  ])
    assert.throws(
      () =>
        validateInput('service', {
          name: 'database',
          environmentId: id,
          engine: 'postgresql',
          ...extra,
        }),
      { status: 400 },
    );
});
test('curated persistent services have no gateway, privilege, embedded credentials or destructive PVC pruning', () => {
  for (const engine of Object.keys(serviceCatalog)) {
    const manifests = serviceManifests(id, input(engine));
    assert.deepEqual(
      manifests.map(x => x.kind),
      ['PersistentVolumeClaim', 'Service', 'StatefulSet'],
    );
    const pvc = manifests[0],
      sts = manifests[2],
      pod = sts.spec.template.spec,
      c = pod.containers[0];
    assert.equal(pvc.spec.resources.requests.storage, '1Gi');
    assert.equal(
      pvc.metadata.annotations['argocd.argoproj.io/sync-options'],
      'Prune=false,Delete=false',
    );
    assert.equal(pod.securityContext.runAsNonRoot, true);
    assert(pod.securityContext.runAsUser > 0);
    assert.equal(pod.automountServiceAccountToken, false);
    assert.equal(c.securityContext.allowPrivilegeEscalation, false);
    assert.deepEqual(c.securityContext.capabilities.drop, ['ALL']);
    assert(!JSON.stringify(manifests).includes('stringData'));
    assert(!c.image.includes(':latest'));
  }
});
test('credential retries retain the original secret and reject a replaced service identity', async () => {
  let secret,
    creates = 0;
  const connection = {
    get: async () => secret,
    call: async (_method, _path, value) => {
      creates++;
      secret = {
        ...value,
        data: Object.fromEntries(
          Object.entries(value.stringData).map(([k, v]) => [
            k,
            Buffer.from(v).toString('base64'),
          ]),
        ),
      };
    },
  };
  const first = await serviceCredentials(connection, id, 'postgresql', true);
  assert.equal(first.password.length, 64);
  assert.deepEqual(
    await serviceCredentials(connection, id, 'postgresql', true),
    first,
  );
  assert.equal(creates, 1);
  assert(
    !JSON.stringify(serviceManifests(id, input('postgresql'))).includes(
      first.password,
    ),
  );
  secret.metadata.labels['homelab-cloud/service-id'] = 'other';
  await assert.rejects(serviceCredentials(connection, id, 'postgresql'), {
    status: 503,
  });
});
test(
  'PostgreSQL: owned service admission, separate quotas, idempotency and parent deletion guard survive migration',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
    const admin = knex({ client: 'pg', connection: connection.toString() });
    const name = 'homelab_services_' + randomBytes(8).toString('hex');
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      connection.pathname = '/' + name;
      db = knex({ client: 'pg', connection: connection.toString() });
      const store = new CloudStore(db);
      await store.migrate();
      const owner = letter => ({
        userRef: 'user:default/u-' + letter.repeat(40),
        tenantRef: 'group:default/t-' + letter.repeat(40),
      });
      const a = owner('a'),
        b = owner('b');
      const env = await store.create(
        a,
        validateInput('environment', { name: 'services' }),
        'environment-create',
      );
      await db('cloud_resources')
        .where({ id: env.resource_id })
        .update({ phase: 'Ready' });
      const spec = i =>
        validateInput('service', {
          name: 'service-' + i,
          environmentId: env.resource_id,
          engine: 'valkey',
        });
      await assert.rejects(store.create(b, spec(0), 'foreign-service'), {
        status: 404,
      });
      const attempts = await Promise.all(
        Array.from({ length: 4 }, () =>
          store.create(a, spec(0), 'same-service-request'),
        ),
      );
      assert.equal(new Set(attempts.map(x => x.id)).size, 1);
      for (let i = 1; i < 4; i++)
        await store.create(a, spec(i), 'service-create-' + i);
      await assert.rejects(store.create(a, spec(4), 'service-over-quota'), {
        status: 409,
      });
      await assert.rejects(store.get(b, attempts[0].resource_id), {
        status: 404,
      });
      await assert.rejects(
        store.change(b, attempts[0].resource_id, 'foreign-delete'),
        { status: 404 },
      );
      await assert.rejects(store.change(a, env.resource_id, 'parent-delete'), {
        status: 409,
      });
      await store.migrate();
      await Promise.all([
        store.queueTemplateUpgrade('service-storage', '1', {
          kind: 'environment',
        }),
        store.queueTemplateUpgrade('service-storage', '1', {
          kind: 'environment',
        }),
      ]);
      const upgrades = await db('cloud_operations').where(
        'request_key',
        'like',
        'service-storage-v1-%',
      );
      assert.equal(upgrades.length, 1);
      assert.equal(upgrades[0].resource_id, env.resource_id);
      await db('cloud_resources')
        .where({ id: attempts[0].resource_id })
        .update({ spec: JSON.stringify({ ...spec(0), engine: 's3' }) });
      await Promise.all([
        store.queueTemplateUpgrade(
          's3-volume-growth',
          '1',
          { kind: 'service', engine: 's3' },
          'S3UpgradeQueued',
        ),
        store.queueTemplateUpgrade(
          's3-volume-growth',
          '1',
          { kind: 'service', engine: 's3' },
          'S3UpgradeQueued',
        ),
      ]);
      const s3 = await db('cloud_operations').where(
        'request_key',
        'like',
        's3-volume-growth-v1-%',
      );
      assert.equal(s3.length, 1);
      assert.equal(s3[0].resource_id, attempts[0].resource_id);
      assert.equal(s3[0].phase, 'S3UpgradeQueued');
      await db('cloud_operations')
        .whereNot({ id: s3[0].id })
        .update({ phase: 'Succeeded' });
      assert.equal((await store.claim()).id, s3[0].id);
      await db('cloud_resources')
        .where({ id: attempts[0].resource_id })
        .update({ spec: JSON.stringify({ ...spec(0), engine: 'rabbitmq' }) });
      await store.queueTemplateUpgrade(
        'rabbitmq-cookie',
        '1',
        { kind: 'service', engine: 'rabbitmq' },
        'RabbitMQUpgradeQueued',
      );
      const rabbit = await db('cloud_operations').where(
        'request_key',
        'like',
        'rabbitmq-cookie-v1-%',
      );
      assert.equal(rabbit.length, 1);
      assert.equal(rabbit[0].resource_id, attempts[0].resource_id);
      await db('cloud_operations')
        .whereNot({ id: rabbit[0].id })
        .update({ phase: 'Succeeded' });
      assert.equal((await store.claim()).id, rabbit[0].id);

      assert.equal(
        (await store.list(a)).filter(x => x.kind === 'service').length,
        4,
      );
    } finally {
      await db?.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);

test('four services fit the measured default environment budget alongside its existing application', () => {
  // Verified physical baseline: vCluster, CoreDNS and one curated application.
  const baseline = { memoryMiB: 704, cpuLimitMilli: 2500 };
  let memoryMiB = baseline.memoryMiB,
    cpuLimitMilli = baseline.cpuLimitMilli;
  for (const engine of Object.keys(serviceCatalog)) {
    const container = serviceManifests(id, input(engine)).find(
      x => x.kind === 'StatefulSet',
    ).spec.template.spec.containers[0];
    memoryMiB += Number(container.resources.requests.memory.replace('Mi', ''));
    cpuLimitMilli += Number(container.resources.limits.cpu.replace('m', ''));
  }
  assert(
    memoryMiB <= 2048,
    'All four service requests must fit the existing 2 GiB quota',
  );
  assert(
    cpuLimitMilli <= 4000,
    'All four service limits must fit the existing 4 CPU quota',
  );
});

test('S3 storage correction updates only its nonsecret configuration and preserves credentials', async () => {
  const password = 'a'.repeat(64),
    accessKey = 'b'.repeat(32);
  let patches = 0;
  const secret = {
    metadata: {
      labels: {
        'homelab-cloud/service-id': id,
        'homelab-cloud/service-engine': 's3',
      },
    },
    data: {
      username: Buffer.from('cloud').toString('base64'),
      password: Buffer.from(password).toString('base64'),
      accessKey: Buffer.from(accessKey).toString('base64'),
    },
  };
  const connection = {
    get: async () => secret,
    call: async (method, _path, body, type) => {
      assert.equal(method, 'PATCH');
      assert.equal(type, 'application/merge-patch+json');
      assert.deepEqual(Object.keys(body.data), ['master.toml']);
      Object.assign(secret.data, body.data);
      patches++;
    },
  };
  assert.equal(
    (await serviceCredentials(connection, id, 's3')).password,
    password,
  );
  assert.equal(
    (await serviceCredentials(connection, id, 's3')).accessKey,
    accessKey,
  );
  assert.equal(patches, 1);
  const args = serviceManifests(id, input('s3')).find(
    x => x.kind === 'StatefulSet',
  ).spec.template.spec.containers[0].args;
  assert(args.includes('-config_dir=/etc/cloud-service'));
  assert(args.includes('-volume.max=16'));
  assert(args.includes('-master.volumeSizeLimitMB=32'));
  assert.match(
    Buffer.from(secret.data['master.toml'], 'base64').toString(),
    /copy_1 = 1/,
  );
});

test('RabbitMQ repairs only its retained cookie permissions without root or embedded credentials', () => {
  const pod = serviceManifests(id, input('rabbitmq')).find(
      m => m.kind === 'StatefulSet',
    ).spec.template.spec,
    c = pod.containers[0];
  assert.equal(pod.securityContext.runAsUser, 999);
  assert.equal(pod.securityContext.runAsNonRoot, true);
  assert.deepEqual(c.command, ['sh', '-ec']);
  assert.match(c.args[0], /chmod 600 \/var\/lib\/rabbitmq\/\.erlang\.cookie/);
  assert.match(c.args[0], /exec docker-entrypoint\.sh rabbitmq-server$/);
  assert(!c.args[0].includes('chown'));
  assert(!c.args[0].includes('password'));
  assert.equal(c.securityContext.allowPrivilegeEscalation, false);
  assert(pod.volumes.some(v => v.persistentVolumeClaim));
});
