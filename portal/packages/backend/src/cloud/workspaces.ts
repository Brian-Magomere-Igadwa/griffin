import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { CloudError, type Owner } from './model';
export type WorkspaceRole = 'owner' | 'developer' | 'viewer';
const rank: Record<WorkspaceRole, number> = {
  viewer: 0,
  developer: 1,
  owner: 2,
};
const memberRoles = ['developer', 'viewer'];
const actions = [
  'WorkspaceInvitationCreated',
  'WorkspaceInvitationRevoked',
  'WorkspaceInvitationAccepted',
  'WorkspaceMemberRoleChanged',
  'WorkspaceMemberRemoved',
];
export const workspaceActions = actions;
export function personalWorkspace(user: string) {
  const match = /^user:default\/u-([a-f0-9]{40})$/.exec(user);
  if (!match) throw new CloudError(403, 'Unsupported account identity');
  return `group:default/t-${match[1]}`;
}
function reference(value: unknown, kind: 'user' | 'group') {
  if (
    typeof value !== 'string' ||
    !(
      kind === 'user'
        ? /^user:default\/u-[a-f0-9]{40}$/
        : /^group:default\/t-[a-f0-9]{40}$/
    ).test(value)
  )
    throw new CloudError(
      400,
      `Invalid ${kind === 'user' ? 'account' : 'workspace'} identity`,
    );
  return value;
}
function role(value: unknown): 'developer' | 'viewer' {
  if (!memberRoles.includes(value as string))
    throw new CloudError(400, 'Choose developer or viewer');
  return value as 'developer' | 'viewer';
}
function fields(value: unknown, expected: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== expected.length ||
    expected.some(k => !Object.hasOwn(value, k))
  )
    throw new CloudError(400, 'Unsupported workspace request fields');
  return value as Record<string, unknown>;
}
function revision(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    throw new CloudError(400, 'Supply the current membership revision');
  return value as number;
}
// The actor stays the authenticated user. Never substitute the workspace owner's identity.
export async function workspaceAccess(
  db: Knex,
  actor: Owner,
  minimum: WorkspaceRole = 'viewer',
): Promise<WorkspaceRole> {
  reference(actor.tenantRef, 'group');
  const personal = personalWorkspace(actor.userRef);
  const tenant = await db('cloud_tenants')
    .where({ tenant_ref: actor.tenantRef })
    .first();
  let actual: WorkspaceRole;
  if (personal === actor.tenantRef) {
    if (tenant && tenant.user_ref !== actor.userRef)
      throw new CloudError(403, 'Tenant ownership mismatch');
    actual = 'owner';
  } else {
    const member =
      tenant &&
      (await db('cloud_workspace_members')
        .where({ tenant_ref: actor.tenantRef, user_ref: actor.userRef })
        .first());
    if (!member) throw new CloudError(403, 'Workspace access is not granted');
    actual = member.role;
    if (!memberRoles.includes(actual))
      throw new CloudError(403, 'Workspace access is not granted');
  }
  if (rank[actual] < rank[minimum])
    throw new CloudError(
      403,
      `${
        minimum === 'owner' ? 'Workspace owner' : 'Workspace developer'
      } access required`,
    );
  return actual;
}
export async function workspaceScope(
  db: Knex,
  actor: Owner,
  selected: unknown,
  minimum: WorkspaceRole = 'viewer',
) {
  const scoped =
    selected === undefined
      ? actor
      : { userRef: actor.userRef, tenantRef: reference(selected, 'group') };
  await workspaceAccess(db, scoped, minimum);
  return scoped;
}
async function audit(db: Knex, actor: Owner, action: string, details: object) {
  await db('cloud_admin_actions').insert({
    id: randomUUID(),
    actor_ref: actor.userRef,
    target_ref: actor.tenantRef,
    action,
    details: JSON.stringify(details),
  });
}
export async function workspaceDirectory(db: Knex, actor: Owner) {
  const own = await db('cloud_tenants')
    .where({
      tenant_ref: personalWorkspace(actor.userRef),
      user_ref: actor.userRef,
    })
    .first();
  if (!own) throw new CloudError(403, 'Personal workspace is not registered');
  const joined = await db('cloud_workspace_members as m')
    .join('cloud_tenants as t', 't.tenant_ref', 'm.tenant_ref')
    .where('m.user_ref', actor.userRef)
    .select('t.tenant_ref', 't.display_label', 'm.role');
  const invitations = await db('cloud_workspace_invitations as i')
    .join('cloud_tenants as t', 't.tenant_ref', 'i.tenant_ref')
    .where('i.invited_user_ref', actor.userRef)
    .where('i.status', 'Pending')
    .where('i.expires_at', '>', db.fn.now())
    .select(
      'i.id',
      'i.tenant_ref',
      't.display_label',
      'i.role',
      'i.expires_at',
      'i.created_at',
    );
  return {
    userRef: actor.userRef,
    personalWorkspace: own.tenant_ref,
    workspaces: [
      {
        tenant_ref: own.tenant_ref,
        display_label: own.display_label,
        role: 'owner',
      },
      ...joined,
    ],
    invitations,
  };
}
export async function workspaceTeam(db: Knex, actor: Owner) {
  await workspaceAccess(db, actor, 'owner');
  const owner = await db('cloud_tenants')
    .where({ tenant_ref: actor.tenantRef })
    .first();
  const members = await db('cloud_workspace_members')
    .where({ tenant_ref: actor.tenantRef })
    .select('id', 'user_ref', 'role', 'revision', 'created_at');
  const invitations = await db('cloud_workspace_invitations')
    .where({ tenant_ref: actor.tenantRef, status: 'Pending' })
    .where('expires_at', '>', db.fn.now())
    .select('id', 'invited_user_ref', 'role', 'expires_at', 'created_at');
  const events = await db('cloud_admin_actions')
    .where({ target_ref: actor.tenantRef })
    .whereIn('action', actions)
    .select('id', 'actor_ref', 'action', 'details', 'created_at')
    .orderBy('created_at', 'desc')
    .limit(50);
  return { ownerRef: owner.user_ref, members, invitations, events };
}
export async function inviteWorkspaceMember(
  db: Knex,
  actor: Owner,
  input: unknown,
) {
  const body = fields(input, ['userRef', 'role']);
  const target = reference(body.userRef, 'user');
  const chosen = role(body.role);
  if (target === actor.userRef)
    throw new CloudError(
      400,
      'The workspace owner does not need an invitation',
    );
  return db.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(741924)');
    await workspaceAccess(trx, actor, 'owner');
    if (
      await trx('cloud_workspace_members')
        .where({ tenant_ref: actor.tenantRef, user_ref: target })
        .first()
    )
      throw new CloudError(409, 'This account is already a member');
    await trx('cloud_workspace_invitations')
      .where({ tenant_ref: actor.tenantRef, status: 'Pending' })
      .where('expires_at', '<=', trx.fn.now())
      .update({ status: 'Expired' });
    const pending = await trx('cloud_workspace_invitations').where({
      tenant_ref: actor.tenantRef,
      status: 'Pending',
    });
    const count = await trx('cloud_workspace_members')
      .where({ tenant_ref: actor.tenantRef })
      .count('* as count')
      .first();
    if (pending.some(i => i.invited_user_ref === target))
      throw new CloudError(
        409,
        'A pending invitation already exists for this account',
      );
    if (Number(count?.count) + pending.length >= 20)
      throw new CloudError(
        409,
        'Workspace membership capacity is fully allocated',
      );
    const invitation = {
      id: randomUUID(),
      tenant_ref: actor.tenantRef,
      invited_user_ref: target,
      role: chosen,
      status: 'Pending',
      expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000),
    };
    await trx('cloud_workspace_invitations').insert(invitation);
    await audit(trx, actor, 'WorkspaceInvitationCreated', {
      userRef: target,
      role: chosen,
      invitationId: invitation.id,
    });
    return {
      id: invitation.id,
      role: chosen,
      expiresAt: invitation.expires_at,
    };
  });
}
export async function acceptWorkspaceInvitation(
  db: Knex,
  actor: Owner,
  id: string,
) {
  return db.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(741924)');
    const invitation = await trx('cloud_workspace_invitations')
      .where({ id, invited_user_ref: actor.userRef })
      .first();
    if (!invitation) throw new CloudError(404, 'Invitation not found');
    if (
      invitation.status !== 'Pending' ||
      new Date(invitation.expires_at).getTime() <= Date.now()
    )
      throw new CloudError(409, 'Invitation is no longer available');
    if (
      await trx('cloud_workspace_members')
        .where({ tenant_ref: invitation.tenant_ref, user_ref: actor.userRef })
        .first()
    )
      throw new CloudError(409, 'Workspace membership already exists');
    const member = {
      id: randomUUID(),
      tenant_ref: invitation.tenant_ref,
      user_ref: actor.userRef,
      role: role(invitation.role),
      revision: 1,
    };
    await trx('cloud_workspace_members').insert(member);
    await trx('cloud_workspace_invitations')
      .where({ id })
      .update({ status: 'Accepted' });
    await audit(
      trx,
      { userRef: actor.userRef, tenantRef: invitation.tenant_ref },
      'WorkspaceInvitationAccepted',
      { userRef: actor.userRef, role: member.role, invitationId: id },
    );
    return { workspace: invitation.tenant_ref, role: member.role };
  });
}
export async function revokeWorkspaceInvitation(
  db: Knex,
  actor: Owner,
  id: string,
) {
  await db.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(741924)');
    await workspaceAccess(trx, actor, 'owner');
    const invite = await trx('cloud_workspace_invitations')
      .where({ id, tenant_ref: actor.tenantRef, status: 'Pending' })
      .first();
    if (!invite) throw new CloudError(404, 'Pending invitation not found');
    await trx('cloud_workspace_invitations')
      .where({ id })
      .update({ status: 'Revoked' });
    await audit(trx, actor, 'WorkspaceInvitationRevoked', {
      userRef: invite.invited_user_ref,
      role: invite.role,
      invitationId: id,
    });
  });
}
export async function changeWorkspaceMember(
  db: Knex,
  actor: Owner,
  id: string,
  input: unknown,
  remove = false,
) {
  const body = fields(input, remove ? ['revision'] : ['revision', 'role']);
  const version = revision(body.revision);
  const chosen = remove ? undefined : role(body.role);
  await db.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(741924)');
    await workspaceAccess(trx, actor, 'owner');
    const member = await trx('cloud_workspace_members')
      .where({ id, tenant_ref: actor.tenantRef })
      .first();
    if (!member) throw new CloudError(404, 'Workspace member not found');
    if (member.revision !== version)
      throw new CloudError(
        409,
        'Membership changed; refresh the team before editing again',
      );
    if (!remove && chosen === member.role) return;
    if (remove) await trx('cloud_workspace_members').where({ id }).delete();
    else
      await trx('cloud_workspace_members')
        .where({ id })
        .update({ role: chosen, revision: version + 1 });
    await audit(
      trx,
      actor,
      remove ? 'WorkspaceMemberRemoved' : 'WorkspaceMemberRoleChanged',
      {
        userRef: member.user_ref,
        previousRole: member.role,
        ...(chosen ? { role: chosen } : {}),
      },
    );
  });
}
