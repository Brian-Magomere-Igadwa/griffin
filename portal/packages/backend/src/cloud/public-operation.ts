import type { OperationRow } from './store';
// Shared observers see provisioning state, never worker leases or request keys.
export function publicOperation(o: OperationRow) {
  return {
    id: o.id,
    resource_id: o.resource_id,
    tenant_ref: o.tenant_ref,
    actor_ref: o.actor_ref ?? null,
    generation: o.generation,
    action: o.action,
    phase: o.phase.endsWith('UpgradeQueued') ? 'Queued' : o.phase,
    attempts: o.attempts,
    git_revision: o.git_revision,
    created_at: o.created_at,
    updated_at: o.updated_at,
  };
}
