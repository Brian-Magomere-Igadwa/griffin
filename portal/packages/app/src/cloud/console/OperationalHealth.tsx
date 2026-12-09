import { Badge, Empty, Notice, Panel } from './ui';
import { date } from './model';
export type OperationsHealth = {
  checkedAt: string;
  recovery?: {
    available: boolean;
    capturedAt: string | null;
    sqlRestoredAt: string | null;
    backupState: string;
    restoreState: string;
    scope: string;
  };
  gitops: {
    available: boolean;
    applications: {
      name: string;
      sync: string;
      health: string;
      revision: string | null;
      reconciledAt: string | null;
      operation: string | null;
      state: string;
      conditions: { type: string; message: string }[];
    }[];
  };
  controllers: {
    available: boolean;
    items: {
      name: string;
      namespace: string;
      kind: string;
      desired: number | null;
      ready: number;
      updated: number;
      state: string;
      reasons: string[];
    }[];
  };
  pressure: {
    available: boolean;
    nodes: {
      name: string;
      conditions: { type: string; status: string; reason: string | null }[];
    }[];
  };
};
export function OperationalHealth({ data }: { data?: OperationsHealth }) {
  if (!data) return <Notice>Waiting for desired-state observations…</Notice>;
  return (
    <div className="hc-stack">
      <Panel
        title="Recovery evidence"
        subtitle="Operator-published off-node backup and SQL restore receipts. Freshness is not a full disaster-recovery guarantee."
      >
        {!data.recovery?.available ? (
          <Notice error>Recovery evidence is unavailable.</Notice>
        ) : (
          <div className="hc-pad">
            <p>
              <Badge value={data.recovery.backupState} /> Off-node bundle:{' '}
              {date(data.recovery.capturedAt)} · 24-hour freshness target
            </p>
            <p>
              <Badge value={data.recovery.restoreState} /> Portal/identity SQL
              restore: {date(data.recovery.sqlRestoredAt)} · seven-day freshness
              target
            </p>
            <p className="hc-muted">{data.recovery.scope}</p>
          </div>
        )}
      </Panel>
      <Panel
        title="GitOps reconciliation"
        subtitle="Actual Argo application sync, health and comparison errors. Observed state may lag Git until Argo refreshes."
      >
        {!data.gitops.available ? (
          <Notice error>Argo application observations are unavailable.</Notice>
        ) : (
          <div className="hc-tablewrap">
            <table aria-label="GitOps reconciliation">
              <thead>
                <tr>
                  <th>Application</th>
                  <th>State</th>
                  <th>Sync / health</th>
                  <th>Last reconciliation</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {data.gitops.applications.map(app => (
                  <tr key={app.name}>
                    <td>
                      {app.name}
                      <small>
                        {app.revision?.slice(0, 12) ?? 'No revision'}
                      </small>
                    </td>
                    <td>
                      <Badge value={app.state} />
                    </td>
                    <td>
                      {app.sync} / {app.health}
                      <small>{app.operation ?? 'No operation recorded'}</small>
                    </td>
                    <td>{date(app.reconciledAt)}</td>
                    <td className="hc-wrap">
                      {app.conditions.length
                        ? app.conditions.map((c, i) => (
                            <div key={i}>
                              <strong>{c.type}</strong>
                              <small>{c.message}</small>
                            </div>
                          ))
                        : 'No application conditions reported'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.gitops.applications.length && (
              <Empty title="No Argo applications observed">
                Check platform bootstrap.
              </Empty>
            )}
          </div>
        )}
      </Panel>
      <Panel
        title="Desired workload replicas"
        subtitle="Detects missing replicas and stale controller generations even when surviving pods look healthy."
      >
        {!data.controllers.available ? (
          <Notice error>Controller observations are unavailable.</Notice>
        ) : (
          <div className="hc-tablewrap">
            <table aria-label="Desired workload replicas">
              <thead>
                <tr>
                  <th>Workload</th>
                  <th>State</th>
                  <th>Ready / desired</th>
                  <th>Updated</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {data.controllers.items.map(c => (
                  <tr key={`${c.namespace}/${c.kind}/${c.name}`}>
                    <td>
                      {c.name}
                      <small>
                        {c.namespace} · {c.kind}
                      </small>
                    </td>
                    <td>
                      <Badge value={c.state} />
                    </td>
                    <td>
                      {c.ready} / {c.desired ?? 'Unknown'}
                    </td>
                    <td>{c.updated}</td>
                    <td>
                      {c.reasons.join(', ') || 'No controller failure reported'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <Panel
        title="Node pressure"
        subtitle="Kubelet pressure conditions; provisioned PVC capacity is separate from physical disk usage."
      >
        {!data.pressure.available ? (
          <Notice error>Node pressure observations are unavailable.</Notice>
        ) : (
          <div className="hc-tablewrap">
            <table aria-label="Node pressure">
              <thead>
                <tr>
                  <th>Node</th>
                  <th>Condition</th>
                  <th>State</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {data.pressure.nodes.flatMap(n =>
                  n.conditions.map(c => (
                    <tr key={`${n.name}/${c.type}`}>
                      <td>{n.name}</td>
                      <td>{c.type}</td>
                      <td>
                        <Badge
                          value={
                            c.status === 'False'
                              ? 'Ready'
                              : c.status === 'True'
                              ? 'Degraded'
                              : 'Unknown'
                          }
                        />
                      </td>
                      <td>{c.reason ?? 'Not reported'}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
        <p className="hc-pad hc-muted">Observed {date(data.checkedAt)}</p>
      </Panel>
    </div>
  );
}
