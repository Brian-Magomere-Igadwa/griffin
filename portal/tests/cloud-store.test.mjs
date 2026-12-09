import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
import { validateInput } from '../packages/backend/src/cloud/model.ts';

// Always create and drop a dedicated disposable database. Never migrate the supplied database.
test(
  'PostgreSQL: tenant isolation, concurrency, idempotency, leases and deletion',
  {
    skip: !process.env.CLOUD_TEST_DATABASE_URL,
  },
  async t => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
    const admin = knex({
      client: 'pg',
      connection: connection.toString(),
      pool: { min: 0, max: 2 },
    });
    const name = `homelab_cloud_test_${randomBytes(8).toString('hex')}`;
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
      await Promise.all([store.migrate(), store.migrate()]);
      const owner = letter => ({
        userRef: `user:default/u-${letter.repeat(40)}`,
        tenantRef: `group:default/t-${letter.repeat(40)}`,
      });
      const a = owner('a');
      const b = owner('b');
      await t.test(
        'concurrent tenant initialization handles both unique keys without changing ownership',
        async () => {
          const identity = owner('e');
          await Promise.all(
            Array.from({ length: 64 }, () => store.ensureTenant(identity)),
          );
          assert.equal(
            (await db('cloud_tenants').where({ user_ref: identity.userRef }))
              .length,
            1,
          );
          await assert.rejects(
            store.ensureTenant({
              ...identity,
              tenantRef: owner('f').tenantRef,
            }),
            { status: 403 },
          );
          await assert.rejects(
            store.ensureTenant({ ...identity, userRef: owner('f').userRef }),
            { status: 403 },
          );
          assert.equal(
            (
              await db('cloud_tenants')
                .where({ tenant_ref: identity.tenantRef })
                .first()
            ).user_ref,
            identity.userRef,
          );
        },
      );

      const input = validateInput('environment', { name: 'first' });
      const attempts = await Promise.all(
        Array.from({ length: 8 }, () => store.create(a, input, 'same-request')),
      );
      assert.equal(new Set(attempts.map(op => op.id)).size, 1);
      const op = attempts[0];
      await assert.rejects(
        store.create(
          a,
          validateInput('environment', { name: 'different' }),
          'same-request',
        ),
        { status: 409 },
      );
      assert.equal((await store.list(a)).length, 1);
      assert.equal((await store.list(b)).length, 0);
      await assert.rejects(store.get(b, op.resource_id), { status: 404 });
      await assert.rejects(store.getOperation(b, op.id), { status: 404 });
      await assert.rejects(store.change(b, op.resource_id, 'foreign-delete'), {
        status: 404,
      });
      const appInput = validateInput('application', {
        name: 'web',
        environmentId: op.resource_id,
        image: 'example/web:1',
        port: 8080,
      });
      await assert.rejects(store.create(b, appInput, 'foreign-create'), {
        status: 404,
      });
      await assert.rejects(store.create(a, appInput, 'not-ready-yet'), {
        status: 409,
      });
      await assert.rejects(store.create(a, input, 'over-quota'), {
        status: 409,
      });
      const claim = await store.claim();
      assert.equal(claim.id, op.id);
      assert.equal(await store.claim(), undefined);
      await store.settle(
        { ...claim, lease_id: '00000000-0000-4000-8000-000000000000' },
        'Succeeded',
        'Ready',
      );
      assert.equal((await store.get(a, op.resource_id)).phase, 'Queued');
      await store.settle(claim, 'Succeeded', 'Ready', 'abc123');
      assert.equal((await store.get(a, op.resource_id)).phase, 'Ready');
      const app = await store.create(a, appInput, 'create-application');
      await assert.rejects(store.change(a, op.resource_id, 'delete-parent'), {
        status: 409,
      });
      const update = await store.change(a, app.resource_id, 'update-image', {
        ...appInput,
        image: 'example/web:2',
      });
      assert.equal(await store.current(app), undefined);
      assert.equal((await store.current(update)).spec.image, 'example/web:2');
      await assert.rejects(
        store.change(a, app.resource_id, 'bad-kind', {
          ...appInput,
          kind: 'environment',
        }),
        { status: 400 },
      );
      // A completed superseded lease must not mark the newer resource ready.
      const stale = await store.claim();
      assert.equal(stale.id, app.id);
      await store.settle(stale, 'Succeeded', 'Ready');
      assert.equal((await store.get(a, app.resource_id)).phase, 'Queued');
      const deletion = await store.change(a, app.resource_id, 'delete-child');
      const updateClaim = await store.claim();
      await store.settle(updateClaim, 'Superseded');
      const deleteClaim = await store.claim();
      assert.equal(deleteClaim.id, deletion.id);
      await store.settle(deleteClaim, 'Succeeded', 'Deleted');
      await store.change(a, op.resource_id, 'delete-parent-success');
      // Global admission is transactional even when several accounts race for remaining capacity.
      const results = await Promise.allSettled(
        ['b', 'c', 'd', 'e', 'f'].map(letter =>
          store.create(owner(letter), input, `quota-${letter}-request`),
        ),
      );
      assert.equal(
        results.filter(result => result.status === 'fulfilled').length,
        3,
      );
      assert.equal(
        results.filter(
          result =>
            result.status === 'rejected' && result.reason.status === 409,
        ).length,
        2,
      );
      await t.test('publisher lock excludes a second replica', async () => {
        let entered = 0;
        await store.exclusive(async () => {
          entered++;
          await store.exclusive(async () => {
            entered++;
          });
        });
        assert.equal(entered, 1);
      });
      await t.test(
        'policy upgrade queues existing ready resources once and preserves deletion',
        async () => {
          await db('cloud_resources')
            .where({ kind: 'environment', phase: 'Queued' })
            .update({ phase: 'Ready' });
          const ready = await db('cloud_resources').where({ phase: 'Ready' });
          assert.equal(ready.length, 3);
          await db('cloud_resources')
            .where({ id: ready[0].id })
            .update({ phase: 'Provisioning' });
          await Promise.all([
            store.queueGatewayPolicyUpgrade(),
            store.queueGatewayPolicyUpgrade(),
          ]);
          const upgrades = await db('cloud_operations').where(
            'request_key',
            'like',
            'gateway-policy-v2-%',
          );
          assert.equal(upgrades.length, ready.length);
          assert.ok(
            upgrades.every(operation => operation.phase === 'UpgradeQueued'),
          );
          assert.equal(
            (
              await db('cloud_operations')
                .where('request_key', 'like', 'gateway-policy-v2-%')
                .where({ phase: 'Queued' })
            ).length,
            0,
          );
          for (const resource of ready) {
            const updated = await db('cloud_resources')
              .where({ id: resource.id })
              .first();
            assert.equal(updated.generation, resource.generation + 1);
            assert.equal(updated.phase, 'Queued');
          }
          assert.equal((await store.get(a, op.resource_id)).phase, 'Deleting');
          await store.queueGatewayPolicyUpgrade();
          assert.equal(
            (
              await db('cloud_operations').where(
                'request_key',
                'like',
                'gateway-policy-v2-%',
              )
            ).length,
            ready.length,
          );
        },
      );
      await t.test(
        'artifact access upgrades are claimed rather than left permanently queued',
        async () => {
          await db('cloud_operations')
            .whereNotIn('phase', ['Succeeded', 'Failed', 'Superseded'])
            .update({ phase: 'Superseded' });
          const row = await db('cloud_operations')
            .where({ phase: 'Succeeded' })
            .first();
          await db('cloud_operations')
            .where({ id: row.id })
            .update({
              phase: 'ArtifactAccessQueued',
              lease_id: null,
              lease_until: null,
            });
          const claimed = await store.claim();
          assert.equal(claimed.id, row.id);
          assert.equal(claimed.phase, 'Applying');
        },
      );      await t.test(
        'network control upgrades are claimed rather than left permanently queued',
        async () => {
          await db('cloud_operations')
            .whereNotIn('phase', ['Succeeded', 'Failed', 'Superseded'])
            .update({ phase: 'Superseded' });
          const row = await db('cloud_operations')
            .where({ phase: 'Succeeded' })
            .first();
          await db('cloud_operations')
            .where({ id: row.id })
            .update({
              phase: 'NetworkControlUpgradeQueued',
              lease_id: null,
              lease_until: null,
            });
          const claimed = await store.claim();
          assert.equal(claimed.id, row.id);
          assert.equal(claimed.phase, 'Applying');
        },
      );
    } finally {
      await db?.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);
