import './source-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const { ResourceDiagnostics } = await import(
  '../packages/backend/src/cloud/diagnostics.ts'
);
const { CloudError } = await import('../packages/backend/src/cloud/model.ts');
const { workloadName } = await import(
  '../packages/backend/src/cloud/templates.ts'
);
const id = '12345678-1234-4234-8234-123456789abc';
const environment = '87654321-4321-4321-8321-cba987654321';
const owner = { userRef: 'user:a', tenantRef: 'tenant:a' };
const resource = {
  id,
  kind: 'application',
  phase: 'Ready',
  environment_id: environment,
};
const pod = {
  metadata: {
    name: 'application-pod',
    namespace: 'default',
    labels: { app: workloadName(id), 'homelab-cloud/application-id': id },
  },
  spec: {
    containers: [{ env: [{ name: 'PASSWORD', value: 'never-return' }] }],
  },
  status: {
    phase: 'Running',
    conditions: [{ type: 'Ready', status: 'True' }],
    containerStatuses: [{ name: 'application', ready: true, restartCount: 0 }],
  },
};
function harness({
  row = resource,
  pods = [pod],
  controller,
  fail = false,
} = {}) {
  const calls = [];
  const diagnostics = new ResourceDiagnostics(
    {
      get: async (identity, requested) => {
        assert.equal(requested, id);
        if (identity !== owner) throw new CloudError(404, 'Resource not found');
        return row;
      },
    },
    async target => {
      calls.push(['connect', target]);
      assert.equal(target, row.kind === 'environment' ? id : environment);
      if (fail) throw Error('private-endpoint-and-token');
      return {
        connection: {
          get: async path => {
            calls.push(['get', path]);
            if (path.includes('/pods?')) return { items: pods };
            return controller === undefined
              ? {
                  metadata: { generation: 2 },
                  spec: { replicas: 1 },
                  status: {
                    observedGeneration: 2,
                    readyReplicas: 1,
                    updatedReplicas: 1,
                    availableReplicas: 1,
                  },
                }
              : controller;
          },
          call: async (method, path) => {
            calls.push([method, path]);
            return '2026-10-19T00:00:00Z owned log';
          },
        },
      };
    },
  );
  return { diagnostics, calls };
}
test('diagnostics deny a foreign owner before any virtual connection or log validation', async () => {
  const { diagnostics, calls } = harness();
  await assert.rejects(diagnostics.health({}, id), { status: 404 });
  await assert.rejects(diagnostics.logs({}, id, '../../secrets', []), {
    status: 404,
  });
  assert.deepEqual(calls, []);
});
test('provisioned Ready does not conceal CrashLoopBackOff and never returns Pod secrets', async () => {
  const broken = structuredClone(pod);
  broken.status.conditions[0].status = 'False';
  broken.status.containerStatuses = [
    {
      name: 'application',
      ready: false,
      restartCount: 7,
      state: {
        waiting: { reason: 'CrashLoopBackOff', message: 'never-return' },
      },
      lastState: { terminated: { reason: 'OOMKilled' } },
    },
  ];
  const { diagnostics } = harness({ pods: [broken] });
  const health = await diagnostics.health(owner, id);
  assert.equal(health.state, 'Degraded');
  assert.equal(health.pods[0].containers[0].reason, 'CrashLoopBackOff');
  assert.equal(health.pods[0].containers[0].previousReason, 'OOMKilled');
  assert.equal(health.pods[0].containers[0].restarts, 7);
  assert(!JSON.stringify(health).includes('never-return'));
});
test('live health distinguishes healthy, stale rollout, missing, stopped and unavailable', async () => {
  assert.equal(
    (await harness().diagnostics.health(owner, id)).state,
    'Healthy',
  );
  const controller = {
    metadata: { generation: 3 },
    spec: { replicas: 1 },
    status: {
      observedGeneration: 2,
      readyReplicas: 1,
      updatedReplicas: 1,
      availableReplicas: 1,
    },
  };
  assert.equal(
    (await harness({ controller }).diagnostics.health(owner, id)).state,
    'Degraded',
  );
  assert.equal(
    (await harness({ controller: null }).diagnostics.health(owner, id)).state,
    'Missing',
  );
  assert.equal(
    (
      await harness({
        controller: { spec: { replicas: 0 } },
      }).diagnostics.health(owner, id)
    ).state,
    'Stopped',
  );
  const unavailable = await harness({ fail: true }).diagnostics.health(
    owner,
    id,
  );
  assert.equal(unavailable.state, 'Unavailable');
  assert(!JSON.stringify(unavailable).includes('private-endpoint'));
});
test('logs remain bounded to the selected owned workload and fixed container', async () => {
  const { diagnostics, calls } = harness();
  const logs = await diagnostics.logs(owner, id, pod.metadata.name, 'true');
  assert(logs.text.includes('owned log'));
  assert.equal(logs.previous, true);
  const path = calls.find(c => c[0] === 'GET')[1];
  assert(
    path.startsWith(
      '/api/v1/namespaces/default/pods/application-pod/log?container=application&',
    ),
  );
  assert(
    path.includes(
      'tailLines=200&limitBytes=32768&sinceSeconds=3600&timestamps=true&previous=true',
    ),
  );
  const selector = calls.find(c => c[0] === 'get')[1];
  assert(
    decodeURIComponent(selector).includes(`homelab-cloud/application-id=${id}`),
  );
  await assert.rejects(diagnostics.logs(owner, id, 'another-pod', 'false'), {
    status: 404,
  });
  await assert.rejects(diagnostics.logs(owner, id, '../secrets', 'false'), {
    status: 400,
  });
  await assert.rejects(
    diagnostics.logs(owner, id, [pod.metadata.name], 'false'),
    { status: 400 },
  );
  await assert.rejects(
    diagnostics.logs(owner, id, pod.metadata.name, ['true']),
    { status: 400 },
  );
});
test('mislabeled and foreign namespace Pods are excluded even if returned by the API', async () => {
  for (const bad of [
    { ...pod, metadata: { ...pod.metadata, namespace: 'another' } },
    {
      ...pod,
      metadata: { ...pod.metadata, labels: { app: workloadName(id) } },
    },
  ]) {
    const { diagnostics } = harness({ pods: [bad] });
    assert.equal((await diagnostics.health(owner, id)).state, 'Degraded');
    await assert.rejects(
      diagnostics.logs(owner, id, bad.metadata.name, 'false'),
      { status: 404 },
    );
  }
});
test('deleted resources cannot expose retained diagnostics or logs; environment logs are not host logs', async () => {
  for (const phase of ['Deleted', 'Deleting']) {
    const { diagnostics, calls } = harness({ row: { ...resource, phase } });
    await assert.rejects(diagnostics.health(owner, id), { status: 409 });
    await assert.rejects(
      diagnostics.logs(owner, id, pod.metadata.name, 'false'),
      { status: 409 },
    );
    assert.deepEqual(calls, []);
  }
  const { diagnostics } = harness({
    row: { ...resource, kind: 'environment' },
  });
  assert.equal((await diagnostics.health(owner, id)).state, 'Reachable');
  await assert.rejects(
    diagnostics.logs(owner, id, pod.metadata.name, 'false'),
    { status: 409 },
  );
});

