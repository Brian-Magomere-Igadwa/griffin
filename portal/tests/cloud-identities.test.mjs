import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { workspaceLabel, identityInventory, renameWorkspace } = await import(
  '../packages/backend/src/cloud/identities.ts'
);
const { platformActivity } = await import(
  '../packages/backend/src/cloud/workloads.ts'
);
const { UsageService } = await import('../packages/backend/src/cloud/usage.ts');
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const { validateInput } = await import(
  '../packages/backend/src/cloud/model.ts'
);
const owner = c => ({
  userRef: `user:default/u-${c.repeat(40)}`,
  tenantRef: `group:default/t-${c.repeat(40)}`,
});
test('workspace labels are bounded cosmetic text; invalid references and controls are rejected', () => {
  assert.equal(workspaceLabel('  Family lab  '), 'Family lab');
  assert.equal(workspaceLabel('  '), null);
  for (const value of [undefined, {}, 'x'.repeat(81), 'line\nbreak'])
    assert.throws(() => workspaceLabel(value), { status: 400 });
});
test(
  'PostgreSQL: labels persist, retain ownership, audit changes, and directory roles come only from configuration',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
    const admin = knex({
      client: 'pg',
      connection: connection.toString(),
      pool: { min: 0, max: 2 },
    });
    const name = `homelab_identities_${randomBytes(8).toString('hex')}`;
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      connection.pathname = `/${name}`;
      db = knex({
        client: 'pg',
        connection: connection.toString(),
        pool: { min: 0, max: 4 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      await store.create(
        owner('a'),
        validateInput('environment', { name: 'identity-test' }),
        'identity-create-a',
      );
      await renameWorkspace(
        db,
        owner('b').userRef,
        owner('a').tenantRef,
        'Family lab',
      );
      const result = await identityInventory(db, [owner('b').userRef]);
      assert.equal(result.identities[0].display_label, 'Family lab');
      assert.equal(result.identities[0].user_ref, owner('a').userRef);
      assert.equal(result.identities[0].platformAdministrator, false);
      assert.equal(result.identities[0].environments, 1);
      const usage = new UsageService(db, { get: async () => ({ items: [] }) });
      await usage.migrate();
      assert.equal(
        (await usage.capacity()).environments[0].tenant_label,
        'Family lab',
      );
      assert.equal(
        (await identityInventory(db, [owner('a').userRef])).identities[0]
          .platformAdministrator,
        true,
      );
      const events = await db('cloud_admin_actions');
      assert.equal(events.length, 1);
      assert.equal(events[0].actor_ref, owner('b').userRef);
      assert.equal(events[0].details.label, 'Family lab');
      const activity = await platformActivity(db);
      assert.equal(activity.operations[0].resourceName, 'identity-test');
      assert.equal(activity.events[0].label, 'Family lab');
      assert(!JSON.stringify(activity).includes('identity-create-a'));
      assert(!('details' in activity.events[0]));
      await renameWorkspace(
        db,
        owner('b').userRef,
        owner('a').tenantRef,
        'Family lab',
      );
      assert.equal((await db('cloud_admin_actions')).length, 1);
      await renameWorkspace(db, owner('b').userRef, owner('a').tenantRef, '');
      assert.equal(
        (await identityInventory(db, [])).identities[0].display_label,
        null,
      );
      await assert.rejects(
        renameWorkspace(db, owner('b').userRef, 'invalid/../ref', 'x'),
        { status: 400 },
      );
      await assert.rejects(
        renameWorkspace(db, owner('b').userRef, owner('c').tenantRef, 'x'),
        { status: 404 },
      );
      assert.equal((await db('cloud_resources')).length, 1);
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);
