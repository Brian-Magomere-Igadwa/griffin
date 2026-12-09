import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import knex from 'knex';
const { CloudStore } = await import('../packages/backend/src/cloud/store.ts');
const {
  workspaceAccess,
  workspaceScope,
  workspaceDirectory,
  workspaceTeam,
  inviteWorkspaceMember,
  acceptWorkspaceInvitation,
  revokeWorkspaceInvitation,
  changeWorkspaceMember,
} = await import('../packages/backend/src/cloud/workspaces.ts');
const { tenantQuota } = await import('../packages/backend/src/cloud/quotas.ts');
const { isAdministrator } = await import(
  '../packages/backend/src/cloud/usage.ts'
);
const { publicOperation } = await import(
  '../packages/backend/src/cloud/public-operation.ts'
);
const owner = c => ({
  userRef: `user:default/u-${c.repeat(40)}`,
  tenantRef: `group:default/t-${c.repeat(40)}`,
});
test('shared operation responses omit request keys, payload hashes and worker leases', () => {
  const o = publicOperation({
    id: 'op',
    tenant_ref: 'workspace',
    resource_id: 'resource',
    actor_ref: 'actor',
    action: 'create',
    generation: 1,
    phase: 'S3UpgradeQueued',
    attempts: 2,
    git_revision: null,
    created_at: new Date(),
    updated_at: new Date(),
    request_key: 'private-key',
    payload_hash: 'private-hash',
    lease_id: 'private-lease',
    lease_until: new Date(),
  });
  assert.equal(o.phase, 'Queued');
  assert.equal(o.actor_ref, 'actor');
  assert(!JSON.stringify(o).includes('private-'));
  assert(!('lease_until' in o));
});
test(
  'PostgreSQL: targeted invitations, shared roles, revocation and owner isolation',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async t => {
    const connection = new URL(process.env.CLOUD_TEST_DATABASE_URL);
    const admin = knex({
      client: 'pg',
      connection: connection.toString(),
      pool: { min: 0, max: 2 },
    });
    const name = `homelab_members_${randomBytes(8).toString('hex')}`;
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      connection.pathname = `/${name}`;
      db = knex({
        client: 'pg',
        connection: connection.toString(),
        pool: { min: 0, max: 12 },
      });
      const store = new CloudStore(db);
      await Promise.all([store.migrate(), store.migrate()]);
      const a = owner('a'),
        b = owner('b'),
        c = owner('c');
      await Promise.all([
        store.ensureTenant(a),
        store.ensureTenant(b),
        store.ensureTenant(c),
      ]);
      const env = await store.create(
        a,
        { kind: 'environment', name: 'shared-env' },
        'members-env-create',
      );
      await db('cloud_resources')
        .where({ id: env.resource_id })
        .update({ phase: 'Ready' });
      const shared = { userRef: b.userRef, tenantRef: a.tenantRef };
      await t.test(
        'uninvited, malformed and pending scopes grant no access; invitation roles are bounded',
        async () => {
          await assert.rejects(workspaceScope(db, b, a.tenantRef), {
            status: 403,
          });
          await assert.rejects(workspaceScope(db, b, 'all'), { status: 400 });
          await assert.rejects(
            inviteWorkspaceMember(db, a, { userRef: b.userRef, role: 'owner' }),
            { status: 400 },
          );
          await assert.rejects(
            inviteWorkspaceMember(db, a, {
              userRef: b.userRef,
              role: 'viewer',
              owner: a.userRef,
            }),
            { status: 400 },
          );
          await assert.rejects(
            inviteWorkspaceMember(db, a, {
              userRef: a.userRef,
              role: 'viewer',
            }),
            { status: 400 },
          );
          const inv = await inviteWorkspaceMember(db, a, {
            userRef: b.userRef,
            role: 'viewer',
          });
          assert.equal(
            (await workspaceDirectory(db, b)).invitations[0].id,
            inv.id,
          );
          assert.equal((await workspaceDirectory(db, c)).invitations.length, 0);
          await assert.rejects(workspaceScope(db, b, a.tenantRef), {
            status: 403,
          });
          await assert.rejects(acceptWorkspaceInvitation(db, c, inv.id), {
            status: 404,
          });
          await assert.rejects(
            inviteWorkspaceMember(db, a, {
              userRef: b.userRef,
              role: 'developer',
            }),
            { status: 409 },
          );
          const accepted = await acceptWorkspaceInvitation(db, b, inv.id);
          assert.equal(accepted.role, 'viewer');
          await assert.rejects(acceptWorkspaceInvitation(db, b, inv.id), {
            status: 409,
          });
        },
      );
      await t.test(
        'viewer reads selected workspace without impersonating its owner or inheriting administrator access',
        async () => {
          const scoped = await workspaceScope(db, b, a.tenantRef);
          assert.equal(scoped.userRef, b.userRef);
          assert.equal(scoped.tenantRef, a.tenantRef);
          assert.equal(isAdministrator(scoped, [a.userRef]), false);
          assert.equal(await workspaceAccess(db, scoped), 'viewer');
          assert.equal((await store.list(scoped)).length, 1);
          assert.equal((await store.list(b)).length, 0);
          assert.equal(
            (await tenantQuota(db, scoped)).environmentsPerTenant,
            1,
          );
          const d = await workspaceDirectory(db, b);
          assert.equal(d.workspaces.length, 2);
          assert.equal(
            d.workspaces.find(w => w.role === 'owner').tenant_ref,
            b.tenantRef,
          );
          for (const minimum of ['developer', 'owner'])
            await assert.rejects(workspaceScope(db, b, a.tenantRef, minimum), {
              status: 403,
            });
          await assert.rejects(
            store.create(
              shared,
              {
                kind: 'application',
                name: 'viewer-write',
                environmentId: env.resource_id,
                image: 'example/app:v1',
                port: 8080,
              },
              'members-viewer-write',
            ),
            { status: 403 },
          );
          await assert.rejects(
            store.change(shared, env.resource_id, 'members-viewer-delete'),
            { status: 403 },
          );
          await assert.rejects(workspaceTeam(db, shared), { status: 403 });
          await assert.rejects(
            inviteWorkspaceMember(db, shared, {
              userRef: c.userRef,
              role: 'viewer',
            }),
            { status: 403 },
          );
        },
      );
      let member;
      await t.test(
        'developer can provision apps/services with correct actor attribution but no owner powers',
        async () => {
          member = (await workspaceTeam(db, a)).members[0];
          await changeWorkspaceMember(db, a, member.id, {
            role: 'developer',
            revision: 1,
          });
          await assert.rejects(
            changeWorkspaceMember(db, a, member.id, {
              role: 'viewer',
              revision: 1,
            }),
            { status: 409 },
          );
          assert.equal(await workspaceAccess(db, shared), 'developer');
          for (const kind of ['application', 'service']) {
            const spec =
              kind === 'application'
                ? { image: 'example/app:v1', port: 8080 }
                : { engine: 'valkey' };
            const op = await store.create(
              shared,
              {
                kind,
                name: `shared-${kind}`,
                environmentId: env.resource_id,
                ...spec,
              },
              `members-create-${kind}`,
            );
            assert.equal(op.tenant_ref, a.tenantRef);
            assert.equal(op.actor_ref, b.userRef);
          }
          await assert.rejects(
            store.create(
              shared,
              { kind: 'environment', name: 'forbidden-env' },
              'members-dev-env',
            ),
            { status: 403 },
          );
          await assert.rejects(
            store.change(shared, env.resource_id, 'members-dev-env-delete'),
            { status: 403 },
          );
          await assert.rejects(workspaceScope(db, b, a.tenantRef, 'owner'), {
            status: 403,
          });
          assert.equal((await store.owner(a.tenantRef)).userRef, a.userRef);
          await assert.rejects(
            changeWorkspaceMember(db, shared, member.id, {
              role: 'viewer',
              revision: 2,
            }),
            { status: 403 },
          );
        },
      );
      await t.test(
        'downgrade and revocation invalidate already-resolved actors at admission',
        async () => {
          const staleActor = await workspaceScope(
            db,
            b,
            a.tenantRef,
            'developer',
          );
          await changeWorkspaceMember(db, a, member.id, {
            role: 'viewer',
            revision: 2,
          });
          await assert.rejects(
            store.create(
              staleActor,
              {
                kind: 'application',
                name: 'stale-role',
                environmentId: env.resource_id,
                image: 'example/app:v1',
                port: 8080,
              },
              'members-stale-role',
            ),
            { status: 403 },
          );
          await changeWorkspaceMember(db, a, member.id, { revision: 3 }, true);
          await assert.rejects(workspaceScope(db, b, a.tenantRef), {
            status: 403,
          });
          await assert.rejects(
            store.create(
              staleActor,
              {
                kind: 'application',
                name: 'stale-member',
                environmentId: env.resource_id,
                image: 'example/app:v1',
                port: 8080,
              },
              'members-stale-member',
            ),
            { status: 403 },
          );
          assert.equal((await workspaceDirectory(db, b)).workspaces.length, 1);
        },
      );
      await t.test(
        'revoked, expired and concurrent invitation acceptance is safe',
        async () => {
          const revoked = await inviteWorkspaceMember(db, a, {
            userRef: b.userRef,
            role: 'viewer',
          });
          await revokeWorkspaceInvitation(db, a, revoked.id);
          await assert.rejects(acceptWorkspaceInvitation(db, b, revoked.id), {
            status: 409,
          });
          const expired = await inviteWorkspaceMember(db, a, {
            userRef: b.userRef,
            role: 'viewer',
          });
          await db('cloud_workspace_invitations')
            .where({ id: expired.id })
            .update({ expires_at: new Date(Date.now() - 1000) });
          await assert.rejects(acceptWorkspaceInvitation(db, b, expired.id), {
            status: 409,
          });
          const inv = await inviteWorkspaceMember(db, a, {
            userRef: b.userRef,
            role: 'developer',
          });
          const race = await Promise.allSettled([
            acceptWorkspaceInvitation(db, b, inv.id),
            acceptWorkspaceInvitation(db, b, inv.id),
          ]);
          assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
          assert.equal(
            race.find(r => r.status === 'rejected').reason.status,
            409,
          );
          const next = (await workspaceTeam(db, a)).members[0];
          assert.notEqual(next.id, member.id);
          await assert.rejects(
            changeWorkspaceMember(db, a, member.id, { revision: 1 }, true),
            { status: 404 },
          );
          await store.migrate();
          assert.equal(await workspaceAccess(db, shared), 'developer');
          const events = (await workspaceTeam(db, a)).events;
          assert(events.some(e => e.action === 'WorkspaceMemberRemoved'));
          assert(events.some(e => e.action === 'WorkspaceMemberRoleChanged'));
        },
      );
      await t.test(
        'concurrent member removal and application submission share the admission lock',
        async () => {
          const current = (await workspaceTeam(db, a)).members[0];
          const result = await Promise.allSettled([
            changeWorkspaceMember(db, a, current.id, { revision: 1 }, true),
            store.create(
              shared,
              {
                kind: 'application',
                name: 'race-app',
                environmentId: env.resource_id,
                image: 'example/app:v1',
                port: 8080,
              },
              'members-removal-race',
            ),
          ]);
          assert.equal(result[0].status, 'fulfilled');
          if (result[1].status === 'rejected')
            assert.equal(result[1].reason.status, 403);
          await assert.rejects(workspaceScope(db, b, a.tenantRef), {
            status: 403,
          });
          const rows = await db('cloud_resources').where({ name: 'race-app' });
          assert(rows.length <= 1);
        },
      );
      await t.test(
        'invitation revocation races acceptance without duplicate grants',
        async () => {
          const inv = await inviteWorkspaceMember(db, a, {
            userRef: b.userRef,
            role: 'viewer',
          });
          const race = await Promise.allSettled([
            revokeWorkspaceInvitation(db, a, inv.id),
            acceptWorkspaceInvitation(db, b, inv.id),
          ]);
          assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
          const member = (await workspaceTeam(db, a)).members.find(
            m => m.user_ref === b.userRef,
          );
          if (member)
            await changeWorkspaceMember(
              db,
              a,
              member.id,
              { revision: member.revision },
              true,
            );
          await assert.rejects(workspaceScope(db, b, a.tenantRef), {
            status: 403,
          });
        },
      );
      await t.test(
        'membership capacity includes pending invitations and administrator audit projects safe fields',
        async () => {
          const outcomes = await Promise.allSettled(
            Array.from({ length: 21 }, (_, i) =>
              inviteWorkspaceMember(db, a, {
                userRef:
                  'user:default/u-' + (i + 1).toString(16).padStart(40, '0'),
                role: 'viewer',
              }),
            ),
          );
          assert.equal(
            outcomes.filter(r => r.status === 'fulfilled').length,
            20,
          );
          assert.equal(
            outcomes.find(r => r.status === 'rejected').reason.status,
            409,
          );
          const { platformActivity } = await import(
            '../packages/backend/src/cloud/workloads.ts'
          );
          const audit = (await platformActivity(db)).events.find(
            e => e.action === 'WorkspaceInvitationCreated',
          );
          assert.equal(audit.role, 'viewer');
          assert(audit.memberRef.startsWith('user:default/u-'));
          assert(!('details' in audit));
          assert(!('invitationId' in audit));
        },
      );
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [name]);
      await admin.destroy();
    }
  },
);