test('service diagnostics use only their StatefulSet, service label and service container', async () => {
  const { serviceName } = await import(
    '../packages/backend/src/cloud/services.ts'
  );
  const servicePod = structuredClone(pod);
  servicePod.metadata.labels = {
    app: serviceName(id),
    'homelab-cloud/service-id': id,
  };
  const { diagnostics, calls } = harness({
    row: { ...resource, kind: 'service' },
    pods: [servicePod],
  });
  assert.equal((await diagnostics.health(owner, id)).state, 'Healthy');
  await diagnostics.logs(owner, id, servicePod.metadata.name, 'false');
  assert(calls.some(c => c[1].includes('/statefulsets/' + serviceName(id))));
  assert(calls.some(c => c[1].includes('/log?container=service&')));
});

test('log failures do not expose API errors and multibyte output stays bounded', async () => {
  const diagnostics = value =>
    new ResourceDiagnostics({ get: async () => resource }, async () => ({
      connection: {
        get: async () => ({ items: [pod] }),
        call: async () => {
          if (value instanceof Error) throw value;
          return value;
        },
      },
    }));
  const output = await diagnostics('😀'.repeat(20000)).logs(
    owner,
    id,
    pod.metadata.name,
    'false',
  );
  assert(Buffer.byteLength(output.text) <= 32768);
  await assert.rejects(
    diagnostics(Error('private token')).logs(
      owner,
      id,
      pod.metadata.name,
      'false',
    ),
    error => error.status === 503 && !error.message.includes('private token'),
  );
});

test('an old ready Pod cannot conceal a new unready rolling replacement', async () => {
  const replacement = structuredClone(pod);
  replacement.metadata.name = 'new-pending-pod';
  replacement.status.conditions[0].status = 'False';
  replacement.status.phase = 'Pending';
  assert.equal(
    (await harness({ pods: [pod, replacement] }).diagnostics.health(owner, id))
      .state,
    'Degraded',
  );
});

test('historical terminal Pods remain inspectable without degrading healthy replacements', async () => {
  const historical = ['Succeeded', 'Failed'].map(phase => {
    const previous = structuredClone(pod);
    previous.metadata.name = 'previous-' + phase.toLowerCase();
    previous.status.phase = phase;
    // Even stale Ready=True must not inflate current readiness.
    return previous;
  });
  const { diagnostics } = harness({ pods: [...historical, pod] });
  const health = await diagnostics.health(owner, id);
  assert.equal(health.state, 'Healthy');
  assert.equal(health.readyReplicas, 1);
  assert.equal(health.pods.length, 3);
  assert.equal(health.pods[0].name, pod.metadata.name);
  assert.deepEqual(
    health.pods.slice(1).map(p => p.phase),
    ['Succeeded', 'Failed'],
  );
  await diagnostics.logs(owner, id, historical[0].metadata.name, 'false');
  const missing = await harness({ pods: historical }).diagnostics.health(
    owner,
    id,
  );
  assert.equal(missing.state, 'Degraded');
  assert.equal(missing.readyReplicas, 0);
});
