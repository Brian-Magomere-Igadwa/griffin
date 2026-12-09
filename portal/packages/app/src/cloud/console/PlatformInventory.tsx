import { useCallback } from 'react';
import { PlatformRemoteAccess } from './PlatformRemoteAccess';
import { CloudApi } from './types';
import { usePoll } from './api';
import { Button, Empty, Notice, Panel, Stat } from './ui';
import { date, format, GIB, numeric, sumKnown } from './model';

type Ownership = {
  type: string;
  tenantRef: string | null;
  environment: string | null;
  environmentPhase: string | null;
};
type Storage = {
  checkedAt: string;
  volumes: {
    name: string;
    namespace: string | null;
    claim: string | null;
    capacityBytes: string | null;
    phase: string;
    reclaimPolicy: string;
    storageClass: string | null;
    nodes: string[];
    ownership: Ownership;
  }[];
  claims: {
    name: string;
    namespace: string;
    phase: string;
    volume: string | null;
    requestedBytes: string | null;
    ownership: Ownership;
  }[];
  storageClasses: {
    name: string;
    provisioner: string;
    reclaimPolicy: string;
    bindingMode: string;
    allowExpansion: boolean;
  }[];
};
type Network = {
  checkedAt: string;
  ingresses: {
    name: string;
    namespace: string;
    ingressClass: string | null;
    hosts: string[];
    tlsHosts: string[];
    paths: { path: string; service: string | null }[];
    ownership: Ownership;
  }[];
  services: {
    name: string;
    namespace: string;
    type: string;
    ports: { port: number; nodePort: number | null; protocol: string }[];
    addresses: string[];
    ownership: Ownership;
  }[];
  policies: {
    name: string;
    namespace: string;
    types: string[];
    selectsAllPods: boolean;
    ownership: Ownership;
  }[];
};
function storageSize(bytes: string | null) {
  const value = numeric(bytes);
  if (value === null) return 'Unavailable';
  return value < GIB
    ? `${format(value / 1048576)} MiB`
    : `${format(value / GIB)} GiB`;
}
function Owner({ value }: { value: Ownership }) {
  return (
    <span>
      {value.type}
      {value.environment && (
        <small>
          {value.environment} · {value.environmentPhase}
        </small>
      )}
      {value.tenantRef && <small className="hc-wrap">{value.tenantRef}</small>}
    </span>
  );
}
export function PlatformStorage({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) => api<Storage>('/admin/storage', { signal }),
    [api],
  );
  const inventory = usePoll(load, true, 60000);
  const data = inventory.data;
  return (
    <div className="hc-stack">
      <div className="hc-row hc-between">
        <p className="hc-muted">Observed {date(data?.checkedAt)}</p>
        <Button icon="refresh" onClick={inventory.refresh}>
          Refresh storage
        </Button>
      </div>
      {inventory.error && (
        <Notice error>
          {inventory.error}. Previous inventory may be stale.
        </Notice>
      )}
      {inventory.loading && <p role="status">Loading volume inventory…</p>}
      {data && (
        <>
          <div className="hc-stats">
            <Stat
              title="Provisioned volume capacity"
              value={format(
                sumKnown(data.volumes.map(v => numeric(v.capacityBytes, GIB))),
              )}
              unit="GiB"
              detail="Includes retained volumes; not physical disk usage"
              icon="storage"
            />
            <Stat
              title="Bound volumes"
              value={data.volumes.filter(v => v.phase === 'Bound').length}
              detail={`${data.volumes.length} persistent volumes observed`}
              icon="layers"
            />
            <Stat
              title="Storage classes"
              value={data.storageClasses.length}
              detail={`${
                data.claims.filter(c => c.phase === 'Pending').length
              } pending claims`}
              icon="storage"
            />
          </div>
          <Panel
            title="Persistent volumes"
            subtitle="Ownership, node affinity and retention from Kubernetes."
          >
            <div className="hc-tablewrap">
              <table aria-label="Persistent volumes">
                <thead>
                  <tr>
                    <th>Volume / claim</th>
                    <th>Owner</th>
                    <th>Node affinity</th>
                    <th>Capacity</th>
                    <th>State</th>
                    <th>Reclaim policy</th>
                  </tr>
                </thead>
                <tbody>
                  {data.volumes.map(v => (
                    <tr key={v.name}>
                      <td className="hc-wrap">
                        {v.name}
                        <small>
                          {v.namespace ?? 'No namespace'} /{' '}
                          {v.claim ?? 'Unclaimed'}
                        </small>
                      </td>
                      <td>
                        <Owner value={v.ownership} />
                      </td>
                      <td>
                        {v.nodes.join(', ') ||
                          'No positive hostname affinity observed'}
                      </td>
                      <td>{storageSize(v.capacityBytes)}</td>
                      <td>{v.phase}</td>
                      <td>{v.reclaimPolicy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!data.volumes.length && (
                <Empty title="No persistent volumes observed">
                  Volume inventory is empty.
                </Empty>
              )}
            </div>
          </Panel>
          <Panel title="Unbound claims">
            <div className="hc-tablewrap">
              <table aria-label="Unbound claims">
                <thead>
                  <tr>
                    <th>Claim</th>
                    <th>Namespace</th>
                    <th>Owner</th>
                    <th>Requested</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  {data.claims
                    .filter(c => c.phase !== 'Bound')
                    .map(c => (
                      <tr key={`${c.namespace}/${c.name}`}>
                        <td>{c.name}</td>
                        <td className="hc-wrap">{c.namespace}</td>
                        <td>
                          <Owner value={c.ownership} />
                        </td>
                        <td>{storageSize(c.requestedBytes)}</td>
                        <td>{c.phase}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              {data.claims.every(c => c.phase === 'Bound') && (
                <Empty title="No unbound claims">
                  All observed claims are bound, or no claims exist.
                </Empty>
              )}
            </div>
          </Panel>
          <Panel title="Storage classes">
            <div className="hc-tablewrap">
              <table aria-label="Storage classes">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Provisioner</th>
                    <th>Binding</th>
                    <th>Reclaim</th>
                    <th>Expansion</th>
                  </tr>
                </thead>
                <tbody>
                  {data.storageClasses.map(c => (
                    <tr key={c.name}>
                      <td>{c.name}</td>
                      <td className="hc-wrap">{c.provisioner}</td>
                      <td>{c.bindingMode}</td>
                      <td>{c.reclaimPolicy}</td>
                      <td>{c.allowExpansion ? 'Allowed' : 'Not enabled'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
      <Notice>
        Local volumes stay with their node. Capacity here is provisioned volume
        size, not measured disk consumption, replication or backup protection.
      </Notice>
    </div>
  );
}
export function PlatformNetworking({ api }: { api: CloudApi }) {
  const load = useCallback(
    (signal: AbortSignal) => api<Network>('/admin/network', { signal }),
    [api],
  );
  const inventory = usePoll(load, true, 60000);
  const data = inventory.data;
  return (
    <div className="hc-stack">
      <PlatformRemoteAccess api={api} />
      <div className="hc-row hc-between">
        <p className="hc-muted">Observed {date(data?.checkedAt)}</p>
        <Button icon="refresh" onClick={inventory.refresh}>
          Refresh networking
        </Button>
      </div>
      {inventory.error && (
        <Notice error>
          {inventory.error}. Previous inventory may be stale.
        </Notice>
      )}
      {inventory.loading && (
        <p role="status">Loading routes and network boundaries…</p>
      )}
      {data && (
        <>
          <div className="hc-stats">
            <Stat
              title="Ingress routes"
              value={data.ingresses.length}
              detail="Declared Kubernetes Ingress objects"
              icon="map"
            />
            <Stat
              title="Exposed services"
              value={data.services.length}
              detail="NodePort and LoadBalancer services"
              icon="cloud"
            />
            <Stat
              title="Network policies"
              value={data.policies.length}
              detail="Policy presence does not prove isolation"
              icon="shield"
            />
          </div>
          <Panel
            title="Ingress & declared TLS"
            subtitle="Certificate trust, expiry and DNS resolution are not verified by this inventory."
          >
            <div className="hc-tablewrap">
              <table aria-label="Ingress routes">
                <thead>
                  <tr>
                    <th>Route</th>
                    <th>Hosts / paths</th>
                    <th>TLS hosts</th>
                    <th>Owner</th>
                  </tr>
                </thead>
                <tbody>
                  {data.ingresses.map(i => (
                    <tr key={`${i.namespace}/${i.name}`}>
                      <td>
                        {i.name}
                        <small>
                          {i.namespace} · {i.ingressClass ?? 'Default class'}
                        </small>
                      </td>
                      <td className="hc-wrap">
                        {i.hosts.join(', ') || 'Host-independent'}
                        {i.paths.map((p, index) => (
                          <small key={index}>
                            {p.path} → {p.service ?? 'Unknown backend'}
                          </small>
                        ))}
                      </td>
                      <td className="hc-wrap">
                        {i.tlsHosts.join(', ') || 'No named TLS hosts declared'}
                      </td>
                      <td>
                        <Owner value={i.ownership} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!data.ingresses.length && (
                <Empty title="No Ingress objects observed">
                  Other routing mechanisms may still serve applications.
                </Empty>
              )}
            </div>
          </Panel>
          <Panel title="NodePort & load-balancer services">
            <div className="hc-tablewrap">
              <table aria-label="Exposed services">
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Type</th>
                    <th>Ports</th>
                    <th>Addresses</th>
                    <th>Owner</th>
                  </tr>
                </thead>
                <tbody>
                  {data.services.map(s => (
                    <tr key={`${s.namespace}/${s.name}`}>
                      <td>
                        {s.name}
                        <small>{s.namespace}</small>
                      </td>
                      <td>{s.type}</td>
                      <td>
                        {s.ports.map(p => (
                          <small key={`${p.protocol}/${p.port}`}>
                            {p.protocol} {p.port}
                            {p.nodePort ? ` → node ${p.nodePort}` : ''}
                          </small>
                        ))}
                      </td>
                      <td>
                        {s.addresses.join(', ') ||
                          (s.type === 'NodePort'
                            ? 'Node addresses'
                            : 'Not assigned')}
                      </td>
                      <td>
                        <Owner value={s.ownership} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel
            title="Declared network boundaries"
            subtitle="Kubernetes NetworkPolicy inventory. This is not a traffic trace or a tenant-controlled VPC."
          >
            <div className="hc-tablewrap">
              <table aria-label="Network policies">
                <thead>
                  <tr>
                    <th>Policy</th>
                    <th>Namespace</th>
                    <th>Pod scope</th>
                    <th>Directions</th>
                    <th>Owner</th>
                  </tr>
                </thead>
                <tbody>
                  {data.policies.map(p => (
                    <tr key={`${p.namespace}/${p.name}`}>
                      <td className="hc-wrap">{p.name}</td>
                      <td className="hc-wrap">{p.namespace}</td>
                      <td>
                        {p.selectsAllPods
                          ? 'All pods in namespace'
                          : 'Selected pods'}
                      </td>
                      <td>{p.types.join(', ') || 'API defaults'}</td>
                      <td>
                        <Owner value={p.ownership} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
      <Notice>
        Household DNS, certificate monitoring and configurable tenant
        connectivity remain separate delivery work. Application gateway routes
        may be served through the portal rather than Ingress objects.
      </Notice>
    </div>
  );
}
