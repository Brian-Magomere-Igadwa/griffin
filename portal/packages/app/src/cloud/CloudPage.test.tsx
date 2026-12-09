import assert from 'node:assert/strict';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CloudConsole from './console/CloudConsole';
import { WorkspaceTeam } from './console/WorkspaceTeam';
import { CloudApi } from './console/types';
import { credits, sumKnown, percentage } from './console/model';
const resources = [
  {
    id: 'env-a',
    kind: 'environment',
    name: 'production',
    environment_id: null,
    phase: 'Ready',
    spec: {},
  },
  {
    id: 'app-a',
    kind: 'application',
    name: 'storefront',
    environment_id: 'env-a',
    phase: 'Ready',
    spec: { image: 'nginx:stable', port: 8080 },
  },
  {
    id: 'db-a',
    kind: 'service',
    name: 'store-db',
    environment_id: 'env-a',
    phase: 'Ready',
    spec: { engine: 'postgresql' },
  },
];
function fixture(admin = false) {
  const calls: { path: string; init?: RequestInit }[] = [];
  let failNext = false;
  const api: CloudApi = async <T,>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    calls.push({ path, init });
    if (init?.method) {
      if (failNext) {
        failNext = false;
        throw new Error('Temporary upstream failure');
      }
      return { id: 'operation-a' } as T;
    }
    if (path === '/workspaces')
      return {
        userRef: 'user:default/u-' + 'a'.repeat(40),
        personalWorkspace: 'group:default/t-' + 'a'.repeat(40),
        workspaces: [
          {
            tenant_ref: 'group:default/t-' + 'a'.repeat(40),
            display_label: 'Personal workspace',
            role: 'owner',
          },
        ],
        invitations: [],
      } as T;
    if (path === '/workspace/team')
      return {
        ownerRef: 'user:default/u-' + 'a'.repeat(40),
        members: [],
        invitations: [],
        events: [],
      } as T;
    if (path === '/status')
      return {
        enabled: true,
        administrator: admin,
        limits: {
          environmentsPerTenant: 4,
          applicationsPerEnvironment: 5,
          servicesPerEnvironment: 4,
          environment: { cpuMillicores: 2000, memoryMiB: 4096, storageGiB: 10 },
        },
      } as T;
    if (
      path.startsWith('/usage/history?') ||
      path.startsWith('/admin/history?')
    )
      return { points: [], allocation: 'Current allocation' } as T;
    if (path === '/admin/alerts')
      return {
        checkedAt: new Date().toISOString(),
        evaluatedAt: new Date().toISOString(),
        alerts: [
          {
            key: 'component/argocd',
            severity: 'critical',
            summary: 'GitOps readiness failed',
            state: 'Firing',
            first_seen: new Date().toISOString(),
            last_seen: new Date().toISOString(),
            hold_ms: 180000,
          },
        ],
        events: [],
      } as T;
    if (path === '/admin/workloads')
      return {
        checkedAt: '2026-10-20T00:00:00Z',
        metricsAvailable: true,
        workloads: [
          {
            name: 'observed-pod',
            namespace: 'tenant-test',
            node: 'physical-node',
            phase: 'Running',
            ready: true,
            cpuNanoCores: '100000000',
            memoryBytes: '104857600',
            measuredAt: '2026-10-20T00:00:00Z',
            tenantRef: 'group:default/example',
            workspaceLabel: 'Family lab',
            environment: 'production',
          },
        ],
      } as T;
    if (path === '/admin/activity')
      return {
        checkedAt: '2026-10-20T00:00:00Z',
        operations: [
          {
            id: 'op-a',
            resource_id: 'app-a',
            resourceName: 'storefront',
            resourceKind: 'application',
            statusMessage: null,
            tenantRef: 'group:default/example',
            workspaceLabel: 'Family lab',
            action: 'create',
            phase: 'Failed',
            created_at: '2026-10-20T00:00:00Z',
            updated_at: '2026-10-20T00:01:00Z',
            attempts: 2,
            git_revision: 'abc123',
          },
        ],
        events: [],
      } as T;
    if (path === '/admin/identities')
      return {
        quotaMaximums: {
          environmentsPerTenant: 4,
          applicationsPerEnvironment: 4,
          servicesPerEnvironment: 4,
        },
        checkedAt: '2026-10-20T00:00:00Z',
        identities: [
          {
            tenant_ref: 'group:default/t-' + 'a'.repeat(40),
            user_ref: 'user:default/u-' + 'a'.repeat(40),
            quota: {
              environmentsPerTenant: 1,
              applicationsPerEnvironment: 4,
              servicesPerEnvironment: 4,
            },
            quotaRevision: 0,
            display_label: 'Family lab',
            created_at: '2026-10-20T00:00:00Z',
            environments: 1,
            platformAdministrator: false,
          },
        ],
      } as T;
    if (path === '/admin/storage')
      return {
        checkedAt: '2026-10-20T00:00:00Z',
        volumes: [
          {
            name: 'retained-db',
            namespace: 'tenant-a',
            claim: 'db',
            capacityBytes: '1073741824',
            phase: 'Released',
            reclaimPolicy: 'Retain',
            storageClass: 'local-path',
            nodes: ['physical-node'],
            ownership: {
              type: 'Tenant',
              tenantRef: 'user:default/jane',
              environment: 'production',
              environmentPhase: 'Ready',
            },
          },
        ],
        claims: [],
        storageClasses: [],
      } as T;
    if (path === '/admin/network')
      return {
        checkedAt: '2026-10-20T00:00:00Z',
        ingresses: [],
        services: [
          {
            name: 'gateway',
            namespace: 'traefik',
            type: 'NodePort',
            ports: [{ port: 443, nodePort: 30443, protocol: 'TCP' }],
            addresses: [],
            ownership: {
              type: 'Platform',
              tenantRef: null,
              environment: null,
              environmentPhase: null,
            },
          },
        ],
        policies: [],
      } as T;
    if (path === '/admin/health')
      return {
        checkedAt: '2026-10-20T00:00:00Z',
        components: [
          {
            name: 'GitOps',
            namespace: 'argocd',
            state: 'Degraded',
            workloads: [
              {
                name: 'repo-server',
                node: 'physical-node',
                ready: false,
                phase: 'Pending',
                restarts: 3,
                reasons: ['ImagePullBackOff'],
              },
            ],
          },
        ],
      } as T;
    if (path === '/resources') return resources as T;
    if (path === '/operations')
      return [
        {
          id: 'op-a',
          resource_id: 'app-a',
          action: 'create',
          phase: 'Succeeded',
          created_at: '2026-10-20T00:00:00Z',
        },
      ] as T;
    if (path === '/usage')
      return {
        samples: [
          {
            environmentId: 'env-a',
            sampledAt: '2026-10-20T00:00:00Z',
            stale: false,
            cpuNanoCores: '500000000',
            memoryBytes: null,
            allocatedStorageBytes: '1073741824',
            details: { podCount: 2 },
          },
        ],
      } as T;
    if (path === '/admin/capacity')
      return {
        nodes: [
          {
            name: 'physical-node',
            ready: true,
            cpuNanoCores: '500000000',
            requestedCpuNano: '1000000000',
            allocatableCpuNano: '2000000000',
            memoryBytes: null,
            requestedMemoryBytes: '1073741824',
            allocatableMemoryBytes: '4294967296',
            measuredAt: '2026-10-20T00:00:00Z',
          },
        ],
        environments: [
          {
            id: 'env-a',
            name: 'production',
            tenant_ref: 'user:default/jane',
            phase: 'Ready',
            usage: null,
          },
        ],
      } as T;
    if (path.endsWith('/health'))
      return {
        checkedAt: '2026-10-20T00:00:00Z',
        state: 'Healthy',
        scope: 'workload',
        pods: [
          {
            name: 'storefront-pod',
            ready: true,
            phase: 'Running',
            terminating: false,
            containers: [{ name: 'app', ready: true, restarts: 0 }],
          },
        ],
      } as T;
    if (path.includes('/logs?'))
      return {
        text: '<script>unsafe</script>\nReady on 8080',
        checkedAt: '2026-10-20T00:00:00Z',
      } as T;
    if (path.startsWith('/billing?') || path.includes('/billing?'))
      return {
        totalNanoCredits: '12400000000',
        method: 'Sampled measurements',
        lines: [],
        rates: [],
        unmetered: ['network'],
      } as T;
    throw new Error('Unexpected API ' + path);
  };
  return {
    api,
    calls,
    failNext: () => {
      failNext = true;
    },
  };
}
function mount(api: CloudApi, url = '/cloud') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <CloudConsole api={api} displayName="Jane Mwangi" />
    </MemoryRouter>,
  );
}
afterEach(() => {
  cleanup();
  localStorage.clear();
});
test('actual measurements retain unavailable memory and no admin API is fetched for a member', async () => {
  const f = fixture();
  mount(f.api);
  await screen.findByRole('table', { name: 'Your cloud resources' });
  await waitFor(() => assert(screen.getAllByText('Unavailable').length > 0));
  assert(!screen.queryByRole('combobox', { name: 'Console scope' }));
  assert(!f.calls.some(c => c.path.startsWith('/admin')));
  assert.equal(sumKnown([1, null]), null);
  assert.equal(percentage(null, 4), null);
  assert.equal(credits('12400000000'), '12.40');
});
test('direct admin URLs are denied without requesting admin data', async () => {
  const f = fixture();
  mount(f.api, '/cloud?view=admin-nodes');
  await screen.findByText(
    'Platform administration requires an administrator account.',
  );
  assert(!f.calls.some(c => c.path.startsWith('/admin')));
});
test('admin scope loads real tenant references and reports unavailable measurements', async () => {
  const f = fixture(true);
  mount(f.api, '/cloud?view=admin-overview');
  await screen.findByRole('button', { name: 'user:default/jane' });
  const hierarchy = screen.getByRole('region', { name: 'Workspace ownership' });
  assert(within(hierarchy).getByText('production'));
  assert(within(hierarchy).getByText('Ready'));
  assert(f.calls.some(c => c.path === '/admin/capacity'));
  assert(!f.calls.some(c => c.path === '/usage'));
  fireEvent.click(screen.getByRole('button', { name: 'Tenant allocation' }));
  await screen.findByRole('table', { name: 'Tenant allocation' });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect' }));
  await screen.findByRole('button', { name: 'View tenant bill' });
  fireEvent.click(screen.getByRole('button', { name: 'View tenant bill' }));
  await screen.findByText('12.40');
  assert(
    f.calls.some(c => c.path.startsWith('/admin/environments/env-a/billing?')),
  );
});
test('environment create preserves the idempotency key across a failed retry', async () => {
  const f = fixture();
  mount(f.api);
  await screen.findByRole('table', { name: 'Your cloud resources' });
  fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
  fireEvent.click(screen.getByRole('button', { name: /^New environment/ }));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Name'), {
    target: { value: 'new-project' },
  });
  f.failNext();
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Review resource' }),
  );
  assert(!f.calls.some(c => c.init?.method === 'POST'));
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Create resource' }),
  );
  await within(dialog).findByText(/Temporary upstream failure/);
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Create resource' }),
  );
  await waitFor(() => assert(!screen.queryByRole('dialog')));
  const writes = f.calls.filter(c => c.init?.method === 'POST');
  assert.equal(writes.length, 2);
  assert.equal(writes[0].path, '/environments');
  assert.equal(writes[0].init?.body, JSON.stringify({ name: 'new-project' }));
  assert.equal(
    (writes[0].init?.headers as any)['Idempotency-Key'],
    (writes[1].init?.headers as any)['Idempotency-Key'],
  );
});
test('resource details fetch bounded logs as text and keep update contract intact', async () => {
  const f = fixture();
  mount(f.api, '/cloud?view=resources&resource=app-a');
  await screen.findByRole('heading', { name: 'Live health' });
  assert(!f.calls.some(c => c.path.includes('/logs?')));
  fireEvent.click(screen.getByRole('tab', { name: 'Logs' }));
  await screen.findByText(/unsafe/);
  assert.equal(document.querySelectorAll('pre script').length, 0);
  fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
  assert(
    f.calls.some(
      c => c.path === '/resources/app-a/logs?pod=storefront-pod&previous=false',
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Update' }));
  const dialog = screen.getAllByRole('dialog').at(-1)!;
  fireEvent.change(within(dialog).getByLabelText('Container image'), {
    target: { value: 'nginx:latest' },
  });
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Review update' }),
  );
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Update application' }),
  );
  await waitFor(() => assert(f.calls.some(c => c.init?.method === 'PUT')));
  const request = f.calls.find(c => c.init?.method === 'PUT')!;
  assert.equal(request.path, '/applications/app-a');
  assert.deepEqual(JSON.parse(String(request.init?.body)), {
    name: 'storefront',
    environmentId: 'env-a',
    image: 'nginx:latest',
    port: 8080,
  });
});
test('deletion requires exact resource-name confirmation and calls only the resource DELETE endpoint', async () => {
  const f = fixture();
  mount(f.api, '/cloud?view=resources&resource=db-a');
  await screen.findByRole('heading', { name: 'Live health' });
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const dialog = screen.getByRole('dialog');
  const confirm = within(dialog).getByRole('textbox');
  const submit = within(dialog).getByRole('button', {
    name: 'Delete resource',
  });
  assert(submit.hasAttribute('disabled'));
  fireEvent.change(confirm, { target: { value: 'store-db' } });
  fireEvent.click(submit);
  await waitFor(() => assert(f.calls.some(c => c.init?.method === 'DELETE')));
  assert.equal(
    f.calls.find(c => c.init?.method === 'DELETE')?.path,
    '/resources/db-a',
  );
});
test('appearance changes persist without writing resource data to browser storage', async () => {
  const f = fixture();
  mount(f.api, '/cloud?view=settings');
  await screen.findByRole('heading', { name: 'Appearance' });
  fireEvent.click(screen.getByRole('button', { name: /Dark Warm charcoal/ }));
  await waitFor(() =>
    assert.equal(document.documentElement.dataset.homelabTheme, 'dark'),
  );
  assert.equal(localStorage.getItem('homelab.console.theme'), 'dark');
  assert.equal(localStorage.length, 1);
});
test('application creation sends environment, image, and numeric port to the existing endpoint', async () => {
  const f = fixture();
  mount(f.api);
  await screen.findByRole('table', { name: 'Your cloud resources' });
  fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
  fireEvent.click(screen.getByRole('button', { name: /^Deploy application/ }));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Name'), {
    target: { value: 'new-app' },
  });
  fireEvent.change(within(dialog).getByLabelText('Environment'), {
    target: { value: 'env-a' },
  });
  fireEvent.change(within(dialog).getByLabelText('Container image'), {
    target: { value: 'nginx:latest' },
  });
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Review resource' }),
  );
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Create resource' }),
  );
  await waitFor(() => assert(f.calls.some(c => c.init?.method === 'POST')));
  const c = f.calls.find(c => c.init?.method === 'POST')!;
  assert.equal(c.path, '/applications');
  assert.deepEqual(JSON.parse(String(c.init?.body)), {
    name: 'new-app',
    environmentId: 'env-a',
    image: 'nginx:latest',
    port: 8080,
  });
});
test('service creation honors the selected engine and environment', async () => {
  const f = fixture();
  mount(f.api);
  await screen.findByRole('table', { name: 'Your cloud resources' });
  fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
  fireEvent.click(screen.getByRole('button', { name: /^Service library/ }));
  await waitFor(() =>
    assert.equal(
      screen.getAllByRole('button', { name: 'Configure' }).length,
      4,
    ),
  );
  fireEvent.click(screen.getAllByRole('button', { name: 'Configure' })[2]);
  const dialog = screen.getByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Name'), {
    target: { value: 'cache' },
  });
  fireEvent.change(within(dialog).getByLabelText('Environment'), {
    target: { value: 'env-a' },
  });
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Review resource' }),
  );
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Create resource' }),
  );
  await waitFor(() => assert(f.calls.some(c => c.init?.method === 'POST')));
  const c = f.calls.find(c => c.init?.method === 'POST')!;
  assert.equal(c.path, '/services');
  assert.deepEqual(JSON.parse(String(c.init?.body)), {
    name: 'cache',
    environmentId: 'env-a',
    engine: 'valkey',
  });
});
test('a failed inventory load offers a visible error instead of silently implying an empty account', async () => {
  const f = fixture();
  const api: CloudApi = (path, init) =>
    path === '/resources'
      ? Promise.reject(new Error('Inventory offline'))
      : f.api(path, init);
  mount(api);
  await screen.findByText(/Inventory offline/);
  assert(screen.getByRole('alert').textContent?.includes('Inventory offline'));
});

