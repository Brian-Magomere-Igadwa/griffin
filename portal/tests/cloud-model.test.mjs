import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ownerFromIdentity,
  validateInput,
  requestKey,
  inputHash,
} from '../packages/backend/src/cloud/model.ts';

const id = '12345678-1234-4234-8234-123456789abc';
const subjectA = 'a'.repeat(40);
const subjectB = 'b'.repeat(40);
test('ownership requires the signed group that matches the immutable user identity', () => {
  assert.deepEqual(
    ownerFromIdentity(`user:default/u-${subjectA}`, [
      `group:default/t-${subjectA}`,
    ]),
    {
      userRef: `user:default/u-${subjectA}`,
      tenantRef: `group:default/t-${subjectA}`,
    },
  );
  assert.throws(() =>
    ownerFromIdentity(`user:default/u-${subjectA}`, [
      `group:default/t-${subjectB}`,
    ]),
  );
  assert.throws(() =>
    ownerFromIdentity('user:default/admin', [`group:default/t-${subjectA}`]),
  );
});
test('clients cannot supply owner, namespace, quotas or arbitrary manifests', () => {
  for (const key of [
    'owner',
    'tenantRef',
    'namespace',
    'quota',
    'manifest',
    'kind',
  ]) {
    assert.throws(() =>
      validateInput('environment', { name: 'project', [key]: 'override' }),
    );
  }
  assert.throws(() => validateInput('environment', []));
  assert.throws(() => validateInput('environment', { name: '../../argocd' }));
});
test('application inputs cannot inject shell commands or choose privileged ports', () => {
  const input = {
    name: 'web',
    environmentId: id,
    image: 'nginxinc/nginx-unprivileged:1.27-alpine',
    port: 8080,
  };
  assert.equal(validateInput('application', input).port, 8080);
  assert.throws(() =>
    validateInput('application', { ...input, image: 'nginx; cat /etc/passwd' }),
  );
  assert.throws(() => validateInput('application', { ...input, port: 80 }));
  assert.throws(() =>
    validateInput('application', { ...input, environmentId: '../other' }),
  );
});
test('canonical request hashes detect changed payloads and tolerate field order', () => {
  const first = validateInput('environment', { name: 'project' });
  assert.equal(
    inputHash(first),
    inputHash(validateInput('environment', { name: 'project' })),
  );
  assert.notEqual(
    inputHash(first),
    inputHash(validateInput('environment', { name: 'different' })),
  );
  assert.equal(requestKey('request_1234'), 'request_1234');
  assert.throws(() => requestKey('unsafe\nheader'));
});

// Resolve source-relative TS imports without installing a second build tool locally.
const { registerHooks } = await import('node:module');
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        specifier.startsWith('.') &&
        !specifier.endsWith('.ts')
      ) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});
const { environmentManifests, applicationManifests, namespaceFor } =
  await import('../packages/backend/src/cloud/templates.ts');

