import { randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { CloudError, resourceId, type Owner } from './model';
import type { CloudStore } from './store';
import { ArtifactService, artifactBucket, artifactMaxBytes } from './artifacts';
import { workspaceAccess } from './workspaces';
export const ciArtifactPath = '/ci/artifacts';
export const ciArtifactAudience = 'urn:griffin:ci-artifacts';
const issuer = 'https://token.actions.githubusercontent.com';
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'), {
  timeoutDuration: 5000,
});
export async function verifyWorkflow(
  token: string,
  keySet: Parameters<typeof jwtVerify>[1] = keys,
) {
  if (!token || token.length > 16000)
    throw new CloudError(403, 'Workflow identity denied');
  try {
    return (
      await jwtVerify(token, keySet, {
        issuer,
        audience: ciArtifactAudience,
        algorithms: ['RS256'],
        maxTokenAge: '5m',
        requiredClaims: ['exp', 'iat', 'sub'],
      })
    ).payload;
  } catch {
    throw new CloudError(403, 'Workflow identity denied');
  }
}
export function workflowScope(p: JWTPayload, pool: any, target: any) {
  const [repoOwner, repoName] = String(pool.repository).split('/');
  const legacySubject = `repo:${pool.repository}:ref:${target.git_ref}`;
  const immutableSubject = /^\d{1,20}$/.test(
    String(p.repository_owner_id ?? ''),
  )
    ? `repo:${repoOwner}@${p.repository_owner_id}/${repoName}@${pool.repository_id}:ref:${target.git_ref}`
    : undefined;

  if (
    p.repository_id !== pool.repository_id ||
    p.repository !== pool.repository ||
    p.repository_visibility !== 'private' ||
    p.runner_environment !== 'self-hosted' ||
    p.ref !== target.git_ref ||
    (p.sub !== legacySubject && p.sub !== immutableSubject) ||
    !['push', 'workflow_dispatch'].includes(String(p.event_name)) ||
    !/^\d{1,20}$/.test(String(p.run_id ?? '')) ||
    !/^\d{1,8}$/.test(String(p.run_attempt ?? ''))
  )
    throw new CloudError(403, 'Workflow identity denied');
  return `ci/${p.repository_id}/${p.run_id}/${p.run_attempt}`;
}
export class CiArtifacts {
  private active = 0;
  private store: CloudStore;
  private artifacts: ArtifactService;
  private verify: (token: string) => Promise<JWTPayload>;
  constructor(
    store: CloudStore,
    artifacts: ArtifactService,
    verify: (token: string) => Promise<JWTPayload> = verifyWorkflow,
  ) {
    this.store = store;
    this.artifacts = artifacts;
    this.verify = verify;
  }
  async migrate() {
    await this.store.db.raw(`CREATE TABLE IF NOT EXISTS cloud_runner_artifacts (
      pool_id uuid PRIMARY KEY REFERENCES cloud_runner_pools(id) ON DELETE CASCADE,
      resource_id uuid NOT NULL REFERENCES cloud_resources(id), bucket text NOT NULL, git_ref text NOT NULL)`);
  }
  async inventory(actor: Owner) {
    await workspaceAccess(this.store.db, actor, 'owner');
    const pool = await this.store
      .db('cloud_runner_pools')
      .where({ tenant_ref: actor.tenantRef })
      .first();
    return {
      target: pool
        ? (await this.store
            .db('cloud_runner_artifacts')
            .where({ pool_id: pool.id })
            .first()) ?? null
        : null,
      services: (await this.store.list(actor))
        .filter(
          r =>
            r.kind === 'service' &&
            r.spec.engine === 's3' &&
            r.phase === 'Ready',
        )
        .map(r => ({ id: r.id, name: r.name })),
      audience: ciArtifactAudience,
      maxBytes: artifactMaxBytes,
    };
  }
  async configure(actor: Owner, input: any) {
    await workspaceAccess(this.store.db, actor, 'owner');
    if (
      !input ||
      Object.keys(input).sort().join(',') !== 'bucket,gitRef,serviceId' ||
      typeof input.gitRef !== 'string' ||
      !/^refs\/heads\/[A-Za-z0-9_./-]{1,200}$/.test(input.gitRef) ||
      input.gitRef.includes('..')
    )
      throw new CloudError(
        400,
        'Choose owned S3 storage, an existing bucket and an exact branch ref',
      );
    const id = resourceId(input.serviceId),
      bucket = artifactBucket(input.bucket);
    const resource = await this.store.get(actor, id);
    if (
      resource.kind !== 'service' ||
      resource.spec.engine !== 's3' ||
      resource.phase !== 'Ready'
    )
      throw new CloudError(409, 'Choose an owned Ready S3 service');
    // This resolves the owned Ready service, never a caller-supplied endpoint.
    const observed = await this.artifacts.buckets(actor, id);
    if (!observed.buckets.some(b => b.name === bucket))
      throw new CloudError(400, 'Create this bucket in Artifacts first');
    await this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        'runner-worker:' + actor.tenantRef,
      ]);
      const pool = await trx('cloud_runner_pools')
        .where({ tenant_ref: actor.tenantRef, state: 'Active' })
        .first();
      if (!pool)
        throw new CloudError(409, 'Enable an active repository runner first');
      await trx('cloud_runner_artifacts')
        .insert({
          pool_id: pool.id,
          resource_id: id,
          bucket,
          git_ref: input.gitRef,
        })
        .onConflict('pool_id')
        .merge();
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: actor.userRef,
        target_ref: actor.tenantRef,
        action: 'runner.artifacts.configured',
        details: JSON.stringify({
          repository: pool.repository,
          resourceId: id,
          bucket,
          gitRef: input.gitRef,
        }),
      });
    });
  }
  async disable(actor: Owner) {
    await workspaceAccess(this.store.db, actor, 'owner');
    await this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        'runner-worker:' + actor.tenantRef,
      ]);
      const pool = await trx('cloud_runner_pools')
        .where({ tenant_ref: actor.tenantRef })
        .first();
      if (pool)
        await trx('cloud_runner_artifacts').where({ pool_id: pool.id }).del();
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: actor.userRef,
        target_ref: actor.tenantRef,
        action: 'runner.artifacts.disabled',
        details: '{}',
      });
    });
  }
  async publish(token: string, filename: unknown, body: unknown) {
    if (this.active >= 2)
      throw new CloudError(429, 'Artifact publishing is busy; retry shortly');
    if (
      typeof filename !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(filename) ||
      filename.includes('..') ||
      !Buffer.isBuffer(body) ||
      body.length > artifactMaxBytes
    )
      throw new CloudError(400, 'Publish a named binary file of at most 8 MiB');
    this.active++;
    try {
      const claims = await this.verify(token);
      const candidate = await this.store
        .db('cloud_runner_pools')
        .where({ repository_id: String(claims.repository_id ?? '') })
        .first();
      if (!candidate) throw new CloudError(403, 'Workflow identity denied');
      return await this.store.db.transaction(async trx => {
        await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
          'runner-worker:' + candidate.tenant_ref,
        ]);
        const pool = await trx('cloud_runner_pools')
          .where({ id: candidate.id, state: 'Active' })
          .first();
        if (
          !pool ||
          !pool.verified_at ||
          Date.now() - new Date(pool.verified_at).getTime() > 120000
        )
          throw new CloudError(403, 'Workflow identity denied');
        const target = await trx('cloud_runner_artifacts')
          .where({ pool_id: pool.id })
          .first();
        if (!target) throw new CloudError(403, 'Workflow identity denied');
        const prefix = workflowScope(claims, pool, target),
          actor = { tenantRef: pool.tenant_ref, userRef: pool.user_ref };
        await workspaceAccess(this.store.db, actor, 'owner');
        const result = await this.artifacts.upload(
          actor,
          target.resource_id,
          target.bucket,
          `${prefix}/${filename}`,
          body,
        );
        await trx('cloud_admin_actions').insert({
          id: randomUUID(),
          actor_ref: actor.userRef,
          target_ref: actor.tenantRef,
          action: 'runner.artifacts.published',
          details: JSON.stringify({
            repository: pool.repository,
            runId: claims.run_id,
            ...result,
          }),
        });
        return result;
      });
    } finally {
      this.active--;
    }
  }
}
