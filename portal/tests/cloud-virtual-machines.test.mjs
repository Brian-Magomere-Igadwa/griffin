import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
const { vmInput, vmObjects, VirtualMachines } = await import(
  '../packages/backend/src/cloud/virtual-machines.ts'
);
const { publicKey } = generateKeyPairSync('ed25519');
const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
const key =
  'ssh-ed25519 ' +
  Buffer.concat([
    Buffer.from([0, 0, 0, 11]),
    Buffer.from('ssh-ed25519'),
    Buffer.from([0, 0, 0, 32]),
    raw,
  ]).toString('base64');
test('VM input accepts only a bounded name and a real Ed25519 public key', () => {
  assert.equal(vmInput({ name: 'my-vm', sshPublicKey: key }).sshPublicKey, key);
  for (const input of [
    { name: '../other', sshPublicKey: key },
    { name: 'my-vm', sshPublicKey: 'PRIVATE KEY' },
    { name: 'my-vm', sshPublicKey: key, hostDisk: '/etc' },
    { name: 'my-vm', sshPublicKey: key + '\ncommand=evil' },
    { name: 'my-vm', sshPublicKey: 'ssh-ed25519 ' + 'A'.repeat(68) },
  ])
    assert.throws(() => vmInput(input));
});
test('VM template is fixed to worker KVM, persistent disk and NAT without host or device passthrough', () => {
  const objects = vmObjects(randomUUID(), key),
    spec = objects.machine.spec.template.spec;
  assert.deepEqual(spec.nodeSelector, {
    'kubernetes.io/hostname': 'worker-node-1',
  });
  assert.equal(spec.domain.cpu.cores, 1);
  assert.equal(spec.domain.firmware.bootloader.efi.secureBoot, false);
  assert.equal(spec.readinessProbe.tcpSocket.port, 22);
  assert.equal(spec.domain.memory.guest, '1Gi');
  const mac = spec.domain.devices.interfaces[0].macAddress;
  assert.match(mac, /^02(:[a-f0-9]{2}){5}$/);
  const same = vmObjects(objects.machine.metadata.name.slice(3), key);
  assert.equal(
    same.machine.spec.template.spec.domain.devices.interfaces[0].macAddress,
    mac,
  );
  assert.deepEqual(spec.networks, [{ name: 'default', pod: {} }]);
  assert.deepEqual(spec.domain.devices.interfaces, [
    {
      name: 'default',
      masquerade: {},
      macAddress: spec.domain.devices.interfaces[0].macAddress,
    },
  ]);
  assert(
    !spec.volumes.some(v => v.hostDisk || v.serviceAccount || v.containerDisk),
  );
  assert(!spec.domain.devices.hostDevices && !spec.domain.devices.gpus);
  assert.equal(objects.disk.spec.pvc.resources.requests.storage, '8Gi');
  const init = JSON.parse(
    objects.init.stringData.userdata.split('\n').slice(1).join('\n'),
  );
  assert.equal(init.ssh_pwauth, false);
  assert.equal(init.disable_root, true);
  assert.deepEqual(init.users[0].ssh_authorized_keys, [key]);
});
test('OS selection chooses only pinned catalog images and preserves Debian as the migration default', () => {
  assert.equal(
    vmInput({ name: 'ubuntu-vm', sshPublicKey: key, os: 'ubuntu-24.04' }).os,
    'ubuntu-24.04',
  );
  assert.equal(
    vmInput({ name: 'debian-vm', sshPublicKey: key }).os,
    'debian-13',
  );
  for (const os of ['windows', 'https://evil.example/image', null, '__proto__'])
    assert.throws(() => vmInput({ name: 'bad-os', sshPublicKey: key, os }));
  const ubuntu = vmObjects(randomUUID(), key, 'ubuntu-24.04');
  assert.match(
    ubuntu.disk.spec.source.http.url,
    /releases\/noble\/release-20261017\/ubuntu-24.04-server-cloudimg-amd64.img$/,
  );
  assert.equal(ubuntu.disk.spec.pvc.resources.requests.storage, '8Gi');
});
test(
  'real database serializes the global pilot slot and denies foreign lifecycle operations',
  { skip: !process.env.CLOUD_TEST_DATABASE_URL },
  async () => {
    const { default: knex } = await import('knex');
    const { CloudStore } = await import(
      '../packages/backend/src/cloud/store.ts'
    );
    const url = new URL(process.env.CLOUD_TEST_DATABASE_URL),
      admin = knex({ client: 'pg', connection: url.toString() });
    const name = 'vm_test_' + randomUUID().replaceAll('-', '');
    let db;
    try {
      await admin.raw('CREATE DATABASE ??', [name]);
      url.pathname = '/' + name;
      db = knex({
        client: 'pg',
        connection: url.toString(),
        pool: { min: 0, max: 10 },
      });
      const store = new CloudStore(db);
      await store.migrate();
      const owner = {
        tenantRef: 'group:default/t-' + 'a'.repeat(40),
        userRef: 'user:default/u-' + 'a'.repeat(40),
      };
      const other = {
        tenantRef: 'group:default/t-' + 'b'.repeat(40),
        userRef: 'user:default/u-' + 'b'.repeat(40),
      };
      await store.ensureTenant(owner);
      await store.ensureTenant(other);
      let calls = 0;
      const vms = new VirtualMachines(store, {
        get: async () => null,
        call: async () => {
          calls++;
        },
      });
      await vms.migrate();
      const attempts = await Promise.allSettled(
        Array.from({ length: 8 }, () =>
          vms.create(owner, { name: 'pilot-vm', sshPublicKey: key }),
        ),
      );
      assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1);
      assert(
        attempts
          .filter(x => x.status === 'rejected')
          .every(x => x.reason.status === 409),
      );
      const { NetworkControls } = await import(
        '../packages/backend/src/cloud/network-controls.ts'
      );
      const networking = new NetworkControls(store, {});
      await networking.migrate();
      const envA = randomUUID(),
        envB = randomUUID(),
        appA = randomUUID(),
        appB = randomUUID(),
        appForeign = randomUUID();
      for (const [rid, tenant, kind, env] of [
        [envA, owner.tenantRef, 'environment', null],
        [envB, owner.tenantRef, 'environment', null],
        [appA, owner.tenantRef, 'application', envA],
        [appB, owner.tenantRef, 'application', envB],
        [appForeign, other.tenantRef, 'application', envA],
      ])
        await db('cloud_resources').insert({
          id: rid,
          tenant_ref: tenant,
          kind,
          name: 'firewall-test',
          environment_id: env,
          phase: 'Ready',
          spec: '{}',
        });
      const settings = {
        internet: true,
        householdIngress: true,
        projects: [],
        firewalls: [
          {
            resourceId: appA,
            kind: 'application',
            direction: 'inbound',
            protocol: 'TCP',
            port: 8080,
            peer: 'gateway',
          },
        ],
      };
      await networking.preview(owner, envA, settings);
      assert.equal(
        Number((await db('cloud_network_controls').count('* as n').first()).n),
        0,
      );
      for (const [target, status] of [
        [appB, 400],
        [appForeign, 404],
      ])
        await assert.rejects(
          () =>
            networking.preview(owner, envA, {
              ...settings,
              firewalls: [{ ...settings.firewalls[0], resourceId: target }],
            }),
          e => e.status === status,
        );
      const id = attempts.find(x => x.status === 'fulfilled').value.id;
      for (const action of ['start', 'stop', 'reboot', 'delete'])
        await assert.rejects(
          () =>
            vms.action(other, id, action, { confirm: 'DELETE VM AND DISK' }),
          e => e.status === 404,
        );
      const rule = {
        resourceId: id,
        kind: 'vm',
        direction: 'inbound',
        protocol: 'TCP',
        port: 22,
        peer: 'any',
      };
      await assert.rejects(
        () => vms.firewall(other, id, { rules: [rule] }, true),
        e => e.status === 404,
      );
      await assert.rejects(
        () =>
          vms.firewall(
            owner,
            id,
            { rules: [{ ...rule, resourceId: randomUUID() }] },
            true,
          ),
        e => e.status === 400,
      );
      assert.equal(
        (await vms.firewall(owner, id, { rules: [rule] })).phase,
        'Preview',
      );
      assert.deepEqual(
        (await db('cloud_virtual_machines').where({ id }).first()).firewall,
        [],
      );
      await vms.firewall(owner, id, { rules: [rule] }, true);
      assert.deepEqual(
        (await db('cloud_virtual_machines').where({ id }).first()).firewall,
        [rule],
      );
      await vms.firewall(owner, id, { rules: [] }, true);
      assert.equal(calls, 0);
      assert.equal((await vms.inventory(other)).machines.length, 0);
      await assert.rejects(
        () => vms.action(owner, id, 'delete', {}),
        e => e.status === 400,
      );
      await vms.action(owner, id, 'stop', {});
      assert.equal(
        (await db('cloud_virtual_machines').where({ id }).first()).desired,
        'Stopped',
      );
      await db('cloud_virtual_machines')
        .where({ id })
        .update({ phase: 'Reclaim pending', desired: 'Deleted' });
      await assert.rejects(
        () => vms.create(other, { name: 'another-vm', sshPublicKey: key }),
        e => e.status === 409,
      );
    } finally {
      if (db) await db.destroy();
      await admin.raw('DROP DATABASE IF EXISTS ??', [name]);
      await admin.destroy();
    }
  },
);
