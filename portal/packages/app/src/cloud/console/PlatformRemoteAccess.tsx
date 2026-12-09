import { useCallback, useState } from 'react';
import { CloudApi } from './types';
import { usePoll } from './api';
import { Badge, Button, Empty, Notice, Panel } from './ui';
export function PlatformRemoteAccess({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api<{
        connections: {
          id: string;
          resource_id: string;
          tenant_ref: string;
          mode: string;
          phase: string;
          message: string | null;
        }[];
      }>('/admin/remote-access', { signal }),
    [api],
  );
  const state = usePoll(load, true, 10000);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState('');
  async function download(id: string) {
    setBusy(id);
    setError('');
    try {
      const plan = await api(`/admin/remote-access/${id}/plan`);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(plan, null, 2)], { type: 'application/json' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = `griffin-access-${id}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Enrollment plan unavailable');
    } finally {
      setBusy('');
    }
  }
  return (
    <Panel
      title="Free remote-access pilot"
      subtitle="Owner-requested endpoints. Enrollment is an operator step; the portal can only start or stop an individually enrolled connector."
    >
      {(error || state.error) && <Notice error>{error || state.error}</Notice>}
      <div className="hc-tablewrap">
        <table aria-label="Platform remote access">
          <thead>
            <tr>
              <th>Workspace / resource</th>
              <th>Access</th>
              <th>Status</th>
              <th>Enrollment</th>
            </tr>
          </thead>
          <tbody>
            {state.data?.connections.map(c => (
              <tr key={c.id}>
                <td>
                  <code>{c.tenant_ref}</code>
                  <small>{c.resource_id}</small>
                </td>
                <td>{c.mode}</td>
                <td>
                  <Badge value={c.phase} />
                  {c.message && <p>{c.message}</p>}
                </td>
                <td>
                  {c.mode !== 'workspace' && (
                    <Button
                      icon="download"
                      disabled={Boolean(busy)}
                      onClick={() => void download(c.id)}
                    >
                      {busy === c.id
                        ? 'Preparing…'
                        : 'Download enrollment plan'}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!state.loading && !state.data?.connections.length && (
        <Empty title="No enrollment requests">
          Workspace owners request private endpoints or public HTTPS from
          Networking → Remote access.
        </Empty>
      )}
      <div className="hc-pad">
        <p>
          Plans contain resource addresses and scale-only permissions, never
          Tailscale keys. Follow the remote-access runbook to review the exact
          identity policy, install the connector credential privately, and
          verify it before activation. Keep the account within its free-plan
          eligibility and capacity.
        </p>
      </div>
    </Panel>
  );
}
