import { useCallback, useState } from 'react';
import { CloudApi, ResourceQuota } from './types';
import { QuotaEditor, quotaSummary } from './QuotaEditor';
import { EnvironmentBudgets } from './EnvironmentBudgets';
import { usePoll } from './api';
import { Button, Empty, Notice, Panel } from './ui';
import { date } from './model';
type Identity = {
  tenant_ref: string;
  user_ref: string;
  display_label: string | null;
  created_at: string;
  environments: number;
  platformAdministrator: boolean;
  quota: ResourceQuota;
  quotaRevision: number;
  members?: { user_ref: string; role: string }[];
};
export function IdentityInventory({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api<{
        checkedAt: string;
        identities: Identity[];
        quotaMaximums: ResourceQuota;
      }>('/admin/identities', {
        signal,
      }),
    [api],
  );
  const inventory = usePoll(load, true, 60000);
  const [editing, setEditing] = useState<Identity>();
  const [quotaEditing, setQuotaEditing] = useState<Identity>();
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (!editing) return;
    setBusy(true);
    setError('');
    try {
      await api(
        `/admin/identities/${encodeURIComponent(editing.tenant_ref)}/label`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label }),
        },
      );
      setEditing(undefined);
      inventory.refresh();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Workspace label could not be saved',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="hc-stack">
      <Panel
        title="Workspace identities"
        subtitle="Workspace identities registered with this platform. Accounts appear after opening their workspace directory or provisioning."
        action={
          <Button
            icon="refresh"
            onClick={() => {
              setQuotaEditing(undefined);
              inventory.refresh();
            }}
          >
            Refresh identities
          </Button>
        }
      >
        {inventory.error && (
          <Notice error>
            {inventory.error}. Previous identity information may be stale.
          </Notice>
        )}
        {inventory.loading && (
          <p role="status" className="hc-pad">
            Loading workspace identities…
          </p>
        )}
        <div className="hc-tablewrap">
          <table aria-label="Workspace identities">
            <thead>
              <tr>
                <th>Workspace</th>
                <th>Provisioning identity</th>
                <th>Platform role</th>
                <th>Environments</th>
                <th>Registered</th>
                <th>Shared access</th>
                <th>Resource-count limits</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {inventory.data?.identities.map(i => (
                <tr key={i.tenant_ref}>
                  <td className="hc-wrap">
                    <strong>{i.display_label ?? 'Unnamed workspace'}</strong>
                    <small>{i.tenant_ref}</small>
                  </td>
                  <td className="hc-wrap">{i.user_ref}</td>
                  <td>
                    {i.platformAdministrator
                      ? 'Configured platform administrator'
                      : 'Workspace user'}
                  </td>
                  <td>{i.environments}</td>
                  <td>{date(i.created_at)}</td>
                  <td>
                    {i.members?.length ? (
                      <details>
                        <summary>{i.members.length} members</summary>
                        {i.members.map(m => (
                          <p className="hc-wrap" key={m.user_ref}>
                            {m.user_ref}
                            <small>{m.role}</small>
                          </p>
                        ))}
                      </details>
                    ) : (
                      'Owner only'
                    )}
                  </td>
                  <td>{quotaSummary(i.quota)}</td>
                  <td>
                    <Button
                      disabled={!i.quota || !inventory.data?.quotaMaximums}
                      onClick={() => {
                        setQuotaEditing(i);
                        setEditing(undefined);
                      }}
                    >
                      Edit limits
                    </Button>
                    <Button
                      onClick={() => {
                        setQuotaEditing(undefined);
                        setEditing(i);
                        setLabel(i.display_label ?? '');
                        setError('');
                      }}
                    >
                      Edit label
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {inventory.data && !inventory.data.identities.length && (
            <Empty title="No provisioning identities registered">
              An identity is registered when its first provisioning request is
              recorded.
            </Empty>
          )}
        </div>
        <p className="hc-pad hc-muted">
          Observed {date(inventory.data?.checkedAt)}
        </p>
      </Panel>
      {quotaEditing && inventory.data?.quotaMaximums && (
        <QuotaEditor
          key={quotaEditing.tenant_ref}
          api={api}
          tenant={quotaEditing.tenant_ref}
          label={quotaEditing.display_label ?? quotaEditing.tenant_ref}
          initial={quotaEditing.quota}
          revision={quotaEditing.quotaRevision}
          maximums={inventory.data.quotaMaximums}
          close={() => setQuotaEditing(undefined)}
          saved={inventory.refresh}
        />
      )}
      {editing && (
        <Panel title="Workspace display label" subtitle={editing.tenant_ref}>
          <form
            className="hc-pad hc-stack"
            onSubmit={e => {
              e.preventDefault();
              void save();
            }}
          >
            <label>
              Workspace label
              <input
                className="hc-label-input"
                maxLength={80}
                value={label}
                onChange={e => setLabel(e.target.value)}
                disabled={busy}
              />
            </label>
            <p className="hc-muted">
              This label changes presentation only. Identity, ownership and
              permissions remain unchanged. Leave it blank to clear it.
            </p>
            {error && <Notice error>{error}</Notice>}
            <div className="hc-row">
              <button
                className="hc-button hc-primary"
                type="submit"
                disabled={busy}
              >
                {busy ? 'Saving…' : 'Save label'}
              </button>
              <Button disabled={busy} onClick={() => setEditing(undefined)}>
                Cancel
              </Button>
            </div>
          </form>
        </Panel>
      )}
      <EnvironmentBudgets api={api} />
      <Notice>
        Platform administrator access is configured through GitOps. Workspace
        owners manage invitations, shared workspaces and developer/viewer roles
        from Team & access. Platform-administrator roles remain
        GitOps-configured. Resource-count limits and label changes are recorded
        in the platform database audit log. Environment capacity budgets
        reconcile through GitOps; check the enforced values and operation state.
      </Notice>
    </div>
  );
}
