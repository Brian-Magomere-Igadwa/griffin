import { randomUUID } from 'node:crypto';
import { CloudError, type Owner } from './model';
import type { CloudStore } from './store';
import type { KubernetesConnection } from './kubernetes';
import { workspaceAccess } from './workspaces';

export const vmNamespace = 'physical-compute';
export const vmImage = {
  name: 'Debian 13',
  url: 'https://cloud.debian.org/images/cloud/trixie/20261021-2638/debian-13-genericcloud-amd64-20261021-2638.qcow2',
  sha512:
    '16e0965312c56feb331049d45d2b1b5778f3f942a33d4300eedbb97527707f2bea87c0006f3e4cc7a25fadbff739c4e235a51fb9bcd1b66fd554f7f8e80ba45c',
};
export function vmInput(input: any) {
  if (
    !input ||
    Object.keys(input).some(k => !['name', 'sshPublicKey'].includes(k)) ||
    typeof input.name !== 'string' ||
    !/^[a-z][a-z0-9-]{1,29}$/.test(input.name)
  )
    throw new CloudError(
      400,
      'Use a name of 2–30 lowercase letters, numbers and hyphens',
    );
  if (
    typeof input.sshPublicKey !== 'string' ||
    input.sshPublicKey.length > 1000 ||
    !/^ssh-ed25519 [A-Za-z0-9+/]{68}={0,2}(?: [^\r\n]{0,100})?$/.test(
      input.sshPublicKey,
    )
  )
    throw new CloudError(
      400,
      'Supply one OpenSSH Ed25519 public key, never a private key',
    );
  const encoded = input.sshPublicKey.split(' ')[1];
  const bytes = Buffer.from(encoded, 'base64');
  if (
    bytes.length !== 51 ||
    bytes.readUInt32BE(0) !== 11 ||
    bytes.subarray(4, 15).toString() !== 'ssh-ed25519' ||
    bytes.readUInt32BE(15) !== 32
  )
    throw new CloudError(400, 'Invalid Ed25519 public key');
  return { name: input.name, sshPublicKey: `ssh-ed25519 ${encoded}` };
}
export function vmObjects(id: string, key: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid VM identity');
  const name = `vm-${id}`;
  const metadata = {
    name,
    namespace: vmNamespace,
    labels: { 'griffin.io/vm-id': id },
  };
  return {
    disk: {
      apiVersion: 'cdi.kubevirt.io/v1beta1',
      kind: 'DataVolume',
      metadata,
      spec: {
        source: { http: { url: vmImage.url } },
        pvc: {
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'local-path',
          resources: { requests: { storage: '8Gi' } },
        },
      },
    },
    init: {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { ...metadata, name: `${name}-init` },
      type: 'Opaque',
      stringData: {
        userdata:
          '#cloud-config\n' +
          JSON.stringify({
            hostname: 'griffin',
            ssh_pwauth: false,
            disable_root: true,
            users: [
              {
                name: 'griffin',
                lock_passwd: true,
                groups: ['sudo'],
                shell: '/bin/bash',
                sudo: ['ALL=(ALL) NOPASSWD:ALL'],
                ssh_authorized_keys: [key],
              },
            ],
          }),
      },
    },
    machine: {
      apiVersion: 'kubevirt.io/v1',
      kind: 'VirtualMachine',
      metadata,
      spec: {
        runStrategy: 'Always',
        template: {
          metadata: { labels: metadata.labels },
          spec: {
            nodeSelector: { 'kubernetes.io/hostname': 'worker-node-1' },
            terminationGracePeriodSeconds: 60,
            readinessProbe: {
              tcpSocket: { port: 22 },
              initialDelaySeconds: 10,
              periodSeconds: 10,
              timeoutSeconds: 2,
            },
            domain: {
              firmware: { bootloader: { efi: { secureBoot: false } } },
              cpu: { cores: 1, features: [{ name: 'vmx', policy: 'disable' }] },
              memory: { guest: '1Gi' },
              resources: {
                requests: { cpu: '1', memory: '1Gi' },
                limits: { cpu: '1', memory: '1536Mi' },
              },
              devices: {
                autoattachGraphicsDevice: false,
                disks: [
                  { name: 'root', disk: { bus: 'virtio' } },
                  { name: 'init', disk: { bus: 'virtio' } },
                ],
                interfaces: [
                  {
                    name: 'default',
                    masquerade: {},
                    macAddress:
                      '02:' +
                      id
                        .replaceAll('-', '')
                        .slice(0, 10)
                        .match(/../g)!
                        .join(':'),
                  },
                ],
              },
            },
            networks: [{ name: 'default', pod: {} }],
            volumes: [
              { name: 'root', dataVolume: { name } },
              {
                name: 'init',
                cloudInitNoCloud: { secretRef: { name: `${name}-init` } },
              },
            ],
          },
        },
      },
    },
    service: {
      apiVersion: 'v1',
      kind: 'Service',
      metadata,
      spec: {
        type: 'NodePort',
        externalTrafficPolicy: 'Local',
        selector: metadata.labels,
        ports: [{ name: 'ssh', port: 22, targetPort: 22, protocol: 'TCP' }],
      },
    },
  };
}
const paths = {
  machine: `/apis/kubevirt.io/v1/namespaces/${vmNamespace}/virtualmachines`,
  instance: `/apis/kubevirt.io/v1/namespaces/${vmNamespace}/virtualmachineinstances`,
  disk: `/apis/cdi.kubevirt.io/v1beta1/namespaces/${vmNamespace}/datavolumes`,
  init: `/api/v1/namespaces/${vmNamespace}/secrets`,
  service: `/api/v1/namespaces/${vmNamespace}/services`,
  pvc: `/api/v1/namespaces/${vmNamespace}/persistentvolumeclaims`,
};
export class VirtualMachines {
  private readonly store: CloudStore;
  private readonly host: KubernetesConnection;
  constructor(store: CloudStore, host: KubernetesConnection) {
    this.store = store;
    this.host = host;
  }
  async migrate() {
    await this.store.db.raw(`CREATE TABLE IF NOT EXISTS cloud_virtual_machines (
      id uuid PRIMARY KEY, tenant_ref text NOT NULL REFERENCES cloud_tenants(tenant_ref),
      name text NOT NULL, ssh_public_key text NOT NULL, desired text NOT NULL DEFAULT 'Running',
      phase text NOT NULL DEFAULT 'Queued', message text, created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now());
      CREATE UNIQUE INDEX IF NOT EXISTS cloud_vm_single_pilot ON cloud_virtual_machines ((true)) WHERE phase <> 'Deleted';`);
  }
  private async row(owner: Owner, id: string) {
    const row = await this.store
      .db('cloud_virtual_machines')
      .where({ id, tenant_ref: owner.tenantRef })
      .whereNot('phase', 'Deleted')
      .first();
    if (!row) throw new CloudError(404, 'Virtual machine not found');
    return row;
  }
  async inventory(owner: Owner, administrator = false) {
    if (!administrator) await workspaceAccess(this.store.db, owner);
    const query = this.store
      .db('cloud_virtual_machines')
      .whereNot('phase', 'Deleted')
      .orderBy('created_at');
    if (!administrator) query.where({ tenant_ref: owner.tenantRef });
    const rows = await query;
    const occupied = await this.store
      .db('cloud_virtual_machines')
      .whereNot('phase', 'Deleted')
      .first();
    return {
      available: true,
      capacity: { maximum: 1, occupied: Boolean(occupied) },
      flavor: { cpu: 1, memoryMiB: 1024, diskGiB: 8 },
      image: vmImage.name,
      machines: await Promise.all(
        rows.map(async row => {
          const service = await this.host.get(`${paths.service}/vm-${row.id}`);
          const port = service?.spec?.ports?.[0]?.nodePort;
          return {
            id: row.id,
            name: row.name,
            ...(administrator ? { tenantRef: row.tenant_ref } : {}),
            phase: row.phase,
            desired: row.desired,
            message: row.message,
            createdAt: row.created_at,
            ssh: port
              ? { host: '192.0.2.11', port, username: 'griffin' }
              : null,
          };
        }),
      ),
    };
  }
  async create(owner: Owner, input: unknown) {
    await workspaceAccess(this.store.db, owner, 'owner');
    const parsed = vmInput(input);
    await this.store.ensureTenant(owner);
    return this.store.db.transaction(async trx => {
      await trx.raw(
        "SELECT pg_advisory_xact_lock(hashtextextended('vm-pilot',0))",
      );
      if (
        await trx('cloud_virtual_machines').whereNot('phase', 'Deleted').first()
      )
        throw new CloudError(
          409,
          'The single platform VM pilot slot is occupied',
        );
      const id = randomUUID();
      await trx('cloud_virtual_machines').insert({
        id,
        tenant_ref: owner.tenantRef,
        name: parsed.name,
        ssh_public_key: parsed.sshPublicKey,
      });
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'VirtualMachineCreated',
        details: JSON.stringify({ id, name: parsed.name, flavor: 'pilot-1' }),
      });
      return { id, phase: 'Queued' };
    });
  }
  async action(owner: Owner, id: string, action: string, input: any) {
    await workspaceAccess(this.store.db, owner, 'owner');
    if (!['start', 'stop', 'reboot', 'delete'].includes(action))
      throw new CloudError(400, 'Unknown VM operation');
    if (action === 'delete' && input?.confirm !== 'DELETE VM AND DISK')
      throw new CloudError(400, 'Confirm deletion of the VM and its disk');
    await this.store.db.transaction(async trx => {
      await trx.raw(
        "SELECT pg_advisory_xact_lock(hashtextextended('vm-pilot',0))",
      );
      const row = await this.row(owner, id);
      if (row.desired === 'Deleted')
        throw new CloudError(409, 'VM deletion is already in progress');
      if (action === 'reboot') {
        if (row.phase !== 'Running')
          throw new CloudError(409, 'The VM must be running to reboot');
        await this.host.call(
          'PUT',
          `/apis/subresources.kubevirt.io/v1/namespaces/${vmNamespace}/virtualmachines/vm-${id}/restart`,
          {},
        );
      } else {
        await this.store
          .db('cloud_virtual_machines')
          .where({ id })
          .update({
            desired:
              action === 'start'
                ? 'Running'
                : action === 'stop'
                ? 'Stopped'
                : 'Deleted',
            phase: 'Queued',
            message: null,
            updated_at: this.store.db.fn.now(),
          });
      }
      await trx('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: `VirtualMachine-${action}`,
        details: JSON.stringify({ id }),
      });
    });
    return { phase: 'Queued' };
  }
  async reconcile() {
    await this.store.db.transaction(async trx => {
      const locked = await trx.raw(
        "SELECT pg_try_advisory_xact_lock(hashtextextended('vm-pilot',0)) AS locked",
      );
      if (!locked.rows[0].locked) return;
      const row = await trx('cloud_virtual_machines')
        .whereNot('phase', 'Deleted')
        .first();
      if (!row) return;
      const name = `vm-${row.id}`;
      try {
        let machine = await this.host.get(`${paths.machine}/${name}`);
        if (row.desired === 'Deleted') {
          if (machine) {
            await this.host.call('DELETE', `${paths.machine}/${name}`);
            return;
          }
          if (await this.host.get(`${paths.instance}/${name}`)) return;
          for (const kind of ['service', 'init', 'disk', 'pvc'] as const) {
            const n = kind === 'init' ? `${name}-init` : name;
            if (await this.host.get(`${paths[kind]}/${n}`)) {
              await this.host.call('DELETE', `${paths[kind]}/${n}`);
              return;
            }
          }
          const volumes = await this.host.get('/api/v1/persistentvolumes');
          if (
            volumes.items.some(
              (v: any) =>
                v.spec?.claimRef?.namespace === vmNamespace &&
                v.spec?.claimRef?.name === name,
            )
          ) {
            await trx('cloud_virtual_machines').where({ id: row.id }).update({
              phase: 'Reclaim pending',
              message:
                'VM removed. Administrator must reclaim the retained physical disk before the pilot slot reopens.',
              updated_at: trx.fn.now(),
            });
            return;
          }
          await trx('cloud_virtual_machines').where({ id: row.id }).update({
            phase: 'Deleted',
            message:
              'Disk claim deleted; retained physical volume requires administrator reclamation',
            updated_at: trx.fn.now(),
          });
          return;
        }
        const objects = vmObjects(row.id, row.ssh_public_key);
        objects.machine.spec.runStrategy =
          row.desired === 'Stopped' ? 'Halted' : 'Always';
        for (const kind of ['init', 'disk', 'service', 'machine'] as const) {
          const object = objects[kind];
          if (!(await this.host.get(`${paths[kind]}/${object.metadata.name}`)))
            await this.host.call('POST', paths[kind], object);
        }
        machine = await this.host.get(`${paths.machine}/${name}`);
        const strategy = row.desired === 'Stopped' ? 'Halted' : 'Always';
        if (machine.spec.runStrategy !== strategy)
          await this.host.call(
            'PATCH',
            `${paths.machine}/${name}`,
            {
              metadata: { resourceVersion: machine.metadata.resourceVersion },
              spec: { runStrategy: strategy },
            },
            'application/merge-patch+json',
          );
        const instance = await this.host.get(`${paths.instance}/${name}`);
        const disk = await this.host.get(`${paths.disk}/${name}`);
        const ready = instance?.status?.conditions?.some(
          (c: any) => c.type === 'Ready' && c.status === 'True',
        );
        const phase =
          row.desired === 'Stopped'
            ? instance
              ? 'Stopping'
              : 'Stopped'
            : ready
            ? 'Running'
            : disk?.status?.phase === 'Succeeded'
            ? 'Starting'
            : 'Importing disk';
        await trx('cloud_virtual_machines')
          .where({ id: row.id })
          .update({
            phase,
            message:
              phase === 'Importing disk'
                ? 'Importing the pinned Debian cloud image'
                : phase === 'Running'
                ? 'VM running; SSH may take another minute during first-boot initialization'
                : null,
            updated_at: trx.fn.now(),
          });
      } catch {
        await trx('cloud_virtual_machines').where({ id: row.id }).update({
          phase: 'Attention',
          message:
            'VM reconciliation failed; retrying. Ask an administrator to inspect compute events.',
          updated_at: trx.fn.now(),
        });
      }
    });
  }
}
