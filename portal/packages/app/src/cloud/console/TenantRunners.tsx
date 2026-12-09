import { RunnerArtifacts } from './RunnerArtifacts';
import { useCallback, useEffect, useState } from 'react';
import { CloudApi } from './types';
import { usePoll } from './api';
import { Badge, Button, Empty, Icon, Notice, Panel } from './ui';
import { date } from './model';
type State = {
  available: boolean;
  workflows?: {
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    createdAt: string | null;
    url: string;
  }[];
  workflowObservationAvailable?: boolean;
  connection: { login: string } | null;
  verificationAvailable: boolean;
  repositories: { id: string; name: string }[];
  pool: {
    id: string;
    repository: string;
    label: string;
    state: string;
    message: string | null;
    verifiedAt: string | null;
    concurrency: number;
    timeoutMinutes: number;
  } | null;
  runners: { name: string; state: string }[];
  runnerObservationAvailable: boolean;
  installUrl: string;
};
export function TenantActionsRunners({
  api,
  owner,
}: {
  api: CloudApi;
  owner: boolean;
}) {
  const load = useCallback(
      (signal: AbortSignal) => api<State>('/runners', { signal }),
      [api],
    ),
    state = usePoll(load, owner, 30000);
  const [tab, setTab] = useState('Overview');
  useEffect(() => {
    const connect = () => setTab('Workflow setup');
    window.addEventListener('griffin:connect-repository', connect);
    return () =>
      window.removeEventListener('griffin:connect-repository', connect);
  }, []);
  const [repository, setRepository] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState(false);
  async function action(path: string, method = 'POST', body?: object) {
    setBusy(true);
    setError('');
    try {
      const result = await api<any>(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (result?.url) {
        const url = new URL(result.url);
        if (
          url.origin !== 'https://github.com' ||
          url.pathname !== '/login/oauth/authorize'
        )
          throw Error('Unexpected GitHub authorization destination');
        window.location.assign(result.url);
      } else {
        setConfirm(false);
        state.refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Runner operation failed');
    } finally {
      setBusy(false);
    }
  }
  if (!owner)
    return (
      <Notice>
        Repository linking and runner management require workspace owner access.
      </Notice>
    );
  const data = state.data;
  return (
    <div className="hc-stack">
      {(error || state.error) && <Notice error>{error || state.error}</Notice>}
      {new URLSearchParams(window.location.search).get('github') ===
        'failed' && (
        <Notice error>
          GitHub linking did not complete. Start again from this workspace; the
          request expires after ten minutes.
        </Notice>
      )}
      <Notice>
        <strong>Your repository. Your own little build machine.</strong>
        <p>
          Connect your own GitHub account, choose a private repository and use
          your workspace’s runner label. Fresh non-root containers share the
          host kernel: this service is for trusted collaborators.
        </p>
      </Notice>
      <div
        className="hc-tabs"
        role="tablist"
        aria-label="Actions runner sections"
      >
        {['Overview', 'Workflow setup', 'Artifact publishing'].map(name => (
          <button
            key={name}
            id={`runner-tab-${name.replace(/ /g, '-')}`}
            role="tab"
            aria-selected={tab === name}
            aria-controls="runner-tabpanel"
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div
        id="runner-tabpanel"
        role="tabpanel"
        aria-labelledby={`runner-tab-${tab.replace(/ /g, '-')}`}
        className="hc-stack"
      >
        {tab === 'Overview' && (
          <div className="hc-runner-overview">
            <Panel
              title={data?.pool?.repository ?? 'Your repository connection'}
              subtitle={
                data?.connection
                  ? `Connected as ${data.connection.login}`
                  : 'Choose a private repository to get started.'
              }
            >
              {state.loading && (
                <p role="status">Loading repository connection…</p>
              )}
              {data?.pool ? (
                <>
                  <Badge value={data.pool.state} />
                  <dl className="hc-detail-pairs">
                    <div>
                      <dt>Concurrent jobs</dt>
                      <dd>{data.pool.concurrency}</dd>
                    </div>
                    <div>
                      <dt>Job lifetime</dt>
                      <dd>{data.pool.timeoutMinutes} minutes maximum</dd>
                    </div>
                    <div>
                      <dt>Current allocation</dt>
                      <dd>
                        {!data.runnerObservationAvailable
                          ? 'Observation unavailable'
                          : data.runners.length
                          ? `${data.runners.length} observed runner(s)`
                          : 'No runner currently allocated'}
                      </dd>
                    </div>
                    <div>
                      <dt>Authorization checked</dt>
                      <dd>{date(data.pool.verifiedAt)}</dd>
                    </div>
                  </dl>
                  {data.pool.message && (
                    <Notice error={data.pool.state !== 'Disconnecting'}>
                      {data.pool.message}
                    </Notice>
                  )}
                  <pre>{`runs-on: ${data.pool.label}`}</pre>
                  <a
                    className="hc-button"
                    href={`https://github.com/${data.pool.repository}/actions`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open workflow history ↗
                  </a>
                </>
              ) : (
                <Empty title="Connect your first repository">
                  Install the tenant App on a selected private repository, then
                  verify your GitHub identity. App installation alone does not
                  allocate compute.
                </Empty>
              )}
              <Button icon="runners" onClick={() => setTab('Workflow setup')}>
                {data?.pool ? 'View workflow setup' : 'Connect repository'}
              </Button>
              <p className="hc-runner-boundary">
                <Icon name="shield" /> Non-root · no Docker socket · no
                Kubernetes token
              </p>
            </Panel>
            <Panel
              title="Latest workflow"
              subtitle="Observed from your connected repository; durable logs stay in GitHub."
            >
              {!data?.pool ? (
                <Empty title="No connected runner pool">
                  Connect a repository to inspect its workflow runs.
                </Empty>
              ) : !data.workflowObservationAvailable ? (
                <Notice>
                  Workflow history is unavailable. This does not mean no builds
                  have run.
                </Notice>
              ) : data.workflows?.[0] ? (
                <>
                  <h3>{data.workflows[0].name}</h3>
                  <Badge
                    value={
                      data.workflows[0].conclusion ?? data.workflows[0].status
                    }
                  />
                  <dl className="hc-detail-pairs">
                    <div>
                      <dt>Run</dt>
                      <dd>#{data.workflows[0].id}</dd>
                    </div>
                    <div>
                      <dt>Status</dt>
                      <dd>{data.workflows[0].status}</dd>
                    </div>
                    <div>
                      <dt>Created</dt>
                      <dd>{date(data.workflows[0].createdAt)}</dd>
                    </div>
                  </dl>
                  <a
                    className="hc-button"
                    href={data.workflows[0].url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open workflow run ↗
                  </a>
                  <p>
                    Image digests and build outputs are published by your
                    workflow; this observation does not establish a deployment
                    result.
                  </p>
                </>
              ) : (
                <Empty title="No workflow runs yet">
                  Use your exact runner label in a repository workflow.
                </Empty>
              )}
            </Panel>
          </div>
        )}
        {tab === 'Workflow setup' && (
          <div className="hc-workflow-setup">
            <Panel
              title="From commit to running application"
              subtitle="Connect your repository and run workflows on your own bounded homelab runner."
            >
              {state.loading && (
                <p role="status">Loading repository connection…</p>
              )}
              {data && !data.available ? (
                <Notice>
                  Tenant runner enrollment is being prepared. Installing the
                  GitHub App alone does not allocate compute.
                </Notice>
              ) : (
                data && (
                  <>
                    <p>
                      Private repositories you administer · one repository and
                      one concurrent job per workspace · 15-minute runner
                      lifetime. Jobs run in fresh non-root containers with
                      restricted networking, without a Docker socket or
                      Kubernetes token.
                    </p>
                    <p>
                      Containers share the host kernel. This initial service is
                      for trusted collaborators; it does not provide a VM
                      boundary against hostile code.
                    </p>
                    <p>
                      Ready to ship an application?{' '}
                      <a
                        href="https://github.com/Brian-Magomere-Igadwa/griffin/blob/main/SETUP.md#deploy-a-project"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Build and deploy a private image ↗
                      </a>{' '}
                      explains repository secrets, private registry publishing
                      and deploying the resulting image in your environment.
                    </p>
                    <div className="hc-workflow-step">
                      <span>1</span>
                      <div>
                        <h3>Install on selected repositories</h3>
                        <p>
                          Give the tenant App access only to private
                          repositories you choose.
                        </p>
                        <a
                          className="hc-button"
                          href={data.installUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Install on selected GitHub repositories ↗
                        </a>
                      </div>
                    </div>
                    <div className="hc-workflow-step">
                      <span>2</span>
                      <div>
                        <h3>Connect your GitHub identity</h3>
                        <p>
                          Griffin verifies that you administer the selected
                          repository.
                        </p>
                        <Button
                          disabled={
                            busy || data.pool?.state === 'Disconnecting'
                          }
                          onClick={() => action('/runners/github/connect')}
                        >
                          {data.connection
                            ? 'Reconnect GitHub'
                            : 'Connect GitHub account'}
                        </Button>
                        {data.connection && (
                          <p>
                            Connected as{' '}
                            <strong>{data.connection.login}</strong>. Repository
                            access is checked with your GitHub identity, not an
                            installation ID supplied by the browser.
                          </p>
                        )}
                        {data.connection && !data.verificationAvailable && (
                          <Notice error>
                            GitHub repository access could not be verified. No
                            new pool can be enabled until access is restored.
                          </Notice>
                        )}
                        {data.connection &&
                          !data.pool &&
                          data.verificationAvailable && (
                            <>
                              <label>
                                Private repository
                                <select
                                  value={repository}
                                  onChange={e => setRepository(e.target.value)}
                                >
                                  <option value="">Choose a repository</option>
                                  {data.repositories.map(r => (
                                    <option value={r.id} key={r.id}>
                                      {r.name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <Button
                                disabled={busy || !repository}
                                onClick={() =>
                                  action('/runners/pool', 'POST', {
                                    repositoryId: repository,
                                  })
                                }
                              >
                                Enable repository runner
                              </Button>
                              {data.repositories.length === 0 && (
                                <p>
                                  No eligible repository found. Install the
                                  tenant App on a private repository you
                                  administer, then refresh.
                                </p>
                              )}
                            </>
                          )}
                      </div>
                    </div>
                    {data.pool && (
                      <>
                        <h3>
                          {data.pool.repository}{' '}
                          <Badge value={data.pool.state} />
                        </h3>
                        {data.pool.message && (
                          <Notice error={data.pool.state !== 'Disconnecting'}>
                            {data.pool.message}
                          </Notice>
                        )}
                        <p>
                          Concurrency {data.pool.concurrency} · timeout{' '}
                          {data.pool.timeoutMinutes} minutes · authorization
                          checked {date(data.pool.verifiedAt)}
                        </p>
                        <div className="hc-workflow-step">
                          <span>3</span>
                          <div>
                            <h3>Use your exact runner label</h3>
                            <pre>{`jobs:\n  build:\n    runs-on: ${data.pool.label}\n    timeout-minutes: 10\n    steps:\n      - uses: actions/checkout@v4\n      - run: echo "Hello from Griffin"`}</pre>
                            <a
                              className="hc-button"
                              href={`https://github.com/${data.pool.repository}/actions`}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Open your workflows and job history ↗
                            </a>
                          </div>
                        </div>
                        {data.pool.state === 'Blocked' && (
                          <Button
                            disabled={busy}
                            onClick={() => action('/runners/resume')}
                          >
                            Verify access and resume
                          </Button>
                        )}
                      </>
                    )}
                    {data.connection &&
                      data.pool?.state !== 'Disconnecting' &&
                      !confirm && (
                        <Button
                          disabled={busy}
                          onClick={() => setConfirm(true)}
                        >
                          Disconnect GitHub and stop runners
                        </Button>
                      )}
                    {confirm && (
                      <Notice>
                        Disconnecting terminates this workspace’s active runners
                        and removes its repository authorization. Workflows may
                        fail.{' '}
                        <Button
                          disabled={busy}
                          onClick={() => action('/runners', 'DELETE')}
                        >
                          Confirm disconnect
                        </Button>
                        <Button onClick={() => setConfirm(false)}>
                          Cancel
                        </Button>
                      </Notice>
                    )}
                  </>
                )
              )}
              <Button icon="refresh" onClick={state.refresh} disabled={busy}>
                Refresh repositories and runners
              </Button>
            </Panel>
          </div>
        )}
        {tab === 'Artifact publishing' && data?.pool && (
          <RunnerArtifacts api={api} active={data.pool.state === 'Active'} />
        )}
        {tab === 'Overview' && data?.pool && (
          <Panel
            title="Current runners"
            subtitle="Fresh runner containers are cleaned up after jobs. Durable history and logs stay in GitHub."
          >
            {!data.runnerObservationAvailable ? (
              <Notice error>
                Runner observations are unavailable; this is not proof the pool
                is idle.
              </Notice>
            ) : data.runners.length ? (
              data.runners.map(r => (
                <p key={r.name}>
                  {r.name} <Badge value={r.state} />
                </p>
              ))
            ) : (
              <Empty title="No runner currently allocated">
                An authorized workflow using your label starts the runner
                automatically.
              </Empty>
            )}
          </Panel>
        )}
        {tab === 'Overview' && data?.pool && (
          <Panel
            title="Recent workflows"
            subtitle="Your repository's latest ten runs, including queued, running and completed workflows."
          >
            {!data.workflowObservationAvailable ? (
              <Notice>
                Workflow history could not be verified. Open your repository in
                GitHub for details.
              </Notice>
            ) : !data.workflows?.length ? (
              <Empty title="No workflow runs yet">
                Commit a workflow using your runner label to get started.
              </Empty>
            ) : (
              <div className="hc-tablewrap">
                <table aria-label="Repository workflows">
                  <thead>
                    <tr>
                      <th>Workflow</th>
                      <th>Status</th>
                      <th>Result</th>
                      <th>Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.workflows.map(w => (
                      <tr key={w.id}>
                        <td>
                          <a
                            href={w.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {w.name} ↗
                          </a>
                        </td>
                        <td>{w.status}</td>
                        <td>{w.conclusion ?? '—'}</td>
                        <td>{date(w.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}
        {tab === 'Artifact publishing' && !data?.pool && (
          <Empty title="Connect a repository first">
            An authorized runner pool is needed before delegating CI artifact
            publishing. Storage credentials stay inside Griffin.
            <Button onClick={() => setTab('Workflow setup')}>
              Open workflow setup
            </Button>
          </Empty>
        )}
      </div>
    </div>
  );
}
