import { createHash, randomUUID } from 'node:crypto';
import { CloudError, resourceId, type Owner } from './model';
import type { CloudStore } from './store';
import type { KubernetesConnection } from './kubernetes';
import { selectApplicationService } from './kubernetes';
import { workspaceAccess } from './workspaces';
import { namespaceFor } from './templates';
import { serviceCatalog, serviceName } from './services';
import { vmNamespace } from './virtual-machines';

export const accessNamespace = 'physical-access';
export const accessImage =
  'tailscale/tailscale:v1.106.4@sha256:f35eb2bb8142b452a8f3bd04b163406200c3a28cb11437b539efdec9bad23a9c';
export type AccessMode = 'workspace' | 'private' | 'public';
export type AccessTarget = {
  namespace: string;
  service: string;
  port: number;
  selector: Record<string, string>;
  http: boolean;
};
export function accessInput(input: any) {
  if (
    !input ||
    Object.keys(input).some(
      k => !['resourceId', 'kind', 'mode', 'confirmPublic'].includes(k),
    ) ||
    !['application', 'service', 'vm'].includes(input.kind) ||
    !['workspace', 'private', 'public'].includes(input.mode)
  )
    throw new CloudError(
      400,
      'Choose a managed application, service or VM and a supported access mode',
    );
  resourceId(input.resourceId);
  if (
    input.mode === 'public' &&
    (input.kind !== 'application' || input.confirmPublic !== true)
  )
    throw new CloudError(
      400,
      'Public access supports HTTP applications only and requires explicit confirmation',
    );
  return {
    resourceId: input.resourceId as string,
    kind: input.kind as string,
    mode: input.mode as AccessMode,
  };
}
export const connectorName = (id: string) => `access-${resourceId(id)}`;
export const accessTargetHash = (target: AccessTarget) =>
  createHash('sha256').update(JSON.stringify(target)).digest('hex');
