import { useCallback, useState } from 'react';
import { CloudApi, Resource } from './types';
import { usePoll } from './api';
import { Badge, Button, Empty, Icon, Notice, Panel } from './ui';
type Deployment = {
  id: string;
  name: string;
  environment_id: string;
  phase: string;
  desired: string;
  public_key: string | null;
  revision: string | null;
  message: string | null;
  spec: {
    repository: string;
    revision: string;
    path: string;
    mode: string;
    namespace: string;
  };
};
export function GitDeployments({
  api,
  resources,
  owner,
  section = 'all',
}: {
  api: CloudApi;
  resources: Resource[];
  owner: boolean;
  section?: 'all' | 'overview' | 'setup';
}) {
  const load = useCallback(
      (signal: AbortSignal) =>
        api<{ deployments: Deployment[] }>('/git-deployments', { signal }),
      [api],
    ),
    state = usePoll(load, true, 15000);
  const environments = resources.filter(
    r => r.kind === 'environment' && r.phase === 'Ready',
  );
  const [environmentId, setEnvironment] = useState(''),
    [name, setName] = useState(''),
    [repository, setRepository] = useState(''),
    [revision, setRevision] = useState('main'),
    [path, setPath] = useState('.'),
    [mode, setMode] = useState('manifests'),
    [namespace, setNamespace] = useState('default'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [submitted, setSubmitted] = useState(false),
    [confirm, setConfirm] = useState<string | null>(null);
  async function send(url: string, body?: object) {
    setBusy(true);
    setError('');
    try {
      await api(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      setConfirm(null);
      if (url === '/git-deployments') setSubmitted(true);
      state.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Git operation failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel
      title={
        section === 'setup'
          ? 'Let Git carry the changes.'
          : 'Connected Git projects'
      }
      subtitle="Reconcile your repository inside your own virtual environment. Platform GitOps credentials are never shared."
    >
      {(error || state.error) && <Notice error>{error || state.error}</Notice>}
      {submitted && section === 'setup' && (
        <Notice>
          Connection request submitted. Open Connected projects to follow its
          observed state and retrieve the read-only public deploy key for a
          private repository.
        </Notice>
      )}
      {section !== 'overview' && (
        <>
          <p>
            Public repositories use HTTPS. For a private repository choose its
            SSH URL; Griffin generates a key and shows only its public half. Add
            it as a read-only deploy key in that repository, then select Sync
            now. No personal GitHub token is required.
          </p>
          <p>
            The bounded Flux engine runs inside your environment and consumes
            its quota (75 mCPU / 192 MiB requested; up to 300 mCPU / 640 MiB
            limits). Two active Git deployments per environment. Manifests
            update automatically without pruning; Helm follows the chart's own
            upgrade/deletion behavior.
          </p>
          {owner && environments.length > 0 && (
            <form
              onSubmit={e => {
                e.preventDefault();
                send('/git-deployments', {
                  name,
                  environmentId: environmentId || environments[0].id,
                  repository,
                  revision,
                  path,
                  mode,
                  namespace,
                });
              }}
            >
              <div className="hc-form-grid">
                <label>
                  Project name
                  <input
                    required
                    value={name}
                    onChange={e => setName(e.target.value)}
                    placeholder="my-project"
                  />
                </label>
                <label>
                  Environment
                  <select
                    value={environmentId || environments[0].id}
                    onChange={e => setEnvironment(e.target.value)}
                  >
                    {environments.map(e => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Repository URL
                  <input
                    required
                    value={repository}
                    onChange={e => setRepository(e.target.value)}
                    placeholder="ssh://git@github.com/you/project.git"
                  />
                </label>
                <label>
                  Branch or commit
                  <input
                    required
                    value={revision}
                    onChange={e => setRevision(e.target.value)}
                  />
                </label>
                <label>
                  Repository directory
                  <input
                    required
                    value={path}
                    onChange={e => setPath(e.target.value)}
                  />
                </label>
                <label>
                  Deployment type
                  <select value={mode} onChange={e => setMode(e.target.value)}>
                    <option value="manifests">Manifests / Kustomize</option>
                    <option value="helm">Helm chart in Git</option>
                  </select>
                </label>
                <label>
                  Application namespace
                  <input
                    required
                    value={namespace}
                    onChange={e => setNamespace(e.target.value)}
                  />
                </label>
              </div>
              <Button primary type="submit" disabled={busy}>
                Connect Git deployment
              </Button>
            </form>
          )}
          {!owner && <p>Workspace owners manage repository connections.</p>}
          {owner && !environments.length && (
            <Notice>
              Create a Ready environment before connecting Git. Its
              reconciliation engine consumes that environment's quota.
            </Notice>
          )}
        </>
      )}
      {section !== 'setup' && state.loading && (
        <p role="status">Loading Git connections…</p>
      )}
      {section !== 'setup' &&
        !state.loading &&
        !state.error &&
        !state.data?.deployments.length && (
          <Empty title="No Git projects connected">
            Use Deploy with Git to connect a tenant-owned repository, or deploy
            compatible manifests and Helm charts directly.
          </Empty>
        )}
      <div className="hc-project-connections">
        {section !== 'setup' &&
          (state.data?.deployments ?? []).map(d => (
            <article key={d.id} className="hc-project-card">
              <div className="hc-row">
                <Icon name="projects" />
                <h3>{d.name}</h3>
                <Badge value={d.phase} />
              </div>
              <p className="hc-wrap">
                {d.spec.repository} · {d.spec.revision} · {d.spec.path} ·{' '}
                {d.spec.mode}
              </p>
              {d.revision && (
                <p className="hc-wrap">
                  Observed revision: <code>{d.revision}</code>
                </p>
              )}
              {d.message && <p role="status">{d.message}</p>}
              {owner && d.public_key && d.desired !== 'Disconnected' && (
                <details>
                  <summary>Read-only repository deploy key</summary>
                  <pre>{d.public_key}</pre>
                  <p>
                    In GitHub: repository Settings → Deploy keys → Add deploy
                    key. Keep Allow write access disabled. After disconnect,
                    remove the key there to revoke remote access.
                  </p>
                </details>
              )}
              {owner && d.desired !== 'Disconnected' && (
                <div className="hc-row">
                  <Button
                    disabled={busy}
                    onClick={() => send(`/git-deployments/${d.id}/sync`)}
                  >
                    Sync now
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      send(
                        `/git-deployments/${d.id}/${
                          d.desired === 'Paused' ? 'resume' : 'pause'
                        }`,
                      )
                    }
                  >
                    {d.desired === 'Paused' ? 'Resume' : 'Pause'}
                  </Button>
                  <Button disabled={busy} onClick={() => setConfirm(d.id)}>
                    Disconnect Git
                  </Button>
                </div>
              )}
              {confirm === d.id && (
                <Notice>
                  <p>
                    Disconnect this source and retain deployed workloads?
                    In-flight reconciliation may finish. Remove its deploy key
                    from GitHub afterward.
                  </p>
                  <Button
                    disabled={busy}
                    onClick={() => send(`/git-deployments/${d.id}/disconnect`)}
                  >
                    Confirm disconnect
                  </Button>
                  <Button onClick={() => setConfirm(null)}>Cancel</Button>
                </Notice>
              )}
            </article>
          ))}
      </div>
    </Panel>
  );
}
