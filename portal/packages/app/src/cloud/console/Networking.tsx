import { DNSOnboarding } from './DNSOnboarding';
import { useCallback, useEffect, useState } from 'react';
import { CloudApi, Resource } from './types';
import { usePoll } from './api';
import { Badge, Button, Empty, Icon, Notice, Panel } from './ui';
import { FirewallRules, type FirewallRule } from './FirewallRules';
import { RemoteAccess } from './RemoteAccess';
type Settings = {
  firewalls?: FirewallRule[];
  internet: boolean;
  householdIngress: boolean;
  projects: { namespace: string; peers: string[] }[];
};
type State = {
  environmentId: string;
  settings: Settings;
  phase: string;
  message: string | null;
};
export function Networking({
  api,
  resources,
  owner,
}: {
  api: CloudApi;
  resources: Resource[];
  owner: boolean;
}) {
  const envs = resources.filter(
      r => r.kind === 'environment' && r.phase === 'Ready',
    ),
    [chosen, setChosen] = useState(''),
    [tab, setTab] = useState('Overview'),
    [draft, setDraft] = useState<Settings | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [review, setReview] = useState(false);
  const id = envs.find(e => e.id === chosen)?.id ?? envs[0]?.id;
  useEffect(() => {
    setDraft(null);
    setReview(false);
  }, [id]);
  const load = useCallback(
      (signal: AbortSignal) =>
        api<State>(`/environments/${id}/network`, { signal }),
      [api, id],
    ),
    state = usePoll(load, Boolean(id), 10000);
  const ready = state.data?.environmentId === id,
    settings = draft ?? (ready ? state.data?.settings : null);
  function change(patch: Partial<Settings>) {
    setReview(false);
    if (settings) setDraft({ ...settings, ...patch });
  }
  async function preview() {
    if (!settings) return;
    setBusy(true);
    setError('');
    try {
      await api(`/environments/${id}/network/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      setReview(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Network preview failed');
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!settings) return;
    setBusy(true);
    setError('');
    try {
      await api(`/environments/${id}/network`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      setDraft(null);
      setReview(false);
      state.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Network update failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="hc-stack">
      <div className="hc-tabs" role="tablist" aria-label="Networking sections">
        {[
          'Overview',
          'Application names',
          'Device setup',
          'Connectivity rules',
          'Remote access',
        ].map(value => (
          <button
            key={value}
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
          >
            {value}
          </button>
        ))}
      </div>
      {tab === 'Device setup' && (
        <Panel title="Connect this device">
          <div className="hc-pad">
            <DNSOnboarding />
          </div>
        </Panel>
      )}
      {tab === 'Remote access' && (
        <RemoteAccess api={api} resources={resources} owner={owner} />
      )}
      {tab === 'Overview' && (
        <div className="hc-network-summary hc-servicegrid">
          <Panel
            title="Isolated by default"
            subtitle="Environment boundaries enforced by Cilium"
          >
            <div className="hc-pad hc-stack">
              <Icon name="shield" />
              <dl className="hc-details">
                <div>
                  <dt>Other workspaces</dt>
                  <dd>Denied by platform policy</dd>
                </div>
                <div>
                  <dt>Physical management APIs</dt>
                  <dd>Denied by platform policy</dd>
                </div>
                <div>
                  <dt>Networking model</dt>
                  <dd>Environment-scoped Kubernetes policies</dd>
                </div>
              </dl>
              <Button onClick={() => setTab('Connectivity rules')}>
                View connectivity rules
              </Button>
            </div>
          </Panel>
          <Panel
            title="A familiar address"
            subtitle="Owned application endpoints over HTTPS"
          >
            <div className="hc-pad hc-stack">
              <Icon name="networking" />
              <p>
                Your connecting device needs household DNS and the trusted
                platform certificate. Application endpoints are assigned by the
                platform.
              </p>
              <strong>
                {
                  resources.filter(
                    r => r.kind === 'application' && r.access?.namedURL,
                  ).length
                }{' '}
                named application endpoints
              </strong>
              <Button onClick={() => setTab('Application names')}>
                View application names
              </Button>
            </div>
          </Panel>
        </div>
      )}
      {tab === 'Application names' && (
        <Panel
          title="Owned names"
          subtitle="Platform-assigned endpoints for your applications. Custom name reservation is not available in this release."
        >
          <div className="hc-tablewrap">
            <table aria-label="Owned application names">
              <thead>
                <tr>
                  <th>Application</th>
                  <th>Named endpoint</th>
                  <th>Provisioning</th>
                </tr>
              </thead>
              <tbody>
                {resources
                  .filter(r => r.kind === 'application')
                  .map(r => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td>
                        {r.access?.namedURL && r.phase === 'Ready' ? (
                          <a
                            href={r.access.namedURL}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {r.access.namedURL} ↗
                          </a>
                        ) : (
                          'Not available'
                        )}
                      </td>
                      <td>
                        <Badge value={r.phase} />
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {!resources.some(r => r.kind === 'application') && (
            <Empty title="No application names yet">
              Deploy an application to receive an endpoint.
            </Empty>
          )}
        </Panel>
      )}
      {tab === 'Connectivity rules' && (
        <Panel
          title="Workspace networking"
          subtitle="Control supported connectivity inside your environment. Other tenants and platform management stay isolated."
        >
          {(error || state.error) && (
            <Notice error>{error || state.error}</Notice>
          )}
          {!envs.length ? (
            <Empty title="Create a Ready environment first">
              Networking controls apply to your own environment.
            </Empty>
          ) : (
            <>
              <label>
                Environment
                <select
                  value={id}
                  onChange={e => {
                    setDraft(null);
                    setChosen(e.target.value);
                  }}
                >
                  {envs.map(e => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </label>
              {state.data && ready && <Badge value={state.data.phase} />}{' '}
              {state.data?.message && <Notice>{state.data.message}</Notice>}
              {settings && (
                <>
                  <div className="hc-help-step">
                    <label>
                      <input
                        type="checkbox"
                        checked={settings.internet}
                        disabled={!owner || busy}
                        onChange={e => change({ internet: e.target.checked })}
                      />{' '}
                      Allow outbound Internet
                    </label>
                    <p>
                      Turning this off also pauses Git source downloads and
                      external application APIs. Internal DNS and the virtual
                      Kubernetes API remain available.
                    </p>
                  </div>
                  <div className="hc-help-step">
                    <label>
                      <input
                        type="checkbox"
                        checked={settings.householdIngress}
                        disabled={!owner || busy}
                        onChange={e =>
                          change({ householdIngress: e.target.checked })
                        }
                      />{' '}
                      Allow household application endpoints
                    </label>
                    <p>
                      Turning this off blocks gateway access to application
                      endpoints. Your environment kubeconfig and private
                      port-forward access remain available.
                    </p>
                  </div>
                  <h3>Application and service ports</h3>
                  <FirewallRules
                    rules={settings.firewalls ?? []}
                    targets={resources
                      .filter(
                        r =>
                          r.environment_id === id &&
                          r.phase === 'Ready' &&
                          (r.kind === 'application' || r.kind === 'service'),
                      )
                      .map(r => ({
                        id: r.id,
                        name: r.name,
                        kind: r.kind as 'application' | 'service',
                      }))}
                    change={firewalls => change({ firewalls })}
                    disabled={!owner || busy}
                  />
                  <h3>Private project namespaces</h3>
                  <p>
                    Isolate a namespace from other workloads in the same
                    environment. Add explicitly allowed peer namespaces where
                    projects need to connect. DNS stays available. This is not a
                    separate cloud VPC, subnet allocator or cross-tenant peering
                    service.
                  </p>
                  {settings.projects.map((p, index) => (
                    <div key={index} className="hc-form-grid">
                      <label>
                        Isolated namespace
                        <input
                          value={p.namespace}
                          disabled={!owner || busy}
                          onChange={e =>
                            change({
                              projects: settings.projects.map((v, i) =>
                                i === index
                                  ? { ...v, namespace: e.target.value }
                                  : v,
                              ),
                            })
                          }
                        />
                      </label>
                      <label>
                        Allowed peer namespaces
                        <input
                          value={p.peers.join(', ')}
                          disabled={!owner || busy}
                          onChange={e =>
                            change({
                              projects: settings.projects.map((v, i) =>
                                i === index
                                  ? {
                                      ...v,
                                      peers: e.target.value
                                        .split(',')
                                        .map(s => s.trim())
                                        .filter(Boolean),
                                    }
                                  : v,
                              ),
                            })
                          }
                          placeholder="api, frontend"
                        />
                      </label>
                      <Button
                        disabled={!owner || busy}
                        onClick={() =>
                          change({
                            projects: settings.projects.filter(
                              (_, i) => i !== index,
                            ),
                          })
                        }
                      >
                        Remove isolation rule
                      </Button>
                    </div>
                  ))}
                  {owner && (
                    <div className="hc-row">
                      <Button
                        disabled={busy || settings.projects.length >= 6}
                        onClick={() =>
                          change({
                            projects: [
                              ...settings.projects,
                              { namespace: '', peers: [] },
                            ],
                          })
                        }
                      >
                        Add private project
                      </Button>
                      <Button
                        primary
                        disabled={busy || !ready || !draft}
                        onClick={preview}
                      >
                        Preview network settings
                      </Button>
                    </div>
                  )}
                  {review && (
                    <Notice>
                      <p>
                        Apply the displayed Internet, gateway, project and{' '}
                        {settings.firewalls?.length ?? 0} port restrictions to
                        this environment? Revoked restrictions return to
                        platform defaults.
                      </p>
                      <Button primary disabled={busy} onClick={save}>
                        Apply network settings
                      </Button>
                      <Button disabled={busy} onClick={() => setReview(false)}>
                        Back to editing
                      </Button>
                    </Notice>
                  )}
                  <p>
                    Rules take effect after policy reconciliation; existing
                    connections can take time to close. These controls only
                    restrict the existing boundary, and cannot grant access to
                    the physical API or other tenants.
                  </p>
                </>
              )}
            </>
          )}
        </Panel>
      )}
    </div>
  );
}