// No target address, selector, port, identity or hostname comes from a tenant request.
export function connectorObjects(row: any, target: AccessTarget) {
  const name = connectorName(row.id);
  const label = { 'griffin.io/access-id': row.id };
  const metadata = { name, namespace: accessNamespace, labels: label };
  const destination = `${target.service}.${target.namespace}.svc.cluster.local:${target.port}`;
  const serve = target.http
    ? {
        TCP: { '443': { HTTPS: true } },
        Web: {
          '${TS_CERT_DOMAIN}:443': {
            Handlers: { '/': { Proxy: `http://${destination}` } },
          },
        },
        ...(row.mode === 'public'
          ? { AllowFunnel: { '${TS_CERT_DOMAIN}:443': true } }
          : {}),
      }
    : { TCP: { [String(target.port)]: { TCPForward: destination } } };
  const objects: any[] = [
    {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata,
      data: { 'serve.json': JSON.stringify(serve) },
    },
    {
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata,
      spec: {
        accessModes: ['ReadWriteOnce'],
        storageClassName: 'local-path',
        resources: { requests: { storage: '100Mi' } },
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        ...metadata,
        annotations: {
          'griffin.io/tenant-ref': row.tenant_ref,
          'griffin.io/resource-id': row.resource_id,
          'griffin.io/access-mode': row.mode,
          'griffin.io/target-hash': accessTargetHash(target),
        },
      },
      spec: {
        replicas: 0,
        strategy: { type: 'Recreate' },
        selector: { matchLabels: label },
        template: {
          metadata: { labels: label },
          spec: {
            automountServiceAccountToken: false,
            securityContext: {
              runAsNonRoot: true,
              runAsUser: 1000,
              runAsGroup: 1000,
              fsGroup: 1000,
              seccompProfile: { type: 'RuntimeDefault' },
            },
            containers: [
              {
                name: 'connector',
                image: accessImage,
                env: Object.entries({
                  TS_USERSPACE: 'true',
                  TS_KUBE_SECRET: '',
                  TS_STATE_DIR: '/var/lib/tailscale/state',
                  TS_SOCKET: '/tmp/tailscaled.sock',
                  TS_AUTH_ONCE: 'true',
                  TS_HOSTNAME: name,
                  TS_SERVE_CONFIG: '/config/serve.json',
                  TS_ACCEPT_DNS: 'false',
                  TS_EXTRA_ARGS: '--accept-routes=false',
                  TS_ENABLE_HEALTH_CHECK: 'true',
                  TS_LOCAL_ADDR_PORT: '127.0.0.1:9002',
                })
                  .map(([name, value]) => ({ name, value }))
                  .concat([
                    {
                      name: 'TS_AUTHKEY',
                      valueFrom: { secretKeyRef: { name, key: 'authkey' } },
                    },
                  ] as any),
                securityContext: {
                  allowPrivilegeEscalation: false,
                  readOnlyRootFilesystem: true,
                  capabilities: { drop: ['ALL'] },
                },
                resources: {
                  requests: { cpu: '25m', memory: '64Mi' },
                  limits: { cpu: '250m', memory: '192Mi' },
                },
                readinessProbe: {
                  exec: {
                    command: [
                      'wget',
                      '-q',
                      '-O',
                      '/dev/null',
                      'http://127.0.0.1:9002/healthz',
                    ],
                  },
                  periodSeconds: 10,
                },
                volumeMounts: [
                  { name: 'config', mountPath: '/config', readOnly: true },
                  { name: 'state', mountPath: '/var/lib/tailscale' },
                  { name: 'tmp', mountPath: '/tmp' },
                ],
              },
            ],
            volumes: [
              { name: 'config', configMap: { name } },
              { name: 'state', persistentVolumeClaim: { claimName: name } },
              { name: 'tmp', emptyDir: { sizeLimit: '32Mi' } },
            ],
          },
        },
      },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata,
      spec: {
        podSelector: { matchLabels: label },
        policyTypes: ['Ingress', 'Egress'],
        ingress: [],
        egress: [
          {
            to: [
              {
                namespaceSelector: {
                  matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' },
                },
                podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } },
              },
            ],
            ports: [
              { port: 53, protocol: 'UDP' },
              { port: 53, protocol: 'TCP' },
            ],
          },
          {
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    'kubernetes.io/metadata.name': target.namespace,
                  },
                },
                podSelector: { matchLabels: target.selector },
              },
            ],
            ports: [{ port: target.port, protocol: 'TCP' }],
          },
          {
            to: [
              {
                ipBlock: {
                  cidr: '0.0.0.0/0',
                  except: [
                    '0.0.0.0/8',
                    '10.0.0.0/8',
                    '100.64.0.0/10',
                    '127.0.0.0/8',
                    '169.254.0.0/16',
                    '172.16.0.0/12',
                    '192.168.0.0/16',
                    '224.0.0.0/4',
                    '240.0.0.0/4',
                  ],
                },
              },
            ],
            ports: [
              { port: 443, protocol: 'TCP' },
              { port: 3478, protocol: 'UDP' },
              { port: 41641, protocol: 'UDP' },
            ],
          },
        ],
      },
    },
    {
      apiVersion: 'cilium.io/v2',
      kind: 'CiliumNetworkPolicy',
      metadata: { ...metadata, namespace: target.namespace },
      spec: {
        endpointSelector: {
          matchLabels: Object.fromEntries(
            Object.entries(target.selector).map(([k, v]) => [`k8s:${k}`, v]),
          ),
        },
        ingress: [
          {
            fromEndpoints: [
              {
                matchLabels: {
                  'k8s:io.kubernetes.pod.namespace': accessNamespace,
                  'k8s:griffin.io/access-id': row.id,
                },
              },
            ],
            toPorts: [
              { ports: [{ port: String(target.port), protocol: 'TCP' }] },
            ],
          },
        ],
      },
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata,
      rules: [
        {
          apiGroups: ['apps'],
          resources: ['deployments', 'deployments/scale'],
          resourceNames: [name],
          verbs: ['get'],
        },
        {
          apiGroups: ['apps'],
          resources: ['deployments/scale'],
          resourceNames: [name],
          verbs: ['update'],
        },
      ],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata,
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name },
      subjects: [
        {
          kind: 'ServiceAccount',
          name: 'portal-provisioner',
          namespace: 'physical-portal',
        },
      ],
    },
  ];
  return objects;
}

