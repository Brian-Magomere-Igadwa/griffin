import { useId, useState } from 'react';
import { Button, Notice } from './ui';
import type { CloudApi } from './types';
export type FirewallRule = {
  resourceId: string;
  kind: 'application' | 'service' | 'vm';
  direction: 'inbound' | 'outbound';
  protocol: 'TCP' | 'UDP';
  port: number;
  peer: 'any' | 'internet' | 'gateway' | 'cidr';
  cidr?: string;
};
type Target = { id: string; name: string; kind: FirewallRule['kind'] };
export function FirewallRules({
  rules,
  targets,
  change,
  disabled,
}: {
  rules: FirewallRule[];
  targets: Target[];
  change: (r: FirewallRule[]) => void;
  disabled: boolean;
}) {
  const prefix = useId();
  function patch(i: number, delta: Partial<FirewallRule>) {
    change(rules.map((r, n) => (n === i ? { ...r, ...delta } : r)));
  }
  return (
    <div className="hc-stack">
      <p>
        Block selected traffic within the platform’s existing permissions.
        Removing a restriction restores platform defaults; it cannot open other
        workspaces, management APIs or public ports.
      </p>
      <p className="hc-muted">
        For proxied HTTP choose Household gateway. CIDRs match network peers,
        not the browser behind a proxy. New connections are affected after
        reconciliation; existing connections can take time to close.
      </p>
      {rules.map((r, i) => (
        <fieldset key={i} className="hc-stack">
          <legend>Restriction {i + 1}</legend>
          <div className="hc-form-grid">
            <label htmlFor={`${prefix}-${i}-target`}>
              Resource
              <select
                id={`${prefix}-${i}-target`}
                value={r.resourceId}
                disabled={disabled}
                onChange={e => {
                  const t = targets.find(v => v.id === e.target.value);
                  if (t)
                    patch(i, {
                      resourceId: t.id,
                      kind: t.kind,
                      ...(t.kind === 'vm' && r.peer === 'gateway'
                        ? { peer: 'any' }
                        : {}),
                    });
                }}
              >
                {targets.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Direction
              <select
                aria-label={`Direction ${i + 1}`}
                value={r.direction}
                disabled={disabled}
                onChange={e =>
                  patch(i, {
                    direction: e.target.value as FirewallRule['direction'],
                    ...(e.target.value === 'outbound' && r.peer === 'gateway'
                      ? { peer: 'any' }
                      : {}),
                  })
                }
              >
                <option value="inbound">Inbound</option>
                <option value="outbound">Outbound</option>
              </select>
            </label>
            <label>
              Protocol
              <select
                aria-label={`Protocol ${i + 1}`}
                value={r.protocol}
                disabled={disabled}
                onChange={e =>
                  patch(i, { protocol: e.target.value as 'TCP' | 'UDP' })
                }
              >
                <option>TCP</option>
                <option>UDP</option>
              </select>
            </label>
            <label>
              Destination port
              <input
                aria-label={`Port ${i + 1}`}
                type="number"
                min={1}
                max={65535}
                value={r.port}
                disabled={disabled}
                onChange={e => patch(i, { port: Number(e.target.value) })}
              />
            </label>
            <label>
              {r.direction === 'inbound' ? 'Source' : 'Destination'}
              <select
                aria-label={`Network peer ${i + 1}`}
                value={r.peer}
                disabled={disabled}
                onChange={e => {
                  const { cidr, ...rest } = r;
                  change(
                    rules.map((v, n) =>
                      n === i
                        ? {
                            ...rest,
                            peer: e.target.value as FirewallRule['peer'],
                            ...(e.target.value === 'cidr'
                              ? { cidr: '203.0.113.0/24' }
                              : {}),
                          }
                        : v,
                    ),
                  );
                }}
              >
                <option value="any">Any existing peer</option>
                <option value="internet">Internet</option>
                {r.kind !== 'vm' && r.direction === 'inbound' && (
                  <option value="gateway">Household gateway</option>
                )}
                <option value="cidr">IP network (IPv4)</option>
              </select>
            </label>
            {r.peer === 'cidr' && (
              <label>
                Network CIDR
                <input
                  aria-label={`CIDR ${i + 1}`}
                  value={r.cidr ?? ''}
                  disabled={disabled}
                  onChange={e => patch(i, { cidr: e.target.value })}
                />
              </label>
            )}
          </div>
          <Button
            danger
            disabled={disabled}
            onClick={() => change(rules.filter((_, n) => n !== i))}
          >
            Remove restriction {i + 1}
          </Button>
        </fieldset>
      ))}
      {!rules.length && (
        <p>
          No additional port restrictions. Platform isolation still applies.
        </p>
      )}
      <Button
        disabled={disabled || rules.length >= 16 || !targets.length}
        onClick={() => {
          const t = targets[0];
          change([
            ...rules,
            {
              resourceId: t.id,
              kind: t.kind,
              direction: 'inbound',
              protocol: 'TCP',
              port: 22,
              peer: 'any',
            },
          ]);
        }}
      >
        Add port restriction
      </Button>
    </div>
  );
}
export function VMFirewall({
  api,
  vm,
  owner,
  refresh,
}: {
  api: CloudApi;
  vm: Target & { firewall?: { rules: FirewallRule[]; phase: string } };
  owner: boolean;
  refresh: () => void;
}) {
  const [draft, setDraft] = useState<FirewallRule[] | null>(null),
    [review, setReview] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const rules = draft ?? vm.firewall?.rules ?? [];
  async function submit(apply: boolean) {
    setBusy(true);
    setError('');
    try {
      await api(
        `/virtual-machines/${vm.id}/firewall${apply ? '' : '/preview'}`,
        {
          method: apply ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rules }),
        },
      );
      if (apply) {
        setDraft(null);
        setReview(false);
        refresh();
      } else setReview(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Firewall update failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="hc-stack" aria-label={`${vm.name} firewall`}>
      <h3>Machine firewall</h3>
      <p>
        Policy: {vm.firewall?.phase ?? 'Default'}. These rules restrict the
        machine’s supported SSH and outbound access.
      </p>
      {error && <Notice error>{error}</Notice>}
      <FirewallRules
        rules={rules}
        targets={[vm]}
        change={r => {
          setDraft(r);
          setReview(false);
        }}
        disabled={!owner || busy}
      />
      {owner && draft && (
        <div className="hc-row">
          <Button disabled={busy} onClick={() => void submit(false)}>
            Preview machine firewall
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setDraft(null);
              setReview(false);
            }}
          >
            Discard changes
          </Button>
        </div>
      )}
      {review && (
        <Notice>
          <p>
            Apply {rules.length} restrictions to {vm.name}? Removing all
            restrictions restores the platform’s default SSH/outbound boundary.
          </p>
          <Button primary disabled={busy} onClick={() => void submit(true)}>
            Apply machine firewall
          </Button>
        </Notice>
      )}
    </section>
  );
}
