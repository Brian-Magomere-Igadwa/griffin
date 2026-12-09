import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { networkInput, networkPolicy } = await import(
  '../packages/backend/src/cloud/network-controls.ts'
);
const env = '134f7458-5b45-4e25-a44e-43a93682c231';
test('network controls accept only bounded own-project restrictions', () => {
  const good = {
    internet: true,
    householdIngress: true,
    projects: [{ namespace: 'sql-notes', peers: ['counter-demo'] }],
  };
  assert.deepEqual(networkInput(good), good);
  for (const p of [
    { internet: 'yes' },
    { tenant: 'foreign' },
    { projects: [{ namespace: 'kube-system', peers: [] }] },
    {
      projects: [
        { namespace: 'a', peers: [] },
        { namespace: 'a', peers: [] },
      ],
    },
  ])
    assert.throws(() => networkInput({ ...good, ...p }));
});
test('generated firewall never adds positive allows or selects the virtual control plane', () => {
  const p = networkPolicy(env, {
    internet: false,
    householdIngress: false,
    projects: [{ namespace: 'sql-notes', peers: ['counter-demo'] }],
  });
  assert.equal(p.metadata.namespace, 'tenant-' + env.replaceAll('-', ''));
  for (const rule of p.specs) {
    assert.equal(
      rule.endpointSelector.matchLabels[
        'k8s:io.cilium.k8s.policy.serviceaccount'
      ],
      'environment-workload',
    );
    assert(!rule.ingress && !rule.egress);
    assert.deepEqual(rule.enableDefaultDeny, { ingress: false, egress: false });
  }
  assert.deepEqual(p.specs[0].egressDeny, [{ toEntities: ['world'] }]);
  assert(
    p.specs[1].egressDeny[0].toEndpoints[0].matchExpressions[0].values.includes(
      'kube-system',
    ),
  );
  assert(
    p.specs[1].ingressDeny[0].fromEndpoints[0].matchExpressions[0].values.includes(
      'counter-demo',
    ),
  );
});

test('default controls remove the supplemental firewall rather than submitting an empty Cilium rule', () => {
  assert.equal(
    networkPolicy(env, {
      internet: true,
      householdIngress: true,
      projects: [],
    }),
    null,
  );
});
