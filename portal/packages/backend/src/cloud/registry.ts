import { workspaceAccess } from './workspaces';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { CloudError, type Owner } from './model';
import type { CloudStore } from './store';
import { guestConnection, type KubernetesConnection } from './kubernetes';
import {
  registryHost,
  registryProject,
  ownedRegistryRepository,
} from './registry-scope';
export {
  registryHost,
  registryProject,
  ownedRegistryRepository,
} from './registry-scope';
import { RegistryCleanup } from './registry-cleanup';
export function registryScanSummary(artifact: any) {
  const overview = Object.values(artifact.scan_overview ?? {})[0] as any;
  return {
    digest: artifact.digest,
    tags: (artifact.tags ?? []).slice(0, 10).map((t: any) => String(t.name)),
    size: artifact.size,
    pushedAt: artifact.push_time,
    scan: {
      status: overview?.scan_status ?? 'Not scanned',
      severity: overview?.severity ?? null,
      total: overview?.summary?.total ?? null,
      counts: overview?.summary?.summary ?? {},
      finishedAt: overview?.end_time ?? null,
    },
  };
}
const base = '/api/v1/namespaces/physical-registry/secrets';
export class PrivateRegistry {
  private readonly store: CloudStore;
  private readonly host: KubernetesConnection;
  constructor(store: CloudStore, host: KubernetesConnection) {
    this.store = store;
    this.host = host;
  }
  async cleanup(owner: Owner, input: unknown, apply = false) {
    const cleanup = new RegistryCleanup(this.store, this.call.bind(this), id =>
      guestConnection(this.host, id),
    );
    return apply ? cleanup.apply(owner, input) : cleanup.preview(owner, input);
  }
  async migrate() {
    await this.store.db
      .raw(`CREATE TABLE IF NOT EXISTS cloud_registry_push_state (
      tenant_ref text PRIMARY KEY REFERENCES cloud_tenants(tenant_ref),
      secret_suffix text, revoked boolean NOT NULL DEFAULT false,
      retired_ids jsonb NOT NULL DEFAULT '[]', updated_at timestamptz NOT NULL DEFAULT now())`);
    await this.store.db
      .raw(`CREATE TABLE IF NOT EXISTS cloud_registry_pull_state (
      tenant_ref text PRIMARY KEY REFERENCES cloud_tenants(tenant_ref), secret_suffix text NOT NULL,
      retired_ids jsonb NOT NULL DEFAULT '[]', updated_at timestamptz NOT NULL DEFAULT now())`);
  }
  private async pullState(tenant: string, original: any) {
    const row = await this.store
      .db('cloud_registry_pull_state')
      .where({ tenant_ref: tenant })
      .first();
    if (!row) return { robot: original.pull, row: undefined };
    if (
      typeof row.secret_suffix !== 'string' ||
      !/^-pull-[a-f0-9]{32}$/.test(row.secret_suffix)
    )
      throw new CloudError(
        409,
        'Pull credential state needs operator recovery',
      );
    const saved = await this.state(tenant, row.secret_suffix);
    if (!saved?.robot)
      throw new CloudError(
        409,
        'Pull credential state needs operator recovery',
      );
    return { robot: saved.robot, row };
  }
  private async syncPull(tenant: string) {
    const environments = await this.store
      .db('cloud_resources')
      .where({ tenant_ref: tenant, kind: 'environment' })
      .whereNot({ phase: 'Deleted' });
    for (const environment of environments) {
      const guest = await guestConnection(this.host, environment.id);
      if (!guest)
        throw new CloudError(
          503,
          'An environment is unavailable; old pull access is retained. Retry renewal.',
        );
      // Only existing, platform-owned Secrets are renewed. Never alter tenant-created credentials.
      let continuation = '';
      let pages = 0;
      do {
        if (++pages > 10)
          throw new CloudError(
            409,
            'Namespace inventory exceeds renewal limit',
          );
        const namespaces = await guest.connection.get(
          '/api/v1/namespaces?limit=100' +
            (continuation
              ? '&continue=' + encodeURIComponent(continuation)
              : ''),
        );
        for (const namespace of namespaces?.items ?? []) {
          const name = namespace.metadata.name;
          const secret = await guest.connection.get(
            `/api/v1/namespaces/${name}/secrets/homelab-registry`,
          );
          if (
            secret?.metadata?.annotations?.['homelab-cloud/tenant-ref'] ===
            tenant
          )
            await this.connect(tenant, environment.id, name);
        }
        continuation = namespaces?.metadata?.continue ?? '';
      } while (continuation);
    }
  }
  async renewPull(owner: Owner) {
    await workspaceAccess(this.store.db, owner, 'owner');
    await this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        `registry:${owner.tenantRef}`,
      ]);
      const original = await this.state(owner.tenantRef);
      if (!original)
        throw new CloudError(404, 'Enable the private registry first');
      let current = await this.pullState(owner.tenantRef, original);
      if (!current.row?.retired_ids?.length) {
        const suffix = '-pull-' + randomUUID().replaceAll('-', '');
        const project = registryProject(owner.tenantRef);
        const robot = await this.call('POST', '/robots', {
          name: 'pull-' + suffix.slice(-12),
          description: 'Workspace application pull credential',
          duration: 90,
          level: 'project',
          permissions: [
            {
              kind: 'project',
              namespace: project,
              access: [
                { resource: 'repository', action: 'pull', effect: 'allow' },
              ],
            },
          ],
        });
        try {
          await this.save(owner.tenantRef, suffix, { project, robot });
        } catch (e) {
          await this.call('DELETE', `/robots/${robot.id}`).catch(
            () => undefined,
          );
          throw e;
        }
        // Persist before propagation so future deployments use the replacement.
        await this.store
          .db('cloud_registry_pull_state')
          .insert({
            tenant_ref: owner.tenantRef,
            secret_suffix: suffix,
            retired_ids: JSON.stringify([current.robot.id]),
          })
          .onConflict('tenant_ref')
          .merge({
            secret_suffix: suffix,
            retired_ids: JSON.stringify([current.robot.id]),
            updated_at: this.store.db.fn.now(),
          });
        current = await this.pullState(owner.tenantRef, original);
      }
      await this.syncPull(owner.tenantRef);
      // Revoke only after every reachable owned environment received the new credential.
      for (const id of current.row.retired_ids) {
        if (!Number.isSafeInteger(id) || id <= 0)
          throw new CloudError(409, 'Invalid pull cleanup state');
        try {
          await this.call('DELETE', `/robots/${id}`);
        } catch (e) {
          if (!(e instanceof CloudError && e.status === 404))
            throw new CloudError(
              503,
              'Pull renewal applied; old credential revocation is pending. Retry renewal.',
            );
        }
        await this.store
          .db('cloud_registry_pull_state')
          .where({ tenant_ref: owner.tenantRef })
          .update({
            retired_ids: JSON.stringify(
              current.row.retired_ids.filter((x: number) => x !== id),
            ),
            updated_at: this.store.db.fn.now(),
          });
      }
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'RegistryPullRenewed',
        details: JSON.stringify({ project: original.project }),
      });
    });
    return this.inventory(owner);
  }
  private async pushState(tenant: string, original: any) {
    const row = await this.store
      .db('cloud_registry_push_state')
      .where({ tenant_ref: tenant })
      .first();
    if (!row) return { robot: original.push, row: undefined };
    if (row.revoked) return { robot: null, row };
    if (
      typeof row.secret_suffix !== 'string' ||
      !/^\-push-[a-f0-9]{32}$/.test(row.secret_suffix)
    )
      throw new CloudError(
        409,
        'Registry credential state needs operator recovery',
      );
    const saved = await this.state(tenant, row.secret_suffix);
    if (!saved?.robot)
      throw new CloudError(
        409,
        'Registry credential state needs operator recovery',
      );
    return { robot: saved.robot, row };
  }
  private async retire(tenant: string, ids: number[]) {
    let remaining = [...ids];
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new CloudError(409, 'Invalid registry cleanup state');
      try {
        await this.call('DELETE', `/robots/${id}`);
      } catch (e) {
        if (!(e instanceof CloudError && e.status === 404)) break;
      }
      remaining = remaining.filter(x => x !== id);
      await this.store
        .db('cloud_registry_push_state')
        .where({ tenant_ref: tenant })
        .update({
          retired_ids: JSON.stringify(remaining),
          updated_at: this.store.db.fn.now(),
        });
    }
    return remaining;
  }
  async managePush(owner: Owner, action: 'rotate' | 'revoke' | 'retry') {
    await workspaceAccess(this.store.db, owner, 'owner');
    await this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        `registry:${owner.tenantRef}`,
      ]);
      const original = await this.state(owner.tenantRef);
      if (!original)
        throw new CloudError(404, 'Enable the private registry first');
      const current = await this.pushState(owner.tenantRef, original);
      if (
        current.row?.retired_ids?.length &&
        (await this.retire(owner.tenantRef, current.row.retired_ids)).length
      )
        throw new CloudError(
          409,
          'Previous credential revocation is pending; retry before changing credentials',
        );
      if (action === 'retry' || (action === 'revoke' && !current.robot)) return;
      let suffix: string | null = null;
      if (action === 'rotate') {
        suffix = '-push-' + randomUUID().replaceAll('-', '');
        const project = registryProject(owner.tenantRef);
        const robot = await this.call('POST', '/robots', {
          name: 'push-' + suffix.slice(-12),
          description: 'Workspace push credential',
          duration: 90,
          level: 'project',
          permissions: [
            {
              kind: 'project',
              namespace: project,
              access: ['pull', 'push'].map(a => ({
                resource: 'repository',
                action: a,
                effect: 'allow',
              })),
            },
          ],
        });
        try {
          await this.save(owner.tenantRef, suffix, { project, robot });
        } catch (e) {
          await this.call('DELETE', `/robots/${robot.id}`).catch(
            () => undefined,
          );
          throw e;
        }
      }
      const retired = current.robot ? [current.robot.id] : [];
      // Persist the new pointer BEFORE remote revocation. Outer transaction holds
      // only the advisory lock; these writes survive a later Harbor outage.
      await this.store
        .db('cloud_registry_push_state')
        .insert({
          tenant_ref: owner.tenantRef,
          secret_suffix: suffix,
          revoked: action === 'revoke',
          retired_ids: JSON.stringify(retired),
        })
        .onConflict('tenant_ref')
        .merge({
          secret_suffix: suffix,
          revoked: action === 'revoke',
          retired_ids: JSON.stringify(retired),
          updated_at: this.store.db.fn.now(),
        });
      await this.retire(owner.tenantRef, retired);
      await this.store.db('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action:
          action === 'rotate' ? 'RegistryPushRotated' : 'RegistryPushRevoked',
        details: JSON.stringify({ project: original.project }),
      });
    });
    return this.inventory(owner);
  }
  private async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<any> {
    const [username, password] = await Promise.all(
      ['username', 'password'].map(key =>
        readFile(`/etc/homelab-cloud/registry/${key}`, 'utf8').then(value =>
          value.trim(),
        ),
      ),
    );
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        {
          hostname: 'harbor-core.physical-registry.svc',
          port: 80,
          path: `/api/v2.0${path}`,
          method,
          timeout: 15000,
          headers: {
            Authorization: `Basic ${Buffer.from(
              `${username}:${password}`,
            ).toString('base64')}`,
            ...(payload
              ? {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(payload),
                }
              : {}),
          },
        },
        res => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', chunk => {
            size += chunk.length;
            if (size > 1024 * 1024) req.destroy();
            else chunks.push(chunk);
          });
          res.on('end', () => {
            if ((res.statusCode ?? 500) >= 300) {
              reject(
                new CloudError(
                  res.statusCode === 404 ? 404 : 503,
                  'Private registry request failed',
                ),
              );
              return;
            }
            try {
              const text = Buffer.concat(chunks).toString();
              resolve(text ? JSON.parse(text) : null);
            } catch {
              reject(new CloudError(503, 'Invalid registry response'));
            }
          });
        },
      );
      req.on('timeout', () => req.destroy());
      req.on('error', () =>
        reject(new CloudError(503, 'Private registry is unavailable')),
      );
      req.end(payload);
    });
  }
  private async state(tenant: string, suffix = '') {
    const project = registryProject(tenant);
    const secret = await this.host.get(
      `${base}/workspace-${project.slice(2)}${suffix}`,
    );
    if (!secret) return undefined;
    if (secret.metadata?.annotations?.['homelab-cloud/tenant-ref'] !== tenant)
      throw new CloudError(409, 'Registry ownership mismatch');
    const state = JSON.parse(
      Buffer.from(secret.data.state, 'base64').toString(),
    );
    if (state.project !== project)
      throw new CloudError(409, 'Registry project mismatch');
    return state;
  }
  private async save(tenant: string, suffix: string, state: any) {
    const project = registryProject(tenant);
    await this.host.call('POST', base, {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: {
        name: `workspace-${project.slice(2)}${suffix}`,
        annotations: { 'homelab-cloud/tenant-ref': tenant },
      },
      type: 'Opaque',
      data: { state: Buffer.from(JSON.stringify(state)).toString('base64') },
    });
  }
  async inventory(owner: Owner) {
    const project = registryProject(owner.tenantRef),
      state = await this.state(owner.tenantRef);
    if (!state) return { enabled: false, host: registryHost, project };
    const push = await this.pushState(owner.tenantRef, state);
    const pull = await this.pullState(owner.tenantRef, state);
    const repositories = await this.call(
      'GET',
      `/projects/${project}/repositories?page_size=100`,
    );
    return {
      enabled: true,
      host: registryHost,
      project,
      quotaBytes: 1073741824,
      pushCredential: {
        revoked: !push.robot,
        expiresAt: push.robot?.expires_at ?? null,
        revocationPending: Boolean(push.row?.retired_ids?.length),
      },
      pullCredential: {
        expiresAt: pull.robot?.expires_at ?? null,
        renewalPending: Boolean(pull.row?.retired_ids?.length),
      },
      repositories: repositories.map((r: any) => ({
        name: r.name,
        artifacts: r.artifact_count,
        pushedAt: r.update_time,
      })),
    };
  }
  async enable(owner: Owner) {
    await this.store.ensureTenant(owner);
    await this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
        `registry:${owner.tenantRef}`,
      ]);
      if (await this.state(owner.tenantRef)) return;
      const project = registryProject(owner.tenantRef);
      let pending = await this.state(owner.tenantRef, '-pending');
      let existing = await this.call('GET', `/projects?name=${project}`);
      if (!pending) {
        if (existing.some((p: any) => p.name === project))
          throw new CloudError(
            409,
            'Registry project exists without its ownership marker; administrator recovery required',
          );
        // Persist ownership before any Harbor write so a partial attempt can resume.
        await this.save(owner.tenantRef, '-pending', { project });
        pending = { project };
      }
      if (!existing.some((p: any) => p.name === project)) {
        await this.call('POST', '/projects', {
          project_name: project,
          public: false,
          storage_limit: 1073741824,
          metadata: { public: 'false', auto_scan: 'false' },
        });
        existing = await this.call('GET', `/projects?name=${project}`);
      }
      if (
        !existing.some(
          (p: any) => p.name === project && p.metadata?.public !== 'true',
        )
      )
        throw new CloudError(
          409,
          'Owned private registry project is unavailable',
        );
      const robots: any[] = [];
      for (const [name, actions] of [
        ['push', ['pull', 'push']],
        ['pull', ['pull']],
      ] as const) {
        let saved = await this.state(owner.tenantRef, `-${name}`);
        if (!saved) {
          const robot = await this.call('POST', '/robots', {
            name,
            description: `Homelab ${name} robot`,
            duration: 90,
            level: 'project',
            permissions: [
              {
                kind: 'project',
                namespace: project,
                access: actions.map(action => ({
                  resource: 'repository',
                  action,
                  effect: 'allow',
                })),
              },
            ],
          });
          try {
            await this.save(owner.tenantRef, `-${name}`, { project, robot });
          } catch (error) {
            await this.call('DELETE', `/robots/${robot.id}`).catch(
              () => undefined,
            );
            throw error;
          }
          saved = { project, robot };
        }
        robots.push(saved.robot);
      }
      await this.save(owner.tenantRef, '', {
        project,
        push: robots[0],
        pull: robots[1],
      });
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'RegistryEnabled',
        details: JSON.stringify({ project }),
        created_at: new Date(),
      });
    });
    return this.inventory(owner);
  }
  private async artifactScope(
    owner: Owner,
    repository: unknown,
    digest?: unknown,
  ) {
    await workspaceAccess(this.store.db, owner, 'owner');
    const scope = ownedRegistryRepository(owner.tenantRef, repository);
    if (!(await this.state(owner.tenantRef)))
      throw new CloudError(404, 'Enable the private registry first');
    if (
      digest !== undefined &&
      (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest))
    )
      throw new CloudError(400, 'Choose an immutable image digest');
    return (
      scope.path +
      (digest !== undefined ? '/' + encodeURIComponent(digest as string) : '')
    );
  }
  async artifacts(owner: Owner, repository: unknown) {
    const path = await this.artifactScope(owner, repository);
    const items = await this.call(
      'GET',
      path + '?page_size=20&with_scan_overview=true&with_tag=true',
    );
    if (!Array.isArray(items))
      throw new CloudError(503, 'Image inventory unavailable');
    return {
      artifacts: items.map(registryScanSummary),
      policy: 'Advisory: scans do not block deployments',
      limit: 20,
    };
  }
  async scan(owner: Owner, input: any) {
    if (!input || Object.keys(input).sort().join(',') !== 'digest,repository')
      throw new CloudError(400, 'Choose a repository and image digest');
    const path = await this.artifactScope(
      owner,
      input.repository,
      input.digest,
    );
    await this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        'registry-scan-capacity',
      ]);
      const recent = await trx('cloud_admin_actions')
        .where({ action: 'RegistryScanRequested' })
        .where('created_at', '>', new Date(Date.now() - 60000))
        .count('* as n')
        .first();
      if (Number(recent?.n) > 0)
        throw new CloudError(
          429,
          'One platform scan per minute is allowed; retry shortly',
        );
      const image = await this.call('GET', path + '?with_scan_overview=true');
      if (
        ['Pending', 'Running', 'Scheduled'].includes(
          registryScanSummary(image).scan.status,
        )
      )
        throw new CloudError(
          409,
          'This image scan is already queued or running',
        );
      await this.call('POST', path + '/scan');
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'RegistryScanRequested',
        details: JSON.stringify({
          repository: input.repository,
          digest: input.digest,
        }),
      });
    });
    return { state: 'Queued' };
  }
  async findings(owner: Owner, repository: unknown, digest: unknown) {
    const path = await this.artifactScope(owner, repository, digest);
    const report = await this.call('GET', path + '/additions/vulnerabilities');
    const data = Object.values(report ?? {}).find((x: any) =>
      Array.isArray(x?.vulnerabilities),
    ) as any;
    if (!data)
      throw new CloudError(
        409,
        'No completed vulnerability report is available',
      );
    return {
      total: data.vulnerabilities.length,
      limit: 100,
      findings: data.vulnerabilities.slice(0, 100).map((v: any) => ({
        id: String(v.id ?? ''),
        severity: String(v.severity ?? 'Unknown'),
        package: String(v.package ?? ''),
        version: String(v.version ?? ''),
        fixVersion: String(v.fix_version ?? 'No fix reported'),
      })),
    };
  }
  async credentials(owner: Owner) {
    const state = await this.state(owner.tenantRef);
    if (!state) throw new CloudError(404, 'Enable the private registry first');
    const { robot } = await this.pushState(owner.tenantRef, state);
    if (!robot)
      throw new CloudError(
        409,
        'Push access is revoked; create a new credential first',
      );
    return {
      host: registryHost,
      project: state.project,
      username: robot.name,
      password: robot.secret,
      expiresAt: robot.expires_at,
    };
  }
  async prepareNamespace(
    tenant: string,
    environment: string,
    namespace: string,
  ) {
    if (await this.state(tenant))
      await this.connect(tenant, environment, namespace);
  }
  async connect(tenant: string, environment: string, namespace = 'default') {
    const state = await this.state(tenant);
    if (!state) throw new CloudError(409, 'Enable your private registry first');
    const guest = await guestConnection(this.host, environment);
    if (!guest) throw new CloudError(503, 'Environment API is unavailable');
    if (!/^[a-z](?:[a-z0-9-]{0,39}[a-z0-9])?$/.test(namespace))
      throw new CloudError(400, 'Invalid registry namespace');
    const path = `/api/v1/namespaces/${namespace}/secrets/homelab-registry`;
    const existing = await guest.connection.get(path);
    if (
      existing &&
      existing.metadata.annotations?.['homelab-cloud/tenant-ref'] !== tenant
    )
      throw new CloudError(
        409,
        'Choose a namespace without an unmanaged homelab-registry Secret',
      );
    const { robot: pull } = await this.pullState(tenant, state);
    const auth = Buffer.from(`${pull.name}:${pull.secret}`).toString('base64');
    const secret = {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: {
        name: 'homelab-registry',
        annotations: { 'homelab-cloud/tenant-ref': tenant },
        ...(existing
          ? { resourceVersion: existing.metadata.resourceVersion }
          : {}),
      },
      type: 'kubernetes.io/dockerconfigjson',
      data: {
        '.dockerconfigjson': Buffer.from(
          JSON.stringify({ auths: { [registryHost]: { auth } } }),
        ).toString('base64'),
      },
    };
    if (
      existing?.data?.['.dockerconfigjson'] ===
        secret.data['.dockerconfigjson'] &&
      existing.metadata.annotations?.['homelab-cloud/tenant-ref'] === tenant
    )
      return;
    await guest.connection.call(
      existing ? 'PUT' : 'POST',
      existing ? path : `/api/v1/namespaces/${namespace}/secrets`,
      secret,
    );
  }
}
