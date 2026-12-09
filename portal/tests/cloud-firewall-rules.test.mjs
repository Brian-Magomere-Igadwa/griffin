import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { firewallRules, firewallSpec } = await import(
  '../packages/backend/src/cloud/firewall-rules.ts'
);
const { networkInput, networkPolicy } = await import(
  '../packages/backend/src/cloud/network-controls.ts'
);
const id = '134f7458-5b45-4e25-a44e-43a93682c231';
const rule = {
  resourceId: id,
  kind: 'application',
  direction: 'inbound',
  protocol: 'TCP',
  port: 8080,
  peer: 'gateway',
};
test('firewall input rejects privilege fields, malformed CIDRs, unsupported protocols and unbounded rules', () => {
  assert.deepEqual(firewallRules([rule]), [rule]);
  for (const patch of [
    { action: 'allow' },
    { resourceId: 'foreign' },
    { kind: 'vm' },
    { protocol: 'SCTP' },
    { port: 0 },
    { port: 65536 },
    { peer: 'host' },
    { direction: 'outbound' },
    { peer: 'cidr', cidr: '192.168.1.7/24' },
    { peer: 'cidr', cidr: '999.1.1.1/24' },
    { peer: 'any', cidr: '0.0.0.0/0' },
  ])
    assert.throws(() => firewallRules([{ ...rule, ...patch }]));
  assert.throws(() => firewallRules(Array.from({ length: 17 }, () => rule)));
});
test('targeted policies only deny traffic, select workload identity and preserve host isolation', () => {
  const parsed = networkInput({
    internet: true,
    householdIngress: true,
    projects: [],
    firewalls: [rule],
  });
  const policy = networkPolicy(id, parsed);
  assert.equal(policy.metadata.namespace, 'tenant-' + id.replaceAll('-', ''));
  const spec = policy.specs[0];
  assert(!spec.ingress && !spec.egress);
  assert.equal(
    spec.endpointSelector.matchLabels['k8s:homelab-cloud/application-id'],
    id,
  );
  assert.equal(
    spec.endpointSelector.matchLabels[
      'k8s:io.cilium.k8s.policy.serviceaccount'
    ],
    'environment-workload',
  );
  assert.deepEqual(spec.ingressDeny[0].toPorts, [
    { ports: [{ port: '8080', protocol: 'TCP' }] },
  ]);
  assert.equal(
    spec.ingressDeny[0].fromEndpoints[0].matchLabels[
      'k8s:io.kubernetes.pod.namespace'
    ],
    'traefik',
  );
});
test('VM firewall accepts only VM rules and scopes IPv4 outbound denial to its owned identity', () => {
  const r = {
    ...rule,
    kind: 'vm',
    direction: 'outbound',
    protocol: 'UDP',
    port: 53,
    peer: 'cidr',
    cidr: '203.0.113.0/24',
  };
  const p = firewallSpec(firewallRules([r], true)[0]);
  assert.deepEqual(p.endpointSelector.matchLabels, {
    'k8s:griffin.io/vm-id': id,
  });
  assert.deepEqual(p.egressDeny[0].toCIDR, ['203.0.113.0/24']);
  assert(!p.ingress && !p.egress);
  assert.throws(() =>
    firewallRules([{ ...r, peer: 'gateway', direction: 'inbound' }], true),
  );
});
