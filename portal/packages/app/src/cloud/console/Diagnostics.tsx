import { useCallback, useEffect, useState } from 'react';
import { CloudApi, Health, Logs, Resource } from './types';
import { usePoll } from './api';
import { date, resourcePath } from './model';
import { Badge, Button, Empty, Notice, Panel } from './ui';
export function Diagnostics({
  resource,
  api,
  canReadLogs = true,
  view = 'all',
}: {
  resource: Resource;
  api: CloudApi;
  canReadLogs?: boolean;
  view?: 'all' | 'health' | 'logs';
}) {
  const loadHealth = useCallback(
    (signal: AbortSignal) =>
      api<Health>(`/resources/${resourcePath(resource.id)}/health`, { signal }),
    [api, resource.id],
  );
  const health = usePoll(loadHealth, true, 10000);
  const [pod, setPod] = useState('');
  const [previous, setPrevious] = useState(false);
  useEffect(() => {
    setPod(current =>
      health.data?.pods.some(p => p.name === current)
        ? current
        : health.data?.pods[0]?.name ?? '',
    );
  }, [health.data]);
  const loadLogs = useCallback(
    (signal: AbortSignal) =>
      api<Logs>(
        `/resources/${resourcePath(resource.id)}/logs?pod=${encodeURIComponent(
          pod,
        )}&previous=${previous}`,
        { signal },
      ),
    [api, pod, previous, resource.id],
  );
  const logs = usePoll(
    loadLogs,
    view !== 'health' &&
      canReadLogs &&
      Boolean(pod) &&
      resource.kind !== 'environment',
    30000,
  );
  return (
    <div className="hc-stack">
      {view !== 'logs' && (
        <Panel
          title="Live health"
          subtitle="Readiness is observed separately from the provisioning operation."
          action={
            <Button icon="refresh" onClick={health.refresh}>
              Refresh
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
              Checking readiness…
            </p>
          )}
          {health.data && (
            <div className="hc-pad">
              <div className="hc-row">
                <Badge value={health.data.state} live />
                <span className="hc-muted">
                  Observed {date(health.data.checkedAt)}
                </span>
              </div>
              <p className="hc-muted">{health.data.scope}</p>
              {!health.data.pods.length ? (
                <p>No pods were observed.</p>
              ) : (
                <div className="hc-tablewrap">
                  <table aria-label="Workload health">
                    <thead>
                      <tr>
                        <th>Pod</th>
                        <th>State</th>
                        <th>Containers</th>
                      </tr>
                    </thead>
                    <tbody>
                      {health.data.pods.map(p => (
                        <tr key={p.name}>
                          <td className="hc-wrap">{p.name}</td>
                          <td>
                            <Badge
                              value={
                                p.terminating
                                  ? 'Terminating'
                                  : p.ready
                                  ? 'Ready'
                                  : p.phase
                              }
                            />
                          </td>
                          <td>
                            {p.containers.map(c => (
                              <div key={c.name} className="hc-container-state">
                                {c.name} · {c.ready ? 'Ready' : 'Not ready'} ·{' '}
                                {c.restarts} restarts
                                {c.reason && ` · ${c.reason}`}
                                {c.previousReason && (
                                  <small>Previous: {c.previousReason}</small>
                                )}
                              </div>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </Panel>
      )}
      {view === 'logs' && health.error && (
        <Notice error>
          {health.error}. Owned pods could not be refreshed.
        </Notice>
      )}
      {view === 'logs' && health.loading && (
        <p role="status">Checking owned workloads…</p>
      )}
      {view !== 'health' && canReadLogs && resource.kind !== 'environment' && (
        <Panel
          title="Workload logs"
          subtitle="Recent output · up to 200 lines and 32 KiB from the past hour."
        >
          <div className="hc-pad">
            <div className="hc-logcontrols">
              <label>
                Pod
                <select
                  value={pod}
                  disabled={!health.data?.pods.length}
                  onChange={e => setPod(e.target.value)}
                >
                  <option value="">Choose a pod</option>
                  {health.data?.pods.map(p => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="hc-checkbox">
                <input
                  type="checkbox"
                  checked={previous}
                  onChange={e => setPrevious(e.target.checked)}
                />
                Previous container instance
              </label>
              <Button
                icon="refresh"
                onClick={logs.refresh}
                disabled={!pod || logs.loading}
              >
                Refresh logs
              </Button>
            </div>
            {logs.error && (
              <Notice error>
                {logs.error}. Any retained log output may be stale.
              </Notice>
            )}
            {logs.loading && <p role="status">Loading logs…</p>}
            {logs.data ? (
              <>
                <p className="hc-muted">Fetched {date(logs.data.checkedAt)}</p>
                <pre className="hc-terminal" aria-label="Workload logs">
                  {logs.data.text || 'No log lines in this window.'}
                </pre>
              </>
            ) : (
              !pod && (
                <Empty title="Choose a workload">
                  Logs appear when a pod is observed.
                </Empty>
              )
            )}
            <p className="hc-muted">
              Logs may contain application secrets. This view is not archived
              log storage.
            </p>
          </div>
        </Panel>
      )}
    </div>
  );
}
