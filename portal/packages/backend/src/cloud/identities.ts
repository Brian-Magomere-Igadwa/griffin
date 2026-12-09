import { effectiveQuota, quotaMaximums } from './quotas';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { CloudError } from './model';
export function workspaceLabel(input: unknown): string | null {
  if (
    typeof input !== 'string' ||
    input.length > 80 ||
    /[\u0000-\u001f\u007f]/.test(input)
  )
    throw new CloudError(
      400,
      'Use a workspace label of at most 80 characters without control characters',
    );
  return input.trim() || null;
}
type IdentityRow = {
  tenant_ref: string;
  user_ref: string;
  display_label: string | null;
  created_at: Date;
  environments: string;
  resource_quotas: unknown;
  quota_revision: number;
};
export async function identityInventory(db: Knex, administrators: string[]) {
  const rows = (await db('cloud_tenants as t')
    .leftJoin('cloud_resources as r', function () {
      this.on('r.tenant_ref', '=', 't.tenant_ref')
        .andOnVal('r.kind', '=', 'environment')
        .andOnNotIn('r.phase', ['Deleted', 'Deleting']);
    })
    .select(
      't.tenant_ref',
      't.user_ref',
      't.display_label',
      't.created_at',
      't.resource_quotas',
      't.quota_revision',
    )
    .count({ environments: 'r.id' })
    .groupBy(
      't.tenant_ref',
      't.user_ref',
      't.display_label',
      't.created_at',
      't.resource_quotas',
      't.quota_revision',
    )
    .orderBy('t.created_at', 'desc')) as unknown as IdentityRow[];
  const members = await db('cloud_workspace_members').select(
    'tenant_ref',
    'user_ref',
    'role',
  );
  return {
    checkedAt: new Date().toISOString(),
    quotaMaximums,
    identities: rows.map(row => ({
      tenant_ref: row.tenant_ref,
      user_ref: row.user_ref,
      display_label: row.display_label,
      created_at: row.created_at,
      members: members
        .filter(m => m.tenant_ref === row.tenant_ref)
        .map(m => ({ user_ref: m.user_ref, role: m.role })),
      quota: effectiveQuota(row.resource_quotas),
      quotaRevision: row.quota_revision,
      environments: Number(row.environments),
      platformAdministrator: administrators.includes(row.user_ref),
    })),
  };
}
export async function renameWorkspace(
  db: Knex,
  actor: string,
  tenant: string,
  input: unknown,
) {
  if (!/^group:default\/t-[a-f0-9]{40}$/.test(tenant))
    throw new CloudError(400, 'Invalid workspace identity');
  const label = workspaceLabel(input);
  await db.transaction(async trx => {
    const target = await trx('cloud_tenants')
      .where({ tenant_ref: tenant })
      .forUpdate()
      .first();
    if (!target) throw new CloudError(404, 'Workspace not found');
    if (target.display_label === label) return;
    await trx('cloud_tenants')
      .where({ tenant_ref: tenant })
      .update({ display_label: label });
    await trx('cloud_admin_actions').insert({
      id: randomUUID(),
      actor_ref: actor,
      target_ref: tenant,
      action: 'WorkspaceLabelChanged',
      details: JSON.stringify({ previous: target.display_label, label }),
    });
  });
  return { tenantRef: tenant, label };
}
