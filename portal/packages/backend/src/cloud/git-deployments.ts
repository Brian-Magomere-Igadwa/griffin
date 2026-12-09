import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { tenantFluxGzip, githubKnownHosts } from './tenant-flux-assets';
import { CloudError, resourceId, type Owner } from './model';
import { workspaceAccess } from './workspaces';
import type { CloudStore } from './store';
import type { KubernetesConnection } from './kubernetes';
const exec = promisify(execFile);
export const deliveryNamespace = 'griffin-delivery';
const ns = deliveryNamespace;
type Connection = Pick<KubernetesConnection, 'get' | 'call'>;
type Connect = (id: string) => Promise<{ connection: Connection } | undefined>;
const base = `/api/v1/namespaces/${ns}`;
const sourceBase = `/apis/source.toolkit.fluxcd.io/v1/namespaces/${ns}/gitrepositories`;
const customBase = `/apis/kustomize.toolkit.fluxcd.io/v1/namespaces/${ns}/kustomizations`;
const helmBase = `/apis/helm.toolkit.fluxcd.io/v2/namespaces/${ns}/helmreleases`;
export function gitDeploymentInput(input: any) {
  if (
    !input ||
    Object.keys(input).some(
      k =>
        ![
          'name',
          'environmentId',
          'repository',
          'revision',
          'path',
          'mode',
          'namespace',
        ].includes(k),
    )
  )
    throw new CloudError(400, 'Unexpected Git deployment field');
  if (
    typeof input.name !== 'string' ||
    !/^[a-z][a-z0-9-]{1,29}$/.test(input.name)
  )
    throw new CloudError(400, 'Choose a 2–30 character lowercase project name');
  if (
    typeof input.environmentId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(input.environmentId)
  )
    throw new CloudError(400, 'Choose an environment');
  if (
    typeof input.repository !== 'string' ||
    !/^(https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.git$/.test(
      input.repository,
    ) ||
    input.repository.includes('..')
  )
    throw new CloudError(
      400,
      'Use an HTTPS or SSH GitHub repository URL ending in .git',
    );
  if (
    typeof input.revision !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(input.revision) ||
    input.revision.includes('..') ||
    input.revision.endsWith('/')
  )
    throw new CloudError(400, 'Invalid branch or commit');
  if (
    typeof input.path !== 'string' ||
    !/^(\.|[A-Za-z0-9_][A-Za-z0-9_./-]{0,199})$/.test(input.path) ||
    input.path.split('/').some((s: string) => s === '..' || !s)
  )
    throw new CloudError(400, 'Choose a relative repository directory');
  if (!['manifests', 'helm'].includes(input.mode))
    throw new CloudError(400, 'Choose manifests or Helm');
  if (
    typeof input.namespace !== 'string' ||
    !/^[a-z][a-z0-9-]{0,40}$/.test(input.namespace) ||
    input.namespace.startsWith('kube-') ||
    input.namespace === ns
  )
    throw new CloudError(400, 'Choose an application namespace');
  resourceId(input.environmentId);
  return {
    name: input.name,
    environmentId: input.environmentId,
    repository: input.repository,
    revision: input.revision,
    path: input.path,
    mode: input.mode,
    namespace: input.namespace,
  };
}
export function deliveryObjects(
  id: string,
  spec: ReturnType<typeof gitDeploymentInput>,
) {
  const name = 'git-' + id.replaceAll('-', ''),
    metadata = { name, namespace: ns, labels: { 'griffin.io/git-id': id } };
  const source = {
    apiVersion: 'source.toolkit.fluxcd.io/v1',
    kind: 'GitRepository',
    metadata,
    spec: {
      interval: '1m',
      timeout: '30s',
      url: spec.repository,
      ref: /^[a-f0-9]{40}$/.test(spec.revision)
        ? { commit: spec.revision }
        : { branch: spec.revision },
      ...(spec.repository.startsWith('ssh:') ? { secretRef: { name } } : {}),
    },
  };
  const application =
    spec.mode === 'helm'
      ? {
          apiVersion: 'helm.toolkit.fluxcd.io/v2',
          kind: 'HelmRelease',
          metadata,
          spec: {
            interval: '1m',
            timeout: '2m',
            releaseName: name,
            targetNamespace: spec.namespace,
            chart: {
              spec: {
                chart: spec.path,
                sourceRef: { kind: 'GitRepository', name },
                reconcileStrategy: 'Revision',
              },
            },
            install: { createNamespace: false, remediation: { retries: 1 } },
            upgrade: { remediation: { retries: 1 } },
          },
        }
      : {
          apiVersion: 'kustomize.toolkit.fluxcd.io/v1',
          kind: 'Kustomization',
          metadata,
          spec: {
            interval: '1m',
            timeout: '2m',
            path: spec.path === '.' ? './' : './' + spec.path,
            prune: false,
            wait: true,
            targetNamespace: spec.namespace,
            sourceRef: { kind: 'GitRepository', name },
          },
        };
  return { source, application };
}
export function tenantFluxObjects(environmentId: string) {
  const objects = JSON.parse(
    gunzipSync(Buffer.from(tenantFluxGzip, 'base64')).toString(),
  ) as any[];
  for (const o of objects) {
    if (o.kind === 'Namespace')
      o.metadata.annotations = {
        ...(o.metadata.annotations ?? {}),
        'griffin.io/environment-id': environmentId,
      };
    if (o.kind === 'Deployment') {
      delete o.spec.template.spec.priorityClassName;
      for (const c of o.spec.template.spec.containers) {
        c.resources = {
          requests: { cpu: '25m', memory: '64Mi', 'ephemeral-storage': '64Mi' },
          limits: {
            cpu: '100m',
            memory: o.metadata.name === 'helm-controller' ? '256Mi' : '192Mi',
            'ephemeral-storage': '512Mi',
          },
        };
      }
    }
  }
  return objects;
}
function objectPath(o: any) {
  const plural: Record<string, string> = {
    Namespace: 'namespaces',
    NetworkPolicy: 'networkpolicies',
    ResourceQuota: 'resourcequotas',
    ClusterRole: 'clusterroles',
    ClusterRoleBinding: 'clusterrolebindings',
    Role: 'roles',
    RoleBinding: 'rolebindings',
    CustomResourceDefinition: 'customresourcedefinitions',
    ServiceAccount: 'serviceaccounts',
    Service: 'services',
    Deployment: 'deployments',
  };
  if (!plural[o.kind]) throw new Error('Unexpected Flux bootstrap kind');
  return (
    (o.apiVersion === 'v1' ? '/api/v1' : '/apis/' + o.apiVersion) +
    (o.metadata.namespace ? '/namespaces/' + o.metadata.namespace : '') +
    '/' +
    plural[o.kind] +
    '/' +
    o.metadata.name
  );
}
export class GitDeployments {
  private readonly store: CloudStore;
  private readonly connect: Connect;
  private readonly prepareNamespace?: (
    tenant: string,
    environment: string,
    namespace: string,
  ) => Promise<void>;
  constructor(
    store: CloudStore,
    connect: Connect,
    prepareNamespace?: (
      tenant: string,
      environment: string,
      namespace: string,
    ) => Promise<void>,
  ) {
    this.store = store;
    this.connect = connect;
    this.prepareNamespace = prepareNamespace;
  }
  async migrate() {
    await this.store.db.raw(`CREATE TABLE IF NOT EXISTS cloud_git_deployments (
    id uuid PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref),
    environment_id uuid NOT NULL REFERENCES cloud_resources(id), name text NOT NULL,
    spec jsonb NOT NULL, desired text NOT NULL DEFAULT 'Active', phase text NOT NULL DEFAULT 'Queued',
    public_key text, message text, revision text, created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());`);
  }
  private async owned(owner: Owner, id: string) {
    const row = await this.store
      .db('cloud_git_deployments')
      .where({ id, tenant_ref: owner.tenantRef })
      .first();
    if (!row) throw new CloudError(404, 'Git deployment not found');
    return row;
  }
  async inventory(owner: Owner) {
    await workspaceAccess(this.store.db, owner);
    return {
      deployments: await this.store
        .db('cloud_git_deployments')
        .where({ tenant_ref: owner.tenantRef })
        .select(
          'id',
          'environment_id',
          'name',
          'spec',
          'desired',
          'phase',
          'public_key',
          'message',
          'revision',
          'updated_at',
        )
        .orderBy('created_at', 'desc')
        .limit(40),
    };
  }
  async create(owner: Owner, input: any) {
    await workspaceAccess(this.store.db, owner, 'owner');
    const spec = gitDeploymentInput(input);
    await this.store.ensureTenant(owner);
    const env = await this.store.get(owner, spec.environmentId);
    if (env.kind !== 'environment' || env.phase !== 'Ready')
      throw new CloudError(409, 'Choose a Ready environment');
    return this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        'git-admission:' + owner.tenantRef,
      ]);
      const all = await trx('cloud_git_deployments').where({
        environment_id: env.id,
      });
      if (
        all.length >= 20 ||
        all.filter(r => r.desired !== 'Disconnected').length >= 2
      )
        throw new CloudError(
          409,
          'Two active Git deployments per environment are supported',
        );
      const id = randomUUID();
      await trx('cloud_git_deployments').insert({
        id,
        tenant_ref: owner.tenantRef,
        environment_id: env.id,
        name: spec.name,
        spec: JSON.stringify(spec),
      });
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'GitDeploymentCreated',
        details: JSON.stringify({
          id,
          environment: env.id,
          repository: spec.repository,
        }),
      });
      return { id, phase: 'Queued' };
    });
  }
  async action(owner: Owner, id: string, action: string) {
    await workspaceAccess(this.store.db, owner, 'owner');
    if (!['sync', 'pause', 'resume', 'disconnect'].includes(action))
      throw new CloudError(400, 'Unknown Git operation');
    return this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        'git-project:' + id,
      ]);
      const row = await this.owned(owner, id);
      if (row.desired === 'Disconnected')
        throw new CloudError(409, 'Create a new deployment to reconnect');
      if (action === 'sync') {
        const guest = await this.connect(row.environment_id);
        if (!guest) throw new CloudError(503, 'Environment API unavailable');
        const objects = deliveryObjects(id, row.spec),
          now = new Date().toISOString();
        for (const [path, obj] of [
          [sourceBase, objects.source],
          [
            row.spec.mode === 'helm' ? helmBase : customBase,
            objects.application,
          ],
        ] as const) {
          const existing = await guest.connection.get(
            path + '/' + obj.metadata.name,
          );
          if (!existing)
            throw new CloudError(409, 'Git controller is still preparing');
          await guest.connection.call(
            'PATCH',
            path + '/' + obj.metadata.name,
            {
              metadata: {
                annotations: { 'reconcile.fluxcd.io/requestedAt': now },
              },
            },
            'application/merge-patch+json',
          );
        }
      } else
        await trx('cloud_git_deployments')
          .where({ id })
          .update({
            desired:
              action === 'pause'
                ? 'Paused'
                : action === 'resume'
                ? 'Active'
                : 'Disconnected',
            phase: 'Queued',
            updated_at: trx.fn.now(),
          });
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'GitDeployment-' + action,
        details: JSON.stringify({ id }),
      });
      return { phase: 'Queued' };
    });
  }
  private async bootstrap(connection: Connection, environment: string) {
    const existing = await connection.get('/api/v1/namespaces/' + ns);
    if (
      existing &&
      existing.metadata.annotations?.['griffin.io/environment-id'] !==
        environment
    )
      throw new CloudError(
        409,
        'Reserved delivery namespace already exists; ask an administrator',
      );
    const marker = await connection.get(base + '/configmaps/griffin-engine');
    if (marker?.data?.version === '2.10.0-profile-1') return;
    for (const o of tenantFluxObjects(environment))
      await connection.call(
        'PATCH',
        objectPath(o) + '?fieldManager=griffin-git',
        o,
        'application/apply-patch+yaml',
      );
    await connection.call(
      'PATCH',
      base + '/configmaps/griffin-engine?fieldManager=griffin-git',
      {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: 'griffin-engine', namespace: ns },
        data: { version: '2.10.0-profile-1' },
      },
      'application/apply-patch+yaml',
    );
  }
  private async credentials(connection: Connection, id: string) {
    const name = 'git-' + id.replaceAll('-', ''),
      path = base + '/secrets/' + name;
    const existing = await connection.get(path);
    if (existing) {
      if (existing.metadata.labels?.['griffin.io/git-id'] !== id)
        throw new Error('Git credential identity mismatch');
      return Buffer.from(existing.data['identity.pub'], 'base64').toString();
    }
    const dir = await mkdtemp(join(tmpdir(), 'griffin-git-key-'));
    try {
      const file = join(dir, 'identity');
      await exec(
        'ssh-keygen',
        [
          '-q',
          '-t',
          'ed25519',
          '-N',
          '',
          '-C',
          'griffin-git-' + id,
          '-f',
          file,
        ],
        { timeout: 10000 },
      );
      const [identity, publicKey] = await Promise.all([
        readFile(file, 'utf8'),
        readFile(file + '.pub', 'utf8'),
      ]);
      await connection.call('POST', base + '/secrets', {
        apiVersion: 'v1',
        kind: 'Secret',
        metadata: { name, namespace: ns, labels: { 'griffin.io/git-id': id } },
        type: 'Opaque',
        stringData: {
          identity,
          'identity.pub': publicKey,
          known_hosts: githubKnownHosts,
        },
      });
      return publicKey;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  async reconcile() {
    const rows = await this.store
      .db('cloud_git_deployments')
      .whereNot('phase', 'Disconnected')
      .orderBy('created_at')
      .limit(40);
    for (const row of rows)
      await this.store.db.transaction(async trx => {
        const result = await trx.raw(
          'SELECT pg_try_advisory_xact_lock(hashtextextended(?,0)) AS locked',
          ['git-project:' + row.id],
        );
        if (!result.rows[0].locked) return;
        const current = await trx('cloud_git_deployments')
          .where({ id: row.id })
          .first();
        if (!current) return;
        try {
          const env = await trx('cloud_resources')
            .where({
              id: current.environment_id,
              tenant_ref: current.tenant_ref,
              kind: 'environment',
            })
            .first();
          if (!env || env.phase !== 'Ready')
            throw new CloudError(409, 'Environment is not Ready');
          const guest = await this.connect(env.id);
          if (!guest) throw new CloudError(503, 'Environment API unavailable');
          const c = guest.connection;
          const objects = deliveryObjects(current.id, current.spec),
            name = objects.source.metadata.name,
            path = current.spec.mode === 'helm' ? helmBase : customBase;
          if (current.desired === 'Disconnected') {
            const app = await c.get(path + '/' + name);
            if (app) {
              if (current.spec.mode === 'helm')
                await c.call(
                  'PATCH',
                  path + '/' + name,
                  { spec: { suspend: true } },
                  'application/merge-patch+json',
                );
              else await c.call('DELETE', path + '/' + name);
            }
            if (await c.get(sourceBase + '/' + name))
              await c.call('DELETE', sourceBase + '/' + name);
            if (await c.get(base + '/secrets/' + name))
              await c.call('DELETE', base + '/secrets/' + name);
            await trx('cloud_git_deployments')
              .where({ id: current.id })
              .update({
                phase: 'Disconnected',
                message:
                  'Git disconnected; workloads retained. Remove the deploy key from GitHub to revoke remote access.',
                updated_at: trx.fn.now(),
              });
            return;
          }
          await this.bootstrap(c, env.id);
          let publicKey = current.public_key;
          if (current.spec.repository.startsWith('ssh:'))
            publicKey = await this.credentials(c, current.id);
          const target = await c.get(
            '/api/v1/namespaces/' + current.spec.namespace,
          );
          if (!target)
            await c.call('POST', '/api/v1/namespaces', {
              apiVersion: 'v1',
              kind: 'Namespace',
              metadata: { name: current.spec.namespace },
            });
          if (this.prepareNamespace)
            await this.prepareNamespace(
              current.tenant_ref,
              env.id,
              current.spec.namespace,
            );
          const paused = current.desired === 'Paused';
          for (const [p, o] of [
            [sourceBase, objects.source],
            [path, objects.application],
          ] as const) {
            const prior = await c.get(p + '/' + name);
            if (
              prior &&
              prior.metadata.labels?.['griffin.io/git-id'] !== current.id
            )
              throw new Error('Git object identity mismatch');
            if (!prior)
              await c.call('POST', p, {
                ...o,
                spec: { ...o.spec, suspend: paused },
              });
            else if (Boolean(prior.spec.suspend) !== paused)
              await c.call(
                'PATCH',
                p + '/' + name,
                { spec: { suspend: paused } },
                'application/merge-patch+json',
              );
          }
          const [source, app] = await Promise.all([
            c.get(sourceBase + '/' + name),
            c.get(path + '/' + name),
          ]);
          const sourceReady = source?.status?.conditions?.find(
              (v: any) => v.type === 'Ready',
            ),
            appReady = app?.status?.conditions?.find(
              (v: any) => v.type === 'Ready',
            );
          const phase = paused
            ? 'Paused'
            : sourceReady?.status === 'True' && appReady?.status === 'True'
            ? 'Ready'
            : 'Reconciling';
          const reason = String(
            sourceReady?.status !== 'True'
              ? sourceReady?.reason ?? 'PreparingSource'
              : appReady?.reason ?? 'PreparingWorkloads',
          )
            .replace(/[^A-Za-z0-9 _-]/g, '')
            .slice(0, 100);
          await trx('cloud_git_deployments')
            .where({ id: current.id })
            .update({
              phase,
              public_key: publicKey,
              message: phase === 'Ready' ? null : reason,
              revision:
                String(source?.status?.artifact?.revision ?? '').slice(
                  0,
                  200,
                ) || null,
              updated_at: trx.fn.now(),
            });
        } catch (e) {
          await trx('cloud_git_deployments')
            .where({ id: row.id })
            .update({
              phase: 'Attention',
              message:
                e instanceof CloudError
                  ? e.message
                  : 'Git engine is preparing or needs capacity; retrying. Inspect your environment controller events.',
              updated_at: trx.fn.now(),
            });
        }
      });
  }
}
