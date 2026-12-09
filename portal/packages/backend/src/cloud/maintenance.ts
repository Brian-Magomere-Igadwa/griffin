import { personalWorkspace } from './workspaces';
import { randomUUID } from 'node:crypto';
import { CloudError } from './model';
import type { CloudStore } from './store';
import type { KubernetesConnection } from './kubernetes';
import { operationalHealth } from './operational-health';
export const maintenanceNamespace = 'physical-maintenance';
export const maintenanceImage =
  'ghcr.io/siderolabs/talosctl@sha256:d9dfbf5882f4dc4aa8d82749255194411cc4c064cc11c868fed001dd84747dc4';
const targets: Record<string, string> = {
  'control-plane-1': '192.0.2.10',
  'worker-node-1': '192.0.2.11',
};
export function maintenanceJob(id: string, target: string) {
  if (!/^[a-f0-9-]{36}$/.test(id) || !targets[target])
    throw new CloudError(400, 'Choose a registered physical node');
  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: 'reboot-' + id,
      namespace: maintenanceNamespace,
      labels: { 'griffin.io/maintenance-id': id },
    },
    spec: {
      backoffLimit: 0,
      activeDeadlineSeconds: 120,
      ttlSecondsAfterFinished: 86400,
      template: {
        spec: {
          restartPolicy: 'Never',
          automountServiceAccountToken: false,
          nodeSelector: { 'kubernetes.io/hostname': 'control-plane-1' },
          tolerations: [
            {
              key: 'node-role.kubernetes.io/control-plane',
              operator: 'Exists',
              effect: 'NoSchedule',
            },
          ],
          securityContext: {
            runAsNonRoot: true,
            runAsUser: 1000,
            runAsGroup: 1000,
            fsGroup: 1000,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          containers: [
            {
              name: 'talos',
              image: maintenanceImage,
              command: ['/talosctl'],
              args: [
                '--talosconfig',
                '/etc/talos/config',
                '--endpoints',
                '192.0.2.10',
                '--nodes',
                targets[target],
                'reboot',
                '--wait=false',
              ],
              securityContext: {
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                capabilities: { drop: ['ALL'] },
              },
              resources: {
                requests: { cpu: '10m', memory: '32Mi' },
                limits: { cpu: '100m', memory: '128Mi' },
              },
              volumeMounts: [
                { name: 'identity', mountPath: '/etc/talos', readOnly: true },
              ],
            },
          ],
          volumes: [
            {
              name: 'identity',
              secret: { secretName: 'talos-maintenance', defaultMode: 288 },
            },
          ],
        },
      },
    },
  };
}
export function maintenanceReady(
  operations: any,
  nodes: any[],
  vms: any[],
  credential: any,
  now = Date.now(),
) {
  const checks = [
    {
      name: 'Both registered nodes Ready',
      passed:
        nodes.length === 2 &&
        Object.keys(targets).every(name =>
          nodes.some(
            n =>
              n.metadata.name === name &&
              (n.status.addresses ?? []).some(
                (a: any) =>
                  a.type === 'InternalIP' && a.address === targets[name],
              ) &&
              (n.status.conditions ?? []).some(
                (c: any) => c.type === 'Ready' && c.status === 'True',
              ),
          ),
        ),
    },
    {
      name: 'No node pressure',
      passed:
        nodes.length === 2 &&
        nodes.every(n =>
          ['DiskPressure', 'MemoryPressure', 'PIDPressure'].every(type =>
            (n.status.conditions ?? []).some(
              (c: any) => c.type === type && c.status === 'False',
            ),
          ),
        ),
    },
    {
      name: 'GitOps healthy and synchronized',
      passed:
        operations.gitops.available &&
        operations.gitops.applications.length > 0 &&
        operations.gitops.applications.every((a: any) => a.state === 'Ready'),
    },
    {
      name: 'Fresh off-node backup and SQL restore evidence',
      passed:
        operations.recovery?.available &&
        operations.recovery.backupState === 'Ready' &&
        operations.recovery.restoreState === 'Ready',
    },
    {
      name: 'No active VM requires interruption handling',
      passed: vms.length === 0,
    },
    {
      name: 'Maintenance identity installed and current',
      passed:
        credential?.data?.enabled === 'true' &&
        Date.parse(credential.data.expiresAt) > now + 3600000,
    },
  ];
  return checks.map(c => ({ ...c, passed: Boolean(c.passed) }));
}
export class Maintenance {
  private readonly store: CloudStore;
  private readonly host: KubernetesConnection;
  constructor(store: CloudStore, host: KubernetesConnection) {
    this.store = store;
    this.host = host;
  }
  async migrate() {
    await this.store.db.raw(
      `CREATE TABLE IF NOT EXISTS cloud_maintenance(id uuid PRIMARY KEY,actor_ref text NOT NULL,target text NOT NULL,boot_id text NOT NULL,phase text NOT NULL DEFAULT 'Submitted',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());`,
    );
  }
  async inventory() {
    const [operations, nodes, vms, credential] = await Promise.all([
      operationalHealth(this.host),
      this.host.get('/api/v1/nodes'),
      this.host.get(
        '/apis/kubevirt.io/v1/namespaces/physical-compute/virtualmachineinstances',
      ),
      this.host.get(
        '/api/v1/namespaces/physical-portal/configmaps/griffin-maintenance-status',
      ),
    ]);
    if (
      !Array.isArray(nodes?.items) ||
      nodes.metadata?.continue ||
      !Array.isArray(vms?.items) ||
      vms.metadata?.continue
    )
      throw new CloudError(503, 'Maintenance observations are incomplete');
    return {
      checks: maintenanceReady(operations, nodes.items, vms.items, credential),
      nodes: nodes.items
        .filter((n: any) => targets[n.metadata.name])
        .map((n: any) => ({
          name: n.metadata.name,
          ready: (n.status.conditions ?? []).some(
            (c: any) => c.type === 'Ready' && c.status === 'True',
          ),
        })),
      history: await this.store
        .db('cloud_maintenance')
        .select('id', 'target', 'phase', 'created_at', 'updated_at')
        .orderBy('created_at', 'desc')
        .limit(20),
    };
  }
  async reboot(actor: string, input: any) {
    if (
      !input ||
      Object.keys(input).some(
        k => !['target', 'confirmation', 'acceptInterruption'].includes(k),
      ) ||
      !targets[input.target] ||
      input.confirmation !== input.target ||
      input.acceptInterruption !== true
    )
      throw new CloudError(
        400,
        'Confirm the exact node name and accept temporary service interruption',
      );
    const auditTenant = personalWorkspace(actor);
    await this.store.ensureTenant({ userRef: actor, tenantRef: auditTenant });
    return this.store.db
      .transaction(async trx => {
        await trx.raw('SELECT pg_advisory_xact_lock(741936)');
        const active = await trx('cloud_maintenance')
          .whereIn('phase', ['Submitted', 'Observing'])
          .first();
        if (active)
          throw new CloudError(
            409,
            'Wait for the active node maintenance request',
          );
        const preflight = await this.inventory();
        if (preflight.checks.some(c => !c.passed))
          throw new CloudError(
            409,
            'All maintenance preflight checks must pass',
          );
        const node = await this.host.get('/api/v1/nodes/' + input.target);
        if (!node?.status?.nodeInfo?.bootID)
          throw new CloudError(503, 'Node boot identity unavailable');
        const id = randomUUID();
        await trx('cloud_maintenance').insert({
          id,
          actor_ref: actor,
          target: input.target,
          boot_id: node.status.nodeInfo.bootID,
        });
        await trx('cloud_admin_actions').insert({
          id: randomUUID(),
          actor_ref: actor,
          target_ref: auditTenant,
          action: 'NodeRebootRequested',
          details: JSON.stringify({ id, node: input.target }),
        });
        // Commit before submitting the one-shot job. A failed submission never retries a reboot automatically.
        return { id, phase: 'Submitted' };
      })
      .then(async row => {
        try {
          const stored = await this.store
            .db('cloud_maintenance')
            .where({ id: row.id })
            .first();
          await this.host.call(
            'POST',
            `/apis/batch/v1/namespaces/${maintenanceNamespace}/jobs`,
            maintenanceJob(row.id, stored.target),
          );
          await this.store
            .db('cloud_maintenance')
            .where({ id: row.id })
            .update({ phase: 'Observing', updated_at: this.store.db.fn.now() });
        } catch {
          await this.store
            .db('cloud_maintenance')
            .where({ id: row.id })
            .update({ phase: 'Attention', updated_at: this.store.db.fn.now() });
          throw new CloudError(
            503,
            'Maintenance job was not confirmed; inspect the request before trying again',
          );
        }
        return row;
      });
  }
  async reconcile() {
    for (const row of await this.store
      .db('cloud_maintenance')
      .whereIn('phase', ['Submitted', 'Observing'])) {
      try {
        const node = await this.host.get('/api/v1/nodes/' + row.target);
        const ready =
          typeof node?.status?.nodeInfo?.bootID === 'string' &&
          node.status.nodeInfo.bootID.length > 0 &&
          node.status.nodeInfo.bootID !== row.boot_id &&
          (node?.status?.conditions ?? []).some(
            (c: any) => c.type === 'Ready' && c.status === 'True',
          );
        const job = await this.host.get(
          `/apis/batch/v1/namespaces/${maintenanceNamespace}/jobs/reboot-${row.id}`,
        );
        const phase = ready
          ? 'Completed'
          : job?.status?.failed ||
            Date.now() - new Date(row.created_at).getTime() > 20 * 60000
          ? 'Attention'
          : row.phase;
        if (phase !== row.phase)
          await this.store
            .db('cloud_maintenance')
            .where({ id: row.id })
            .update({ phase, updated_at: this.store.db.fn.now() });
      } catch {
        /* A control-plane restart temporarily interrupts observations. Never resend it. */
      }
    }
  }
}
