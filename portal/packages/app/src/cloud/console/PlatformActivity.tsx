import { budgetSummary } from './EnvironmentBudgets';
import type { Limits } from './types';
import { quotaSummary } from './QuotaEditor';
import { ResourceQuota } from './types';
import { useCallback, useState } from 'react';
import { CloudApi, Operation } from './types';
import { usePoll } from './api';
import { Badge, Button, Empty, Notice, Panel, Stat } from './ui';
import { date, format, numeric } from './model';
import { OperationProgress } from './OperationProgress';
type Workload = {
  name: string;
  namespace: string;
  node: string | null;
  phase: string;
  ready: boolean;
  cpuNanoCores: string | null;
  memoryBytes: string | null;
  measuredAt: string | null;
  tenantRef: string | null;
  workspaceLabel: string | null;
  environment: string | null;
};
export function PlatformWorkloads({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api<{
        checkedAt: string;
        metricsAvailable: boolean;
        workloads: Workload[];
      }>('/admin/workloads', { signal }),
    [api],
  );
  const inventory = usePoll(load, true, 30000);
  const [namespace, setNamespace] = useState('');
  const [query, setQuery] = useState('');
  const all = inventory.data?.workloads ?? [];
  const visible = all.filter(
    w =>
      (!namespace || w.namespace === namespace) &&
      `${w.name} ${w.workspaceLabel ?? ''} ${w.environment ?? ''} ${
        w.node ?? ''
      }`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <div className="hc-stack">
      {inventory.error && (
        <Notice error>
          {inventory.error}. Previous observations may be stale.
        </Notice>
      )}
      {inventory.loading && <p role="status">Loading observed workloads…</p>}
      {inventory.data && (
        <div className="hc-stats">
          <Stat
            title="Active pods"
            value={all.length}
            detail="Completed and terminating pods excluded"
            icon="layers"
          />
          <Stat
            title="Unready pods"
            value={all.filter(w => !w.ready).length}
            detail="Includes pending and unscheduled pods"
            icon="error"
          />
          <Stat
            title="Measured pods"
            value={
              all.filter(w => w.cpuNanoCores !== null && w.memoryBytes !== null)
                .length
            }
            detail="Fresh CPU and memory observations"
            icon="memory"
          />
        </div>
      )}
      {inventory.data && !inventory.data.metricsAvailable && (
        <Notice>
          Pod metrics are unavailable. Readiness and ownership are still shown;
          missing usage is not zero-filled.
        </Notice>
      )}
      <Panel
        title="Workload consumption"
        subtitle="Largest observed memory consumers first. These are live metrics, not per-pod history."
        action={
          <Button icon="refresh" onClick={inventory.refresh}>
            Refresh workloads
          </Button>
        }
      >
        <div className="hc-toolbar">
          <label className="hc-search">
            Search workloads
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Pod, workspace or node"
            />
          </label>
          <label>
            Namespace
            <select
              value={namespace}
              onChange={e => setNamespace(e.target.value)}
            >
              <option value="">All namespaces</option>
              {[...new Set(all.map(w => w.namespace))].sort().map(n => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="hc-tablewrap">
          <table aria-label="Workload consumption">
            <thead>
              <tr>
                <th>Pod / namespace</th>
                <th>Workspace</th>
                <th>Node</th>
                <th>CPU</th>
                <th>Memory</th>
                <th>State</th>
                <th>Observed</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(w => (
                <tr key={`${w.namespace}/${w.name}`}>
                  <td className="hc-wrap">
                    {w.name}
                    <small>{w.namespace}</small>
                  </td>
                  <td className="hc-wrap">
                    {w.workspaceLabel ??
                      w.environment ??
                      'Platform / unregistered'}
                    {w.tenantRef && <small>{w.tenantRef}</small>}
                  </td>
                  <td>{w.node ?? 'Unscheduled'}</td>
                  <td>{format(numeric(w.cpuNanoCores, 1e9), 3)} cores</td>
                  <td>{format(numeric(w.memoryBytes, 1048576))} MiB</td>
                  <td>
                    <Badge
                      value={w.ready ? 'Ready' : `Not ready · ${w.phase}`}
                    />
                  </td>
                  <td>{date(w.measuredAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && !inventory.loading && (
            <Empty title="No matching workloads">
              Adjust the filters or refresh the inventory.
            </Empty>
          )}
        </div>
        <p className="hc-pad hc-muted">
          {visible.length} / {all.length} observed pods · Checked{' '}
          {date(inventory.data?.checkedAt)}
        </p>
      </Panel>
    </div>
  );
}
type ActivityOperation = Operation & {
  resourceName: string;
  resourceKind: string;
  statusMessage: string | null;
  tenantRef: string;
  workspaceLabel: string | null;
};
type Activity = {
  checkedAt: string;
  operations: ActivityOperation[];
  events: {
    id: string;
    actorRef: string;
    memberRef?: string;
    previousRole?: string;
    role?: string;
    tenantRef: string;
    action: string;
    artifact?: {
      resourceId: string;
      bucket: string;
      key?: string;
      bytes?: number;
    };
    previousQuota?: ResourceQuota;
    previousBudget?: Limits;
    budget?: Limits;
    environmentId?: string;
    quota?: ResourceQuota;
    previousLabel: string | null;
    label: string | null;
    createdAt: string;
  }[];
};
export function PlatformActivity({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) => api<Activity>('/admin/activity', { signal }),
    [api],
  );
  const inventory = usePoll(load, true, 30000);
  const [selected, setSelected] = useState<string>();
  const operation = inventory.data?.operations.find(o => o.id === selected);
  return (
    <div className="hc-stack">
      {inventory.error && (
        <Notice error>
          {inventory.error}. Previous activity may be stale.
        </Notice>
      )}
      {inventory.loading && <p role="status">Loading platform activity…</p>}
      {operation && (
        <OperationProgress
          operation={operation}
          resource={{
            id: operation.resource_id,
            name: operation.resourceName,
            kind: operation.resourceKind as
              | 'environment'
              | 'application'
              | 'service',
            environment_id: null,
            phase: operation.phase,
            status_message: operation.statusMessage,
            spec: {},
          }}
        />
      )}
      <Panel
        title="Provisioning across workspaces"
        subtitle="Latest 100 updated operations. Resource ownership is retained for deleted resources."
        action={
          <Button icon="refresh" onClick={inventory.refresh}>
            Refresh activity
          </Button>
        }
      >
        <div className="hc-tablewrap">
          <table aria-label="Platform provisioning activity">
            <thead>
              <tr>
                <th>Resource</th>
                <th>Workspace</th>
                <th>Action</th>
                <th>State</th>
                <th>Updated</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {inventory.data?.operations.map(o => (
                <tr key={o.id}>
                  <td>
                    {o.resourceName}
                    <small>{o.resourceKind}</small>
                  </td>
                  <td className="hc-wrap">
                    {o.workspaceLabel ?? 'Unnamed workspace'}
                    <small>{o.tenantRef}</small>
                  </td>
                  <td>{o.action}</td>
                  <td>
                    <Badge value={o.phase} />
                  </td>
                  <td>{date(o.updated_at)}</td>
                  <td>
                    <Button onClick={() => setSelected(o.id)}>
                      Inspect operation
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {inventory.data && !inventory.data.operations.length && (
            <Empty title="No operations recorded">
              Provisioning activity appears here as workspaces build.
            </Empty>
          )}
        </div>
      </Panel>
      <Panel
        title="Workspace administration audit"
        subtitle="Latest 100 workspace, capacity, membership and artifact changes. Platform-administrator roles and infrastructure configuration remain managed separately."
      >
        <div className="hc-tablewrap">
          <table aria-label="Workspace administration audit">
            <thead>
              <tr>
                <th>Actor</th>
                <th>Workspace</th>
                <th>Change</th>
                <th>Before</th>
                <th>After</th>
                <th>Changed</th>
              </tr>
            </thead>
            <tbody>
              {inventory.data?.events.map(e => (
                <tr key={e.id}>
                  <td className="hc-wrap">{e.actorRef}</td>
                  <td className="hc-wrap">{e.tenantRef}</td>
                  <td>
                    {e.artifact
                      ? e.action.replace(/([a-z])([A-Z])/g, '$1 $2')
                      : e.action === 'WorkspaceQuotaChanged'
                      ? 'Resource-count limits'
                      : e.action === 'EnvironmentBudgetChanged'
                      ? `Environment capacity · ${e.environmentId}`
                      : e.memberRef
                      ? e.action
                          .replace('Workspace', '')
                          .replace(/([a-z])([A-Z])/g, '$1 $2')
                      : 'Workspace label'}
                  </td>
                  <td>
                    {e.artifact
                      ? '—'
                      : e.memberRef
                      ? `${e.memberRef} · ${e.previousRole ?? 'No active role'}`
                      : e.action === 'WorkspaceQuotaChanged'
                      ? quotaSummary(e.previousQuota)
                      : e.action === 'EnvironmentBudgetChanged'
                      ? budgetSummary(e.previousBudget)
                      : e.previousLabel ?? 'Unnamed'}
                  </td>
                  <td>
                    {e.artifact
                      ? `${e.artifact.bucket}/${e.artifact.key ?? ''}${
                          e.artifact.bytes !== undefined
                            ? ' · ' + e.artifact.bytes + ' bytes'
                            : ''
                        }`
                      : e.memberRef
                      ? e.action === 'WorkspaceInvitationCreated'
                        ? `Invited as ${e.role}`
                        : e.action === 'WorkspaceInvitationRevoked'
                        ? 'Invitation revoked'
                        : e.role ?? 'Access removed'
                      : e.action === 'WorkspaceQuotaChanged'
                      ? quotaSummary(e.quota)
                      : e.action === 'EnvironmentBudgetChanged'
                      ? budgetSummary(e.budget)
                      : e.label ?? 'Unnamed'}
                  </td>
                  <td>{date(e.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {inventory.data && !inventory.data.events.length && (
            <Empty title="No administrator changes recorded">
              Administrator label and resource-count limit changes are recorded
              automatically.
            </Empty>
          )}
        </div>
      </Panel>
    </div>
  );
}