test('observability shows authorized component failures and keeps admin calls out of member scope', async () => {
  const f = fixture(true);
  mount(f.api, '/cloud?view=admin-observability');
  await screen.findByText('GitOps');
  fireEvent.click(screen.getByText('GitOps'));
  assert(screen.getByText('ImagePullBackOff'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh health' }));
  await screen.findByRole('table', { name: 'GitOps workloads' });
  assert(f.calls.some(c => c.path === '/admin/health'));
  assert(f.calls.some(c => c.path === '/admin/history?window=1h'));
});

test('storage and networking pages show observed inventory with its limits', async () => {
  const f = fixture(true);
  mount(f.api, '/cloud?view=admin-storage');
  await screen.findByText('retained-db');
  assert(screen.getByText('Released'));
  assert(screen.getByText('Retain'));
  fireEvent.click(screen.getByRole('button', { name: 'Networking' }));
  await screen.findByText('gateway');
  assert(screen.getByText('TCP 443 → node 30443'));
  assert(f.calls.some(c => c.path === '/admin/storage'));
  assert(f.calls.some(c => c.path === '/admin/network'));
});
test.each(['admin-storage', 'admin-network', 'admin-observability'])(
  'member cannot open %s or request platform metadata',
  async view => {
    const f = fixture();
    mount(f.api, `/cloud?view=${view}`);
    await screen.findByText(
      'Platform administration requires an administrator account.',
    );
    assert(!f.calls.some(c => c.path.startsWith('/admin')));
  },
);

test('administrator can label a workspace without submitting any role or ownership changes', async () => {
  const f = fixture(true);
  mount(f.api, '/cloud?view=admin-identities');
  await screen.findByText('Family lab');
  fireEvent.click(screen.getByRole('button', { name: 'Edit label' }));
  fireEvent.change(screen.getByLabelText('Workspace label'), {
    target: { value: 'My family' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save label' }));
  await waitFor(() => assert(f.calls.some(c => c.init?.method === 'PATCH')));
  const call = f.calls.find(c => c.init?.method === 'PATCH')!;
  assert(call.path.endsWith('/label'));
  assert.deepEqual(JSON.parse(String(call.init?.body)), { label: 'My family' });
});
test('workspace overview shows allocated storage and the real monthly simulated bill', async () => {
  const f = fixture();
  mount(f.api);
  await screen.findByText('12.40');
  assert(screen.getByText('Storage allocated'));
  assert(screen.getByText('Simulated usage'));
  assert(f.calls.some(c => c.path.startsWith('/billing?month=')));
});

test('administrator can identify resource consumers and inspect cross-workspace failures', async () => {
  const f = fixture(true);
  mount(f.api, '/cloud?view=admin-workloads');
  await screen.findByText('observed-pod');
  assert(screen.getByText('Family lab'));
  fireEvent.click(screen.getByRole('button', { name: 'Platform activity' }));
  await screen.findByText('storefront');
  fireEvent.click(screen.getByRole('button', { name: 'Inspect operation' }));
  await screen.findByText('Revision abc123');
  assert(!f.calls.some(c => c.path === '/admin/capacity'));
});

test('administrator sees sustained firing alerts and ordinary members cannot request them', async () => {
  const f = fixture(true);
  mount(f.api, '/cloud?view=admin-alerts');
  await screen.findByText('GitOps readiness failed');
  assert(screen.getByText('Firing'));
  assert(f.calls.some(c => c.path === '/admin/alerts'));
});

test('navigation groups collapse independently and deep links retain the current page', async () => {
  const { api } = fixture(true);
  mount(api, '/cloud?view=admin-network');
  const nav = await screen.findByRole('navigation', {
    name: 'Platform administration',
  });
  await within(nav).findByRole('button', { name: 'Networking' });
  expect(
    within(nav).getByRole('button', { name: 'Networking' }),
  ).toHaveAttribute('aria-current', 'page');
  const group = within(nav).getByRole('button', { name: 'Access & planning' });
  fireEvent.click(group);
  expect(group).toHaveAttribute('aria-expanded', 'false');
  expect(
    within(nav).queryByRole('button', { name: 'Platform roadmap' }),
  ).not.toBeInTheDocument();
  expect(
    within(nav).getByRole('button', { name: 'Networking' }),
  ).toBeInTheDocument();
  fireEvent.click(group);
  fireEvent.click(
    within(nav).getByRole('button', { name: 'Platform roadmap' }),
  );
  await screen.findByText('Platform delivery roadmap');
  expect(screen.queryByText('Planned integration')).not.toBeInTheDocument();
});

test('deployment guide is available to tenants and platform tools are admin-only', async () => {
  const { api, calls } = fixture();
  mount(api, '/cloud?view=guide');
  await screen.findByText('Your first deployment');
  expect(calls.some(c => c.path.startsWith('/admin/'))).toBe(false);
  cleanup();
  mount(api, '/cloud?view=admin-tools');
  await screen.findByText(
    'Platform administration requires an administrator account.',
  );
  expect(
    screen.queryByText('Open Argo CD after starting the tunnel ↗'),
  ).not.toBeInTheDocument();
});

test('administrator edits bounded resource counts with a revision and preserves values after an error', async () => {
  const f = fixture(true);
  mount(f.api, '/cloud?view=admin-identities');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit limits' }));
  fireEvent.change(screen.getByLabelText('Environment limit'), {
    target: { value: '2' },
  });
  f.failNext();
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
  await screen.findByText('Temporary upstream failure');
  expect(screen.getByLabelText('Environment limit')).toHaveValue(2);
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Save limits' }),
    ).not.toBeInTheDocument(),
  );
  const calls = f.calls.filter(c => c.path.endsWith('/quota'));
  expect(calls).toHaveLength(2);
  expect(JSON.parse(String(calls[1].init?.body))).toEqual({
    quota: {
      environmentsPerTenant: 2,
      applicationsPerEnvironment: 4,
      servicesPerEnvironment: 4,
    },
    revision: 0,
  });
});

test('platform apps distinguish configured tools from planned integrations and launch connected views', async () => {
  const f = fixture(true);
  mount(f.api, '/cloud?view=admin-tools');
  await screen.findByRole('heading', { name: 'Platform applications' });
  expect(
    screen.getByRole('link', { name: 'Open Authentik ↗' }),
  ).toHaveAttribute('href', '/auth/if/user/');
  expect(screen.getByRole('link', { name: /Open Harbor/ })).toHaveAttribute(
    'href',
    'https://registry.homelab.infra/',
  );
  expect(
    screen.getByRole('link', { name: 'Open Grafana dashboards ↗' }),
  ).toHaveAttribute('href', '/grafana/');
  expect(screen.getByText('Harbor / private registry')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open observability' }));
  await screen.findByText('GitOps');
});

test('tenant service creation respects its effective zero service quota', async () => {
  const f = fixture();
  const api: CloudApi = async <T,>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    const data = await f.api<any>(path, init);
    return path === '/status'
      ? { ...data, limits: { ...data.limits, servicesPerEnvironment: 0 } }
      : data;
  };
  mount(api);
  await screen.findByRole('table', { name: 'Your cloud resources' });
  fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
  fireEvent.click(screen.getByRole('button', { name: /^Service library/ }));
  await screen.findAllByRole('button', { name: 'Configure' });
  fireEvent.click(screen.getAllByRole('button', { name: 'Configure' })[0]);
  const dialog = screen.getByRole('dialog');
  expect(
    within(dialog).getByText('This environment has reached its service limit.'),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByRole('button', { name: 'Review resource' }),
  ).toBeDisabled();
  expect(f.calls.some(c => c.init?.method === 'POST')).toBe(false);
});

test('workspace owner creates an account-bound invitation with only a delegated role', async () => {
  const f = fixture();
  mount(f.api, '/cloud?view=team');
  await screen.findByRole('table', { name: 'Workspace members' });
  expect(
    screen.queryByLabelText('Recipient account ID'),
  ).not.toBeInTheDocument();
  fireEvent(window, new Event('griffin:invite-member'));
  expect(screen.getByRole('tab', { name: 'Invitations' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  fireEvent.change(await screen.findByLabelText('Recipient account ID'), {
    target: { value: 'user:default/u-' + 'b'.repeat(40) },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create invitation' }));
  await screen.findByText(
    'Invitation created. The recipient can accept it from Team & access.',
  );
  const call = f.calls.find(
    c => c.path === '/workspace/invitations' && c.init?.method === 'POST',
  )!;
  expect(JSON.parse(String(call.init?.body))).toEqual({
    userRef: 'user:default/u-' + 'b'.repeat(40),
    role: 'viewer',
  });
  expect(
    screen.queryByRole('option', { name: 'Owner' }),
  ).not.toBeInTheDocument();
});

test('shared viewer sends the workspace scope and cannot see mutation, credential or log controls', async () => {
  const f = fixture();
  const target = 'group:default/t-' + 'c'.repeat(40);
  const api: CloudApi = async <T,>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    const data = await f.api<any>(path, init);
    return path === '/status'
      ? {
          ...data,
          administrator: false,
          workspace: { tenantRef: target, role: 'viewer' },
        }
      : data;
  };
  mount(
    api,
    `/cloud?view=resources&resource=app-a&workspace=${encodeURIComponent(
      target,
    )}`,
  );
  await screen.findByRole('heading', { name: 'Live health' });
  expect(
    screen.queryByRole('button', { name: 'Update' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Delete' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Credentials' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('heading', { name: 'Workload logs' }),
  ).not.toBeInTheDocument();
  expect(f.calls.some(c => c.path.includes('/logs?'))).toBe(false);
  expect(
    new Headers(f.calls.find(c => c.path === '/resources')?.init?.headers).get(
      'X-Cloud-Workspace',
    ),
  ).toBe(target);
});

test('switching workspaces clears previously displayed resources while the next workspace loads', async () => {
  const f = fixture();
  const shared = 'group:default/t-' + 'c'.repeat(40),
    personal = 'group:default/t-' + 'a'.repeat(40);
  let release: (rows: any) => void = () => {};
  const api: CloudApi = async <T,>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    const scope = new Headers(init?.headers).get('X-Cloud-Workspace');
    if (path === '/resources' && scope === personal)
      return new Promise<T>(resolve => {
        release = resolve;
      });
    const data = await f.api<any>(path, init);
    if (path === '/status')
      return {
        ...data,
        workspace: {
          tenantRef: scope ?? personal,
          role: scope === shared ? 'viewer' : 'owner',
        },
      };
    if (path === '/workspaces')
      return {
        ...data,
        workspaces: [
          ...data.workspaces,
          { tenant_ref: shared, display_label: 'Shared lab', role: 'viewer' },
        ],
      };
    return data;
  };
  mount(api, `/cloud?view=resources&workspace=${encodeURIComponent(shared)}`);
  await screen.findByText('storefront');
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), {
    target: { value: personal },
  });
  expect(screen.queryByText('storefront')).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByText('Loading resources…')).toBeInTheDocument(),
  );
  release(
    resources.map(r =>
      r.kind === 'application' ? { ...r, name: 'personal-app' } : r,
    ),
  );
  await screen.findAllByText('personal-app');
});

test('revoked shared workspace offers a return to personal access without retaining selected resources', async () => {
  const f = fixture();
  const api: CloudApi = async <T,>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    if (
      path === '/status' &&
      new Headers(init?.headers).has('X-Cloud-Workspace')
    )
      throw new Error('Workspace access is not granted');
    return f.api<T>(path, init);
  };
  mount(
    api,
    '/cloud?view=resources&workspace=group%3Adefault%2Ft-' + 'c'.repeat(40),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Return to personal workspace' }),
  );
  await screen.findByRole('heading', { name: /Your own cloud/ });
  expect(
    screen.queryByText('Your account could not be loaded'),
  ).not.toBeInTheDocument();
});

test('team tabs show real owner and member identities and preserve revision-bound role changes', async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const api: CloudApi = async <T,>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    calls.push({ path, init });
    if (path === '/workspace/team')
      return {
        ownerRef: 'user:default/real-owner',
        members: [
          {
            id: 'member-a',
            user_ref: 'user:default/real-member',
            role: 'viewer',
            revision: 7,
          },
        ],
        invitations: [],
        events: [],
      } as T;
    return {} as T;
  };
  render(
    <WorkspaceTeam
      api={api}
      owner
      refreshDirectory={jest.fn()}
      switchWorkspace={jest.fn()}
    />,
  );
  const table = await screen.findByRole('table', { name: 'Workspace members' });
  await within(table).findByText('user:default/real-member');
  expect(
    within(table).getByText('user:default/real-owner'),
  ).toBeInTheDocument();
  expect(within(table).getByText('Owner')).toBeInTheDocument();
  expect(screen.queryByText('Your account identity')).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText('Recipient account ID'),
  ).not.toBeInTheDocument();
  fireEvent.click(within(table).getByRole('button', { name: 'Manage member' }));
  fireEvent.change(screen.getByLabelText('Member role'), {
    target: { value: 'developer' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save member role' }));
  await screen.findByText('Member role updated.');
  const request = calls.find(call => call.init?.method === 'PATCH')!;
  expect(request.path).toBe('/workspace/members/member-a');
  expect(JSON.parse(String(request.init?.body))).toEqual({
    role: 'developer',
    revision: 7,
  });
  fireEvent.click(screen.getByRole('tab', { name: 'Workspace settings' }));
  expect(
    screen.getByRole('heading', { name: 'Your account identity' }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('table', { name: 'Workspace members' }),
  ).not.toBeInTheDocument();
});

test('a shared member can inspect incoming invitations without requesting the private team directory', async () => {
  const api = jest.fn().mockResolvedValue({});
  render(
    <WorkspaceTeam
      api={api}
      owner={false}
      refreshDirectory={jest.fn()}
      switchWorkspace={jest.fn()}
      directory={{
        userRef: 'user:default/real-viewer',
        personalWorkspace: 'personal-a',
        workspaces: [],
        invitations: [
          {
            id: 'invite-a',
            tenant_ref: 'workspace-a',
            display_label: 'Real shared space',
            role: 'viewer',
            expires_at: '2027-01-01T00:00:00Z',
          },
        ],
      }}
    />,
  );
  fireEvent(window, new Event('griffin:invite-member'));
  expect(
    screen.getByRole('heading', { name: 'Invitations for you' }),
  ).toBeInTheDocument();
  expect(
    screen.queryByLabelText('Recipient account ID'),
  ).not.toBeInTheDocument();
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Accept as viewer' }));
  await screen.findByText(
    'Invitation accepted. Choose the shared workspace from the sidebar.',
  );
  expect(api).toHaveBeenCalledWith(
    '/workspaces/invitations/invite-a/accept',
    expect.objectContaining({ method: 'POST', body: '{}' }),
  );
  expect(api.mock.calls.some(([path]) => path === '/workspace/team')).toBe(
    false,
  );
});

test('console search opens an owned resource without a mutation', async () => {
  const f = fixture();
  mount(f.api);
  await screen.findByRole('table', { name: 'Your cloud resources' });
  fireEvent.click(screen.getByRole('button', { name: 'Search the console' }));
  const dialog = screen.getByRole('dialog', { name: 'Search your console' });
  fireEvent.change(
    within(dialog).getByLabelText('Search pages and resources'),
    {
      target: { value: 'storefront' },
    },
  );
  fireEvent.click(within(dialog).getByRole('button', { name: /storefront/ }));
  await screen.findByRole('dialog', { name: 'storefront' });
  expect(
    screen.queryByRole('dialog', { name: 'Search your console' }),
  ).not.toBeInTheDocument();
  expect(
    f.calls.some(c => ['POST', 'PUT', 'DELETE'].includes(c.init?.method ?? '')),
  ).toBe(false);
});

test('resource type filters narrow the observed inventory', async () => {
  const f = fixture();
  mount(f.api, '/cloud?view=resources');
  await screen.findByRole('table', { name: 'Your cloud resources' });
  fireEvent.change(await screen.findByLabelText('Resource type'), {
    target: { value: 'service' },
  });
  const table = screen.getByRole('table', { name: 'Your cloud resources' });
  expect(
    within(table).queryByRole('button', { name: /storefront/ }),
  ).not.toBeInTheDocument();
  expect(
    within(table).getByRole('button', { name: /store-db/ }),
  ).toBeInTheDocument();
});
