import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { CloudError, type Owner } from './model';
import type { CloudStore } from './store';
import type { KubernetesConnection } from './kubernetes';
import { workspaceAccess } from './workspaces';
import {
  authorizationUrl,
  digest,
  nonce,
  seal,
  unseal,
  githubRequest,
  eligibleRepository,
  tenantRunnerAppId,
  runnerCallbackPath,
} from './runner-github';
const ns = 'physical-tenant-runners',
  core = `/api/v1/namespaces/${ns}`,
  arc = `/apis/actions.github.com/v1alpha1/namespaces/${ns}`;
const cfgPath = '/etc/homelab-cloud/tenant-runners';
type GitHubCall = typeof githubRequest;
export class TenantRunners {
  private readonly store: CloudStore;
  private readonly host: KubernetesConnection;
  private readonly origin: string;
  private readonly github: GitHubCall;
  constructor(
    store: CloudStore,
    host: KubernetesConnection,
    origin: string,
    github: GitHubCall = githubRequest,
  ) {
    const url = new URL(origin);
    if (
      url.protocol !== 'https:' ||
      url.pathname !== '/' ||
      url.username ||
      url.password
    )
      throw new Error('Tenant runners require the canonical HTTPS origin');
    this.store = store;
    this.host = host;
    this.origin = url.origin;
    this.github = github;
  }
  async migrate() {
    await this.store.db.raw(`
 CREATE TABLE IF NOT EXISTS cloud_runner_oauth (state_hash text PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref), user_ref text NOT NULL, verifier text NOT NULL, expires_at timestamptz NOT NULL);
 CREATE TABLE IF NOT EXISTS cloud_runner_connections (tenant_ref text PRIMARY KEY REFERENCES cloud_tenants(tenant_ref), user_ref text NOT NULL, github_id text NOT NULL, login text NOT NULL, encrypted_token text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS cloud_runner_pools (id uuid PRIMARY KEY, tenant_ref text NOT NULL UNIQUE REFERENCES cloud_tenants(tenant_ref), user_ref text NOT NULL, repository_id text NOT NULL UNIQUE, repository text NOT NULL, installation_id text NOT NULL, state text NOT NULL, message text, verified_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now());
 `);
  }
  private async config() {
    const [raw, key] = await Promise.all([
      readFile(cfgPath + '/oauth.json', 'utf8'),
      readFile(cfgPath + '/encryption-key'),
    ]);
    const config = JSON.parse(raw);
    if (
      config.app_id !== tenantRunnerAppId ||
      typeof config.client_id !== 'string' ||
      !config.client_secret ||
      key.length !== 32
    )
      throw new CloudError(503, 'Tenant GitHub integration is unavailable');
    return { ...config, key };
  }
  private context(actor: Owner) {
    return actor.tenantRef + '|' + actor.userRef;
  }
  private async serialize<T>(tenant: string, action: () => Promise<T>) {
    return this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        'runner-worker:' + tenant,
      ]);
      return action();
    });
  }
  private async audit(actor: Owner, action: string, details: object) {
    await this.store.db('cloud_admin_actions').insert({
      id: randomUUID(),
      actor_ref: actor.userRef,
      target_ref: actor.tenantRef,
      action,
      details: JSON.stringify(details),
    });
  }
  async start(actor: Owner) {
    await workspaceAccess(this.store.db, actor, 'owner');
    await this.store.ensureTenant(actor);
    const config = await this.config(),
      state = nonce(),
      verifier = nonce();
    await this.store
      .db('cloud_runner_oauth')
      .where('expires_at', '<', this.store.db.fn.now())
      .del();
    await this.store
      .db('cloud_runner_oauth')
      .where({ tenant_ref: actor.tenantRef, user_ref: actor.userRef })
      .del();
    await this.store.db('cloud_runner_oauth').insert({
      state_hash: digest(state),
      tenant_ref: actor.tenantRef,
      user_ref: actor.userRef,
      verifier: seal(verifier, config.key, this.context(actor)),
      expires_at: new Date(Date.now() + 600000),
    });
    return {
      state,
      url: authorizationUrl(config.client_id, this.origin, state, verifier),
    };
  }
  async callback(state: unknown, cookie: unknown, code: unknown) {
    if (
      typeof state !== 'string' ||
      !/^[-\w]{43}$/.test(state) ||
      cookie !== state ||
      typeof code !== 'string' ||
      !/^[-\w]{1,256}$/.test(code)
    )
      throw new CloudError(
        403,
        'GitHub connection expired or browser verification failed',
      );
    const pending = await this.store
      .db('cloud_runner_oauth')
      .where({ state_hash: digest(state) })
      .first();
    if (!pending)
      throw new CloudError(403, 'GitHub connection expired or already used');
    return this.serialize(pending.tenant_ref, async () => {
      const rows = await this.store
        .db('cloud_runner_oauth')
        .where({ state_hash: digest(state) })
        .where('expires_at', '>', this.store.db.fn.now())
        .del()
        .returning('*');
      const flow = rows[0];
      if (!flow)
        throw new CloudError(403, 'GitHub connection expired or already used');
      const actor = { tenantRef: flow.tenant_ref, userRef: flow.user_ref };
      await workspaceAccess(this.store.db, actor, 'owner');
      const config = await this.config();
      const token = await this.github('/login/oauth/access_token', undefined, {
        client_id: config.client_id,
        client_secret: config.client_secret,
        code,
        redirect_uri: this.origin + runnerCallbackPath,
        code_verifier: unseal(flow.verifier, config.key, this.context(actor)),
      });
      if (
        typeof token.access_token !== 'string' ||
        typeof token.refresh_token !== 'string' ||
        !Number.isFinite(token.expires_in)
      )
        throw new CloudError(
          503,
          'Enable expiring GitHub user tokens before connecting',
        );
      const user = await this.github('/user', token.access_token);
      if (!Number.isSafeInteger(user.id) || typeof user.login !== 'string')
        throw new CloudError(503, 'GitHub identity unavailable');
      // Reconnecting to a different GitHub identity first revokes the previous pool.
      const previous = await this.store
        .db('cloud_runner_connections')
        .where({ tenant_ref: actor.tenantRef })
        .first();
      if (previous && previous.github_id !== String(user.id)) {
        if (!(await this.disconnectLocked(actor)))
          throw new CloudError(
            409,
            'Previous runner cleanup is still in progress',
          );
      }
      await this.store
        .db('cloud_runner_connections')
        .insert({
          tenant_ref: actor.tenantRef,
          user_ref: actor.userRef,
          github_id: String(user.id),
          login: user.login,
          encrypted_token: seal(
            { ...token, expires_at: Date.now() + token.expires_in * 1000 },
            config.key,
            this.context(actor),
          ),
          updated_at: this.store.db.fn.now(),
        })
        .onConflict('tenant_ref')
        .merge();
      await this.audit(actor, 'runner.github.connected', {
        githubId: String(user.id),
        login: user.login,
      });
      return actor;
    });
  }
  private async token(actor: Owner) {
    return this.store.db.transaction(async trx => {
      const row = await trx('cloud_runner_connections')
        .where({ tenant_ref: actor.tenantRef, user_ref: actor.userRef })
        .forUpdate()
        .first();
      if (!row) throw new CloudError(409, 'Connect your GitHub account first');
      const cfg = await this.config();
      let token = unseal(row.encrypted_token, cfg.key, this.context(actor));
      if (token.expires_at < Date.now() + 300000) {
        const fresh = await this.github(
          '/login/oauth/access_token',
          undefined,
          {
            client_id: cfg.client_id,
            client_secret: cfg.client_secret,
            grant_type: 'refresh_token',
            refresh_token: token.refresh_token,
          },
        );
        if (
          !fresh.access_token ||
          !fresh.refresh_token ||
          !Number.isFinite(fresh.expires_in)
        )
          throw new CloudError(403, 'Reconnect your GitHub account');
        token = { ...fresh, expires_at: Date.now() + fresh.expires_in * 1000 };
        await trx('cloud_runner_connections')
          .where({ tenant_ref: actor.tenantRef })
          .update({
            encrypted_token: seal(token, cfg.key, this.context(actor)),
            updated_at: trx.fn.now(),
          });
      }
      return token.access_token as string;
    });
  }
  private async repositories(actor: Owner) {
    const token = await this.token(actor);
    const identity = await this.github('/user', token);
    const connection = await this.store
      .db('cloud_runner_connections')
      .where({ tenant_ref: actor.tenantRef, user_ref: actor.userRef })
      .first();
    if (String(identity.id) !== connection.github_id)
      throw new CloudError(403, 'GitHub identity changed');
    const installs = await this.github(
      '/user/installations?per_page=100',
      token,
    );
    if (!Array.isArray(installs.installations) || installs.total_count > 100)
      throw new CloudError(
        409,
        'GitHub installation inventory exceeds the supported limit',
      );
    const repos: any[] = [];
    for (const install of installs.installations.filter(
      (i: any) => i.app_id === tenantRunnerAppId && !i.suspended_at,
    )) {
      for (let page = 1; page <= 10; page++) {
        const result = await this.github(
          `/user/installations/${install.id}/repositories?per_page=100&page=${page}`,
          token,
        );
        if (!Array.isArray(result.repositories) || result.total_count > 1000)
          throw new CloudError(
            409,
            'Repository inventory exceeds the supported limit',
          );
        for (const r of result.repositories)
          if (eligibleRepository(r))
            repos.push({
              id: String(r.id),
              name: r.full_name,
              installationId: String(install.id),
            });
        if (result.repositories.length < 100) break;
      }
    }
    return { token, repos };
  }
  async inventory(actor: Owner) {
    await workspaceAccess(this.store.db, actor, 'owner');
    const connection = await this.store
      .db('cloud_runner_connections')
      .where({ tenant_ref: actor.tenantRef, user_ref: actor.userRef })
      .select('github_id', 'login')
      .first();
    const pool = await this.store
      .db('cloud_runner_pools')
      .where({ tenant_ref: actor.tenantRef })
      .first();
    let repositories: any[] = [],
      verificationAvailable = true;
    let githubToken: string | undefined;
    if (connection) {
      try {
        const verified = await this.repositories(actor);
        repositories = verified.repos;
        githubToken = verified.token;
      } catch {
        verificationAvailable = false;
      }
    }
    let runners: any[] = [],
      runnerObservationAvailable = true;
    if (pool) {
      try {
        const data = await this.host.get(
          `${arc}/ephemeralrunners?labelSelector=${encodeURIComponent(
            'actions.github.com/scale-set-name=' + this.poolName(pool.id),
          )}&limit=100`,
        );
        if (!Array.isArray(data?.items) || data.metadata?.continue)
          throw Error();
        runners = data.items.map((r: any) => ({
          name: r.metadata.name,
          state: r.status?.phase ?? 'Unknown',
          createdAt: r.metadata.creationTimestamp,
        }));
      } catch {
        runnerObservationAvailable = false;
      }
    }
    let workflows: any[] = [],
      workflowObservationAvailable = false;
    if (
      pool &&
      githubToken &&
      repositories.some(
        r => r.id === pool.repository_id && r.name === pool.repository,
      )
    ) {
      try {
        const result = await this.github(
          `/repos/${pool.repository}/actions/runs?per_page=10`,
          githubToken,
        );
        if (!Array.isArray(result.workflow_runs)) throw Error();
        workflows = result.workflow_runs
          .filter((r: any) => Number.isSafeInteger(r.id))
          .map((r: any) => ({
            id: r.id,
            name: String(r.name ?? 'Workflow').slice(0, 160),
            status: String(r.status ?? 'unknown'),
            conclusion: r.conclusion ? String(r.conclusion) : null,
            createdAt: r.created_at ?? null,
            url: `https://github.com/${pool.repository}/actions/runs/${r.id}`,
          }));
        workflowObservationAvailable = true;
      } catch {}
    }
    return {
      available: true,
      workflows,
      workflowObservationAvailable,
      connection: connection ?? null,
      verificationAvailable,
      repositories,
      pool: pool
        ? {
            id: pool.id,
            repository: pool.repository,
            label: this.poolName(pool.id),
            state: pool.state,
            message: pool.message,
            verifiedAt: pool.verified_at,
            concurrency: 1,
            timeoutMinutes: 15,
          }
        : null,
      runners,
      runnerObservationAvailable,
      installUrl:
        'https://github.com/apps/griffin-tenant-runners/installations/new',
    };
  }
  private poolName(id: string) {
    return 'tenant-' + id.replaceAll('-', '');
  }
  private async authorize(pool: any, enabled: boolean) {
    const name = this.poolName(pool.id);
    await this.host.call(
      'PATCH',
      `${core}/configmaps/runner-authorizations`,
      {
        data: {
          [name]: enabled
            ? `${pool.tenant_ref}|${pool.repository_id}|https://github.com/${pool.repository}|${name}-github`
            : null,
        },
      },
      'application/merge-patch+json',
    );
  }
  async enable(actor: Owner, input: any) {
    await workspaceAccess(this.store.db, actor, 'owner');
    if (
      !input ||
      Object.keys(input).length !== 1 ||
      typeof input.repositoryId !== 'string' ||
      !/^\d{1,20}$/.test(input.repositoryId)
    )
      throw new CloudError(400, 'Choose a verified private repository');
    return this.serialize(actor.tenantRef, async () => {
      const { repos } = await this.repositories(actor),
        selected = repos.find(r => r.id === input.repositoryId);
      if (!selected)
        throw new CloudError(
          403,
          'Repository administration and App installation must be verified',
        );
      await this.store.db.transaction(async trx => {
        await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
          'runner-enrollment-capacity',
        ]);
        if (
          await trx('cloud_runner_pools')
            .where({ tenant_ref: actor.tenantRef })
            .first()
        )
          throw new CloudError(
            409,
            'Disconnect the current repository before choosing another',
          );
        const count = await trx('cloud_runner_pools').count('* as n').first();
        if (Number(count?.n) >= 3)
          throw new CloudError(409, 'The platform runner pool is at capacity');
        try {
          await trx('cloud_runner_pools').insert({
            id: randomUUID(),
            tenant_ref: actor.tenantRef,
            user_ref: actor.userRef,
            repository_id: selected.id,
            repository: selected.name,
            installation_id: selected.installationId,
            state: 'Queued',
          });
        } catch (e: any) {
          if (e.code === '23505')
            throw new CloudError(
              409,
              'Repository is already registered to a workspace',
            );
          throw e;
        }
      });
      await this.audit(actor, 'runner.repository.queued', {
        repositoryId: selected.id,
        repository: selected.name,
      });
      return this.inventory(actor);
    });
  }
  private async apply(path: string, value: any) {
    await this.host.call('PATCH', path, value, 'application/apply-patch+yaml');
  }
  private async stop(pool: any, message: string, state = 'Blocked') {
    // Remove authority before controller cleanup. Never trust caller-supplied pool selectors.
    await this.authorize(pool, false);
    await this.store.db('cloud_runner_pools').where({ id: pool.id }).update({
      state,
      message,
      updated_at: this.store.db.fn.now(),
    });
    const name = this.poolName(pool.id);
    const set = await this.host.get(`${arc}/autoscalingrunnersets/${name}`);
    if (set)
      await this.host.call('DELETE', `${arc}/autoscalingrunnersets/${name}`);
    for (const kind of ['ephemeralrunnersets', 'ephemeralrunners']) {
      const children = await this.host.get(
        `${arc}/${kind}?labelSelector=${encodeURIComponent(
          'actions.github.com/scale-set-name=' + name,
        )}&limit=100`,
      );
      if (children?.metadata?.continue)
        throw new CloudError(503, 'Runner cleanup inventory incomplete');
      for (const child of children?.items ?? [])
        await this.host.call(
          'DELETE',
          `${arc}/${kind}/${encodeURIComponent(child.metadata.name)}`,
        );
    }
    const pods = await this.host.get(
      `${core}/pods?labelSelector=${encodeURIComponent(
        'actions.github.com/scale-set-name=' + name,
      )}&limit=100`,
    );
    if (pods?.metadata?.continue)
      throw new CloudError(503, 'Runner cleanup inventory incomplete');
    for (const p of pods?.items ?? [])
      await this.host.call(
        'DELETE',
        `${core}/pods/${encodeURIComponent(p.metadata.name)}`,
        { gracePeriodSeconds: 0 },
      );
    // ARC unregisters remotely on an asynchronous queue. Keep its credential
    // until local finalizers AND the exact pool's remote registrations are gone.
    if (await this.host.get(`${arc}/autoscalingrunnersets/${name}`))
      return false;
    for (const kind of ['ephemeralrunnersets', 'ephemeralrunners']) {
      const remaining = await this.host.get(
        `${arc}/${kind}?labelSelector=${encodeURIComponent(
          'actions.github.com/scale-set-name=' + name,
        )}&limit=100`,
      );
      if (remaining?.metadata?.continue || remaining?.items?.length)
        return false;
    }
    const actor = { tenantRef: pool.tenant_ref, userRef: pool.user_ref };
    let complete = false;
    try {
      const token = await this.token(actor);
      for (let page = 1; page <= 5; page++) {
        const result = await this.github(
          `/repos/${pool.repository}/actions/runners?per_page=100&page=${page}`,
          token,
        );
        if (!Array.isArray(result.runners)) return false;
        if (
          result.runners.some(
            (r: any) =>
              typeof r.name === 'string' &&
              r.name.startsWith(name + '-runner-'),
          )
        )
          return false;
        if (result.runners.length < 100) {
          complete = true;
          break;
        }
      }
    } catch {
      return false;
    }
    if (!complete) return false;
    const secret = await this.host.get(`${core}/secrets/${name}-github`);
    if (secret)
      await this.host.call('DELETE', `${core}/secrets/${name}-github`);
    return true;
  }
  async disconnect(actor: Owner) {
    await workspaceAccess(this.store.db, actor, 'owner');
    await this.serialize(actor.tenantRef, () => this.disconnectLocked(actor));
  }
  private async disconnectLocked(actor: Owner) {
    const pool = await this.store
      .db('cloud_runner_pools')
      .where({ tenant_ref: actor.tenantRef })
      .first();
    if (
      pool &&
      !(await this.stop(
        pool,
        'Stopping runners and verifying GitHub cleanup.',
        'Disconnecting',
      ))
    )
      return false;
    await this.audit(actor, 'runner.disconnected', {
      repository: pool?.repository ?? null,
    });
    await this.store
      .db('cloud_runner_pools')
      .where({ tenant_ref: actor.tenantRef })
      .del();
    await this.store
      .db('cloud_runner_connections')
      .where({ tenant_ref: actor.tenantRef })
      .del();
    await this.store
      .db('cloud_runner_oauth')
      .where({ tenant_ref: actor.tenantRef })
      .del();
    return true;
  }
  async reconcile() {
    for (const candidate of await this.store
      .db('cloud_runner_pools')
      .select('*')
      .limit(4)) {
      await this.store.db.transaction(async trx => {
        await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
          'runner-worker:' + candidate.tenant_ref,
        ]);
        const pool = await trx('cloud_runner_pools')
          .where({ id: candidate.id })
          .first();
        if (!pool) return;
        if (pool.state === 'Disconnecting') {
          await this.disconnectLocked({
            tenantRef: pool.tenant_ref,
            userRef: pool.user_ref,
          });
          return;
        }
        if (pool.state === 'Blocked') {
          // A transient GitHub/network failure must not wedge a verified pool
          // forever. Finish fail-closed cleanup first, then revalidate the owner,
          // immutable GitHub identity, repository administration and installation
          // exactly as for every other reconciliation. No authority is restored
          // merely because connectivity returned.
          if (!(await this.stop(pool, pool.message))) return;
        }
        const actor = { tenantRef: pool.tenant_ref, userRef: pool.user_ref };
        try {
          await workspaceAccess(this.store.db, actor, 'owner');
          const { repos, token } = await this.repositories(actor);
          const repo = repos.find(
            r =>
              r.id === pool.repository_id &&
              r.name === pool.repository &&
              r.installationId === pool.installation_id,
          );
          if (!repo) throw new CloudError(403, 'Repository access revoked');
          const running = await this.provision(pool, token);
          await this.store
            .db('cloud_runner_pools')
            .where({ id: pool.id })
            .update({
              state: running ? 'Active' : 'Provisioning',
              message: null,
              verified_at: this.store.db.fn.now(),
              updated_at: this.store.db.fn.now(),
            });
        } catch {
          await this.stop(
            pool,
            'Repository authorization is unavailable. Verification will retry automatically; reconnect if GitHub access needs renewal.',
          );
        }
      });
    }
  }
  async resume(actor: Owner) {
    await workspaceAccess(this.store.db, actor, 'owner');
    return this.serialize(actor.tenantRef, async () => {
      const { repos } = await this.repositories(actor);
      const pool = await this.store
        .db('cloud_runner_pools')
        .where({ tenant_ref: actor.tenantRef, user_ref: actor.userRef })
        .first();
      if (
        !pool ||
        pool.state === 'Disconnecting' ||
        !repos.some(
          r =>
            r.id === pool.repository_id &&
            r.name === pool.repository &&
            r.installationId === pool.installation_id,
        )
      )
        throw new CloudError(
          403,
          'Repository access must be verified before resuming',
        );
      await this.store
        .db('cloud_runner_pools')
        .where({ id: pool.id })
        .update({ state: 'Queued', message: null });
      await this.audit(actor, 'runner.resumed', {
        repository: pool.repository,
      });
    });
  }
  private async provision(pool: any, token: string) {
    const name = this.poolName(pool.id);
    await this.authorize(pool, true);
    const secret = {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: name + '-github', namespace: ns },
      type: 'Opaque',
      data: { github_token: Buffer.from(token).toString('base64') },
    };
    await this.apply(
      `${core}/secrets/${name}-github?fieldManager=griffin-runners&force=true`,
      secret,
    );
    const set = {
      apiVersion: 'actions.github.com/v1alpha1',
      kind: 'AutoscalingRunnerSet',
      metadata: {
        name,
        namespace: ns,
        annotations: {
          'homelab-cloud/tenant-ref': pool.tenant_ref,
          'homelab-cloud/repository-id': pool.repository_id,
        },
        labels: {
          'app.kubernetes.io/version': '0.15.1',
          'app.kubernetes.io/part-of': 'gha-rs',
          'app.kubernetes.io/name': name,
          'app.kubernetes.io/instance': name,
          'app.kubernetes.io/component': 'autoscaling-runner-set',
          'actions.github.com/scale-set-name': name,
          'actions.github.com/scale-set-namespace': ns,
        },
      },
      spec: {
        githubConfigUrl: 'https://github.com/' + pool.repository,
        githubConfigSecret: name + '-github',
        runnerScaleSetName: name,
        listenerConfig: { scaler: { burst: 100, qps: 50 } },
        minRunners: 0,
        maxRunners: 1,
        listenerTemplate: {
          spec: {
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1001,
              seccompProfile: { type: 'RuntimeDefault' },
            },
            containers: [
              {
                name: 'listener',
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ['ALL'] },
                },
                resources: {
                  requests: { cpu: '20m', memory: '64Mi' },
                  limits: { memory: '256Mi' },
                },
              },
            ],
          },
        },
        template: {
          metadata: { labels: { 'homelab-cloud/runner-job': 'true' } },
          spec: {
            activeDeadlineSeconds: 900,
            automountServiceAccountToken: false,
            restartPolicy: 'Never',
            serviceAccountName: 'tenant-runner-no-permission',
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1001,
              fsGroup: 1001,
              seccompProfile: { type: 'RuntimeDefault' },
            },
            containers: [
              {
                name: 'runner',
                image: 'ghcr.io/actions/actions-runner:2.338.1',
                command: ['/home/runner/run.sh'],
                env: [
                  {
                    name: 'ACTIONS_RUNNER_REQUIRE_JOB_CONTAINER',
                    value: 'false',
                  },
                ],
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ['ALL'] },
                },
                resources: {
                  requests: {
                    cpu: '250m',
                    memory: '256Mi',
                    'ephemeral-storage': '1Gi',
                  },
                  limits: {
                    cpu: '1',
                    memory: '1Gi',
                    'ephemeral-storage': '2Gi',
                  },
                },
              },
            ],
          },
        },
      },
    };
    await this.apply(
      `${arc}/autoscalingrunnersets/${name}?fieldManager=griffin-runners&force=true`,
      set,
    );
    const observed = await this.host.get(
      `${arc}/autoscalingrunnersets/${name}`,
    );
    return (
      observed?.status?.phase === 'Running' &&
      observed.status.observedGeneration >= observed.metadata.generation
    );
  }
}
