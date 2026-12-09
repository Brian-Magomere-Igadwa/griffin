import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const { validateInput, limits } = await import(
  '../packages/backend/src/cloud/model.ts'
);
const { defaultBudget, validateBudget, budgetHard } = await import(
  '../packages/backend/src/cloud/budget-model.ts'
);
const {
  changeBudget,
  budgetInventory,
  quotaBudget,
  assertBudgetUsage,
  budgetApplied,
} = await import('../packages/backend/src/cloud/budgets.ts');
const { environmentManifests } = await import(
  '../packages/backend/src/cloud/templates.ts'
);
const { platformActivity } = await import(
  '../packages/backend/src/cloud/workloads.ts'
);
const owner = c => ({
  userRef: `user:default/u-${c.repeat(40)}`,
  tenantRef: `group:default/t-${c.repeat(40)}`,
});
const actor = owner('f').userRef;
const id = '12345678-1234-4234-8234-123456789abc';
const quota = budget => ({
  spec: { hard: budgetHard(budget) },
  status: {
    hard: budgetHard(budget),
    used: {
      'requests.cpu': '300m',
      'requests.memory': '768Mi',
      'requests.storage': '1Gi',
    },
  },
});
test('capacity budgets are bounded complete integers and cannot be supplied by tenant creation', () => {
  assert.deepEqual(defaultBudget, limits.environment);
  assert.deepEqual(validateBudget(defaultBudget), defaultBudget);
  for (const input of [
    null,
    [],
    {},
    { ...defaultBudget, cpuMillicores: 2001 },
    { ...defaultBudget, memoryMiB: 1023 },
    { ...defaultBudget, storageGiB: 1.5 },
    { ...defaultBudget, cpuMillicores: '1000' },
    { ...defaultBudget, cpuMillicores: NaN },
    { ...defaultBudget, actor },
  ])
    assert.throws(() => validateBudget(input), { status: 400 });
  assert.throws(
    () =>
      validateInput('environment', { name: 'project', budget: defaultBudget }),
    { status: 400 },
  );
  const selected = { cpuMillicores: 1500, memoryMiB: 3072, storageGiB: 15 };
  const manifest = environmentManifests(
    id,
    owner('a'),
    'project',
    selected,
  ).find(m => m.kind === 'ResourceQuota');
  assert.equal(manifest.spec.hard['requests.cpu'], '1500m');
  assert.equal(manifest.spec.hard['requests.memory'], '3Gi');
  assert.equal(manifest.spec.hard['requests.storage'], '15Gi');
  assert.equal(manifest.spec.hard['limits.memory'], '4Gi');
  assert.equal(manifest.spec.hard['services.nodeports'], '0');
});
test('quota observations fail closed, compare quantities and require both desired and enforced budgets', () => {
  assert.equal(quotaBudget(undefined), null);
  assert.equal(quotaBudget({ 'requests.cpu': 'invalid' }), null);
  const live = quota(defaultBudget);
  assert.deepEqual(quotaBudget(live.status.hard), defaultBudget);
  assert(budgetApplied(live, defaultBudget));
  assert.throws(() => assertBudgetUsage({}, defaultBudget), { status: 503 });
  assert.throws(
    () =>
      assertBudgetUsage(
        {
          status: {
            ...live.status,
            used: { ...live.status.used, 'requests.memory': '3Gi' },
          },
        },
        defaultBudget,
      ),
    { status: 409 },
  );
  assert(
    !budgetApplied(
      {
        ...live,
        status: {
          ...live.status,
          hard: budgetHard({ ...defaultBudget, cpuMillicores: 1500 }),
        },
      },
      defaultBudget,
    ),
  );
});
async function fixture(work) {
  const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
  const admin = knex({
    client: 'pg',
    connection: connection.toString(),
    pool: { min: 0, max: 2 },
  });
  const name = `homelab_budgets_${randomBytes(8).toString('hex')}`;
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
    const observations = new Map();
    const host = {
      get: async path =>
        observations.get(path.split('/')[4]) ?? quota(defaultBudget),
    };
    async function environment(c) {
      const op = await store.create(
        owner(c),
        { kind: 'environment', name: `project-${c}` },
        `initial-${c}`,
      );
      await db('cloud_resources')
        .where({ id: op.resource_id })
        .update({ phase: 'Ready' });
      await db('cloud_operations')
        .where({ id: op.id })
        .update({ phase: 'Succeeded' });
      return op.resource_id;
    }
    async function complete(operation) {
      const claimed = await store.claim();
      assert.equal(claimed.id, operation.id);
      await store.settle(
        claimed,
        'Succeeded',
        'Ready',
        'accepted-budget-revision',
      );
    }
    await work({ db, store, host, environment, complete, observations });
  } finally {
    if (db) await db.destroy();
    await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
    await admin.destroy();
  }
}
test(
  'PostgreSQL: audited budget operations preserve ownership, retry idempotently, reject stale edits and expose only safe audit fields',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () =>
    fixture(async ({ db, store, host, environment, complete }) => {
      const a = await environment('a');
      await environment('b');
      const desired = { cpuMillicores: 1800, memoryMiB: 3072, storageGiB: 15 };
      const op = await changeBudget(
        db,
        host,
        actor,
        a,
        { budget: desired, revision: 1 },
        'budget-request-1',
      );
      assert.equal(op.tenant_ref, owner('a').tenantRef);
      assert.equal(op.actor_ref, actor);
      assert.equal(op.action, 'update');
      assert.equal(op.generation, 2);
      assert.equal(
        (
          await changeBudget(
            db,
            host,
            actor,
            a,
            { budget: desired, revision: 1 },
            'budget-request-1',
          )
        ).id,
        op.id,
      );
      assert.equal((await db('cloud_admin_actions')).length, 1);
      await assert.rejects(
        changeBudget(
          db,
          host,
          actor,
          a,
          { budget: desired, revision: 1 },
          'budget-request-2',
        ),
        { status: 409 },
      );
      await assert.rejects(
        changeBudget(
          db,
          host,
          actor,
          a,
          { budget: defaultBudget, revision: 1 },
          'budget-request-1',
        ),
        { status: 409 },
      );
      await complete(op);
      assert.equal(
        (await db('cloud_resources').where({ id: a }).first()).spec
          .budgetReservation,
        undefined,
      );
      await store.migrate();
      assert.deepEqual(
        (await db('cloud_resources').where({ id: a }).first()).spec.budget,
        desired,
      );
      const event = (await platformActivity(db)).events.find(
        e => e.action === 'EnvironmentBudgetChanged',
      );
      assert.deepEqual(event.budget, desired);
      assert.deepEqual(event.previousBudget, defaultBudget);
      assert.equal(event.environmentId, a);
      assert(!JSON.stringify(event).includes('budget-request-1'));
      const inventory = await budgetInventory(db, host);
      assert.deepEqual(
        inventory.environments.find(e => e.id === a).desired,
        desired,
      );
      assert.deepEqual(
        inventory.environments.find(e => e.id === a).enforced,
        defaultBudget,
      );
    }),
);
test(
  'PostgreSQL: reservations remain held until successful reconciliation, so pending reductions cannot fund new environments',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () =>
    fixture(async ({ db, store, host, environment, complete }) => {
      const a = await environment('a');
      await environment('b');
      const raised = { ...defaultBudget, cpuMillicores: 2000 };
      await complete(
        await changeBudget(
          db,
          host,
          actor,
          a,
          { budget: raised, revision: 1 },
          'raise-budget-1',
        ),
      );
      const reduction = await changeBudget(
        db,
        host,
        actor,
        a,
        { budget: defaultBudget, revision: 2 },
        'lower-budget-1',
      );
      assert.equal(
        (await db('cloud_resources').where({ id: a }).first()).spec
          .budgetReservation.cpuMillicores,
        2000,
      );
      await environment('c');
      await assert.rejects(
        store.create(
          owner('d'),
          { kind: 'environment', name: 'project-d' },
          'initial-d',
        ),
        { status: 409 },
      );
      await complete(reduction);
      await environment('d');
      assert.equal(
        (await db('cloud_resources').where({ kind: 'environment' })).length,
        4,
      );
    }),
);
test(
  'PostgreSQL: competing administrators serialize pool admission and below-used/unavailable observations cannot change state',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () =>
    fixture(async ({ db, host, environment, complete }) => {
      const a = await environment('a'),
        b = await environment('b');
      await environment('c');
      await complete(
        await changeBudget(
          db,
          host,
          actor,
          a,
          { budget: { ...defaultBudget, cpuMillicores: 1800 }, revision: 1 },
          'initial-raise',
        ),
      );
      const raced = await Promise.allSettled([
        changeBudget(
          db,
          host,
          actor,
          a,
          { budget: { ...defaultBudget, cpuMillicores: 2000 }, revision: 2 },
          'competing-a',
        ),
        changeBudget(
          db,
          host,
          actor,
          b,
          { budget: { ...defaultBudget, cpuMillicores: 1200 }, revision: 1 },
          'competing-b',
        ),
      ]);
      assert.equal(raced.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(raced.find(r => r.status === 'rejected').reason.status, 409);
      const c = await db('cloud_resources')
        .where({ tenant_ref: owner('c').tenantRef })
        .first();
      const before = (await db('cloud_operations')).length;
      await assert.rejects(
        changeBudget(
          db,
          { get: async () => null },
          actor,
          c.id,
          { budget: defaultBudget, revision: 1 },
          'missing-quota',
        ),
        { status: 503 },
      );
      const used = quota(defaultBudget);
      used.status.used['requests.storage'] = '9Gi';
      await assert.rejects(
        changeBudget(
          db,
          { get: async () => used },
          actor,
          c.id,
          { budget: { ...defaultBudget, storageGiB: 8 }, revision: 1 },
          'below-allocated',
        ),
        { status: 409 },
      );
      assert.equal((await db('cloud_operations')).length, before);
    }),
);
