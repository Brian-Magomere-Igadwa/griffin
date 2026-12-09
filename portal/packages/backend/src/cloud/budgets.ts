import { createHash, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { CloudError } from './model';
import type { OperationRow, ResourceRow } from './store';
import type { KubernetesConnection } from './kubernetes';
import { namespaceFor } from './templates';
import { quantity } from './usage';
import {
  budgetKeys,
  budgetPool,
  effectiveBudget,
  validateBudget,
  minimumBudget,
  maximumBudget,
  type EnvironmentBudget,
} from './budget-model';

export const budgetPath = (id: string) =>
  `/api/v1/namespaces/${namespaceFor(id)}/resourcequotas/environment-budget`;
export function budgetApplied(quota: any, budget: EnvironmentBudget) {
  const spec = quotaBudget(quota?.spec?.hard),
    status = quotaBudget(quota?.status?.hard);
  return Boolean(
    spec &&
      status &&
      budgetKeys.every(
        key => spec[key] === budget[key] && status[key] === budget[key],
      ),
  );
}
export function quotaBudget(values: Record<string, string> | undefined) {
  if (
    !values ||
    !['requests.cpu', 'requests.memory', 'requests.storage'].every(
      k => typeof values[k] === 'string',
    )
  )
    return null;
  try {
    return {
      cpuMillicores: Number(quantity(values['requests.cpu'], 1000n)),
      memoryMiB: Number(
        (quantity(values['requests.memory']) + 1048575n) / 1048576n,
      ),
      storageGiB: Number(quantity(values['requests.storage'])) / 1073741824,
    };
  } catch {
    return null;
  }
}
export function assertBudgetUsage(quota: any, desired: EnvironmentBudget) {
  const used = quotaBudget(quota?.status?.used);
  const live = quotaBudget(quota?.status?.hard);
  if (!used || !live)
    throw new CloudError(
      503,
      'Current enforced quota and usage are unavailable; budget changes are blocked',
    );
  if (budgetKeys.some(key => desired[key] < used[key]))
    throw new CloudError(
      409,
      'Budget cannot be lower than current Kubernetes resource requests or allocated claims',
    );
}
export async function assertBudgetPool(
  db: Knex,
  desired: EnvironmentBudget,
  except?: string,
) {
  const rows = await db('cloud_resources')
    .where({ kind: 'environment' })
    .whereNot('phase', 'Deleted')
    .select('id', 'spec');
  const reserved = { cpuMillicores: 0, memoryMiB: 0, storageGiB: 0 };
  for (const row of rows.filter(r => r.id !== except)) {
    const budget = effectiveBudget(
      row.spec.budgetReservation ?? row.spec.budget,
    );
    for (const key of budgetKeys) reserved[key] += budget[key];
  }
  if (budgetKeys.some(key => reserved[key] + desired[key] > budgetPool[key]))
    throw new CloudError(
      409,
      'Platform budget pool is fully allocated; reduce another allocation before increasing this budget',
    );
  return reserved;
}
export async function budgetInventory(
  db: Knex,
  host: Pick<KubernetesConnection, 'get'>,
) {
  const rows = await db<ResourceRow>('cloud_resources')
    .where({ kind: 'environment' })
    .whereNot('phase', 'Deleted')
    .orderBy('created_at');
  const environments = await Promise.all(
    rows.map(async row => {
      const quota = await host.get(budgetPath(row.id)).catch(() => null);
      return {
        id: row.id,
        name: row.name,
        tenantRef: row.tenant_ref,
        phase: row.phase,
        revision: row.generation,
        desired: effectiveBudget(row.spec.budget),
        enforced: quotaBudget(quota?.status?.hard),
        used: quotaBudget(quota?.status?.used),
      };
    }),
  );
  return {
    checkedAt: new Date().toISOString(),
    minimum: minimumBudget,
    maximum: maximumBudget,
    pool: budgetPool,
    environments,
  };
}
export async function changeBudget(
  db: Knex,
  host: Pick<KubernetesConnection, 'get'>,
  actor: string,
  id: string,
  input: unknown,
  key: string,
) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new CloudError(400, 'Supply budget and current revision');
  const body = input as { budget: unknown; revision: number };
  if (
    Object.keys(body).length !== 2 ||
    !Object.keys(body).every(k => ['budget', 'revision'].includes(k)) ||
    !Number.isSafeInteger(body.revision) ||
    body.revision < 1
  )
    throw new CloudError(400, 'Supply budget and current revision');
  const budget = validateBudget(body.budget);
  return db.transaction(async trx => {
    await trx.raw('SELECT pg_advisory_xact_lock(741924)');
    const row = await trx<ResourceRow>('cloud_resources')
      .where({ id, kind: 'environment' })
      .first();
    if (!row || ['Deleted', 'Deleting'].includes(row.phase))
      throw new CloudError(404, 'Environment not found');
    const hash = createHash('sha256')
      .update(JSON.stringify({ actor, id, budget, revision: body.revision }))
      .digest('hex');
    const prior = await trx<OperationRow>('cloud_operations')
      .where({ tenant_ref: row.tenant_ref, request_key: key })
      .first();
    if (prior) {
      if (prior.payload_hash !== hash)
        throw new CloudError(409, 'Idempotency key belongs to another request');
      return prior;
    }
    if (
      row.generation !== body.revision ||
      !['Ready', 'Error'].includes(row.phase)
    )
      throw new CloudError(
        409,
        'Environment changed or is busy; refresh budgets before editing',
      );
    const quota = await host.get(budgetPath(id));
    assertBudgetUsage(quota, budget);
    const previousReservation = effectiveBudget(
      row.spec.budgetReservation ?? row.spec.budget,
    );
    const live = validateBudget(quotaBudget(quota.status.hard));
    const reservation = Object.fromEntries(
      budgetKeys.map(k => [
        k,
        Math.max(budget[k], previousReservation[k], live[k]),
      ]),
    ) as EnvironmentBudget;
    await assertBudgetPool(trx, reservation, id);
    const generation = row.generation + 1;
    await trx('cloud_resources')
      .where({ id })
      .update({
        spec: JSON.stringify({
          ...row.spec,
          budget,
          budgetReservation: reservation,
        }),
        generation,
        phase: 'Queued',
        status_message: null,
        updated_at: trx.fn.now(),
      });
    const [operation] = await trx<OperationRow>('cloud_operations')
      .insert({
        id: randomUUID(),
        tenant_ref: row.tenant_ref,
        actor_ref: actor,
        request_key: key,
        payload_hash: hash,
        resource_id: id,
        generation,
        action: 'update',
        phase: 'Queued',
      })
      .returning('*');
    await trx('cloud_admin_actions').insert({
      id: randomUUID(),
      actor_ref: actor,
      target_ref: row.tenant_ref,
      action: 'EnvironmentBudgetChanged',
      details: JSON.stringify({
        environmentId: id,
        previousBudget: effectiveBudget(row.spec.budget),
        budget,
        generation,
        operationId: operation.id,
      }),
    });
    return operation;
  });
}
