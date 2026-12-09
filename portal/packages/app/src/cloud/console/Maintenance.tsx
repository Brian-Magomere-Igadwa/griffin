import { useCallback, useState } from 'react';
import { CloudApi } from './types';
import { usePoll } from './api';
import { Badge, Button, Notice, Panel } from './ui';
import { date } from './model';
type Inventory = {
  checks: { name: string; passed: boolean }[];
  nodes: { name: string; ready: boolean }[];
  history: { id: string; target: string; phase: string; created_at: string }[];
};
export function PlatformMaintenance({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) => api<Inventory>('/admin/maintenance', { signal }),
    [api],
  );
  const data = usePoll(load, true, 10000);
  const [target, setTarget] = useState('worker-node-1'),
    [confirmation, setConfirmation] = useState(''),
    [accepted, setAccepted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const active = data.data?.history.some(r =>
    ['Submitted', 'Observing'].includes(r.phase),
  );
  const ready = Boolean(
    data.data?.checks.length && data.data.checks.every(c => c.passed),
  );
  async function reboot() {
    setBusy(true);
    setError('');
    try {
      await api('/admin/maintenance/reboot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target,
          confirmation,
          acceptInterruption: accepted,
        }),
      });
      setConfirmation('');
      setAccepted(false);
      data.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reboot request unavailable');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="hc-stack">
      <Panel
        title="Physical maintenance"
        subtitle="One graceful node reboot at a time. Completion requires a changed boot identity and a Ready node."
      >
        <Notice>
          These two machines host local persistent storage. Rebooting can
          interrupt the console, databases, registry, runners and applications.
          Do not start during an important build or data operation. This does
          not fix DHCP assignments. Full-cluster shutdown and remote power-on
          are not enabled.
        </Notice>
        {(error || data.error) && <Notice error>{error || data.error}</Notice>}
        <ul>
          {data.data?.checks.map(c => (
            <li key={c.name}>
              <Badge value={c.passed ? 'Ready' : 'Attention'} /> {c.name}
            </li>
          ))}
        </ul>
        <div className="hc-form-grid">
          <label>
            Physical node
            <select
              value={target}
              disabled={busy || active}
              onChange={e => {
                setTarget(e.target.value);
                setConfirmation('');
              }}
            >
              {(data.data?.nodes ?? []).map(n => (
                <option key={n.name} value={n.name}>
                  {n.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Type the exact node name
            <input
              value={confirmation}
              disabled={busy || active}
              onChange={e => setConfirmation(e.target.value)}
            />
          </label>
        </div>
        <label>
          <input
            type="checkbox"
            checked={accepted}
            disabled={busy || active}
            onChange={e => setAccepted(e.target.checked)}
          />{' '}
          I accept temporary service interruption and have checked current work.
        </label>
        <p>
          <Button
            onClick={reboot}
            disabled={
              !ready || busy || active || confirmation !== target || !accepted
            }
          >
            {busy ? 'Submitting…' : 'Reboot selected node'}
          </Button>
        </p>
        {!ready && (
          <p className="hc-muted">
            Every preflight must pass. Installing the dedicated maintenance
            identity is an operator step; its private key is never given to the
            portal or tenants.
          </p>
        )}
      </Panel>
      <Panel title="Maintenance history">
        <table aria-label="Maintenance history">
          <thead>
            <tr>
              <th>Node</th>
              <th>Status</th>
              <th>Requested</th>
            </tr>
          </thead>
          <tbody>
            {data.data?.history.map(r => (
              <tr key={r.id}>
                <td>{r.target}</td>
                <td>
                  <Badge value={r.phase} />
                </td>
                <td>{date(r.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Attention requires operator inspection. A failed or interrupted
          request is never automatically resent.
        </p>
      </Panel>
    </div>
  );
}