export class RemoteAccess {
  private readonly store: CloudStore;
  private readonly host: KubernetesConnection;
  constructor(store: CloudStore, host: KubernetesConnection) {
    this.store = store;
    this.host = host;
  }
  async migrate() {
    await this.store.db.raw(`CREATE TABLE IF NOT EXISTS cloud_remote_access (
      id uuid PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref), resource_id uuid NOT NULL,
      kind text NOT NULL, mode text NOT NULL DEFAULT 'workspace', phase text NOT NULL DEFAULT 'AwaitingSetup',
      message text, hostname text, updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(resource_id,kind));`);
  }
  private async target(
    owner: Owner,
    id: string,
    kind: string,
  ): Promise<AccessTarget> {
    if (kind === 'vm') {
      const vm = await this.store
        .db('cloud_virtual_machines')
        .where({ id, tenant_ref: owner.tenantRef })
        .first();
      if (!vm || vm.phase === 'Deleted')
        throw new CloudError(404, 'Virtual machine not found');
      if (vm.phase !== 'Running' || vm.desired !== 'Running')
        throw new CloudError(409, 'Start the virtual machine first');
      const svc = await this.host.get(
        `/api/v1/namespaces/${vmNamespace}/services/vm-${id}`,
      );
      if (
        svc?.metadata?.labels?.['griffin.io/vm-id'] !== id ||
        svc.spec?.selector?.['griffin.io/vm-id'] !== id ||
        svc.spec?.ports?.length !== 1 ||
        svc.spec.ports[0].port !== 22 ||
        svc.spec.ports[0].targetPort !== 22
      )
        throw new CloudError(409, 'The managed SSH service is not ready');
      return {
        namespace: vmNamespace,
        service: `vm-${id}`,
        port: 22,
        selector: { 'griffin.io/vm-id': id },
        http: false,
      };
    }
    const resource = await this.store.get(owner, id);
    if (resource.kind !== kind || !['application', 'service'].includes(kind))
      throw new CloudError(404, 'Managed resource not found');
    if (resource.phase !== 'Ready' || !resource.environment_id)
      throw new CloudError(409, 'Choose a Ready resource');
    const env = await this.store.get(owner, resource.environment_id);
    if (env.phase !== 'Ready')
      throw new CloudError(409, 'The environment is not Ready');
    const controls = await this.store
      .db('cloud_network_controls')
      .where({ environment_id: env.id, tenant_ref: owner.tenantRef })
      .first();
    if (controls && !controls.spec.householdIngress)
      throw new CloudError(
        409,
        'Environment gateway access is disabled by its firewall',
      );
    const namespace = namespaceFor(env.id);
    const services = await this.host.get(
      `/api/v1/namespaces/${namespace}/services`,
    );
    if (kind === 'application') {
      const service = selectApplicationService(
        services?.items ?? [],
        id,
        namespace,
        resource.spec.port!,
      );
      if (!service)
        throw new CloudError(
          409,
          'The managed application service is not ready',
        );
      return {
        namespace,
        service: service.metadata.name,
        port: resource.spec.port!,
        selector: service.spec.selector,
        http: true,
      };
    }
    const engine = resource.spec.engine!;
    const expected = `${serviceName(id)}-x-default-x-environment`;
    const service = services?.items?.find(
      (s: any) =>
        s.metadata?.name === expected &&
        s.metadata?.labels?.['homelab-cloud/service-id'] === id &&
        s.metadata?.labels?.['vcluster.loft.sh/managed-by'] === 'environment',
    );
    const port = serviceCatalog[engine].port;
    if (
      !service ||
      service.spec.type !== 'ClusterIP' ||
      service.spec.externalName ||
      service.spec.externalIPs?.length ||
      service.spec.clusterIP === 'None' ||
      service.spec.selector?.app !== serviceName(id) ||
      service.spec.ports?.length !== 1 ||
      service.spec.ports[0].port !== port
    )
      throw new CloudError(409, 'The managed service identity is not ready');
    return {
      namespace,
      service: expected,
      port,
      selector: service.spec.selector,
      http: false,
    };
  }
  async inventory(owner: Owner) {
    await workspaceAccess(this.store.db, owner);
    return {
      provider: 'tailscale',
      recurringCost: 0,
      limits: { public: 1, private: 2 },
      connections: await this.store
        .db('cloud_remote_access')
        .where({ tenant_ref: owner.tenantRef })
        .select(
          'id',
          'resource_id',
          'kind',
          'mode',
          'phase',
          'message',
          'hostname',
          'updated_at',
        ),
    };
  }
  async change(owner: Owner, input: unknown) {
    await workspaceAccess(this.store.db, owner, 'owner');
    const parsed = accessInput(input);
    // Disabling must remain possible after a resource or its service has disappeared.
    if (parsed.mode !== 'workspace')
      await this.target(owner, parsed.resourceId, parsed.kind);
    return this.store.db.transaction(async trx => {
      await trx.raw(
        "SELECT pg_advisory_xact_lock(hashtextextended('remote-access-capacity',0))",
      );
      const prior = await trx('cloud_remote_access')
        .where({ resource_id: parsed.resourceId, kind: parsed.kind })
        .first();
      if (prior && prior.tenant_ref !== owner.tenantRef)
        throw new CloudError(404, 'Access connection not found');
      if (!prior && parsed.mode === 'workspace')
        throw new CloudError(404, 'Access connection not found');
      if (parsed.mode !== 'workspace') {
        const count = await trx('cloud_remote_access')
          .where({ mode: parsed.mode })
          .whereNot('resource_id', parsed.resourceId)
          .count('* as n')
          .first();
        if (Number(count?.n) >= (parsed.mode === 'public' ? 1 : 2))
          throw new CloudError(
            409,
            'The free-access pilot capacity is occupied',
          );
      }
      const id = prior?.id ?? randomUUID();
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', [
        'remote:' + id,
      ]);
      await trx('cloud_remote_access')
        .insert({
          id,
          tenant_ref: owner.tenantRef,
          resource_id: parsed.resourceId,
          kind: parsed.kind,
          mode: parsed.mode,
        })
        .onConflict('id')
        .merge({
          mode: parsed.mode,
          phase: 'Queued',
          hostname: null,
          message: null,
          updated_at: trx.fn.now(),
        });
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'RemoteAccessChanged',
        details: JSON.stringify({ connection: id, ...parsed }),
      });
      return { id, phase: 'Queued' };
    });
  }
  async plan(id: string) {
    const row = await this.store
      .db('cloud_remote_access')
      .where({ id })
      .first();
    if (!row || row.mode === 'workspace')
      throw new CloudError(404, 'Active access request not found');
    const tenant = await this.store
      .db('cloud_tenants')
      .where({ tenant_ref: row.tenant_ref })
      .first();
    const target = await this.target(
      { tenantRef: row.tenant_ref, userRef: tenant.user_ref },
      row.resource_id,
      row.kind,
    );
    return {
      id,
      mode: row.mode,
      tenantRef: row.tenant_ref,
      resourceId: row.resource_id,
      tag: `tag:griffin-${row.id}`,
      hostname: connectorName(row.id),
      port: target.http ? 443 : target.port,
      objects: connectorObjects(row, target),
    };
  }
  async administratorInventory() {
    return {
      connections: await this.store
        .db('cloud_remote_access')
        .orderBy('updated_at', 'desc')
        .limit(100),
    };
  }
  async reconcile() {
    const rows = await this.store
      .db('cloud_remote_access')
      .whereNot('phase', 'Disabled')
      .limit(100);
    for (const row of rows)
      await this.store.db.transaction(async trx => {
        const lock = await trx.raw(
          'SELECT pg_try_advisory_xact_lock(hashtextextended(?,0)) AS locked',
          ['remote:' + row.id],
        );
        if (!lock.rows[0].locked) return;
        const current = await trx('cloud_remote_access')
          .where({ id: row.id })
          .first();
        const path = `/apis/apps/v1/namespaces/${accessNamespace}/deployments/${connectorName(
          row.id,
        )}`;
        let deployment: any;
        try {
          deployment = await this.host.get(path);
        } catch {
          await trx('cloud_remote_access').where({ id: row.id }).update({
            phase: 'AwaitingSetup',
            hostname: null,
            message:
              'A platform administrator must enroll this exact endpoint before it can connect.',
          });
          return;
        }
        const annotations = deployment?.metadata?.annotations;
        if (
          deployment &&
          (annotations?.['griffin.io/tenant-ref'] !== current.tenant_ref ||
            annotations?.['griffin.io/resource-id'] !== current.resource_id)
        ) {
          await trx('cloud_remote_access').where({ id: row.id }).update({
            phase: 'Attention',
            hostname: null,
            message:
              'Connector identity mismatch; operator investigation required.',
          });
          return;
        }
        let message: string | null = null;
        let active = current.mode !== 'workspace';
        if (active)
          try {
            const tenant = await trx('cloud_tenants')
              .where({ tenant_ref: current.tenant_ref })
              .first();
            const target = await this.target(
              { tenantRef: current.tenant_ref, userRef: tenant.user_ref },
              current.resource_id,
              current.kind,
            );
            if (
              deployment &&
              annotations?.['griffin.io/target-hash'] !==
                accessTargetHash(target)
            ) {
              active = false;
              message =
                'The managed target changed; stopped pending fresh endpoint enrollment.';
            }
          } catch {
            active = false;
            message =
              'Resource unavailable or environment firewall closed; remote access stopped.';
          }
        const verified =
          annotations?.['griffin.io/enrollment-verified'] === 'true' &&
          annotations?.['griffin.io/access-mode'] === current.mode;
        const hostname = annotations?.['griffin.io/hostname'];
        const validHostname =
          typeof hostname === 'string' &&
          new RegExp(`^${connectorName(row.id)}\\.[a-z0-9-]+\\.ts\\.net$`).test(
            hostname,
          );
        const enabled = active && verified && validHostname;
        const deadline = Date.parse(
          annotations?.['griffin.io/enrolling-until'] ?? '',
        );
        const enrolling =
          active &&
          annotations?.['griffin.io/access-mode'] === current.mode &&
          !verified &&
          deadline > Date.now() &&
          deadline <= Date.now() + 5 * 60_000;
        if (enrolling) {
          await trx('cloud_remote_access').where({ id: row.id }).update({
            phase: 'Enrolling',
            hostname: null,
            message:
              'Operator enrollment is in progress in a bounded five-minute window. The endpoint is not yet verified.',
          });
          return;
        }
        let scaling = false;
        if (deployment && deployment.spec.replicas !== (enabled ? 1 : 0)) {
          const scale = await this.host.get(path + '/scale');
          await this.host.call('PUT', path + '/scale', {
            ...scale,
            spec: { replicas: enabled ? 1 : 0 },
          });
          scaling = true;
        }
        const stopping =
          !enabled &&
          deployment &&
          (scaling || (deployment.status?.replicas ?? 0) > 0);
        await trx('cloud_remote_access')
          .where({ id: row.id })
          .update({
            phase: stopping
              ? 'Stopping'
              : current.mode === 'workspace'
              ? 'Disabled'
              : message
              ? 'Blocked'
              : !enabled
              ? 'AwaitingSetup'
              : deployment.status?.readyReplicas === 1 &&
                deployment.status?.observedGeneration >=
                  deployment.metadata.generation
              ? 'Connected'
              : 'Starting',
            hostname: enabled ? hostname : null,
            message: stopping
              ? 'Stopping the connector; existing connections may remain until its Pod terminates.'
              : message ??
                (!enabled && current.mode !== 'workspace'
                  ? 'Awaiting endpoint enrollment and verified tenant access policy. No remote endpoint is active.'
                  : null),
            updated_at: trx.fn.now(),
          });
      });
  }
}
