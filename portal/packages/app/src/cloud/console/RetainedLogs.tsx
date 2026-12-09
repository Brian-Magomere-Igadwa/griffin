import { useCallback, useState } from 'react';
import { CloudApi, Resource } from './types';
import { usePoll } from './api';
import { Button, Empty, Notice, Panel } from './ui';
import { date } from './model';
type SearchResult = {
  checkedAt: string;
  retentionHours: number;
  minutes: number;
  limit: number;
  limited: boolean;
  lines: { timestamp: string; pod: string; container: string; text: string }[];
};
const namespaces = [
  'kube-system',
  'argocd',
  'physical-portal',
  'physical-authentik',
  'traefik',
  'local-path-storage',
  'physical-observability',
  'physical-monitoring',
  'physical-registry',
  'physical-dns',
  'cert-manager',
  'physical-runners',
  'physical-runner-system',
];
export function RetainedLogs({
  api,
  admin = false,
  resources = [],
  permitted = true,
}: {
  api: CloudApi;
  admin?: boolean;
  resources?: Resource[];
  permitted?: boolean;
}) {
  const choices = resources.filter(r => r.kind !== 'environment');
  const [target, setTarget] = useState('');
  const selected = target || (admin ? 'physical-portal' : choices[0]?.id ?? '');
  const [window, setWindow] = useState('1h');
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const load = useCallback(
    (signal: AbortSignal) => {
      const query = new URLSearchParams({
        [admin ? 'namespace' : 'resource']: selected,
        window,
        search,
      });
      return api<SearchResult>(`${admin ? '/admin/logs' : '/logs'}?${query}`, {
        signal,
      });
    },
    [api, admin, selected, window, search],
  );
  const logs = usePoll(load, permitted && Boolean(selected), 60000);
  if (!permitted)
    return (
      <Notice>
        Workspace owners and developers can read logs. Viewers can inspect
        resource health and usage.
      </Notice>
    );
  return (
    <div className="hc-stack">
      <Panel
        title={admin ? 'Platform log search' : 'Workspace log search'}
        subtitle="Retained container output · 24-hour retention · newest 200 matching lines."
      >
        <div className="hc-pad">
          <form
            className="hc-logcontrols"
            onSubmit={e => {
              e.preventDefault();
              if (draft === search) logs.refresh();
              else setSearch(draft);
            }}
          >
            <label>
              {admin ? 'Platform component' : 'Application or service'}
              <select
                value={selected}
                onChange={e => setTarget(e.target.value)}
              >
                {admin
                  ? namespaces.map(n => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))
                  : choices.map(r => (
                      <option key={r.id} value={r.id}>
                        {r.name} · {r.kind}
                        {r.phase === 'Deleted' ? ' · deleted' : ''}
                      </option>
                    ))}
              </select>
            </label>
            <label>
              Time window
              <select value={window} onChange={e => setWindow(e.target.value)}>
                <option value="1h">Past hour</option>
                <option value="6h">Past 6 hours</option>
                <option value="24h">Past 24 hours</option>
              </select>
            </label>
            <label>
              Contains text
              <input
                value={draft}
                maxLength={200}
                onChange={e => setDraft(e.target.value)}
                placeholder="Search message text"
              />
            </label>
            <Button
              type="submit"
              icon="search"
              disabled={!selected || logs.loading}
            >
              Search logs
            </Button>
          </form>
          {logs.error && (
            <Notice error>{logs.error}. Previous results may be stale.</Notice>
          )}
          {logs.loading && <p role="status">Searching retained logs…</p>}
          {logs.data && (
            <>
              <p className="hc-muted">
                {logs.data.lines.length} results · Queried{' '}
                {date(logs.data.checkedAt)}
              </p>
              {logs.data.limited && (
                <Notice>
                  Result limit reached. Narrow the text or time window.
                </Notice>
              )}
              {logs.data.lines.length ? (
                <div
                  className="hc-terminal"
                  role="log"
                  aria-label="Retained log results"
                >
                  {logs.data.lines.map((line, i) => (
                    <div key={`${line.timestamp}/${i}`}>
                      <small>
                        {date(
                          new Date(
                            Number(BigInt(line.timestamp) / 1000000n),
                          ).toISOString(),
                        )}{' '}
                        · {line.pod} / {line.container}
                      </small>
                      <pre
                        style={{
                          whiteSpace: 'pre-wrap',
                          overflowWrap: 'anywhere',
                          margin: '4px 0 16px',
                        }}
                      >
                        {line.text}
                      </pre>
                    </div>
                  ))}
                </div>
              ) : (
                <Empty title="No matching retained lines">
                  Try a wider window or another search. Collection starts when
                  logging is installed; missing output is not proof of a healthy
                  application.
                </Empty>
              )}
            </>
          )}
          {!selected && (
            <Empty title="Choose a resource">
              Deploy an application or managed service to search its logs.
            </Empty>
          )}
          <p className="hc-muted">
            Logs can contain application secrets. Only authorized workspace
            owners/developers can search their resources. Retention uses local
            disk and is not a backup; ingestion limits or collector outages can
            leave gaps.
          </p>
        </div>
      </Panel>
    </div>
  );
}
