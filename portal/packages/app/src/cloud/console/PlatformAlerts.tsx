import { useCallback } from 'react';
import { CloudApi } from './types';
import { usePoll } from './api';
import { Button, Empty, Notice, Panel, Stat } from './ui';
import { date } from './model';
type Alert = {
  key: string;
  severity: string;
  summary: string;
  state: string;
  first_seen: string;
  last_seen: string;
  hold_ms: number;
};
type Event = {
  id: string;
  key: string;
  severity: string;
  summary: string;
  state: string;
  created_at: string;
};
export function PlatformAlerts({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api<{
        checkedAt: string;
        evaluatedAt: string | null;
        alerts: Alert[];
        events: Event[];
      }>('/admin/alerts', { signal }),
    [api],
  );
  const inventory = usePoll(load, true, 15000);
  const data = inventory.data;
  const age = data?.evaluatedAt
    ? Date.now() - Date.parse(data.evaluatedAt)
    : NaN;
  const stale = !Number.isFinite(age) || age > 180000 || age < -10000;
  const firing = data?.alerts.filter(a => a.state === 'Firing') ?? [];
  return (
    <div className="hc-stack">
      {inventory.error && (
        <Notice error>
          {inventory.error}. Previous alert states may be stale.
        </Notice>
      )}
      {data && stale && (
        <Notice error>
          Alert evaluation is missing or older than three minutes. The displayed
          state cannot establish current platform health.
        </Notice>
      )}
      {inventory.loading && <p role="status">Loading platform alerts…</p>}
      {data && (
        <div className="hc-stats">
          <Stat
            title="Critical alerts"
            value={firing.filter(a => a.severity === 'critical').length}
            detail="Sustained observed conditions"
            icon="error"
          />
          <Stat
            title="Warnings"
            value={firing.filter(a => a.severity === 'warning').length}
            detail="Sustained observed conditions"
            icon="activity"
          />
          <Stat
            title="Pending conditions"
            value={data.alerts.filter(a => a.state === 'Pending').length}
            detail="Waiting for the hold interval"
            icon="usage"
          />
        </div>
      )}
      <Panel
        title="Platform alerts"
        subtitle="Evaluated once per minute. Node readiness holds for two minutes; component readiness, missing observations and ≥90% CPU/RAM hold for three."
        action={
          <Button icon="refresh" onClick={inventory.refresh}>
            Refresh alerts
          </Button>
        }
      >
        <div className="hc-tablewrap">
          <table aria-label="Platform alerts">
            <thead>
              <tr>
                <th>Condition</th>
                <th>Severity</th>
                <th>State</th>
                <th>First seen</th>
                <th>Last evaluated</th>
              </tr>
            </thead>
            <tbody>
              {data?.alerts.map(a => (
                <tr key={a.key}>
                  <td>
                    {a.summary}
                    <small>{a.key}</small>
                  </td>
                  <td>{a.severity}</td>
                  <td>
                    <span
                      className={`hc-badge ${
                        a.state === 'Firing'
                          ? 'hc-bad'
                          : a.state === 'Resolved'
                          ? 'hc-good'
                          : 'hc-neutral'
                      }`}
                    >
                      {Date.now() - Date.parse(a.last_seen) > 180000
                        ? `Stale · ${a.state}`
                        : a.state}
                    </span>
                  </td>
                  <td>{date(a.first_seen)}</td>
                  <td>{date(a.last_seen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && !data.alerts.length && (
            <Empty title="No alert conditions recorded">
              Only the configured checks are evaluated; this is not a complete
              platform health guarantee.
            </Empty>
          )}
        </div>
        <p className="hc-pad hc-muted">
          Last evaluation {date(data?.evaluatedAt)} · observed gaps reset a
          pending condition's hold interval.
        </p>
      </Panel>
      <Panel
        title="Alert history"
        subtitle="Latest 100 state changes, retained for seven days."
      >
        <div className="hc-tablewrap">
          <table aria-label="Alert history">
            <thead>
              <tr>
                <th>Condition</th>
                <th>State</th>
                <th>Severity</th>
                <th>Changed</th>
              </tr>
            </thead>
            <tbody>
              {data?.events.map(e => (
                <tr key={e.id}>
                  <td>{e.summary}</td>
                  <td>{e.state}</td>
                  <td>{e.severity}</td>
                  <td>{date(e.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Notice>
        These alerts include platform readiness, gateway certificates and
        operator-published backup/SQL-restore freshness. External notifications
        are unconfigured. The in-cluster collector cannot report a complete
        cluster or portal outage while it is offline.
      </Notice>
    </div>
  );
}
