import { personalWorkspace, workspaceAccess } from './workspaces';
import { tenantQuota } from './quotas';
import { assertBudgetPool } from './budgets';
import { effectiveBudget } from './budget-model';
import { createHash, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import {
  CloudError,
  inputHash,
  limits,
  type Owner,
  type ResourceInput,
  type ServiceEngine,
} from './model';

export type ResourceRow = {
  id: string;
  tenant_ref: string;
  kind: ResourceInput['kind'];
  name: string;
  environment_id: string | null;
  spec: ResourceInput;
  generation: number;
  phase: string;
  git_revision: string | null;
  status_message: string | null;
  created_at: Date;
  updated_at: Date;
};
export type OperationRow = {
  actor_ref?: string | null;
  id: string;
  tenant_ref: string;
  request_key: string;
  payload_hash: string;
  resource_id: string;
  generation: number;
  action: 'create' | 'update' | 'delete';
  phase: string;
  attempts: number;
  lease_id: string | null;
  lease_until: Date | null;
  git_revision: string | null;
  created_at: Date;
  updated_at: Date;
};

export class CloudStore {
  readonly db: Knex;
  constructor(db: Knex) {
    this.db = db;
  }

  async migrate() {
    await this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741924)');
      await trx.raw(`
        CREATE TABLE IF NOT EXISTS cloud_tenants (
          tenant_ref text PRIMARY KEY, user_ref text NOT NULL UNIQUE,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        ALTER TABLE cloud_tenants ADD COLUMN IF NOT EXISTS display_label text;
        ALTER TABLE cloud_tenants ADD COLUMN IF NOT EXISTS resource_quotas jsonb;
        ALTER TABLE cloud_tenants ADD COLUMN IF NOT EXISTS quota_revision integer NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS cloud_admin_actions (
          id uuid PRIMARY KEY, actor_ref text NOT NULL, target_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref),
          action text NOT NULL, details jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS cloud_workspace_members (
          id uuid PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref), user_ref text NOT NULL,
          role text NOT NULL CHECK (role IN ('viewer','developer')), revision integer NOT NULL DEFAULT 1,
          created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_ref,user_ref)
        );
        CREATE TABLE IF NOT EXISTS cloud_workspace_invitations (
          id uuid PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref), invited_user_ref text NOT NULL,
          role text NOT NULL CHECK (role IN ('viewer','developer')), status text NOT NULL CHECK (status IN ('Pending','Accepted','Revoked','Expired')),
          created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS cloud_workspace_pending_invite ON cloud_workspace_invitations(tenant_ref,invited_user_ref) WHERE status='Pending';
        CREATE INDEX IF NOT EXISTS cloud_workspace_member_account ON cloud_workspace_members(user_ref);
        CREATE INDEX IF NOT EXISTS cloud_workspace_invite_account ON cloud_workspace_invitations(invited_user_ref);
        CREATE TABLE IF NOT EXISTS cloud_resources (
          id uuid PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref),
          kind text NOT NULL CHECK (kind IN ('environment','application')), name text NOT NULL,
          environment_id uuid REFERENCES cloud_resources(id), spec jsonb NOT NULL,
          generation integer NOT NULL DEFAULT 1, phase text NOT NULL,
          git_revision text, status_message text,
          created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS cloud_resources_owner ON cloud_resources(tenant_ref);
        CREATE TABLE IF NOT EXISTS cloud_operations (
          id uuid PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref),
          request_key text NOT NULL, payload_hash text NOT NULL,
          resource_id uuid NOT NULL REFERENCES cloud_resources(id), generation integer NOT NULL,
          action text NOT NULL, phase text NOT NULL DEFAULT 'Queued', attempts integer NOT NULL DEFAULT 0,
          lease_id uuid, lease_until timestamptz, git_revision text,
          created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
          UNIQUE(tenant_ref, request_key)
        );
        ALTER TABLE cloud_operations ADD COLUMN IF NOT EXISTS actor_ref text;
        CREATE INDEX IF NOT EXISTS cloud_operations_queue ON cloud_operations(phase, created_at);
        CREATE TABLE IF NOT EXISTS cloud_control_state (name text PRIMARY KEY, value text NOT NULL);
      `);
      await trx.raw(
        "ALTER TABLE cloud_resources DROP CONSTRAINT IF EXISTS cloud_resources_kind_check; ALTER TABLE cloud_resources ADD CONSTRAINT cloud_resources_kind_check CHECK (kind IN ('environment','application','service'));",
      );
    });
  }

  queueGatewayPolicyUpgrade() {
    return this.queueTemplateUpgrade('gateway-policy', '2');
  }

  async queueTemplateUpgrade(
    control: string,
    version: string,
    filter?: { kind?: ResourceInput['kind']; engine?: ServiceEngine },
    queuedPhase = 'UpgradeQueued',
  ) {
    await this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741924)');
      const applied = await trx('cloud_control_state')
        .where({ name: control })
        .first();
      if (applied?.value === version) return;
      const resources = await trx<ResourceRow>('cloud_resources')
        .whereNotIn('phase', ['Deleted', 'Deleting'])
        .orderBy('created_at');
      for (const resource of resources) {
        if (filter?.kind && resource.kind !== filter.kind) continue;
        if (filter?.engine && resource.spec.engine !== filter.engine) continue;
        const latest = await trx<OperationRow>('cloud_operations')
          .where({ resource_id: resource.id })
          .orderBy('generation', 'desc')
          .first();
        // A failed deletion must never be turned into a recreation by an upgrade.
        if (latest?.action === 'delete') continue;
        const generation = resource.generation + 1;
        await trx('cloud_resources')
          .where({ id: resource.id })
          .update({ generation, phase: 'Queued', updated_at: trx.fn.now() });
        await trx('cloud_operations').insert({
          id: randomUUID(),
          tenant_ref: resource.tenant_ref,
          request_key: `${control}-v${version}-${resource.id}`,
          payload_hash: createHash('sha256')
            .update(`${control}-v${version}:${resource.id}`)
            .digest('hex'),
          resource_id: resource.id,
          generation,
          action: 'update',
          // The previous image only claims Queued operations during a rolling update.
          phase: queuedPhase,
        });
      }
      await trx('cloud_control_state')
        .insert({ name: control, value: version })
        .onConflict('name')
        .merge();
    });
  }

  async ensureTenant(owner: Owner) {
    if (owner.tenantRef !== personalWorkspace(owner.userRef)) {
      await workspaceAccess(this.db, owner, 'developer');
      return;
    }
    await this.db('cloud_tenants')
      .insert({ tenant_ref: owner.tenantRef, user_ref: owner.userRef })
      // Concurrent first requests can conflict on either unique identity column.
      // Ignore either conflict, then verify the immutable pair below.
      .onConflict()
      .ignore();
    const row = await this.db('cloud_tenants')
      .where({ tenant_ref: owner.tenantRef })
      .first();
    if (!row || row.user_ref !== owner.userRef)
      throw new CloudError(403, 'Tenant ownership mismatch');
  }

  list(owner: Owner) {
    return this.db<ResourceRow>('cloud_resources')
      .where({ tenant_ref: owner.tenantRef })
      .whereNot('phase', 'Deleted')
      .orderBy('created_at');
  }

  async get(owner: Owner, id: string) {
    const row = await this.db<ResourceRow>('cloud_resources')
      .where({ id, tenant_ref: owner.tenantRef })
      .first();
    if (!row) throw new CloudError(404, 'Resource not found');
    return row;
  }

  operations(owner: Owner) {
    return this.db<OperationRow>('cloud_operations')
      .where({ tenant_ref: owner.tenantRef })
      .orderBy('created_at', 'desc')
      .limit(100);
  }

  async getOperation(owner: Owner, id: string) {
    const row = await this.db<OperationRow>('cloud_operations')
      .where({ id, tenant_ref: owner.tenantRef })
      .first();
    if (!row) throw new CloudError(404, 'Operation not found');
    return row;
  }

  private async duplicate(
    trx: Knex.Transaction,
    owner: Owner,
    key: string,
    hash: string,
  ) {
    const old = await trx<OperationRow>('cloud_operations')
      .where({ tenant_ref: owner.tenantRef, request_key: key })
      .first();
    if (old && old.payload_hash !== hash)
      throw new CloudError(
        409,
        'Idempotency key was used for a different request',
      );
    return old;
  }

  async create(owner: Owner, input: ResourceInput, key: string) {
    await this.ensureTenant(owner);
    return this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741924)');
      const hash = inputHash(input);
      const old = await this.duplicate(trx, owner, key, hash);
      if (old) return old;
      await workspaceAccess(
        trx,
        owner,
        input.kind === 'environment' ? 'owner' : 'developer',
      );
      const quota = await tenantQuota(trx, owner);
      const active = trx<ResourceRow>('cloud_resources').whereNot(
        'phase',
        'Deleted',
      );
      if (input.kind === 'environment') {
        const global = await active
          .clone()
          .where({ kind: 'environment' })
          .count<{ count: string }[]>('* as count')
          .first();
        const own = await active
          .clone()
          .where({ kind: 'environment', tenant_ref: owner.tenantRef })
          .count<{ count: string }[]>('* as count')
          .first();
        if (Number(global?.count) >= limits.environmentsGlobal)
          throw new CloudError(
            409,
            'Platform environment capacity is fully allocated',
          );
        if (Number(own?.count) >= quota.environmentsPerTenant)
          throw new CloudError(
            409,
            'Your environment quota is fully allocated',
          );
        await assertBudgetPool(trx, effectiveBudget(input.budget));
      } else {
        const environment = await trx<ResourceRow>('cloud_resources')
          .where({
            id: input.environmentId,
            tenant_ref: owner.tenantRef,
            kind: 'environment',
          })
          .first();
        if (!environment) throw new CloudError(404, 'Environment not found');
        if (environment.phase !== 'Ready')
          throw new CloudError(409, 'Environment is not ready');
        const count = await active
          .clone()
          .where({ kind: input.kind, environment_id: environment.id })
          .count<{ count: string }[]>('* as count')
          .first();
        if (
          Number(count?.count) >=
          (input.kind === 'service'
            ? quota.servicesPerEnvironment
            : quota.applicationsPerEnvironment)
        )
          throw new CloudError(409, 'Your resource quota is fully allocated');
      }
      const duplicateName = await active
        .clone()
        .where({
          tenant_ref: owner.tenantRef,
          kind: input.kind,
          name: input.name,
        })
        .where('environment_id', input.environmentId ?? null)
        .first();
      if (duplicateName)
        throw new CloudError(409, 'That resource name is already in use');
      const id = randomUUID();
      await trx('cloud_resources').insert({
        id,
        tenant_ref: owner.tenantRef,
        kind: input.kind,
        name: input.name,
        environment_id: input.environmentId ?? null,
        spec: JSON.stringify(input),
        generation: 1,
        phase: 'Queued',
      });
      const [operation] = await trx<OperationRow>('cloud_operations')
        .insert({
          id: randomUUID(),
          tenant_ref: owner.tenantRef,
          actor_ref: owner.userRef,
          request_key: key,
          payload_hash: hash,
          resource_id: id,
          generation: 1,
          action: 'create',
          phase: 'Queued',
        })
        .returning('*');
      return operation;
    });
  }

  async change(owner: Owner, id: string, key: string, spec?: ResourceInput) {
    return this.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(741924)');
      await workspaceAccess(trx, owner, 'developer');
      const hash = createHash('sha256')
        .update(
          JSON.stringify({ action: spec ? 'update' : 'delete', id, spec }),
        )
        .digest('hex');
      const old = await this.duplicate(trx, owner, key, hash);
      if (old) return old;
      const row = await trx<ResourceRow>('cloud_resources')
        .where({ id, tenant_ref: owner.tenantRef })
        .first();
      if (!row || row.phase === 'Deleted')
        throw new CloudError(404, 'Resource not found');
      if (row.phase === 'Deleting')
        throw new CloudError(409, 'Resource deletion is in progress');
      if (
        spec &&
        (row.kind !== 'application' ||
          spec.kind !== 'application' ||
          spec.name !== row.name ||
          spec.environmentId !== row.environment_id)
      ) {
        throw new CloudError(
          400,
          'Only application image and port can be updated',
        );
      }
      if (!spec && row.kind === 'environment') {
        await workspaceAccess(trx, owner, 'owner');
        const child = await trx<ResourceRow>('cloud_resources')
          .where({ environment_id: id })
          .whereNot('phase', 'Deleted')
          .first();
        if (child)
          throw new CloudError(
            409,
            'Delete the environment applications and services first',
          );
      }
      const generation = row.generation + 1;
      await trx('cloud_resources')
        .where({ id })
        .update({
          generation,
          phase: spec ? 'Queued' : 'Deleting',
          ...(spec ? { spec: JSON.stringify(spec) } : {}),
          updated_at: trx.fn.now(),
        });
      const [operation] = await trx<OperationRow>('cloud_operations')
        .insert({
          id: randomUUID(),
          tenant_ref: owner.tenantRef,
          actor_ref: owner.userRef,
          request_key: key,
          payload_hash: hash,
          resource_id: id,
          generation,
          action: spec ? 'update' : 'delete',
          phase: 'Queued',
        })
        .returning('*');
      return operation;
    });
  }

  async claim() {
    return this.db.transaction(async trx => {
      const row = await trx<OperationRow>('cloud_operations')
        .whereIn('phase', [
          'Queued',
          'UpgradeQueued',
          'S3UpgradeQueued',
          'RabbitMQUpgradeQueued',
          'ArtifactAccessQueued',
          'NamedRouteUpgradeQueued',
          'NetworkControlUpgradeQueued',
        ])
        .orWhere(builder =>
          builder
            .whereIn('phase', ['Applying', 'Reconciling'])
            .where('lease_until', '<', trx.fn.now()),
        )
        .orderBy('created_at')
        .forUpdate()
        .skipLocked()
        .first();
      if (!row) return undefined;
      const lease = randomUUID();
      const [claimed] = await trx<OperationRow>('cloud_operations')
        .where({ id: row.id })
        .update({
          phase: 'Applying',
          lease_id: lease,
          lease_until: new Date(Date.now() + 300_000),
          attempts: row.attempts + 1,
          updated_at: trx.fn.now(),
        })
        .returning('*');
      return claimed;
    });
  }

  // Serialize publishers across replicas. The dedicated transaction releases its lock on crash.
  async exclusive(work: () => Promise<void>) {
    await this.db.transaction(async trx => {
      const result = await trx.raw(
        'SELECT pg_try_advisory_xact_lock(741925) AS acquired',
      );
      if (result.rows[0].acquired) await work();
    });
  }

  async current(operation: OperationRow) {
    return this.db<ResourceRow>('cloud_resources')
      .where({
        id: operation.resource_id,
        tenant_ref: operation.tenant_ref,
        generation: operation.generation,
      })
      .first();
  }

  readyEnvironments() {
    return this.db<ResourceRow>('cloud_resources')
      .where({ kind: 'environment', phase: 'Ready' })
      .orderBy('created_at');
  }

  async owner(tenantRef: string): Promise<Owner> {
    const row = await this.db('cloud_tenants')
      .where({ tenant_ref: tenantRef })
      .first();
    if (!row) throw new Error('Operation tenant does not exist');
    return { tenantRef, userRef: row.user_ref };
  }

  async settle(
    operation: OperationRow,
    phase: 'Reconciling' | 'Succeeded' | 'Failed' | 'Superseded',
    resourcePhase?: string,
    revision?: string,
    message?: string,
  ) {
    return this.db.transaction(async trx => {
      // An expired/replaced lease cannot overwrite a newer operation's state.
      const changed = await trx('cloud_operations')
        .where({
          id: operation.id,
          lease_id: operation.lease_id,
          phase: 'Applying',
        })
        .update({
          phase,
          lease_id: null,
          lease_until:
            phase === 'Reconciling' ? new Date(Date.now() + 10_000) : null,
          ...(revision ? { git_revision: revision } : {}),
          updated_at: trx.fn.now(),
        });
      if (changed && resourcePhase)
        await trx('cloud_resources')
          .where({
            id: operation.resource_id,
            generation: operation.generation,
          })
          .update({
            phase: resourcePhase,
            ...(phase === 'Succeeded' && resourcePhase === 'Ready'
              ? { spec: trx.raw("spec - 'budgetReservation'") }
              : {}),
            ...(revision ? { git_revision: revision } : {}),
            status_message: message ?? null,
            updated_at: trx.fn.now(),
          });
    });
  }
}