const { readCloudResponse } = await import(
  '../packages/app/src/cloud/console/response.ts'
);
test('selected workspace responses require matching server context, including empty mutation responses', async () => {
  const init = { headers: { 'X-Cloud-Workspace': owner('a').tenantRef } };
  for (const header of [undefined, owner('b').tenantRef]) {
    const headers = header ? { 'X-Cloud-Workspace': header } : {};
    await assert.rejects(
      readCloudResponse(
        new Response('{"resources":["foreign-data"]}', { headers }),
        init,
      ),
      { status: 503 },
    );
    await assert.rejects(
      readCloudResponse(new Response(null, { status: 204, headers }), init),
      { status: 503 },
    );
  }
  assert.deepEqual(
    await readCloudResponse(
      new Response('{"ok":true}', {
        headers: { 'X-Cloud-Workspace': owner('a').tenantRef },
      }),
      init,
    ),
    { ok: true },
  );
  await assert.rejects(
    readCloudResponse(
      new Response('{"error":"Workspace access is not granted"}', {
        status: 403,
      }),
      init,
    ),
    { status: 403, message: 'Workspace access is not granted' },
  );
  assert.deepEqual(
    await readCloudResponse(new Response('{"legacyPersonal":true}')),
    { legacyPersonal: true },
  );
});
