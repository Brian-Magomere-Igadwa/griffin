import {
  firewallRules,
  firewallSpec,
  type FirewallRule,
} from './firewall-rules';
import { randomUUID } from 'node:crypto';
import { CloudError, type Owner } from './model';
import type { CloudStore } from './store';
import type { KubernetesConnection } from './kubernetes';
import { workspaceAccess } from './workspaces';
import { namespaceFor } from './templates';
export type NetworkSettings = {
  firewalls?: FirewallRule[];
  internet: boolean;
  householdIngress: boolean;
  projects: { namespace: string; peers: string[] }[];
};
const validNamespace = (s: unknown): s is string =>
  typeof s === 'string' &&
  /^[a-z](?:[a-z0-9-]{0,39}[a-z0-9])?$/.test(s) &&
  !s.startsWith('kube-') &&
  s !== 'griffin-delivery';
export function networkInput(input: any): NetworkSettings {
  if (
    !input ||
    Object.keys(input).some(
      k =>
        !['internet', 'householdIngress', 'projects', 'firewalls'].includes(k),
    ) ||
    typeof input.internet !== 'boolean' ||
    typeof input.householdIngress !== 'boolean' ||
    !Array.isArray(input.projects) ||
    input.projects.length > 6
  )
    throw new CloudError(
      400,
      'Choose supported outbound, gateway and project settings',
    );
  const seen = new Set<string>();
  for (const p of input.projects) {
    if (
      !p ||
      Object.keys(p).some(k => !['namespace', 'peers'].includes(k)) ||
      !validNamespace(p.namespace) ||
      seen.has(p.namespace) ||
      !Array.isArray(p.peers) ||
      p.peers.length > 4 ||
      p.peers.some((n: unknown) => !validNamespace(n))
    )
      throw new CloudError(
        400,
        'Use up to six unique project namespaces and four peers each',
      );
    seen.add(p.namespace);
  }
  return {
    ...(input.firewalls === undefined
      ? {}
      : { firewalls: firewallRules(input.firewalls) }),
    internet: input.internet,
    householdIngress: input.householdIngress,
    projects: input.projects.map((p: any) => ({
      namespace: p.namespace,
      peers: [...new Set(p.peers)] as string[],
    })),
  };
}
export function networkPolicy(environment: string, input: NetworkSettings) {
  const namespace = namespaceFor(environment),
    sa = 'k8s:io.cilium.k8s.policy.serviceaccount',
    virtualNs = 'k8s:vcluster.loft.sh/namespace';
  const base = {
    endpointSelector: { matchLabels: { [sa]: 'environment-workload' } },
    enableDefaultDeny: { ingress: false, egress: false },
    egressDeny: input.internet ? [] : [{ toEntities: ['world'] }],
    ingressDeny: input.householdIngress
      ? []
      : [
          {
            fromEndpoints: [
              { matchLabels: { 'k8s:io.kubernetes.pod.namespace': 'traefik' } },
            ],
          },
        ],
  };
  const projects = input.projects.map(project => {
    const peers = [project.namespace, ...project.peers, 'kube-system'];
    const selector = {
      matchLabels: {
        'k8s:io.kubernetes.pod.namespace': namespace,
        [sa]: 'environment-workload',
      },
      matchExpressions: [{ key: virtualNs, operator: 'NotIn', values: peers }],
    };
    return {
      endpointSelector: {
        matchLabels: {
          [sa]: 'environment-workload',
          [virtualNs]: project.namespace,
        },
      },
      enableDefaultDeny: { ingress: false, egress: false },
      ingressDeny: [{ fromEndpoints: [selector] }],
      egressDeny: [{ toEndpoints: [selector] }],
    };
  });
  if (
    input.internet &&
    input.householdIngress &&
    !projects.length &&
    !input.firewalls?.length
  )
    return null;
  return {
    apiVersion: 'cilium.io/v2',
    kind: 'CiliumNetworkPolicy',
    metadata: {
      name: 'workspace-firewall',
      namespace,
      labels: { 'homelab-cloud/environment-id': environment },
    },
    specs: [
      ...(!input.internet || !input.householdIngress ? [base] : []),
      ...projects,
      ...(input.firewalls ?? []).map(firewallSpec),
    ],
  };
}
export class NetworkControls {
  private readonly store: CloudStore;
  private readonly host: KubernetesConnection;
  constructor(store: CloudStore, host: KubernetesConnection) {
    this.store = store;
    this.host = host;
  }
  async migrate() {
    await this.store.db.raw(
      `CREATE TABLE IF NOT EXISTS cloud_network_controls(environment_id uuid PRIMARY KEY REFERENCES cloud_resources(id),tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref),spec jsonb NOT NULL,phase text NOT NULL DEFAULT 'Queued',message text,revision integer NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now());`,
    );
  }
  private async environment(owner: Owner, id: string) {
    const env = await this.store.get(owner, id);
    if (env.kind !== 'environment' || env.phase !== 'Ready')
      throw new CloudError(409, 'Choose a Ready environment');
    return env;
  }
  async inventory(owner: Owner, id: string) {
    await workspaceAccess(this.store.db, owner);
    await this.environment(owner, id);
    const row = await this.store
      .db('cloud_network_controls')
      .where({ environment_id: id, tenant_ref: owner.tenantRef })
      .first();
    return row
      ? {
          environmentId: id,
          settings: row.spec,
          phase: row.phase,
          message: row.message,
          revision: row.revision,
        }
      : {
          environmentId: id,
          settings: { internet: true, householdIngress: true, projects: [] },
          phase: 'Default',
          message: null,
          revision: 0,
        };
  }
  async preview(owner: Owner, id: string, input: any) {
    await workspaceAccess(this.store.db, owner, 'owner');
    await this.environment(owner, id);
    const spec = networkInput(input);
    for (const rule of spec.firewalls ?? []) {
      const target = await this.store.get(owner, rule.resourceId);
      if (
        target.kind !== rule.kind ||
        target.environment_id !== id ||
        target.phase !== 'Ready'
      )
        throw new CloudError(
          400,
          'Firewall targets must be Ready resources in this environment',
        );
    }
    return { settings: spec, policy: networkPolicy(id, spec) };
  }
  async change(owner: Owner, id: string, input: any) {
    await workspaceAccess(this.store.db, owner, 'owner');
    await this.environment(owner, id);
    const { settings: spec } = await this.preview(owner, id, input);
    await this.store.db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        'network:' + id,
      ]);
      const row = await trx('cloud_network_controls')
        .where({ environment_id: id })
        .first();
      await trx('cloud_network_controls')
        .insert({
          environment_id: id,
          tenant_ref: owner.tenantRef,
          spec: JSON.stringify(spec),
        })
        .onConflict('environment_id')
        .merge({
          spec: JSON.stringify(spec),
          phase: 'Queued',
          message: null,
          revision: (row?.revision ?? 0) + 1,
          updated_at: trx.fn.now(),
        });
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'NetworkSettingsChanged',
        details: JSON.stringify({ environment: id, settings: spec }),
      });
    });
    return { phase: 'Queued' };
  }
  async reconcile() {
    const rows = await this.store
      .db('cloud_network_controls')
      .whereNot('phase', 'Ready')
      .limit(20);
    for (const row of rows)
      await this.store.db.transaction(async trx => {
        const locked = await trx.raw(
          'SELECT pg_try_advisory_xact_lock(hashtextextended(?,0)) AS locked',
          ['network:' + row.environment_id],
        );
        if (!locked.rows[0].locked) return;
        const current = await trx('cloud_network_controls')
          .where({ environment_id: row.environment_id })
          .first();
        try {
          const env = await trx('cloud_resources')
            .where({
              id: current.environment_id,
              tenant_ref: current.tenant_ref,
              kind: 'environment',
            })
            .first();
          if (!env || env.phase !== 'Ready') return;
          const object = networkPolicy(env.id, networkInput(current.spec)),
            collection = `/apis/cilium.io/v2/namespaces/${namespaceFor(
              env.id,
            )}/ciliumnetworkpolicies`,
            path = collection + '/workspace-firewall',
            prior = await this.host.get(path);
          if (
            prior &&
            prior.metadata.labels?.['homelab-cloud/environment-id'] !== env.id
          )
            throw new Error('Policy identity mismatch');
          if (object)
            await this.host.call(
              prior ? 'PUT' : 'POST',
              prior ? path : collection,
              {
                ...object,
                metadata: {
                  ...object.metadata,
                  ...(prior
                    ? { resourceVersion: prior.metadata.resourceVersion }
                    : {}),
                },
              },
            );
          else if (prior) await this.host.call('DELETE', path);
          await trx('cloud_network_controls')
            .where({ environment_id: env.id })
            .update({
              phase: 'Ready',
              message: null,
              updated_at: trx.fn.now(),
            });
        } catch {
          await trx('cloud_network_controls')
            .where({ environment_id: current.environment_id })
            .update({
              phase: 'Attention',
              message:
                'Waiting for the managed firewall permission or policy reconciliation; retrying.',
              updated_at: trx.fn.now(),
            });
        }
      });
  }
}