test('environment isolation uses server-generated IDs, persistent state and separate workload identity', () => {
  const owner = ownerFromIdentity(`user:default/u-${subjectA}`, [
    `group:default/t-${subjectA}`,
  ]);
  const resources = environmentManifests(id, owner, 'project');
  const namespace = resources.find(r => r.kind === 'Namespace');
  assert.equal(
    namespace.metadata.labels['pod-security.kubernetes.io/enforce'],
    'restricted',
  );
  assert.equal(namespace.metadata.name, namespaceFor(id));
  assert.throws(() => namespaceFor('../../kube-system'));
  const app = resources.find(r => r.kind === 'Application');
  const values = app.spec.source.helm.valuesObject;
  assert.equal(
    values.controlPlane.statefulSet.persistence.volumeClaim.enabled,
    true,
  );
  assert.equal(
    values.controlPlane.statefulSet.persistence.volumeClaim.retentionPolicy,
    'Retain',
  );
  assert.notEqual(
    values.controlPlane.advanced.serviceAccount.name,
    values.controlPlane.advanced.workloadServiceAccount.name,
  );
  assert.equal(values.sync.toHost.serviceAccounts.enabled, false);
  assert.equal(values.sync.toHost.ingresses.enabled, false);
  const controlAccess = resources.find(
    r => r.metadata.name === 'control-plane-access',
  );
  assert.equal(
    controlAccess.spec.endpointSelector.matchLabels[
      'k8s:io.cilium.k8s.policy.serviceaccount'
    ],
    'environment-control-plane',
  );
});
test('application template does not provide host credentials, privileged execution or host mounts', () => {
  const input = validateInput('application', {
    name: 'web',
    environmentId: id,
    image: 'nginxinc/nginx-unprivileged:1.27-alpine',
    port: 8080,
  });
  const resources = applicationManifests(id, input);
  const pod = resources[0].spec.template.spec;
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.securityContext.runAsNonRoot, true);
  assert.equal(
    pod.containers[0].securityContext.allowPrivilegeEscalation,
    false,
  );
  assert.ok(pod.volumes.every(volume => !volume.hostPath));
  assert.equal(resources[1].spec.type, undefined);
});

const { writeDesiredFiles, DesiredStateGit } = await import(
  '../packages/backend/src/cloud/git.ts'
);
const { mkdtemp, readFile, symlink, mkdir, rm } = await import(
  'node:fs/promises'
);
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
test('desired-state writer rejects path traversal, platform repo access and symlink escape', async () => {
  assert.throws(
    () =>
      new DesiredStateGit('git@github.com:owner/homelab-cloud-playground.git'),
  );
  const directory = await mkdtemp(join(tmpdir(), 'cloud-writer-test-'));
  const outside = await mkdtemp(join(tmpdir(), 'cloud-outside-test-'));
  try {
    await assert.rejects(() =>
      writeDesiredFiles(directory, { '../credentials': 'bad' }),
    );
    await mkdir(join(directory, 'root'));
    const path = `root/env-${id}.json`;
    await writeDesiredFiles(directory, { [path]: '{"safe":true}' });
    assert.equal(
      await readFile(join(directory, path), 'utf8'),
      '{"safe":true}',
    );
    await writeDesiredFiles(directory, { [path]: null });
    await assert.rejects(() => readFile(join(directory, path), 'utf8'));
    await rm(join(directory, 'root'), { recursive: true });
    await symlink(outside, join(directory, 'root'));
    await assert.rejects(() =>
      writeDesiredFiles(directory, { [path]: 'escape' }),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('gateway ingress is limited to a published application and its declared port', async () => {
  const { applicationIngress } = await import(
    '../packages/backend/src/cloud/templates.ts'
  );
  const owner = ownerFromIdentity(`user:default/u-${subjectA}`, [
    `group:default/t-${subjectA}`,
  ]);
  const env = environmentManifests(id, owner, 'project');
  assert.equal(
    env.find(resource => resource.metadata.name === 'workload-access').spec
      .ingress,
    undefined,
  );
  const routes = applicationIngress(id, id, 'generated-service', 8080);
  const named = routes.find(
    r => r.kind === 'Ingress' && r.metadata.name.endsWith('-named'),
  );
  assert.equal(
    named.spec.rules[0].host,
    `app-${id.replaceAll('-', '')}.apps.homelab.infra`,
  );
  assert.equal(named.spec.rules[0].http.paths[0].path, '/');
  assert.equal(
    named.spec.rules[0].http.paths[0].backend.service.name,
    'generated-service',
  );
  const policy = applicationIngress(id, id, 'generated-service', 8080).find(
    resource => resource.kind === 'CiliumNetworkPolicy',
  );
  assert.equal(
    policy.spec.endpointSelector.matchLabels[
      'k8s:homelab-cloud/application-id'
    ],
    id,
  );
  assert.deepEqual(policy.spec.ingress[0].toPorts[0].ports, [
    { port: '8080', protocol: 'TCP' },
  ]);
});
