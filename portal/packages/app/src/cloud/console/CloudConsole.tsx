import { InfrastructureMap } from './InfrastructureMap';
import { PlatformMaintenance } from './Maintenance';
import { Networking } from './Networking';
import { Projects } from './Projects';
import { VirtualMachines } from './VirtualMachines';
import { TenantActionsRunners } from './TenantRunners';
import { ActionsRunners } from './Runners';
import { Registry } from './Registry';
import { Artifacts } from './Artifacts';
import { RetainedLogs } from './RetainedLogs';
import { OperationalHealth } from './OperationalHealth';
import { WorkspaceTeam, type WorkspaceDirectory } from './WorkspaceTeam';
import { GatewayHealth } from './GatewayHealth';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent } from '@material-ui/core';
import { useLocation, useNavigate } from 'react-router-dom';
import { ThemeProvider, createTheme } from '@material-ui/core/styles';
import {
  CloudApi,
  Capacity,
  Bill,
  PlatformHealth,
  Operation,
  Resource,
  Status,
  Usage,
} from './types';
import { useMutation, usePoll } from './api';
import {
  credits,
  date,
  environmentMembers,
  format,
  GIB,
  groupTenants,
  numeric,
  parseView,
  resourcePath,
  sumKnown,
  uniqueSamples,
  View,
} from './model';
import {
  Badge,
  Button,
  Empty,
  Icon,
  IconName,
  Meter,
  Notice,
  Panel,
  Stat,
} from './ui';
import { Billing, HistoryPanel, UsageDashboard } from './Metering';
import {
  DeleteResource,
  engines,
  FormIntent,
  ResourceForm,
} from './ResourceForm';
import { ResourceInspection } from './ResourceInspection';
import './console.css';
import { DeploymentGuide, PlatformRoadmap, PlatformTools } from './Help';
import { PlatformAlerts } from './PlatformAlerts';
import { PlatformWorkloads, PlatformActivity } from './PlatformActivity';
import { IdentityInventory } from './IdentityInventory';
import { OperationProgress } from './OperationProgress';
import { PlatformStorage, PlatformNetworking } from './PlatformInventory';
const viewNames: Record<View, string> = {
  overview: 'Overview',
  environments: 'Environments',
  resources: 'Resources',
  infrastructure: 'Infrastructure map',
  services: 'Service library',
  activity: 'Activity log',
  logs: 'Logs',
  artifacts: 'Artifacts',
  registry: 'Private registry',
  runners: 'Actions runners',
  machines: 'Virtual machines',
  projects: 'Your projects',
  networking: 'Networking',
  usage: 'Usage & billing',
  settings: 'Settings',
  guide: 'Deployment guide',
  team: 'Team & access',
  'admin-tools': 'Platform apps',
  'admin-runners': 'Actions runners',
  'admin-machines': 'Virtual machines',
  'admin-overview': 'Platform overview',
  'admin-nodes': 'Physical nodes',
  'admin-tenants': 'Tenant allocation',
  'admin-capacity': 'Capacity & usage',
  'admin-roadmap': 'Platform roadmap',
  'admin-observability': 'Observability',
  'admin-maintenance': 'Maintenance',
  'admin-storage': 'Storage & data',
  'admin-network': 'Networking',
  'admin-identities': 'Identity & access',
  'admin-workloads': 'Workload consumption',
  'admin-activity': 'Platform activity',
  'admin-alerts': 'Alerts',
  'admin-logs': 'Platform logs',
};
const tenantNav: [View, IconName][] = [
  ['overview', 'overview'],
  ['environments', 'layers'],
  ['resources', 'application'],
  ['infrastructure', 'map'],
  ['services', 'services'],
  ['projects', 'projects'],
  ['registry', 'registry'],
  ['artifacts', 'artifacts'],
  ['runners', 'runners'],
  ['machines', 'machines'],
  ['usage', 'billing'],
  ['networking', 'networking'],
  ['activity', 'activity'],
  ['logs', 'logs'],
  ['team', 'people'],
  ['guide', 'guide'],
];
const adminNav: [View, IconName][] = [
  ['admin-overview', 'overview'],
  ['admin-nodes', 'nodes'],
  ['admin-tenants', 'people'],
  ['admin-capacity', 'usage'],
  ['admin-observability', 'activity'],
  ['admin-maintenance', 'maintenance'],
  ['admin-storage', 'database'],
  ['admin-network', 'networking'],
  ['admin-identities', 'people'],
  ['admin-workloads', 'layers'],
  ['admin-activity', 'activity'],
  ['admin-alerts', 'error'],
  ['admin-logs', 'logs'],
  ['admin-roadmap', 'map'],
  ['admin-tools', 'apps'],
  ['admin-runners', 'runners'],
  ['admin-machines', 'machines'],
];
const pageSubtitles: Partial<Record<View, string>> = {
  overview: 'Make room for your next idea.',
  environments: 'A place for every stage of your next project.',
  resources: 'Everything you’re running, with the details that matter.',
  infrastructure: 'See how your own little system fits together.',
  services: 'Useful building blocks. Choose what your idea needs.',
  runners: 'From a good commit to a running product.',
  registry: 'Your container images, private and close to home.',
  artifacts: 'A home for your files, uploads and build outputs.',
  projects: 'Bring your tools. Keep your own way of working.',
  machines: 'Sometimes, all you need is a little Linux machine.',
  usage: 'Understand what you use. Practice what it costs.',
  team: 'Build together, with clear access and ownership.',
  networking: 'Useful connections. Clear boundaries.',
  logs: 'A little context when something needs attention.',
  activity: 'The story of what changed, and who changed it.',
  guide: 'From your first sign-in to your first running application.',
  settings: 'Make yourself comfortable.',
  'admin-overview': 'Your people, machines and services. One clear view.',
  'admin-tools': 'All the little platform apps, in one familiar place.',
  'admin-maintenance': 'Keep your cloud running. Know how to bring it back.',
  'admin-observability':
    'Understand the whole platform, then follow the signal.',
  'admin-identities': 'Know who’s here and what they can do.',
  'admin-tenants': 'A clear view of who owns what.',
  'admin-alerts': 'Useful signals, with a next step.',
  'admin-roadmap': 'A finish line you can actually see.',
};
type Theme = 'light' | 'dark' | 'system';
function savedTheme(): Theme {
  try {
    const value = localStorage.getItem('homelab.console.theme');
    return value === 'dark' || value === 'light' ? value : 'system';
  } catch {
    return 'system';
  }
}
function systemDark() {
  return (
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-color-scheme: dark)').matches
  );
}
type ConsoleProps = {
  api: CloudApi;
  displayName?: string;
  signOut?: () => Promise<void>;
};
export default function CloudConsole(props: ConsoleProps) {
  const location = useLocation();
  const workspace = new URLSearchParams(location.search).get('workspace') ?? '';
  const api = useCallback(
    <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (
        !workspace ||
        path.startsWith('/admin/') ||
        path.startsWith('/workspaces')
      )
        return props.api<T>(path, init);
      const headers = new Headers(init?.headers);
      headers.set('X-Cloud-Workspace', workspace);
      return props.api<T>(path, { ...init, headers });
    },
    [props.api, workspace],
  );
  return <CloudConsoleBody key={workspace} {...props} api={api} />;
}
function CloudConsoleBody({
  api,
  displayName = 'Your account',
  signOut,
}: {
  api: CloudApi;
  displayName?: string;
  signOut?: () => Promise<void>;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const view = parseView(location.search);
  const params = new URLSearchParams(location.search);
  const selectedWorkspace = params.get('workspace') ?? '';
  const selectedId = params.get('resource');
  const environmentId = params.get('env') ?? '';
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const [systemIsDark, setSystemDark] = useState(systemDark);
  const resolvedTheme =
    theme === 'system' ? (systemIsDark ? 'dark' : 'light') : theme;
  const [intent, setIntent] = useState<FormIntent>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [consoleQuery, setConsoleQuery] = useState('');
  const [createPickerOpen, setCreatePickerOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; failed: boolean }>();
  const knownOperations = useRef<Map<string, string>>();
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const [deleting, setDeleting] = useState<Resource>();
  const [query, setQuery] = useState('');
  const [resourceKind, setResourceKind] = useState('all');
  const [resourcePhase, setResourcePhase] = useState('all');
  const [downloadError, setDownloadError] = useState<string>();
  const [downloading, setDownloading] = useState(false);
  const [tenantBillId, setTenantBillId] = useState<string>();
  const [tenantRef, setTenantRef] = useState<string>();
  const loadStatus = useCallback(
    (signal: AbortSignal) => api<Status>('/status', { signal }),
    [api],
  );
  const account = usePoll(loadStatus);
  const status = account.data;
  const workspaceRole = status?.workspace?.role ?? 'owner';
  const canDevelop = workspaceRole !== 'viewer';
  const ownsWorkspace = workspaceRole === 'owner';
  useEffect(() => {
    setIntent(undefined);
    setDeleting(undefined);
  }, [workspaceRole]);
  const loadDirectory = useCallback(
    (signal: AbortSignal) => api<WorkspaceDirectory>('/workspaces', { signal }),
    [api],
  );
  const directory = usePoll(loadDirectory, Boolean(status?.enabled), 30000);
  const selectWorkspace = (workspace: string) =>
    navigate({
      pathname: location.pathname,
      search: `?${new URLSearchParams({ view: 'overview', workspace })}`,
    });
  const enabled = Boolean(status?.enabled);
  const loadInventory = useCallback(
    async (signal: AbortSignal) => {
      const [resources, operations] = await Promise.all([
        api<Resource[]>('/resources', { signal }),
        api<Operation[]>('/operations', { signal }),
      ]);
      return { resources, operations };
    },
    [api],
  );
  const inventory = usePoll(loadInventory, enabled);
  const resources = inventory.data?.resources ?? [];
  const operations = inventory.data?.operations ?? [];
  const admin = Boolean(status?.administrator);
  const adminView = view.startsWith('admin-');
  const canReadAdmin =
    enabled &&
    admin &&
    [
      'admin-overview',
      'admin-nodes',
      'admin-tenants',
      'admin-capacity',
    ].includes(view);
  const loadCapacity = useCallback(
    (signal: AbortSignal) => api<Capacity>('/admin/capacity', { signal }),
    [api],
  );
  const capacity = usePoll(loadCapacity, canReadAdmin, 60000);
  const loadUsage = useCallback(
    (signal: AbortSignal) => api<Usage>('/usage', { signal }),
    [api],
  );
  const usage = usePoll(
    loadUsage,
    enabled && !adminView && ['overview', 'usage'].includes(view),
    60000,
  );
  const currentMonth = new Date().toISOString().slice(0, 7);
  const loadSummaryBill = useCallback(
    (signal: AbortSignal) =>
      api<Bill>(`/billing?month=${currentMonth}`, { signal }),
    [api, currentMonth],
  );
  const summaryBill = usePoll(
    loadSummaryBill,
    enabled && !adminView && view === 'overview',
    60000,
  );
  const refreshAll = useCallback(() => {
    inventory.refresh();
    capacity.refresh();
    usage.refresh();
    summaryBill.refresh();
  }, [inventory.refresh, capacity.refresh, usage.refresh, summaryBill.refresh]);
  const mutation = useMutation(api, refreshAll);
  useEffect(() => {
    if (!inventory.data) return;
    const previous = knownOperations.current;
    knownOperations.current = new Map(operations.map(op => [op.id, op.phase]));
    if (!previous) return;
    const changed = operations.find(
      op =>
        previous.get(op.id) !== op.phase &&
        ['Succeeded', 'Failed'].includes(op.phase),
    );
    if (changed) {
      const name =
        resources.find(r => r.id === changed.resource_id)?.name ?? 'Resource';
      setToast({
        text: `${name}: ${changed.action} ${
          changed.phase === 'Succeeded' ? 'completed' : 'needs attention'
        }.`,
        failed: changed.phase === 'Failed',
      });
    }
  }, [inventory.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(undefined), 6500);
    return () => window.clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    setMenuOpen(false);
    setNotificationsOpen(false);
    setSearchOpen(false);
    setCreatePickerOpen(false);
  }, [location.search, workspaceRole, admin]);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const first =
      sidebar.current?.querySelector<HTMLButtonElement>('.hc-nav-close');
    first?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
      if (event.key !== 'Tab') return;
      const items = [
        ...(sidebar.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), a[href], select',
        ) ?? []),
      ].filter(el => el.offsetParent !== null);
      if (!items.length) return;
      if (event.shiftKey && document.activeElement === items[0]) {
        event.preventDefault();
        items[items.length - 1].focus();
      } else if (
        !event.shiftKey &&
        document.activeElement === items[items.length - 1]
      ) {
        event.preventDefault();
        items[0].focus();
      }
    };
    document.addEventListener('keydown', keyboard);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener('keydown', keyboard);
      menuButton.current?.focus();
    };
  }, [menuOpen]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setConsoleQuery('');
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  const go = (next: View, extras: Record<string, string> = {}) => {
    const search = new URLSearchParams({
      view: next,
      ...(!next.startsWith('admin-') && selectedWorkspace
        ? { workspace: selectedWorkspace }
        : {}),
      ...extras,
    });
    navigate({ pathname: location.pathname, search: `?${search}` });
    setQuery('');
    setResourceKind('all');
    setResourcePhase('all');
    setTenantBillId(undefined);
    setTenantRef(undefined);
  };
  const inspect = (resource: Resource) =>
    go('resources', { resource: resource.id });
  const environments = resources.filter(r => r.kind === 'environment');
  const selected = resources.find(r => r.id === selectedId);
  const visible = resources.filter(
    r =>
      (resourceKind === 'all' || r.kind === resourceKind) &&
      (resourcePhase === 'all' || r.phase === resourcePhase) &&
      (!environmentId ||
        r.id === environmentId ||
        r.environment_id === environmentId) &&
      `${r.name} ${r.kind} ${r.phase}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined;
    const media = matchMedia('(prefers-color-scheme: dark)');
    const listener = () => setSystemDark(media.matches);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem('homelab.console.theme', theme);
    } catch {
      /* Private browsing can disable storage. */
    }
  }, [theme]);
  useEffect(() => {
    const previous = document.documentElement.dataset.homelabTheme;
    document.documentElement.dataset.homelabTheme = resolvedTheme;
    return () => {
      if (previous) document.documentElement.dataset.homelabTheme = previous;
      else delete document.documentElement.dataset.homelabTheme;
    };
  }, [resolvedTheme]);
  useEffect(() => {
    mutation.clearError();
    setIntent(undefined);
    setDeleting(undefined);
    setDownloadError(undefined);
  }, [location.search]); // eslint-disable-line react-hooks/exhaustive-deps
  // Permission loss closes any admin-specific selection; backend authorization remains authoritative.
  useEffect(() => {
    if (!admin) {
      setTenantBillId(undefined);
      setTenantRef(undefined);
    }
  }, [admin]);
  const mui = useMemo(
    () =>
      createTheme({
        palette: {
          type: resolvedTheme,
          primary: { main: resolvedTheme === 'dark' ? '#d0ad91' : '#8a6048' },
          secondary: { main: '#ae524a' },
          background: {
            paper: resolvedTheme === 'dark' ? '#28231f' : '#ffffff',
            default: resolvedTheme === 'dark' ? '#1d1916' : '#f7f4f0',
          },
          text: {
            primary: resolvedTheme === 'dark' ? '#f4ebe2' : '#322922',
            secondary: resolvedTheme === 'dark' ? '#bcae9f' : '#87796e',
          },
        },
        typography: {
          fontFamily:
            'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        },
        shape: { borderRadius: 14 },
      }),
    [resolvedTheme],
  );
  const openCreate = (next: FormIntent) => {
    if (!canDevelop || (next.kind === 'environment' && !ownsWorkspace)) return;
    mutation.clearError();
    setIntent(next);
  };
  const download = async (resource: Resource) => {
    if (downloading || !ownsWorkspace) return;
    setDownloading(true);
    setDownloadError(undefined);
    try {
      const data = await api<unknown>(
        resource.kind === 'service'
          ? `/services/${resourcePath(resource.id)}/credentials`
          : `/environments/${resourcePath(resource.id)}/kubeconfig`,
      );
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `homelab-${resource.name.replace(
        /[^a-zA-Z0-9_-]/g,
        '-',
      )}${resource.kind === 'service' ? '-credentials' : ''}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setDownloadError(
        error instanceof Error ? error.message : 'Download failed.',
      );
    } finally {
      setDownloading(false);
    }
  };
  const resourceActions = (resource: Resource) => (
    <div className="hc-resource-actions">
      {resource.phase === 'Ready' &&
        (resource.kind === 'application' ? (
          <>
            <a
              className="hc-button"
              href={`/apps/${encodeURIComponent(resource.id)}/`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="external" />
              Open application
            </a>
            {resource.access?.namedURL && (
              <a
                className="hc-button"
                href={resource.access.namedURL}
                target="_blank"
                rel="noopener noreferrer"
              >
                Named endpoint ↗
              </a>
            )}
          </>
        ) : ownsWorkspace ? (
          <Button
            icon="download"
            disabled={downloading}
            onClick={() => download(resource)}
          >
            {resource.kind === 'service' ? 'Credentials' : 'Kubeconfig'}
          </Button>
        ) : null)}
      {canDevelop && resource.kind === 'application' && (
        <Button
          disabled={
            mutation.busy || !['Ready', 'Error'].includes(resource.phase)
          }
          onClick={() => openCreate({ kind: 'application', resource })}
        >
          Update
        </Button>
      )}
      {canDevelop && (resource.kind !== 'environment' || ownsWorkspace) && (
        <Button
          icon="delete"
          danger
          disabled={mutation.busy || resource.phase === 'Deleting'}
          onClick={() => {
            mutation.clearError();
            setDeleting(resource);
          }}
        >
          Delete
        </Button>
      )}
    </div>
  );
  function resourceTable(rows: Resource[]) {
    return (
      <div className="hc-tablewrap">
        <table aria-label="Your cloud resources">
          <thead>
            <tr>
              <th>Resource</th>
              <th>Environment</th>
              <th>Provisioning</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td>
                  <button
                    className="hc-resource-link"
                    onClick={() => inspect(r)}
                  >
                    <span className="hc-tileicon">
                      <Icon
                        name={
                          r.kind === 'service'
                            ? 'storage'
                            : r.kind === 'environment'
                            ? 'layers'
                            : 'cloud'
                        }
                      />
                    </span>
                    <span>
                      {r.name}
                      <small>
                        {r.kind === 'service'
                          ? r.spec.engine ?? 'Managed service'
                          : r.kind}
                      </small>
                    </span>
                  </button>
                  {r.status_message && (
                    <small className="hc-status-message">
                      {r.status_message}
                    </small>
                  )}
                </td>
                <td>
                  {r.kind === 'environment'
                    ? '—'
                    : resources.find(e => e.id === r.environment_id)?.name ??
                      r.environment_id ??
                      'Unavailable'}
                </td>
                <td>
                  <Badge value={r.phase} />
                </td>
                <td>
                  <Button onClick={() => inspect(r)} icon="arrow">
                    Details
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <Empty
            title={
              resources.length
                ? 'No matching resources'
                : 'Your canvas is ready'
            }
          >
            {resources.length
              ? 'Try another name, type, or environment.'
              : 'Create your first environment, then add applications and services.'}
          </Empty>
        )}
      </div>
    );
  }
  function activityTable(limit?: number) {
    return (
      <div className="hc-tablewrap">
        <table aria-label="Recent operations">
          <thead>
            <tr>
              <th>Operation</th>
              <th>Resource</th>
              <th>State</th>
              <th>Started</th>
            </tr>
          </thead>
          <tbody>
            {[...operations]
              .sort(
                (a, b) =>
                  new Date(b.created_at).valueOf() -
                  new Date(a.created_at).valueOf(),
              )
              .slice(0, limit ?? operations.length)
              .map(op => (
                <tr key={op.id}>
                  <td>
                    <Button
                      onClick={() => go('activity', { operation: op.id })}
                    >
                      {op.action}
                    </Button>
                  </td>
                  <td>
                    {resources.find(r => r.id === op.resource_id)?.name ??
                      op.resource_id}
                  </td>
                  <td>
                    <Badge value={op.phase} />
                  </td>
                  <td>{date(op.created_at)}</td>
                </tr>
              ))}
          </tbody>
        </table>
        {!operations.length && (
          <Empty title="A fresh start">
            Resource operations will appear here as you build.
          </Empty>
        )}
      </div>
    );
  }
  const samples = uniqueSamples(usage.data?.samples ?? []);
  const scopeSamples = environments
    .filter(e => !['Deleted', 'Deleting'].includes(e.phase))
    .map(e => samples.find(s => s.environmentId === e.id));
  const sampleCPU = sumKnown(
    scopeSamples.map(s => numeric(s?.cpuNanoCores, 1e9)),
  );
  const sampleMemory = sumKnown(
    scopeSamples.map(s => numeric(s?.memoryBytes, GIB)),
  );
  const sampleStorage = sumKnown(
    scopeSamples.map(s => numeric(s?.allocatedStorageBytes, GIB)),
  );
  const nodes = capacity.data?.nodes ?? [];
  const tenantGroups = groupTenants(capacity.data);
  const nodeCPU = sumKnown(nodes.map(n => numeric(n.cpuNanoCores, 1e9)));
  const nodeMemory = sumKnown(nodes.map(n => numeric(n.memoryBytes, GIB)));
  const allocCPU = sumKnown(nodes.map(n => numeric(n.allocatableCpuNano, 1e9)));
  const allocMemory = sumKnown(
    nodes.map(n => numeric(n.allocatableMemoryBytes, GIB)),
  );
  const tenantStale = Boolean(
    usage.error || scopeSamples.some(s => !s || s.stale),
  );
  function overview() {
    return (
      <>
        <section className="hc-hero">
          <div>
            <span className="hc-eyebrow">A space for your ideas</span>
            <h2>
              Your own cloud.
              <br />
              Your next possibility.
            </h2>
            <p>
              Applications, data, and experiments, together in your workspace.
            </p>
            <div className="hc-herostats">
              <div>
                <strong>
                  {environments.length} /{' '}
                  {status?.limits.environmentsPerTenant ?? '—'}
                </strong>
                <span>Environments</span>
              </div>
              <div>
                <strong>{resources.length}</strong>
                <span>Resources</span>
              </div>
              <div>
                <strong>
                  {resources.filter(r => r.phase === 'Error').length}
                </strong>
                <span>Provisioning errors</span>
              </div>
            </div>
          </div>
          <div className="hc-hero-map">
            <span className="hc-hero-maplabel">Your workspace</span>
            {environments.slice(0, 1).map(r => (
              <div className="hc-hero-tree" key={r.id}>
                <button
                  key={r.id}
                  onClick={() => go('infrastructure', { env: r.id })}
                >
                  <Icon name="layers" />
                  <span>
                    {r.name}
                    <small>
                      {environmentMembers(resources, r.id).length} resources ·{' '}
                      {r.phase}
                    </small>
                  </span>
                  <Icon name="arrow" />
                </button>
                <div className="hc-hero-children">
                  {environmentMembers(resources, r.id)
                    .slice(0, 2)
                    .map(child => (
                      <button key={child.id} onClick={() => inspect(child)}>
                        <Icon
                          name={
                            child.kind === 'service'
                              ? 'database'
                              : 'application'
                          }
                        />
                        <span>
                          {child.name}
                          <small>
                            {child.spec.engine ?? child.kind} · {child.phase}
                          </small>
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            ))}
            {!environments.length && ownsWorkspace && (
              <Button
                icon="plus"
                disabled={!ownsWorkspace}
                onClick={() => openCreate({ kind: 'environment' })}
              >
                Create an environment
              </Button>
            )}
          </div>
        </section>
        <div className="hc-stats hc-workspace-stats">
          <Stat
            title="CPU usage"
            value={format(sampleCPU)}
            unit={sampleCPU !== null ? 'cores' : ''}
            detail={
              tenantStale
                ? 'Previous measurement · may be stale'
                : 'Latest observed workspace total'
            }
          />
          <Stat
            title="Memory usage"
            value={format(sampleMemory)}
            unit={sampleMemory !== null ? 'GiB' : ''}
            detail={
              tenantStale
                ? 'Previous measurement · may be stale'
                : 'Includes environment control planes'
            }
            icon="memory"
          />
          <Stat
            title="Storage allocated"
            value={format(sampleStorage)}
            unit={sampleStorage !== null ? 'GiB' : ''}
            detail="Observed persistent volume allocation"
            icon="storage"
          />
          <Stat
            title="Simulated usage"
            value={
              summaryBill.error
                ? 'Unavailable'
                : credits(summaryBill.data?.totalNanoCredits)
            }
            unit="credits"
            detail={`${currentMonth} UTC · no real charges`}
            icon="usage"
          />
        </div>
        {summaryBill.error && (
          <Notice error>
            Billing summary unavailable. Open Usage & billing to retry.
          </Notice>
        )}
        <div className="hc-twocol">
          <HistoryPanel api={api} />
          <Panel
            title="Recent activity"
            action={<Button onClick={() => go('activity')}>View all</Button>}
          >
            {activityTable(4)}
          </Panel>
        </div>
        <Panel
          title="Your resources"
          action={
            <Button onClick={() => go('resources')} icon="arrow">
              View all
            </Button>
          }
        >
          {resourceTable(resources.slice(0, 5))}
        </Panel>
      </>
    );
  }
  function environmentView() {
    return !environments.length ? (
      <Panel>
        <Empty
          title="A home for your next project"
          action={
            <Button
              primary
              icon="plus"
              onClick={() => openCreate({ kind: 'environment' })}
            >
              Create environment
            </Button>
          }
        >
          An environment gives your applications and services an isolated place
          to run.
        </Empty>
      </Panel>
    ) : (
      <div className="hc-environmentgrid">
        {environments.map(r => (
          <Panel key={r.id}>
            <div className="hc-envcard">
              <div className="hc-row hc-between">
                <span className="hc-tileicon">
                  <Icon name="layers" />
                </span>
                <Badge value={r.phase} />
              </div>
              <h2>{r.name}</h2>
              <p>
                {environmentMembers(resources, r.id).length} resources ·
                Kubernetes environment
              </p>
              {r.status_message && <Notice>{r.status_message}</Notice>}
              <div className="hc-row">
                <Button
                  primary
                  onClick={() => go('infrastructure', { env: r.id })}
                >
                  Open infrastructure
                </Button>
                <Button onClick={() => inspect(r)}>Details</Button>
              </div>
            </div>
          </Panel>
        ))}
      </div>
    );
  }
  function infrastructure() {
    return (
      <InfrastructureMap
        key={selectedWorkspace ?? 'personal'}
        api={api}
        resources={resources}
        chosenEnvironment={environmentId}
        chooseEnvironment={id => go('infrastructure', { env: id })}
        inspect={inspect}
      />
    );
  }
  function adminSummary() {
    return (
      <>
        <section className="hc-hero">
          <div>
            <span className="hc-eyebrow">Platform administration</span>
            <h2>
              Small footprint.
              <br />
              Complete oversight.
            </h2>
            <p>
              Physical capacity and tenant environments, brought into one clear
              view.
            </p>
            <div className="hc-herostats">
              <div>
                <strong>
                  {capacity.data
                    ? `${nodes.filter(n => n.ready).length} / ${nodes.length}`
                    : '—'}
                </strong>
                <span>Nodes Ready</span>
              </div>
              <div>
                <strong>{capacity.data ? tenantGroups.length : '—'}</strong>
                <span>Tenants with environments</span>
              </div>
            </div>
          </div>
          <div className="hc-hero-map">
            <span className="hc-hero-maplabel">Physical nodes</span>
            {nodes.map(n => (
              <button key={n.name} onClick={() => go('admin-nodes')}>
                <Icon name="nodes" />
                <span>
                  {n.name}
                  <small>
                    {n.ready ? 'Ready' : 'Not Ready'} ·{' '}
                    {format(numeric(n.allocatableMemoryBytes, GIB))} GiB
                    allocatable
                  </small>
                </span>
                <Icon name="arrow" />
              </button>
            ))}
            {!nodes.length && <p>Waiting for node observations.</p>}
          </div>
        </section>
        <div className="hc-stats">
          <Stat
            title="CPU utilization"
            value={format(nodeCPU)}
            unit={nodeCPU !== null ? 'cores' : ''}
            detail={`${format(allocCPU)} cores allocatable`}
          />
          <Stat
            title="Memory in use"
            value={format(nodeMemory)}
            unit={nodeMemory !== null ? 'GiB' : ''}
            detail={`${format(allocMemory)} GiB allocatable`}
            icon="memory"
          />
          <Stat
            title="Tenant environments"
            value={capacity.data?.environments.length ?? '—'}
            detail="Active environments reported by capacity API"
            icon="layers"
          />
        </div>
        <div className="hc-twocol">
          <HistoryPanel api={api} admin />
          <Panel
            title="Node capacity"
            action={
              <Button onClick={() => go('admin-nodes')} icon="arrow">
                Details
              </Button>
            }
          >
            <div className="hc-pad">
              {nodes.map(n => (
                <div className="hc-node-summary" key={n.name}>
                  <div className="hc-row hc-between">
                    <h3>{n.name}</h3>
                    <Badge value={n.ready ? 'Ready' : 'Not Ready'} />
                  </div>
                  <Meter
                    label={`${n.name} memory`}
                    value={numeric(n.memoryBytes, GIB)}
                    limit={numeric(n.allocatableMemoryBytes, GIB)}
                    unit="GiB"
                  />
                </div>
              ))}
              {!nodes.length && <p>No node capacity is available.</p>}
            </div>
          </Panel>
        </div>
        {tenantAllocation()}
      </>
    );
  }
  function tenantAllocation() {
    return (
      <Panel
        title="Tenant allocation"
        subtitle="Only tenants with environments are reported; this is not an account directory."
      >
        <div className="hc-tablewrap">
          <table aria-label="Tenant allocation">
            <thead>
              <tr>
                <th>Tenant identity</th>
                <th>Environments</th>
                <th>Latest CPU</th>
                <th>Latest RAM</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {tenantGroups.map(t => (
                <tr key={t.ref}>
                  <td className="hc-wrap">
                    {t.label && <strong>{t.label}</strong>}
                    <small>{t.ref}</small>
                  </td>
                  <td>{t.environments.length}</td>
                  <td>
                    {format(
                      sumKnown(
                        t.environments.map(e =>
                          numeric(e.usage?.cpu_nano, 1e9),
                        ),
                      ),
                    )}{' '}
                    cores
                  </td>
                  <td>
                    {format(
                      sumKnown(
                        t.environments.map(e =>
                          numeric(e.usage?.memory_bytes, GIB),
                        ),
                      ),
                    )}{' '}
                    GiB
                  </td>
                  <td>
                    <Button
                      onClick={() => {
                        setTenantRef(t.ref);
                        setTenantBillId(undefined);
                      }}
                    >
                      Inspect
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!tenantGroups.length && (
            <Empty title="No tenant environments reported">
              Tenants appear here when the capacity API reports their
              environments.
            </Empty>
          )}
        </div>
        {tenantGroups.length > 0 && (
          <section
            className="hc-pad hc-ownership"
            aria-labelledby="ownership-heading"
          >
            <h3 id="ownership-heading">Workspace ownership</h3>
            <p className="hc-muted">
              Observed tenant identities and their environments. Membership and
              role assignments are not included in this inventory.
            </p>
            <div className="hc-ownership-root">
              <Icon name="cloud" /> griffin.
            </div>
            <ul className="hc-ownership-tree">
              {tenantGroups.map(t => (
                <li key={t.ref}>
                  <Button
                    onClick={() => {
                      setTenantRef(t.ref);
                      setTenantBillId(undefined);
                    }}
                    icon="people"
                  >
                    <span className="hc-wrap">
                      {t.label && (
                        <strong>
                          {t.label}
                          <br />
                        </strong>
                      )}
                      {t.ref}
                    </span>
                  </Button>
                  <ul>
                    {t.environments.map(e => (
                      <li key={e.id}>
                        <Icon name="layers" />
                        <span className="hc-wrap">{e.name}</span>
                        <Badge value={e.phase} />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        )}
        {tenantRef && (
          <div className="hc-pad">
            <div className="hc-row hc-between">
              <h3 className="hc-wrap">{tenantRef}</h3>
              <Button
                onClick={() => {
                  setTenantRef(undefined);
                  setTenantBillId(undefined);
                }}
                icon="close"
              >
                Close details
              </Button>
            </div>
            {tenantGroups
              .find(t => t.ref === tenantRef)
              ?.environments.map(e => (
                <div className="hc-tenant-env" key={e.id}>
                  <div>
                    <strong>{e.name}</strong>
                    <p>Observed {date(e.usage?.sampled_at)}</p>
                  </div>
                  <Badge value={e.phase} />
                  <Button onClick={() => setTenantBillId(e.id)}>
                    View tenant bill
                  </Button>
                </div>
              ))}
            <p className="hc-muted">
              Billing is tenant-wide, accessed through an authorized
              environment.
            </p>
            {tenantBillId && (
              <Billing
                key={tenantBillId}
                api={api}
                path={`/admin/environments/${resourcePath(
                  tenantBillId,
                )}/billing`}
                title="Tenant simulated billing"
              />
            )}
          </div>
        )}
      </Panel>
    );
  }
  function nodeView() {
    return (
      <div className="hc-environmentgrid">
        {nodes.map(n => (
          <Panel
            key={n.name}
            title={n.name}
            action={<Badge value={n.ready ? 'Ready' : 'Not Ready'} />}
          >
            <div className="hc-pad">
              <Meter
                label={`${n.name} CPU usage`}
                value={numeric(n.cpuNanoCores, 1e9)}
                limit={numeric(n.allocatableCpuNano, 1e9)}
                unit="cores"
              />
              <Meter
                label={`${n.name} CPU requests`}
                value={numeric(n.requestedCpuNano, 1e9)}
                limit={numeric(n.allocatableCpuNano, 1e9)}
                unit="cores"
              />
              <Meter
                label={`${n.name} memory usage`}
                value={numeric(n.memoryBytes, GIB)}
                limit={numeric(n.allocatableMemoryBytes, GIB)}
                unit="GiB"
              />
              <Meter
                label={`${n.name} memory requests`}
                value={numeric(n.requestedMemoryBytes, GIB)}
                limit={numeric(n.allocatableMemoryBytes, GIB)}
                unit="GiB"
              />
              <p className="hc-muted">
                {n.role ?? 'Role unavailable'} ·{' '}
                {n.address ?? 'Address unavailable'}
              </p>
              <p className="hc-muted">
                {n.operatingSystem ?? 'OS unavailable'} ·{' '}
                {n.kubernetesVersion ?? 'Version unavailable'}
              </p>
              <p className="hc-muted">Measured {date(n.measuredAt)}</p>
              <dl className="hc-placement">
                <dt>Active pods</dt>
                <dd>{n.activePods ?? 'Unavailable'}</dd>
                <dt>Registered tenant pods</dt>
                <dd>{n.tenantPods ?? 'Unavailable'}</dd>
                <dt>Other / platform pods</dt>
                <dd>{n.otherPods ?? 'Unavailable'}</dd>
              </dl>
            </div>
          </Panel>
        ))}
        {!nodes.length && (
          <Panel>
            <Empty title="No nodes reported">
              Check capacity access and metrics availability.
            </Empty>
          </Panel>
        )}
      </div>
    );
  }
  function settings() {
    return (
      <div className="hc-stack">
        <Panel title="Appearance" subtitle="A softer workspace, day or night.">
          <div className="hc-themechoices">
            {(['light', 'dark', 'system'] as const).map(t => (
              <button
                key={t}
                aria-pressed={theme === t}
                onClick={() => setTheme(t)}
              >
                <div className={`hc-theme-swatch hc-theme-${t}`}>
                  <span />
                  <span />
                  <span />
                </div>
                <strong>
                  {t === 'system'
                    ? 'Follow system'
                    : t === 'dark'
                    ? 'Dark'
                    : 'Soft brown & white'}
                </strong>{' '}
                <small>
                  {t === 'system'
                    ? 'Matches your device'
                    : t === 'dark'
                    ? 'Warm charcoal and sand'
                    : 'Warm neutrals and clean surfaces'}
                </small>
              </button>
            ))}
          </div>
        </Panel>
        <Panel title="Your account">
          <div className="hc-pad">
            <h3>{displayName}</h3>
            <p>{admin ? 'Platform administrator' : 'Workspace member'}</p>
            <p>
              <a
                className="hc-button"
                href="/auth/if/flow/default-password-change/?next=%2Fcloud%3Fview%3Dsettings"
              >
                Change your password
              </a>
            </p>
            <p className="hc-muted">
              Forgotten-password recovery requires your household administrator.
              Email recovery is not configured. Never send your password to an
              operator.
            </p>
            {signOut && (
              <Button
                onClick={async () => {
                  try {
                    await signOut();
                  } catch {
                    setDownloadError('Sign-out failed. Please try again.');
                  }
                }}
              >
                Sign out
              </Button>
            )}
          </div>
        </Panel>
        <Panel title="Data & privacy">
          <div className="hc-pad">
            <p>
              Theme preference is stored on this browser. Resource lists, logs,
              credentials, and telemetry are not saved to browser storage by
              this console. Historical CPU and RAM observations are stored on
              the platform. Platform node history is retained for seven days.
              Missing observations remain gaps.
            </p>
          </div>
        </Panel>
      </div>
    );
  }
  function content() {
    if (!status)
      return account.error ? (
        <Panel>
          <Empty
            title="Your account could not be loaded"
            action={
              <div className="hc-row">
                <Button onClick={account.refresh} icon="refresh">
                  Try again
                </Button>
                {selectedWorkspace && (
                  <Button
                    onClick={() =>
                      navigate({
                        pathname: location.pathname,
                        search: '?view=overview',
                      })
                    }
                  >
                    Return to personal workspace
                  </Button>
                )}
              </div>
            }
          >
            Check your session and the cloud service, then retry.
          </Empty>
        </Panel>
      ) : (
        <div className="hc-skeleton" role="status">
          Loading your cloud account…
        </div>
      );
    if (view === 'settings') return settings();
    if (view === 'team')
      return (
        <WorkspaceTeam
          api={api}
          directory={directory.data}
          owner={ownsWorkspace}
          refreshDirectory={directory.refresh}
          switchWorkspace={selectWorkspace}
        />
      );
    if (view === 'registry')
      return <Registry api={api} owner={ownsWorkspace} />;
    if (view === 'networking')
      return (
        <Networking api={api} resources={resources} owner={ownsWorkspace} />
      );
    if (view === 'projects')
      return <Projects api={api} resources={resources} owner={ownsWorkspace} />;
    if (view === 'machines')
      return <VirtualMachines api={api} owner={ownsWorkspace} />;
    if (view === 'runners')
      return <TenantActionsRunners api={api} owner={ownsWorkspace} />;
    if (view === 'artifacts')
      return (
        <Artifacts api={api} resources={resources} owner={ownsWorkspace} />
      );
    if (view === 'logs')
      return (
        <RetainedLogs api={api} resources={resources} permitted={canDevelop} />
      );
    if (view === 'guide') return <DeploymentGuide go={go} />;
    if (!status.enabled)
      return (
        <Panel>
          <Empty title="Your account is ready">
            Provisioning is being prepared. Environment creation will be
            available once the platform is enabled.
          </Empty>
        </Panel>
      );
    if (adminView && !admin)
      return (
        <Notice error>
          Platform administration requires an administrator account.
        </Notice>
      );
    if (adminView) {
      if (view === 'admin-maintenance')
        return <PlatformMaintenance api={api} />;
      if (view === 'admin-logs') return <RetainedLogs api={api} admin />;
      if (view === 'admin-machines')
        return <VirtualMachines api={api} owner={false} administrator />;
      if (view === 'admin-runners') return <ActionsRunners api={api} />;
      if (view === 'admin-tools') return <PlatformTools go={go} />;
      if (view === 'admin-roadmap') return <PlatformRoadmap go={go} />;
      if (view === 'admin-alerts') return <PlatformAlerts api={api} />;
      if (view === 'admin-workloads') return <PlatformWorkloads api={api} />;
      if (view === 'admin-activity') return <PlatformActivity api={api} />;
      if (view === 'admin-identities') return <IdentityInventory api={api} />;
      if (view === 'admin-storage') return <PlatformStorage api={api} />;
      if (view === 'admin-network') return <PlatformNetworking api={api} />;
      if (view === 'admin-observability')
        return <PlatformObservability api={api} />;
      if (!capacity.data && capacity.error)
        return (
          <Panel>
            <Empty
              title="Capacity could not be loaded"
              action={<Button onClick={capacity.refresh}>Try again</Button>}
            >
              Check platform permissions and the capacity service.
            </Empty>
          </Panel>
        );
      if (capacity.loading)
        return (
          <div className="hc-skeleton" role="status">
            Loading platform capacity…
          </div>
        );
      if (view === 'admin-overview') return adminSummary();
      if (view === 'admin-nodes') return nodeView();
      if (view === 'admin-tenants') return tenantAllocation();
      if (view === 'admin-capacity')
        return (
          <div className="hc-stack">
            {nodeView()}
            {tenantAllocation()}
          </div>
        );
      return null;
    }
    if (!inventory.data && inventory.error)
      return (
        <Panel>
          <Empty
            title="Resources could not be loaded"
            action={<Button onClick={inventory.refresh}>Try again</Button>}
          >
            Your inventory is unavailable. No resources have been inferred from
            this error.
          </Empty>
        </Panel>
      );
    if (inventory.loading)
      return (
        <div className="hc-skeleton" role="status">
          Loading resources…
        </div>
      );
    if (selectedId)
      return selected ? (
        <ResourceInspection
          key={selected.id}
          resource={selected}
          api={api}
          resources={resources}
          operations={operations}
          canReadLogs={canDevelop}
          actions={resourceActions(selected)}
          limits={status.limits.environment}
          environmentContents={
            selected.kind === 'environment' ? (
              <Panel title="Environment resources">
                {resourceTable(environmentMembers(resources, selected.id))}
              </Panel>
            ) : undefined
          }
        />
      ) : (
        <Panel>
          <Empty
            title="Resource not found"
            action={
              <Button onClick={() => go('resources')}>Back to resources</Button>
            }
          >
            It may have been removed, or your account may no longer have access.
          </Empty>
        </Panel>
      );
    switch (view) {
      case 'overview':
        return overview();
      case 'environments':
        return environmentView();
      case 'resources':
        return (
          <Panel
            title="Resource inventory"
            subtitle="Provisioning state is separate from live health."
          >
            <div className="hc-toolbar">
              <label className="hc-search">
                <Icon name="search" />
                <input
                  aria-label="Search resources"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder="Search resources…"
                />
              </label>
              <label>
                Environment
                <select
                  value={environmentId}
                  onChange={e =>
                    go(
                      'resources',
                      e.target.value ? { env: e.target.value } : {},
                    )
                  }
                >
                  <option value="">All environments</option>
                  {environments.map(e => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Resource type
                <select
                  aria-label="Resource type"
                  value={resourceKind}
                  onChange={e => setResourceKind(e.target.value)}
                >
                  <option value="all">All types</option>
                  <option value="environment">Environments</option>
                  <option value="application">Applications</option>
                  <option value="service">Services</option>
                </select>
              </label>
              <label>
                Provisioning state
                <select
                  aria-label="Provisioning state"
                  value={resourcePhase}
                  onChange={e => setResourcePhase(e.target.value)}
                >
                  <option value="all">All states</option>
                  {[...new Set(resources.map(r => r.phase))]
                    .sort()
                    .map(phase => (
                      <option key={phase}>{phase}</option>
                    ))}
                </select>
              </label>
              <span className="hc-muted">
                {visible.length} matching resources
              </span>
            </div>
            {resourceTable(visible)}
          </Panel>
        );
      case 'infrastructure':
        return infrastructure();
      case 'services':
        return (
          <>
            <div className="hc-servicegrid">
              {engines.map(([engine, label, description]) => (
                <Panel key={engine}>
                  <div className="hc-servicecard">
                    <span className="hc-tileicon">
                      <Icon
                        name={
                          engine === 'postgresql'
                            ? 'database'
                            : engine === 's3'
                            ? 'bucket'
                            : engine === 'valkey'
                            ? 'cache'
                            : 'queue'
                        }
                      />
                    </span>
                    <h2>{label}</h2>
                    <p>{description}</p>
                    <div className="hc-row hc-between">
                      <span className="hc-tag">1 GiB persistent storage</span>
                      <Button
                        primary
                        disabled={!canDevelop}
                        onClick={() => openCreate({ kind: 'service', engine })}
                      >
                        Configure
                      </Button>
                    </div>
                  </div>
                </Panel>
              ))}
            </div>
            <Notice>
              These single-instance services share your environment allocation.
              They are not highly available. Review retention behavior before
              deleting a service.
            </Notice>
          </>
        );
      case 'activity':
        return (
          <div className="hc-stack">
            {operations
              .filter(op => op.id === params.get('operation'))
              .map(op => (
                <OperationProgress
                  key={op.id}
                  operation={op}
                  resource={resources.find(r => r.id === op.resource_id)}
                />
              ))}
            <Panel title="Recent operations">{activityTable()}</Panel>
          </div>
        );
      case 'usage':
        return (
          <UsageDashboard
            api={api}
            usage={usage.data}
            resources={resources}
            limits={status.limits.environment}
          />
        );
      default:
        return overview();
    }
  }
  function pageAction() {
    if (view === 'overview' && enabled)
      return (
        <Button
          primary
          icon="plus"
          disabled={!canDevelop}
          onClick={() => setCreatePickerOpen(true)}
        >
          Create resource
        </Button>
      );
    if (view === 'environments' && enabled)
      return (
        <Button
          primary
          icon="plus"
          disabled={!ownsWorkspace}
          onClick={() => openCreate({ kind: 'environment' })}
        >
          New environment
        </Button>
      );
    if (view === 'resources' && enabled)
      return (
        <Button
          primary
          icon="plus"
          disabled={!canDevelop}
          onClick={() => openCreate({ kind: 'application' })}
        >
          Deploy application
        </Button>
      );
    if (view === 'team')
      return (
        <Button
          primary
          icon="plus"
          disabled={!ownsWorkspace}
          onClick={() =>
            window.dispatchEvent(new Event('griffin:invite-member'))
          }
        >
          Invite someone
        </Button>
      );
    if (view === 'projects')
      return (
        <Button
          primary
          icon="projects"
          disabled={!canDevelop}
          onClick={() =>
            window.dispatchEvent(new Event('griffin:connect-project'))
          }
        >
          Connect project
        </Button>
      );
    if (view === 'runners')
      return (
        <Button
          primary
          icon="projects"
          disabled={!ownsWorkspace}
          onClick={() =>
            window.dispatchEvent(new Event('griffin:connect-repository'))
          }
        >
          Connect repository
        </Button>
      );
    if (view === 'machines')
      return (
        <Button
          primary
          icon="plus"
          disabled={!ownsWorkspace}
          onClick={() =>
            window.dispatchEvent(new Event('griffin:create-machine'))
          }
        >
          Create machine
        </Button>
      );
    if (view === 'services')
      return (
        <Button onClick={() => go('resources')}>View your resources</Button>
      );
    return null;
  }
  const initials = displayName
    .split(/\s+/)
    .slice(0, 2)
    .map(n => n[0])
    .join('')
    .toUpperCase();
  return (
    <ThemeProvider theme={mui}>
      <div
        className={`hc-console ${menuOpen ? 'hc-menu-open' : ''}`}
        data-theme={resolvedTheme}
      >
        <a className="hc-skip" href="#hc-main">
          Skip to content
        </a>
        {menuOpen && (
          <button
            className="hc-mobile-scrim"
            aria-label="Close navigation"
            onClick={() => setMenuOpen(false)}
          />
        )}
        <aside
          className="hc-sidebar"
          ref={sidebar}
          aria-label="Console navigation"
          role={menuOpen ? 'dialog' : undefined}
          aria-modal={menuOpen || undefined}
        >
          <button
            className="hc-nav-close"
            aria-label="Close navigation menu"
            onClick={() => setMenuOpen(false)}
          >
            <Icon name="close" />
          </button>
          <a href="/cloud" className="hc-brand">
            <span>
              <Icon name="cloud" />
            </span>
            <strong>
              griffin<em>.</em>
              <small>CLOUD CONSOLE</small>
            </strong>
          </a>
          <div className="hc-workspace-control">
            <span className="hc-workspace-avatar" aria-hidden="true">
              {adminView ? 'G' : initials}
            </span>
            <div>
              <span className="hc-workspace-caption">YOU ARE VIEWING</span>
              {admin && (
                <select
                  aria-label="Console scope"
                  value={adminView ? 'admin' : 'workspace'}
                  onChange={e =>
                    go(
                      e.target.value === 'admin'
                        ? 'admin-overview'
                        : 'overview',
                    )
                  }
                >
                  <option value="workspace">My workspace</option>
                  <option value="admin">Griffin platform</option>
                </select>
              )}
              {!adminView && directory.data && (
                <select
                  aria-label="Workspace"
                  value={
                    status?.workspace?.tenantRef ??
                    directory.data.personalWorkspace
                  }
                  onChange={e => selectWorkspace(e.target.value)}
                >
                  {directory.data.workspaces.map(w => (
                    <option key={w.tenant_ref} value={w.tenant_ref}>
                      {w.display_label ??
                        (w.role === 'owner'
                          ? 'Personal workspace'
                          : 'Shared workspace')}
                    </option>
                  ))}
                </select>
              )}
              {!admin && !directory.data && <strong>My workspace</strong>}
            </div>
          </div>
          <nav
            aria-label={
              adminView && admin ? 'Platform administration' : 'Workspace'
            }
          >
            {(adminView && admin
              ? ([
                  [
                    'Platform',
                    adminNav.filter(([v]) =>
                      [
                        'admin-overview',
                        'admin-nodes',
                        'admin-tenants',
                        'admin-capacity',
                      ].includes(v),
                    ),
                  ],
                  [
                    'Operate & observe',
                    adminNav.filter(
                      ([v]) =>
                        ![
                          'admin-overview',
                          'admin-nodes',
                          'admin-tenants',
                          'admin-capacity',
                          'admin-identities',
                          'admin-roadmap',
                        ].includes(v),
                    ),
                  ],
                  [
                    'Access & planning',
                    adminNav.filter(([v]) =>
                      ['admin-identities', 'admin-roadmap'].includes(v),
                    ),
                  ],
                ] as [string, [View, IconName][]][])
              : ([
                  [
                    'Workspace',
                    tenantNav.filter(([v]) =>
                      [
                        'overview',
                        'environments',
                        'resources',
                        'infrastructure',
                      ].includes(v),
                    ),
                  ],
                  [
                    'Build & store',
                    tenantNav.filter(([v]) =>
                      [
                        'services',
                        'projects',
                        'registry',
                        'artifacts',
                        'runners',
                        'machines',
                      ].includes(v),
                    ),
                  ],
                  [
                    'Understand',
                    tenantNav.filter(([v]) =>
                      ['usage', 'networking', 'activity', 'logs'].includes(v),
                    ),
                  ],
                  [
                    'People & help',
                    tenantNav.filter(([v]) => ['team', 'guide'].includes(v)),
                  ],
                ] as [string, [View, IconName][]][])
            ).map(([label, entries]) => (
              <NavigationGroup
                key={label}
                label={label}
                entries={entries}
                view={view}
                go={go}
              />
            ))}
          </nav>
          <div className="hc-sidebar-bottom">
            <div className="hc-brand-note">
              <Icon name="cloud" />
              <strong>Your own little cloud.</strong>
              <p>Big ideas. Your infrastructure.</p>
            </div>
            <button
              className="hc-user hc-profile-button"
              aria-label="Settings"
              onClick={() => go('settings')}
            >
              <span>{initials}</span>
              <div>
                <strong>{displayName}</strong>
                <small>
                  {adminView
                    ? 'Platform administrator'
                    : workspaceRole === 'owner'
                    ? 'Workspace owner'
                    : workspaceRole === 'developer'
                    ? 'Workspace developer'
                    : 'Workspace viewer'}
                </small>
              </div>
              <Icon name="settings" />
            </button>
            <a className="hc-backstage-link" href="/catalog">
              Software catalog <Icon name="external" />
            </a>
          </div>
        </aside>
        <div className="hc-workspace">
          <header className="hc-topbar">
            <div className="hc-mobile-brand">
              <Icon name="cloud" />
              <strong>griffin.</strong>
            </div>
            <div>
              {adminView ? 'Platform' : 'Workspace'}
              <span>/</span>
              <strong>{viewNames[view]}</strong>
            </div>
            <div className="hc-topbar-actions">
              <button
                className="hc-mobile-menu-toggle hc-button"
                ref={menuButton}
                aria-label="Open navigation menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(true)}
              >
                <Icon name="menu" />
              </button>
              <span className="hc-live-indicator">
                <i />
                {inventory.error ||
                account.error ||
                (adminView && capacity.error)
                  ? 'Connection needs attention'
                  : 'Workspace connected'}
              </span>
              <button
                className="hc-icon-button"
                aria-label="Search the console"
                onClick={() => {
                  setConsoleQuery('');
                  setSearchOpen(true);
                }}
              >
                <Icon name="search" />
              </button>
              <button
                className="hc-icon-button"
                aria-label="Switch light or dark theme"
                onClick={() =>
                  setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')
                }
              >
                <Icon name="theme" />
              </button>
              <button
                className="hc-icon-button"
                aria-label="Open notifications"
                onClick={() => setNotificationsOpen(true)}
              >
                <Icon name="notifications" />
              </button>
              <button
                className="hc-icon-button"
                aria-label="Refresh"
                onClick={() => {
                  account.refresh();
                  refreshAll();
                }}
              >
                <Icon name="refresh" />
              </button>
            </div>
          </header>
          <main id="hc-main" className="hc-main">
            <div className="hc-pagehead">
              <div>
                <span className="hc-eyebrow">
                  {adminView
                    ? 'PLATFORM ADMINISTRATION'
                    : workspaceRole === 'owner'
                    ? 'YOUR PERSONAL CLOUD'
                    : 'SHARED WORKSPACE'}
                </span>
                <h1>
                  {selected
                    ? selected.name
                    : view === 'overview'
                    ? 'Workspace overview'
                    : viewNames[view]}
                </h1>
                <p>
                  {pageSubtitles[view] ??
                    'Your infrastructure, thoughtfully connected.'}
                </p>
              </div>
              {!selectedId && (
                <div className="hc-create-actions">{pageAction()}</div>
              )}
            </div>
            {account.error && (
              <Notice error>
                {account.error}. Account information may be stale.
              </Notice>
            )}
            {inventory.error && !adminView && (
              <Notice error>
                {inventory.error}. Previously displayed resources may be stale.
              </Notice>
            )}
            {capacity.error && adminView && admin && (
              <Notice error>
                {capacity.error}. Previously displayed capacity may be stale.
              </Notice>
            )}
            {usage.error && !adminView && (
              <Notice error>{usage.error}. Usage may be stale.</Notice>
            )}
            {downloadError && <Notice error>{downloadError}</Notice>}
            {!adminView && status?.workspace && workspaceRole !== 'owner' && (
              <Notice>
                Shared workspace · {workspaceRole}. Owner-only credentials and
                environment lifecycle controls are unavailable.
              </Notice>
            )}
            {directory.error && !adminView && (
              <Notice error>Workspace directory: {directory.error}</Notice>
            )}
            {selectedId && !adminView ? (
              <Panel title="Resource inventory">{resourceTable(visible)}</Panel>
            ) : (
              content()
            )}
            <footer className="hc-footer">
              <span>
                griffin. · your infrastructure, thoughtfully connected
              </span>
              <span>
                {adminView
                  ? canReadAdmin
                    ? `Capacity checked ${date(capacity.updated)}`
                    : 'Observation timestamps are shown with each inventory'
                  : `Resources checked ${date(inventory.updated)}`}
              </span>
            </footer>
          </main>
        </div>
        <nav className="hc-mobile-nav" aria-label="Mobile primary navigation">
          {(adminView && admin
            ? ([
                ['admin-overview', 'Home', 'overview'],
                ['admin-tenants', 'Tenants', 'people'],
                ['admin-alerts', 'Alerts', 'notifications'],
                ['admin-tools', 'Apps', 'apps'],
              ] as [View, string, IconName][])
            : ([
                ['overview', 'Home', 'overview'],
                ['resources', 'Resources', 'cloud'],
                ['environments', 'Create', 'plus'],
                ['activity', 'Activity', 'activity'],
              ] as [View, string, IconName][])
          ).map(([next, label, ic]) => (
            <button
              key={next}
              aria-label={`Open ${label.toLowerCase()}`}
              aria-current={view === next ? 'page' : undefined}
              className={view === next ? 'hc-active' : ''}
              onClick={() =>
                !adminView && label === 'Create'
                  ? setCreatePickerOpen(true)
                  : go(next)
              }
            >
              <Icon name={ic} />
              <span>{label}</span>
            </button>
          ))}
          <button
            aria-label="Browse all navigation"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
          >
            <Icon name="menu" />
            <span>More</span>
          </button>
        </nav>
        <Dialog
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          maxWidth="sm"
          fullWidth
          aria-labelledby="hc-search-title"
          PaperProps={{ className: 'hc-dialog-paper' }}
        >
          <DialogContent className="hc-topbar-search">
            <div className="hc-row hc-between">
              <h2 id="hc-search-title">Search your console</h2>
              <Button onClick={() => setSearchOpen(false)}>Close search</Button>
            </div>
            <label className="hc-search">
              <Icon name="search" />
              <input
                autoFocus
                aria-label="Search pages and resources"
                placeholder="Find a page, application or environment…"
                value={consoleQuery}
                onChange={e => setConsoleQuery(e.target.value)}
              />
            </label>
            <div className="hc-console-search">
              <h3>Pages</h3>
              {(adminView ? adminNav : tenantNav)
                .filter(([v]) =>
                  viewNames[v]
                    .toLowerCase()
                    .includes(consoleQuery.toLowerCase()),
                )
                .map(([v, icon]) => (
                  <button key={v} onClick={() => go(v)}>
                    <Icon name={icon} />
                    <span>{viewNames[v]}</span>
                    <Icon name="arrow" />
                  </button>
                ))}
              {!adminView && (
                <>
                  <h3>Your resources</h3>
                  {resources
                    .filter(r =>
                      `${r.name} ${r.kind}`
                        .toLowerCase()
                        .includes(consoleQuery.toLowerCase()),
                    )
                    .map(r => (
                      <button key={r.id} onClick={() => inspect(r)}>
                        <Icon
                          name={
                            r.kind === 'environment'
                              ? 'layers'
                              : r.kind === 'service'
                              ? 'database'
                              : 'application'
                          }
                        />
                        <span>
                          {r.name}
                          <small>
                            {r.kind} · {r.phase}
                          </small>
                        </span>
                        <Icon name="arrow" />
                      </button>
                    ))}
                </>
              )}
              {consoleQuery &&
                !(adminView ? adminNav : tenantNav).some(([v]) =>
                  viewNames[v]
                    .toLowerCase()
                    .includes(consoleQuery.toLowerCase()),
                ) &&
                !resources.some(r =>
                  `${r.name} ${r.kind}`
                    .toLowerCase()
                    .includes(consoleQuery.toLowerCase()),
                ) && (
                  <Empty title="No matches">
                    Try a resource name or page title.
                  </Empty>
                )}
            </div>
          </DialogContent>
        </Dialog>
        <Dialog
          open={createPickerOpen}
          onClose={() => setCreatePickerOpen(false)}
          maxWidth="sm"
          fullWidth
          aria-labelledby="hc-create-title"
          PaperProps={{ className: 'hc-dialog-paper' }}
        >
          <DialogContent className="hc-create-picker">
            <div className="hc-row hc-between">
              <h2 id="hc-create-title">What would you like to create?</h2>
              <Button onClick={() => setCreatePickerOpen(false)}>Close</Button>
            </div>
            <p>A little space for your next idea.</p>
            <div className="hc-console-search">
              {(
                [
                  [
                    'New environment',
                    'layers',
                    'An isolated home for your applications.',
                    () => openCreate({ kind: 'environment' }),
                    ownsWorkspace,
                  ],
                  [
                    'Deploy application',
                    'application',
                    'Run a container image in your environment.',
                    () => openCreate({ kind: 'application' }),
                    canDevelop,
                  ],
                  [
                    'Service library',
                    'database',
                    'Add a database, cache, queue or object store.',
                    () => go('services'),
                    canDevelop,
                  ],
                  [
                    'Virtual machines',
                    'machines',
                    'Explore the supported persistent Linux machine.',
                    () => go('machines'),
                    ownsWorkspace,
                  ],
                ] as [string, IconName, string, () => void, boolean][]
              ).map(([name, icon, description, action, allowed]) => (
                <button
                  key={name}
                  disabled={!allowed}
                  onClick={() => {
                    setCreatePickerOpen(false);
                    action();
                  }}
                >
                  <Icon name={icon} />
                  <span>
                    <strong>{name}</strong>
                    <small>{description}</small>
                  </span>
                  <Icon name="arrow" />
                </button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
        <Dialog
          open={Boolean(selectedId) && !adminView}
          onClose={() => go('resources')}
          maxWidth={false}
          aria-labelledby="hc-resource-title"
          PaperProps={{ className: 'hc-dialog-paper hc-resource-paper' }}
        >
          <DialogContent>
            <div className="hc-row hc-between">
              <h2 id="hc-resource-title">
                {selected?.name ?? 'Resource details'}
              </h2>
              <Button icon="close" onClick={() => go('resources')}>
                All resources
              </Button>
            </div>
            {content()}
          </DialogContent>
        </Dialog>
        <Dialog
          open={notificationsOpen}
          onClose={() => setNotificationsOpen(false)}
          aria-labelledby="griffin-notifications-title"
          maxWidth="sm"
          fullWidth
          PaperProps={{ className: 'hc-dialog-paper hc-notification-paper' }}
        >
          <DialogContent className="hc-notifications">
            <div className="hc-dialoghead">
              <div>
                <span className="hc-eyebrow">YOUR WORKSPACE</span>
                <h2 id="griffin-notifications-title">A little activity</h2>
                <p>Recent real workspace operations.</p>
              </div>
              <Button
                icon="close"
                aria-label="Close notifications"
                onClick={() => setNotificationsOpen(false)}
              >
                Close
              </Button>
            </div>
            {!operations.length ? (
              <Empty title="All quiet for now">
                Your workspace operation updates will appear here.
              </Empty>
            ) : (
              <div className="hc-stack">
                {operations.slice(0, 12).map(op => (
                  <button
                    className="hc-notification-item"
                    key={op.id}
                    onClick={() => {
                      setNotificationsOpen(false);
                      go('activity', { operation: op.id });
                    }}
                  >
                    <Icon
                      name={
                        op.phase === 'Failed'
                          ? 'error'
                          : op.phase === 'Succeeded'
                          ? 'check'
                          : 'activity'
                      }
                    />
                    <span>
                      <strong>
                        {resources.find(r => r.id === op.resource_id)?.name ??
                          'Resource operation'}
                      </strong>
                      <small>
                        {op.action} · {date(op.updated_at ?? op.created_at)}
                      </small>
                    </span>
                    <Badge value={op.phase} />
                  </button>
                ))}
              </div>
            )}
            <div className="hc-formfooter">
              <Button
                onClick={() => {
                  setNotificationsOpen(false);
                  go('activity');
                }}
                icon="activity"
              >
                View workspace activity
              </Button>
              {admin && (
                <Button
                  onClick={() => {
                    setNotificationsOpen(false);
                    go('admin-alerts');
                  }}
                  icon="notifications"
                >
                  Platform alerts
                </Button>
              )}
            </div>
          </DialogContent>
        </Dialog>
        {toast && (
          <div
            className={`hc-toast ${toast.failed ? 'hc-toast-error' : ''}`}
            role={toast.failed ? 'alert' : 'status'}
          >
            <Icon name={toast.failed ? 'error' : 'check'} />
            <span>{toast.text}</span>
            <button
              aria-label="Dismiss notification"
              onClick={() => setToast(undefined)}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
        {intent && status && (
          <ResourceForm
            key={`${intent.kind}:${
              intent.resource?.id ?? intent.engine ?? 'new'
            }`}
            intent={intent}
            resources={resources}
            status={status}
            busy={mutation.busy}
            error={mutation.error}
            close={() => setIntent(undefined)}
            submit={mutation.mutate}
          />
        )}
        {deleting && (
          <DeleteResource
            key={deleting.id}
            resource={deleting}
            busy={mutation.busy}
            error={mutation.error}
            close={() => setDeleting(undefined)}
            submit={() =>
              mutation.mutate(
                `/resources/${resourcePath(deleting.id)}`,
                'DELETE',
              )
            }
          />
        )}
      </div>
    </ThemeProvider>
  );
}

function PlatformObservability({ api }: { api: CloudApi }) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const load = useCallback(
    (signal: AbortSignal) => api<PlatformHealth>('/admin/health', { signal }),
    [api],
  );
  const health = usePoll(load, true, 30000);
  return (
    <div className="hc-stack">
      <Panel
        title="Platform dashboards"
        subtitle="Prometheus metrics and retained Loki logs · administrator access"
      >
        <p>
          Open Grafana for node, workload, API and storage charts, or explore
          retained platform logs. Grafana has its own administrator
          authentication.
        </p>
        <a
          className="hc-button"
          href="/grafana/"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open Grafana dashboards ↗
        </a>
      </Panel>
      <HistoryPanel api={api} admin />
      <GatewayHealth gateway={health.data?.gateway} />
      <OperationalHealth data={health.data?.operations} />
      <Panel
        title="Platform workload health"
        subtitle="Readiness of observed active pods; this does not verify desired replicas, endpoints, backups or certificates."
        action={
          <Button icon="refresh" onClick={health.refresh}>
            Refresh health
          </Button>
        }
      >
        {health.error && (
          <Notice error>
            {health.error}. Previous observations may be stale.
          </Notice>
        )}
        {health.loading && (
          <p className="hc-pad" role="status">
            Loading platform workloads…
          </p>
        )}
        {health.data?.components.map(c => (
          <details
            className="hc-component"
            key={c.namespace}
            open={expanded.includes(c.namespace)}
          >
            <summary
              onClick={e => {
                e.preventDefault();
                setExpanded(current =>
                  current.includes(c.namespace)
                    ? current.filter(n => n !== c.namespace)
                    : [...current, c.namespace],
                );
              }}
            >
              <span>
                <strong>{c.name}</strong>
                <small>
                  {c.namespace} · {c.workloads.filter(w => w.ready).length} /{' '}
                  {c.workloads.length} observed pods ready
                </small>
              </span>
              <Badge value={c.state} />
            </summary>
            <div className="hc-tablewrap">
              <table aria-label={`${c.name} workloads`}>
                <thead>
                  <tr>
                    <th>Pod</th>
                    <th>Node</th>
                    <th>State</th>
                    <th>Restarts</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {c.workloads.map(w => (
                    <tr key={w.name}>
                      <td className="hc-wrap">{w.name}</td>
                      <td>{w.node ?? 'Unscheduled'}</td>
                      <td>{w.ready ? 'Ready' : `Not ready · ${w.phase}`}</td>
                      <td>{w.restarts}</td>
                      <td>
                        {w.reasons.join(', ') ||
                          'No waiting/termination reason'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!c.workloads.length && (
                <Empty title="No active pods observed">
                  Component health is unknown.
                </Empty>
              )}
            </div>
          </details>
        ))}
        <p className="hc-pad hc-muted">
          Checked {date(health.data?.checkedAt)}
        </p>
      </Panel>
      <Notice>
        Dashboard alerts include sustained GitOps errors, missing replicas and
        node pressure. External notifications and backup freshness remain
        separate integrations. Tenant workload logs are available from resource
        details.
      </Notice>
    </div>
  );
}

function NavigationGroup({
  label,
  entries,
  view,
  go,
}: {
  label: string;
  entries: [View, IconName][];
  view: View;
  go: (view: View) => void;
}) {
  const [open, setOpen] = useState(true);
  const active = entries.some(([key]) => key === view);
  useEffect(() => {
    if (active) setOpen(true);
  }, [active, view]);
  return (
    <div className="hc-navgroup">
      <button
        className="hc-navtoggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {label}
        <span aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      {open &&
        entries.map(([key, icon]) => (
          <button
            key={key}
            aria-current={view === key ? 'page' : undefined}
            className={view === key ? 'hc-active' : ''}
            onClick={() => go(key)}
          >
            <Icon name={icon} />
            {key === 'admin-overview' ? 'Overview' : viewNames[key]}
          </button>
        ))}
    </div>
  );
}
