import { useCallback, useId, useState } from 'react';
import { CloudApi, Limits } from './types';
import { usePoll } from './api';
import { Badge, Button, Notice, Panel } from './ui';
import { date } from './model';
type Environment = {
  id: string;
  name: string;
  tenantRef: string;
  phase: string;
  revision: number;
  desired: Limits;
  enforced: Limits | null;
  used: Limits | null;
};
type Inventory = {
  checkedAt: string;
  pool: Limits;
  minimum: Limits;
  maximum: Limits;
  environments: Environment[];
};
const fields: [keyof Limits, string, string][] = [
  ['cpuMillicores', 'CPU requests', 'mCPU'],
  ['memoryMiB', 'Memory requests', 'MiB'],
  ['storageGiB', 'Persistent storage requests', 'GiB'],
];
export const budgetSummary = (budget: Limits | null | undefined) =>
  budget
    ? `${budget.cpuMillicores} mCPU · ${budget.memoryMiB} MiB · ${budget.storageGiB} GiB`
    : 'Unavailable';
const summary = budgetSummary;
export function EnvironmentBudgets({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) => api<Inventory>('/admin/budgets', { signal }),
    [api],
  );
  const inventory = usePoll(load, true, 15000);
  const [editing, setEditing] = useState<Environment>();
  const [budget, setBudget] = useState<Limits>();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const prefix = useId();
  return (
    <div className="hc-stack">
      <Panel
        title="Environment capacity budgets"
        subtitle="CPU/memory requests and persistent claim allocations enforced by physical Kubernetes quotas. Includes each environment's control plane."
        action={
          <Button
            onClick={() => {
              setEditing(undefined);
              inventory.refresh();
            }}
          >
            Refresh budgets
          </Button>
        }
      >
        {inventory.error && (
          <Notice error>
            {inventory.error}. Previous observations may be stale.
          </Notice>
        )}
        {notice && <Notice>{notice}</Notice>}
        <div className="hc-pad">
          <p>
            Platform admission pool: {summary(inventory.data?.pool ?? null)}.
            These logical budgets do not reserve free disk or guarantee
            placement. Retained volumes still consume physical capacity.
          </p>
          <p>
            Observed {date(inventory.data?.checkedAt)}. Configured and enforced
            values may differ while an operation is progressing.
          </p>
        </div>
        <div className="hc-tablewrap">
          <table aria-label="Environment capacity budgets">
            <thead>
              <tr>
                <th>Environment / workspace</th>
                <th>Configured</th>
                <th>Enforced</th>
                <th>Allocated requests</th>
                <th>State</th>
                <th>Manage</th>
              </tr>
            </thead>
            <tbody>
              {inventory.data?.environments.map(e => (
                <tr key={e.id}>
                  <td>
                    {e.name}
                    <small className="hc-wrap">{e.tenantRef}</small>
                  </td>
                  <td>{summary(e.desired)}</td>
                  <td>{summary(e.enforced)}</td>
                  <td>{summary(e.used)}</td>
                  <td>
                    <Badge value={e.phase} />
                  </td>
                  <td>
                    <Button
                      disabled={
                        busy ||
                        !e.enforced ||
                        !e.used ||
                        !['Ready', 'Error'].includes(e.phase)
                      }
                      onClick={() => {
                        setEditing(e);
                        setBudget({ ...e.desired });
                        setKey(crypto.randomUUID());
                        setError('');
                        setNotice('');
                      }}
                    >
                      Edit capacity
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      {editing && budget && inventory.data && (
        <Panel title="Edit environment capacity" subtitle={editing.name}>
          <form
            className="hc-pad hc-stack"
            onSubmit={async event => {
              event.preventDefault();
              if (busy) return;
              setBusy(true);
              setError('');
              try {
                await api(`/admin/environments/${editing.id}/budget`, {
                  method: 'PATCH',
                  headers: {
                    'Content-Type': 'application/json',
                    'Idempotency-Key': key,
                  },
                  body: JSON.stringify({ budget, revision: editing.revision }),
                });
                setEditing(undefined);
                setNotice(
                  'Budget update queued. Kubernetes enforcement is confirmed only when the environment returns to Ready.',
                );
                inventory.refresh();
              } catch (e) {
                setError(
                  e instanceof Error ? e.message : 'Budget update failed',
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <p>
              Changes use GitOps and are audited. Existing applications, volumes
              and CPU/memory limits are retained. Reductions below allocated
              requests are rejected; another allocation or external workload can
              change while this editor is open. A blocked reconciliation needs
              operator investigation.
            </p>
            {fields.map(([field, label, unit]) => (
              <div key={field}>
                <label htmlFor={`${prefix}-${field}`}>
                  {label} ({unit})
                </label>
                <input
                  id={`${prefix}-${field}`}
                  type="number"
                  className="hc-label-input"
                  required
                  min={inventory.data!.minimum[field]}
                  max={inventory.data!.maximum[field]}
                  step={1}
                  value={Number.isNaN(budget[field]) ? '' : budget[field]}
                  disabled={busy}
                  onChange={e => {
                    setBudget({
                      ...budget,
                      [field]:
                        e.target.value === '' ? NaN : Number(e.target.value),
                    });
                    setKey(crypto.randomUUID());
                  }}
                />
              </div>
            ))}
            {error && <Notice error>{error}</Notice>}
            <div className="hc-row">
              <button
                type="submit"
                className="hc-button hc-primary"
                disabled={busy}
              >
                {busy ? 'Queueing…' : 'Queue capacity update'}
              </button>
              <Button disabled={busy} onClick={() => setEditing(undefined)}>
                Cancel
              </Button>
            </div>
          </form>
        </Panel>
      )}
    </div>
  );
}
