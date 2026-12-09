import { useCallback } from 'react';
import { CloudApi } from './types';
import { usePoll } from './api';
import { Badge, Button, Empty, Notice, Panel, Stat } from './ui';
import { date } from './model';
type Inventory = {
  checkedAt: string;
  poolsAvailable: boolean;
  runnersAvailable: boolean;
  tenantEnrollment: string;
  pools: {
    name: string;
    namespace: string;
    repository: string | null;
    minimum: number;
    maximum: number | null;
    state: string;
  }[];
  runners: {
    name: string;
    state: string;
    createdAt: string | null;
    finished: boolean;
  }[];
};
export function ActionsRunners({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) => api<Inventory>('/admin/runners', { signal }),
    [api],
  );
  const inventory = usePoll(load, true, 15000);
  const data = inventory.data;
  return (
    <div className="hc-stack">
      {inventory.error && (
        <Notice error>
          {inventory.error}. Previous observations may be stale.
        </Notice>
      )}
      {inventory.loading && <p role="status">Loading Actions runners…</p>}
      {data && (!data.poolsAvailable || !data.runnersAvailable) && (
        <Notice error>
          Runner inventory is unavailable or incomplete. Missing observations
          are not idle runners.
        </Notice>
      )}
      <Notice>
        {data?.tenantEnrollment === 'enabled'
          ? 'Workspace owners can connect selected private GitHub repositories from Actions runners in their workspace. Installing the App alone does not allocate compute.'
          : 'Platform runners are available for the registered repository. Tenant enrollment is not enabled yet: installing the tenant GitHub App alone cannot allocate a runner. Repository linking, authorization and revocation are the next delivery gate.'}
      </Notice>
      {data?.poolsAvailable && data.runnersAvailable && (
        <div className="hc-stats">
          <Stat
            title="Runner pools"
            value={data.pools.length}
            detail="Registered platform and tenant pools"
            icon="layers"
          />
          <Stat
            title="Observed runners"
            value={data.runners.length}
            detail="Ephemeral runners disappear after cleanup"
            icon="nodes"
          />
          <Stat
            title="Concurrency limit"
            value={
              data.pools.some(p => p.maximum === null)
                ? 'Unknown'
                : data.pools.reduce((n, p) => n + (p.maximum ?? 0), 0)
            }
            detail="Maximum configured runners"
            icon="usage"
          />
        </div>
      )}
      <Panel
        title="GitHub Actions runners"
        subtitle="Live observations refresh every 15 seconds. Zero idle runners is expected with scale-to-zero."
        action={
          <Button icon="refresh" onClick={inventory.refresh}>
            Refresh runners
          </Button>
        }
      >
        {data?.pools.map(p => (
          <div className="hc-callout" key={p.name}>
            <h3>
              {p.name} <Badge value={p.state} />
            </h3>
            <p>
              Minimum {p.minimum} · Maximum {p.maximum ?? 'Not bounded'} ·{' '}
              {p.namespace}
            </p>
            {p.repository && (
              <a
                className="hc-button"
                href={`${p.repository}/actions`}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open workflows and job history ↗
              </a>
            )}
            <p>
              Workflow label: <code>{p.name}</code>. Each job receives a fresh
              runner; completed job history and logs remain in GitHub.
            </p>
          </div>
        ))}
        {data?.runnersAvailable && data.runners.length === 0 && (
          <Empty title="No runner currently allocated">
            The next authorized workflow starts an ephemeral runner. This is
            normal when the pool is idle.
          </Empty>
        )}
        {!!data?.runners.length && (
          <div className="hc-tablewrap">
            <table aria-label="Active Actions runners">
              <thead>
                <tr>
                  <th>Runner</th>
                  <th>State</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {data.runners.map(r => (
                  <tr key={r.name}>
                    <td>{r.name}</td>
                    <td>
                      <Badge value={r.state} />
                    </td>
                    <td>{date(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && <p className="hc-muted">Observed {date(data.checkedAt)}</p>}
      </Panel>
      <Panel title="Execution boundary">
        <p>
          Jobs have no host Docker socket, Kubernetes API token or privileged
          container access, and use bounded resources and restricted networking.
          Containers share a host kernel; arbitrary hostile workloads need a
          separate VM or worker isolation boundary before admission.
        </p>
      </Panel>
    </div>
  );
}
