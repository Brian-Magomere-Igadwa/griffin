import { workspaceAccess } from './workspaces';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { CloudError, limits, type Owner } from './model';

export type ResourceQuota = {
  environmentsPerTenant: number;
  applicationsPerEnvironment: number;
  servicesPerEnvironment: number;
};
export const quotaMaximums: ResourceQuota = {
  environmentsPerTenant: limits.environmentsGlobal,
  applicationsPerEnvironment: limits.applicationsPerEnvironment,
  servicesPerEnvironment: limits.servicesPerEnvironment,
};
export const defaultQuota: ResourceQuota = {
  environmentsPerTenant: limits.environmentsPerTenant,
  applicationsPerEnvironment: limits.applicationsPerEnvironment,
  servicesPerEnvironment: limits.servicesPerEnvironment,
};
const keys = Object.keys(defaultQuota) as (keyof ResourceQuota)[];
export function validateQuota(input: unknown): ResourceQuota {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new CloudError(400, 'Supply all three resource-count limits');
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).length !== keys.length ||
    keys.some(
      key =>
        typeof value[key] !== 'number' ||
        !Number.isInteger(value[key]) ||
        Number(value[key]) < 0 ||
        Number(value[key]) > quotaMaximums[key],
    )
  )
    throw new CloudError(
      400,
      'Use integer resource-count limits within the platform maximums',
    );
  return Object.fromEntries(
    keys.map(key => [key, value[key]]),
  ) as ResourceQuota;
}
export function effectiveQuota(value: unknown): ResourceQuota {
  return value == null ? { ...defaultQuota } : validateQuota(value);
}
export async function tenantQuota(db: Knex, owner: Owner) {
  const row = await db('cloud_tenants')
    .where({ tenant_ref: owner.tenantRef })
    .first();
  await workspaceAccess(db, owner);
  return effectiveQuota(row?.resource_quotas);
}
export async function changeQuota(
  db: Knex,
  actor: string,
  tenant: string,
  input: unknown,
) {
  if (!/^group:default\/t-[a-f0-9]{40}$/.test(tenant))
    throw new CloudError(400, 'Invalid workspace identity');
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new CloudError(400, 'Supply quota and revision');
  const body = input as Record<string, unknown>;
  if (
    Object.keys(body).length !== 2 ||
    !Object.keys(body).every(k => ['quota', 'revision'].includes(k)) ||
    !Number.isSafeInteger(body.revision) ||
    Number(body.revision) < 0
  )
    throw new CloudError(400, 'Supply quota and its current revision');
  const quota = validateQuota(body.quota);
  return db.transaction(async trx => {
    // Serialize with provisioning admission so changes cannot race active counts.
    await trx.raw('SELECT pg_advisory_xact_lock(741924)');
    const target = await trx('cloud_tenants')
      .where({ tenant_ref: tenant })
      .forUpdate()
      .first();
    if (!target) throw new CloudError(404, 'Workspace not found');
    if (target.quota_revision !== body.revision)
      throw new CloudError(
        409,
        'Workspace limits changed; refresh identities and reopen limits before saving again',
      );
    const active = await trx('cloud_resources')
      .where({ tenant_ref: tenant })
      .whereNot('phase', 'Deleted')
      .select('kind', 'environment_id');
    const environments = active.filter(r => r.kind === 'environment').length;
    const maximumInEnvironment = (kind: string) => {
      const counts = new Map<string, number>();
      for (const r of active.filter(r => r.kind === kind))
        counts.set(r.environment_id, (counts.get(r.environment_id) ?? 0) + 1);
      return Math.max(0, ...counts.values());
    };
    if (
      quota.environmentsPerTenant < environments ||
      quota.applicationsPerEnvironment < maximumInEnvironment('application') ||
      quota.servicesPerEnvironment < maximumInEnvironment('service')
    )
      throw new CloudError(
        409,
        'Limits cannot be lower than existing allocations, including pending, failed or deleting resources',
      );
    const previousQuota = effectiveQuota(target.resource_quotas);
    if (keys.every(key => quota[key] === previousQuota[key]))
      return { tenantRef: tenant, quota, revision: target.quota_revision };
    const revision = target.quota_revision + 1;
    await trx('cloud_tenants')
      .where({ tenant_ref: tenant })
      .update({
        resource_quotas: JSON.stringify(quota),
        quota_revision: revision,
      });
    await trx('cloud_admin_actions').insert({
      id: randomUUID(),
      actor_ref: actor,
      target_ref: tenant,
      action: 'WorkspaceQuotaChanged',
      details: JSON.stringify({ previousQuota, quota, revision }),
    });
    return { tenantRef: tenant, quota, revision };
  });
}
