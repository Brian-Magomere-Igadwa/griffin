import { useCallback, useEffect, useId, useState } from 'react';
import { CloudApi } from './types';
import { usePoll } from './api';
import { VMFirewall, type FirewallRule } from './FirewallRules';
import { Badge, Button, Empty, Notice, Panel } from './ui';
type Machine = {
  id: string;
  name: string;
  tenantRef?: string;
  os?: string;
  image?: string;
  firewall?: { rules: FirewallRule[]; phase: string };
  phase: string;
  desired: string;
  message: string | null;
  ssh: { host: string; port: number; username: string } | null;
};
type State = {
  available: boolean;
  images?: { id: string; name: string }[];
  capacity?: { maximum: number; occupied: boolean };
  machines: Machine[];
};
export function VirtualMachines({
  api,
  owner,
  administrator = false,
}: {
  api: CloudApi;
  owner: boolean;
  administrator?: boolean;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api<State>(
        administrator ? '/admin/virtual-machines' : '/virtual-machines',
        { signal },
      ),
    [api, administrator],
  );
  const state = usePoll(load, true, 10000);
  const prefix = useId();
  const overview = administrator ? 'VM inventory' : 'Your machines';
  const access = administrator ? 'Capacity policy' : 'SSH & access';
  const [tab, setTab] = useState(overview);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(''),
    [key, setKey] = useState(''),
    [os, setOS] = useState('debian-13'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState<string | null>(null);
  const openCreate = () => {
    setCreating(true);
    setTab('Create');
  };
  useEffect(() => {
    const open = () => {
      if (owner && !administrator) {
        setCreating(true);
        setTab('Create');
      }
    };
    window.addEventListener('griffin:create-machine', open);
    return () => window.removeEventListener('griffin:create-machine', open);
  }, [owner, administrator]);
  async function submit(path: string, body?: object) {
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      await api(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      setConfirm(null);
      state.refresh();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'VM operation failed');
      return false;
    } finally {
      setBusy(false);
    }
  }
  const actions = (vm: Machine, includeDelete = false) =>
    owner &&
    vm.desired !== 'Deleted' && (
      <div className="hc-row">
        <Button
          icon="arrow"
          disabled={busy || vm.phase !== 'Stopped'}
          onClick={() => void submit(`/virtual-machines/${vm.id}/start`)}
        >
          Start
        </Button>
        <Button
          disabled={busy || vm.phase !== 'Running'}
          onClick={() => setConfirm(`stop:${vm.id}`)}
        >
          Stop
        </Button>
        <Button
          icon="refresh"
          disabled={busy || vm.phase !== 'Running'}
          onClick={() => setConfirm(`reboot:${vm.id}`)}
        >
          Reboot
        </Button>
        {includeDelete && (
          <Button
            danger
            disabled={busy}
            onClick={() => setConfirm(`delete:${vm.id}`)}
          >
            Delete VM and disk
          </Button>
        )}
      </div>
    );
  const confirmation = (vm: Machine) =>
    confirm?.endsWith(':' + vm.id) && (
      <Notice>
        <p>
          {confirm.startsWith('delete:')
            ? 'Delete this VM and its disk claim? This cannot be undone through the console. Retained physical storage requires administrator reclamation.'
            : 'This interrupts all work on the machine. The disk is retained.'}
        </p>
        <Button
          danger
          disabled={busy}
          onClick={() =>
            void submit(
              `/virtual-machines/${vm.id}/${confirm.split(':')[0]}`,
              confirm.startsWith('delete:')
                ? { confirm: 'DELETE VM AND DISK' }
                : {},
            )
          }
        >
          Confirm {confirm.split(':')[0]}
        </Button>
        <Button disabled={busy} onClick={() => setConfirm(null)}>
          Cancel
        </Button>
      </Notice>
    );
  const capacity = (
    <Panel
      title="Room to experiment, within limits."
      subtitle="Capacity, clearly"
    >
      <div className="hc-pad hc-stack">
        <p>
          This pilot uses the worker’s virtualization support. A machine keeps
          its disk across a restart.
        </p>
        <dl className="hc-details hc-machine-summary">
          <div>
            <dt>Platform-wide limit</dt>
            <dd>{state.data?.capacity?.maximum ?? '1 (pilot policy)'} VM</dd>
          </div>
          <div>
            <dt>Allocation</dt>
            <dd>
              {state.data?.capacity
                ? state.data.capacity.occupied
                  ? 'Pilot slot occupied'
                  : 'Pilot slot available'
                : 'Waiting for capacity observation'}
            </dd>
          </div>
          <div>
            <dt>Sizing</dt>
            <dd>1 vCPU · 1 GiB RAM</dd>
          </div>
          <div>
            <dt>Disk</dt>
            <dd>8 GiB · persistent</dd>
          </div>
          <div>
            <dt>Operating system</dt>
            <dd>
              {state.data?.images?.map(i => i.name).join(' or ') ?? 'Debian 13'}
            </dd>
          </div>
        </dl>
        <small className="hc-muted">
          No high availability or automatic off-node VM backup. VM usage is not
          included in simulated billing yet.
        </small>
        {owner && (
          <Button
            icon="plus"
            disabled={
              busy ||
              !state.data?.available ||
              Boolean(state.data.capacity?.occupied)
            }
            onClick={openCreate}
          >
            Create machine
          </Button>
        )}
      </div>
    </Panel>
  );
  return (
    <div className="hc-stack hc-machines">
      <Notice>
        <strong>A small machine, a different kind of freedom.</strong>
        <p>
          The current physical pilot supports one persistent Linux VM
          platform-wide. It is not highly available.
        </p>
      </Notice>
      <div
        className="hc-tabs hc-machine-tabs"
        role="tablist"
        aria-label="Virtual machine sections"
      >
        {[overview, access, ...(creating ? ['Create'] : [])].map(value => (
          <button
            key={value}
            id={`${prefix}-${value.replace(/\W/g, '-')}`}
            role="tab"
            type="button"
            aria-controls={`${prefix}-panel`}
            aria-selected={tab === value}
            onClick={() => setTab(value)}
          >
            {value}
          </button>
        ))}
      </div>
      {(error || state.error) && <Notice error>{error || state.error}</Notice>}
      {state.loading && <p role="status">Loading virtual machines…</p>}
      <div
        id={`${prefix}-panel`}
        role="tabpanel"
        aria-labelledby={`${prefix}-${tab.replace(/\W/g, '-')}`}
        className="hc-stack"
      >
        {tab === overview && (
          <div className="hc-machine-grid">
            <div className="hc-stack">
              {state.data && !state.data.available && (
                <Panel>
                  <Empty title="VM pilot is being prepared">
                    The runtime and disk checks must pass before creation opens.
                  </Empty>
                </Panel>
              )}
              {state.data?.available && !state.data.machines.length && (
                <Panel>
                  <Empty
                    title={
                      state.data.capacity?.occupied
                        ? 'The platform pilot slot is occupied'
                        : 'Your next Linux machine'
                    }
                    action={
                      owner && !state.data.capacity?.occupied ? (
                        <Button primary icon="plus" onClick={openCreate}>
                          Create machine
                        </Button>
                      ) : undefined
                    }
                  >
                    {state.data.capacity?.occupied
                      ? 'Capacity is shared during this bounded pilot. No VM in another workspace is exposed here.'
                      : 'Create a machine with the public half of your own SSH key.'}
                  </Empty>
                </Panel>
              )}
              {state.data?.machines.map(vm => (
                <Panel
                  key={vm.id}
                  title={vm.name}
                  subtitle={`${
                    vm.image ?? 'Debian 13'
                  } · persistent Linux machine`}
                  className="hc-machine-card"
                  action={<Badge value={vm.phase} />}
                >
                  <div className="hc-pad hc-stack">
                    <dl className="hc-details hc-machine-summary">
                      <div>
                        <dt>Sizing</dt>
                        <dd>1 vCPU · 1 GiB RAM</dd>
                      </div>
                      <div>
                        <dt>Disk</dt>
                        <dd>8 GiB · persistent</dd>
                      </div>
                      <div>
                        <dt>Desired state</dt>
                        <dd>{vm.desired}</dd>
                      </div>
                      {vm.tenantRef && (
                        <div>
                          <dt>Workspace</dt>
                          <dd>{vm.tenantRef}</dd>
                        </div>
                      )}
                    </dl>
                    {vm.message && <p role="status">{vm.message}</p>}
                    {owner && (
                      <Button
                        primary
                        icon="machines"
                        onClick={() => setTab(access)}
                      >
                        Connect
                      </Button>
                    )}
                    {actions(vm)}
                    {confirmation(vm)}
                  </div>
                </Panel>
              ))}
            </div>
            {capacity}
          </div>
        )}
        {tab === access &&
          (administrator ? (
            capacity
          ) : (
            <>
              <Panel
                title="Your keys, your access"
                subtitle="SSH is scoped to your machine. Talos and physical-cluster credentials are never needed."
              >
                <div className="hc-pad hc-stack">
                  <p>
                    Use the private key matching the Ed25519 public key supplied
                    at creation. Connect from the household network.
                  </p>
                  <p>
                    Public HTTP/HTTPS and DNS are available outbound; private
                    networks are blocked. Worker-local disks have no automatic
                    failover or VM backup yet.
                  </p>
                  {!owner && (
                    <Notice>
                      Workspace owners manage VM lifecycle and SSH keys.
                    </Notice>
                  )}
                </div>
              </Panel>
              {state.data?.machines.map(vm => (
                <Panel
                  key={vm.id}
                  title={vm.name}
                  action={<Badge value={vm.phase} />}
                >
                  <div className="hc-pad hc-stack hc-machine-access">
                    <VMFirewall
                      api={api}
                      vm={{ ...vm, kind: 'vm' }}
                      owner={owner}
                      refresh={state.refresh}
                    />
                    {vm.ssh && owner ? (
                      <pre
                        className="hc-terminal"
                        aria-label={`${vm.name} SSH connection`}
                      >{`ssh -i ~/.ssh/your-key -p ${vm.ssh.port} ${vm.ssh.username}@${vm.ssh.host}`}</pre>
                    ) : (
                      <p className="hc-muted">
                        {owner
                          ? 'The assigned SSH endpoint is not available yet.'
                          : 'SSH connection details are available to the workspace owner.'}
                      </p>
                    )}
                    {actions(vm, true)}
                    {confirmation(vm)}
                  </div>
                </Panel>
              ))}
            </>
          ))}
        {tab === 'Create' && (
          <Panel
            title="Create a little Linux machine"
            subtitle="Your tools, your SSH key, your persistent disk."
          >
            <div className="hc-pad hc-stack hc-machine-create">
              {!owner ? (
                <Notice>
                  Workspace owners manage VM lifecycle and SSH keys.
                </Notice>
              ) : !state.data?.available ? (
                <Notice>
                  The runtime and disk checks must pass before creation opens.
                </Notice>
              ) : state.data.capacity?.occupied ? (
                <Notice>
                  The platform pilot slot is occupied. Release that allocation
                  before creating another machine.
                </Notice>
              ) : (
                <form
                  className="hc-stack"
                  onSubmit={async e => {
                    e.preventDefault();
                    if (
                      await submit('/virtual-machines', {
                        name,
                        sshPublicKey: key,
                        os,
                      })
                    ) {
                      setName('');
                      setKey('');
                      setCreating(false);
                      setTab(overview);
                    }
                  }}
                >
                  <div className="hc-field">
                    <label htmlFor={`${prefix}-name`}>Machine name</label>
                    <input
                      id={`${prefix}-name`}
                      required
                      minLength={2}
                      maxLength={30}
                      pattern="[a-z][a-z0-9-]{1,29}"
                      value={name}
                      disabled={busy}
                      onChange={e => setName(e.target.value)}
                      placeholder="my-dev-machine"
                    />
                  </div>
                  <div className="hc-field">
                    <label htmlFor={`${prefix}-os`}>Operating system</label>
                    <select
                      id={`${prefix}-os`}
                      value={os}
                      onChange={e => setOS(e.target.value)}
                      disabled={busy}
                    >
                      {(
                        state.data?.images ?? [
                          { id: 'debian-13', name: 'Debian 13' },
                        ]
                      ).map(image => (
                        <option key={image.id} value={image.id}>
                          {image.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="hc-field">
                    <label htmlFor={`${prefix}-key`}>SSH public key</label>
                    <textarea
                      id={`${prefix}-key`}
                      required
                      maxLength={1000}
                      value={key}
                      disabled={busy}
                      onChange={e => setKey(e.target.value)}
                      placeholder="ssh-ed25519 AAAA…"
                    />
                  </div>
                  <p>
                    <code>ssh-keygen -t ed25519</code> creates a key locally.
                    Paste the contents of the <code>.pub</code> file; keep the
                    private file on your device.
                  </p>
                  <Notice>
                    1 vCPU · 1 GiB RAM · 8 GiB persistent disk · Debian 13. One
                    VM across the platform; no automatic VM backup.
                  </Notice>
                  <div className="hc-row">
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setCreating(false);
                        setTab(overview);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button primary disabled={busy} type="submit">
                      {busy ? 'Creating…' : 'Create virtual machine'}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
