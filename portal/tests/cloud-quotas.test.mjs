import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const { validateQuota, tenantQuota, changeQuota, defaultQuota } = await import(
  '../packages/backend/src/cloud/quotas.ts'
);
const { identityInventory } = await import(
  '../packages/backend/src/cloud/identities.ts'
);
const { platformActivity } = await import(
  '../packages/backend/src/cloud/workloads.ts'
);
const owner = c => ({
  userRef: `user:default/u-${c.repeat(40)}`,
  tenantRef: `group:default/t-${c.repeat(40)}`,
});
const quota = (
  environmentsPerTenant,
  applicationsPerEnvironment = 4,
  servicesPerEnvironment = 4,
) => ({
  environmentsPerTenant,
  applicationsPerEnvironment,
  servicesPerEnvironment,
});
test('resource-count quotas accept only complete bounded integer fields', () => {
  assert.deepEqual(validateQuota(quota(0, 0, 0)), quota(0, 0, 0));
  for (const value of [
    null,
    [],
    {},
    quota(5),
    quota(-1),
    quota(1, 5),
    quota(1, 4, 5),
    quota(1.5),
    quota('1'),
    { ...quota(1), cpu: 999 },
    { ...quota(1), servicesPerEnvironment: NaN },
  ])
    assert.throws(() => validateQuota(value), { status: 400 });
});
test(
  'PostgreSQL: workspace quota admission, audit, concurrency and immutable hard ceilings',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async t => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
    const admin = knex({
      client: 'pg',
      connection: connection.toString(),
      pool: { min: 0, max: 2 },
    });
    const name = `homelab_quotas_${randomBytes(8).toString('hex')}`;
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      connection.pathname = `/${name}`;
      db = knex({
        client: 'pg',
        connection: connection.toString(),
        pool: { min: 0, max: 10 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      await store.migrate();
      const a = owner('a'),
        b = owner('b'),
        actor = owner('c').userRef;
      assert.deepEqual(await tenantQuota(db, a), defaultQuota);
      assert.equal((await db('cloud_tenants')).length, 0);
      await store.ensureTenant(a);
      await store.ensureTenant(b);
      await assert.rejects(tenantQuota(db, { ...a, userRef: b.userRef }), {
        status: 403,
      });
      const q = quota(2, 1, 1);
      const first = await changeQuota(db, actor, a.tenantRef, {
        quota: q,
        revision: 0,
      });
      assert.equal(first.revision, 1);
      assert.deepEqual(await tenantQuota(db, a), q);
      assert.deepEqual(await tenantQuota(db, b), defaultQuota);
      const directory = await identityInventory(db, []);
      assert.deepEqual(
        directory.identities.find(i => i.tenant_ref === a.tenantRef).quota,
        q,
      );
      assert.equal(
        directory.identities.find(i => i.tenant_ref === a.tenantRef)
          .quotaRevision,
        1,
      );
      await t.test(
        'environment and per-environment application/service limits are enforced independently',
        async () => {
          const env1 = await store.create(
            a,
            { kind: 'environment', name: 'one' },
            'quota-env-one',
          );
          const env2 = await store.create(
            a,
            { kind: 'environment', name: 'two' },
            'quota-env-two',
          );
          await assert.rejects(
            store.create(
              a,
              { kind: 'environment', name: 'three' },
              'quota-env-three',
            ),
            { status: 409 },
          );
          await db('cloud_resources')
            .whereIn('id', [env1.resource_id, env2.resource_id])
            .update({ phase: 'Ready' });
          for (const [kind, spec] of [
            ['application', { image: 'example/app:v1', port: 8080 }],
            ['service', { engine: 'valkey' }],
          ]) {
            for (const [i, env] of [env1, env2].entries())
              await store.create(
                a,
                {
                  kind,
                  name: `${kind}-${i}`,
                  environmentId: env.resource_id,
                  ...spec,
                },
                `quota-${kind}-${i}`,
              );
            await assert.rejects(
              store.create(
                a,
                {
                  kind,
                  name: `extra-${kind}`,
                  environmentId: env1.resource_id,
                  ...spec,
                },
                `quota-extra-${kind}`,
              ),
              { status: 409 },
            );
          }
        },
      );
      await t.test(
        'lower-than-allocated, stale, malformed and missing-target writes do not mutate or audit',
        async () => {
          for (const next of [quota(1, 1, 1), quota(2, 0, 1), quota(2, 1, 0)])
            await assert.rejects(
              changeQuota(db, actor, a.tenantRef, { quota: next, revision: 1 }),
              { status: 409 },
            );
          await assert.rejects(
            changeQuota(db, actor, a.tenantRef, { quota: q, revision: 0 }),
            { status: 409 },
          );
          await assert.rejects(
            changeQuota(db, actor, a.tenantRef, {
              quota: q,
              revision: 1,
              role: 'admin',
            }),
            { status: 400 },
          );
          await assert.rejects(
            changeQuota(db, actor, 'invalid', { quota: q, revision: 1 }),
            { status: 400 },
          );
          await assert.rejects(
            changeQuota(db, actor, owner('d').tenantRef, {
              quota: q,
              revision: 0,
            }),
            { status: 404 },
          );
          await changeQuota(db, actor, a.tenantRef, { quota: q, revision: 1 });
          assert.equal((await db('cloud_admin_actions')).length, 1);
        },
      );
      await t.test(
        'zero prevents new resources; quota changes race provisioning under the same admission lock',
        async () => {
          await changeQuota(db, actor, b.tenantRef, {
            quota: quota(0, 0, 0),
            revision: 0,
          });
          await assert.rejects(
            store.create(
              b,
              { kind: 'environment', name: 'blocked' },
              'quota-b-blocked',
            ),
            { status: 409 },
          );
          await changeQuota(db, actor, b.tenantRef, {
            quota: quota(1),
            revision: 1,
          });
          const raced = await Promise.allSettled([
            changeQuota(db, actor, b.tenantRef, {
              quota: quota(0),
              revision: 2,
            }),
            store.create(
              b,
              { kind: 'environment', name: 'race' },
              'quota-b-race',
            ),
          ]);
          assert.equal(raced.filter(r => r.status === 'fulfilled').length, 1);
          assert.equal(
            raced.find(r => r.status === 'rejected').reason.status,
            409,
          );
          const current = await tenantQuota(db, b);
          const count = Number(
            (
              await db('cloud_resources')
                .where({ tenant_ref: b.tenantRef, kind: 'environment' })
                .count('* as count')
                .first()
            ).count,
          );
          assert(count <= current.environmentsPerTenant);
        },
      );
      await t.test(
        'raising a workspace ceiling cannot bypass the unchanged global environment maximum',
        async () => {
          await changeQuota(db, actor, a.tenantRef, {
            quota: quota(4, 1, 1),
            revision: 1,
          });
          await Promise.allSettled(
            Array.from({ length: 8 }, (_, i) =>
              store.create(
                a,
                { kind: 'environment', name: `more-${i}` },
                `quota-a-more-${i}`,
              ),
            ),
          );
          assert.equal(
            Number(
              (
                await db('cloud_resources')
                  .where({ kind: 'environment' })
                  .count('* as count')
                  .first()
              ).count,
            ),
            4,
          );
        },
      );
      await t.test(
        'stale concurrent editors cannot overwrite one another; audit survives remigration',
        async () => {
          const results = await Promise.allSettled([
            changeQuota(db, actor, a.tenantRef, {
              quota: quota(4, 2, 1),
              revision: 2,
            }),
            changeQuota(db, actor, a.tenantRef, {
              quota: quota(4, 3, 1),
              revision: 2,
            }),
          ]);
          assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
          assert.equal(
            results.find(r => r.status === 'rejected').reason.status,
            409,
          );
          const before = await tenantQuota(db, a);
          await store.migrate();
          assert.deepEqual(await tenantQuota(db, a), before);
          const activity = await platformActivity(db);
          const event = activity.events.find(
            e =>
              e.tenantRef === a.tenantRef &&
              e.quota?.applicationsPerEnvironment ===
                before.applicationsPerEnvironment,
          );
          assert.equal(event.action, 'WorkspaceQuotaChanged');
          assert.equal(event.actorRef, actor);
          assert.deepEqual(event.previousQuota, quota(4, 1, 1));
          assert(!('details' in event));
          const row = await db('cloud_tenants')
            .where({ tenant_ref: a.tenantRef })
            .first();
          assert.equal(row.user_ref, a.userRef);
          assert.equal(row.quota_revision, 3);
        },
      );
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);
