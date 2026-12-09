import { useCallback, useState } from 'react';
import { CloudApi, Resource } from './types';
import { usePoll } from './api';
import { Badge, Button, Empty, Notice, Panel } from './ui';
type Connection = {
  id: string;
  resource_id: string;
  kind: string;
  mode: string;
  phase: string;
  hostname: string | null;
  message: string | null;
};
export function RemoteAccess({
  api,
  resources,
  owner,
}: {
  api: CloudApi;
  resources: Resource[];
  owner: boolean;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api<{ connections: Connection[] }>('/remote-access', { signal }),
    [api],
  );
  const loadVms = useCallback(
    (signal: AbortSignal) =>
      api<{ machines: { id: string; name: string; phase: string }[] }>(
        '/virtual-machines',
        { signal },
      ),
    [api],
  );
  const state = usePoll(load, true, 10000),
    vms = usePoll(loadVms, true, 15000);
  const [selected, setSelected] = useState(''),
    [mode, setMode] = useState('private'),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false);
  const targets = [
    ...resources
      .filter(
        r => ['application', 'service'].includes(r.kind) && r.phase === 'Ready',
      )
      .map(r => ({ id: r.id, kind: r.kind, name: r.name })),
    ...(vms.data?.machines ?? [])
      .filter(vm => vm.phase === 'Running')
      .map(vm => ({ ...vm, kind: 'vm' })),
  ];
  const target = targets.find(t => `${t.kind}:${t.id}` === selected);
  async function change(id: string, kind: string, value: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      await api('/remote-access', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resourceId: id,
          kind,
          mode: value,
          ...(value === 'public' ? { confirmPublic: confirmed } : {}),
        }),
      });
      state.refresh();
      setSaved(true);
      setConfirmed(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Access update failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="hc-stack">
      <div className="hc-servicegrid">
        <Panel title="Workspace only" subtitle="Default access">
          <div className="hc-pad">
            <p>
              Resources stay inside their environment and existing household
              routes. Remote access is off until you request and enroll an
              endpoint.
            </p>
          </div>
        </Panel>
        <Panel
          title="Private remote access"
          subtitle="Your tools, from an approved device"
        >
          <div className="hc-pad">
            <p>
              Connect Tailscale first, then use normal SSH and database clients.
              Only the selected endpoint and port are forwarded; this does not
              grant access to the cluster or household network.
            </p>
          </div>
        </Panel>
        <Panel title="Public website" subtitle="Free HTTPS pilot">
          <div className="hc-pad">
            <p>
              Publish one managed HTTP application through Tailscale Funnel.
              Visitors need no client. Provider addresses and bandwidth limits
              apply; arbitrary public TCP/UDP is outside this pilot.
            </p>
          </div>
        </Panel>
      </div>
      <Panel
        title="Remote endpoints"
        subtitle="One public website and two private endpoints platform-wide during this pilot. No paid gateway or domain is required."
      >
        {(error || state.error) && (
          <Notice error>{error || state.error}</Notice>
        )}
        {saved && (
          <Notice>
            Request saved. The status below distinguishes enrollment, connection
            and shutdown. A request alone does not publish an endpoint.
          </Notice>
        )}
        <div className="hc-tablewrap">
          <table aria-label="Remote endpoints">
            <thead>
              <tr>
                <th>Resource</th>
                <th>Access</th>
                <th>Status</th>
                <th>Connection</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {(state.data?.connections ?? []).map(c => (
                <tr key={c.id}>
                  <td>
                    {targets.find(t => t.id === c.resource_id)?.name ??
                      c.resource_id}
                    <small>{c.kind}</small>
                  </td>
                  <td>
                    {c.mode === 'public'
                      ? 'Public HTTPS'
                      : c.mode === 'private'
                      ? 'Private remote'
                      : 'Workspace only'}
                  </td>
                  <td>
                    <Badge value={c.phase} />
                    {c.message && <p>{c.message}</p>}
                  </td>
                  <td>
                    {c.phase === 'Connected' && c.hostname ? (
                      c.kind === 'vm' ? (
                        <code>ssh griffin@{c.hostname}</code>
                      ) : c.kind === 'application' ? (
                        <a
                          href={`https://${c.hostname}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          https://{c.hostname} ↗
                        </a>
                      ) : (
                        <code>
                          {c.hostname} · use the service’s normal port and
                          credentials
                        </code>
                      )
                    ) : (
                      'No confirmed endpoint'
                    )}
                  </td>
                  <td>
                    {owner && c.mode !== 'workspace' && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void change(c.resource_id, c.kind, 'workspace')
                        }
                      >
                        Disable remote access
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!state.loading && !state.data?.connections.length && (
          <Empty title="No remote endpoints requested">
            Choose a Ready application or service, or your running VM. Existing
            household access is unchanged.
          </Empty>
        )}
        {owner && (
          <form
            className="hc-pad hc-stack"
            onSubmit={e => {
              e.preventDefault();
              if (target) void change(target.id, target.kind, mode);
            }}
          >
            <div className="hc-form-grid">
              <label>
                Resource
                <select
                  value={selected}
                  onChange={e => {
                    setSelected(e.target.value);
                    setConfirmed(false);
                    if (!e.target.value.startsWith('application:'))
                      setMode('private');
                  }}
                  required
                  disabled={busy}
                >
                  <option value="">Choose a resource</option>
                  {targets.map(t => (
                    <option
                      key={`${t.kind}:${t.id}`}
                      value={`${t.kind}:${t.id}`}
                    >
                      {t.name} · {t.kind}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Access mode
                <select
                  value={mode}
                  disabled={busy}
                  onChange={e => {
                    setMode(e.target.value);
                    setConfirmed(false);
                  }}
                >
                  <option value="private">Private remote access</option>
                  {target?.kind === 'application' && (
                    <option value="public">Public HTTPS website</option>
                  )}
                </select>
              </label>
            </div>
            {mode === 'public' && (
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={e => setConfirmed(e.target.checked)}
                />{' '}
                I want this application reachable by anyone on the internet. I
                have checked its authentication and public content.
              </label>
            )}
            <div className="hc-row">
              <Button
                primary
                disabled={busy || !target || (mode === 'public' && !confirmed)}
                type="submit"
              >
                {busy ? 'Saving…' : 'Request access'}
              </Button>
            </div>
            <p>
              First-time enrollment requires the platform administrator to bind
              this exact resource to the correct Tailscale identity policy. No
              reusable credentials are shown here. Private endpoints still
              require your application credentials or VM SSH key.
            </p>
          </form>
        )}
      </Panel>
    </div>
  );
}
