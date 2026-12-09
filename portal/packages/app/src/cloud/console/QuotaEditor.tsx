import { useId, useState } from 'react';
import { CloudApi, ResourceQuota } from './types';
import { Button, Notice, Panel } from './ui';
export function quotaSummary(quota?: ResourceQuota) {
  return quota
    ? `${quota.environmentsPerTenant} environments · ${quota.applicationsPerEnvironment} applications/environment · ${quota.servicesPerEnvironment} services/environment`
    : 'Not reported';
}
const fields: [keyof ResourceQuota, string][] = [
  ['environmentsPerTenant', 'Environment limit'],
  ['applicationsPerEnvironment', 'Applications per environment'],
  ['servicesPerEnvironment', 'Services per environment'],
];
export function QuotaEditor({
  api,
  tenant,
  label,
  initial,
  revision,
  maximums,
  close,
  saved,
}: {
  api: CloudApi;
  tenant: string;
  label: string;
  initial: ResourceQuota;
  revision: number;
  maximums: ResourceQuota;
  close: () => void;
  saved: () => void;
}) {
  const prefix = useId();
  const [quota, setQuota] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Panel title="Workspace resource-count limits" subtitle={label}>
      <form
        className="hc-pad hc-stack"
        onSubmit={async event => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError('');
          try {
            await api(`/admin/identities/${encodeURIComponent(tenant)}/quota`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ quota, revision }),
            });
            saved();
            close();
          } catch (e) {
            setError(
              e instanceof Error ? e.message : 'Limits could not be saved',
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <p>
          Editing {tenant}. These limits govern console/API-created resources.
          Existing CPU, RAM, disk budgets and the global environment ceiling
          still apply. This does not reserve physical capacity or grant platform
          permissions.
        </p>
        {fields.map(([key, title]) => (
          <div key={key}>
            <label htmlFor={`${prefix}-${key}`}>{title}</label>
            <input
              id={`${prefix}-${key}`}
              aria-describedby={`${prefix}-${key}-help`}
              className="hc-label-input"
              type="number"
              required
              min={0}
              max={maximums[key]}
              step={1}
              value={Number.isNaN(quota[key]) ? '' : quota[key]}
              disabled={busy}
              onChange={event =>
                setQuota({
                  ...quota,
                  [key]:
                    event.target.value === ''
                      ? NaN
                      : Number(event.target.value),
                })
              }
            />
            <small id={`${prefix}-${key}-help`}>
              0–{maximums[key]}. Zero blocks new allocations of this kind when
              none already exist.
            </small>
          </div>
        ))}
        <p>
          Limits cannot be reduced below current allocations, including pending,
          failed or deleting resources. Changes are audited. If another
          administrator edits these limits, refresh identities before trying
          again.
        </p>
        {error && <Notice error>{error}</Notice>}
        <div className="hc-row">
          <button
            className="hc-button hc-primary"
            type="submit"
            disabled={busy}
          >
            {busy ? 'Saving…' : 'Save limits'}
          </button>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
        </div>
      </form>
    </Panel>
  );
}
