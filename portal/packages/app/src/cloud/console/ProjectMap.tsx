import { useMemo, useState } from 'react';
import { Badge, Button, Empty, Icon, Notice, Panel } from './ui';
import { Resource } from './types';
import './topology.css';
export type TopologyNode = {
  id: string;
  kind: string;
  name: string;
  namespace: string;
  state: string;
  images?: string[];
  ports?: string[];
  storage?: string | null;
  source?: string;
  consoleResourceId?: string | null;
  url?: string;
};
export type Topology = {
  nodes: TopologyNode[];
  edges: { from: string; to: string; relationship: string }[];
  limit: number;
  meaning: string;
  totalNodes?: number;
  truncated?: boolean;
};
const columns = ['Routes', 'Services', 'Workloads', 'Storage & configuration'];
function column(n: TopologyNode) {
  return n.kind === 'Route'
    ? 0
    : n.kind === 'Service'
    ? 1
    : ['PersistentVolumeClaim', 'ConfigMap'].includes(n.kind)
    ? 3
    : 2;
}
function tone(n: TopologyNode) {
  const counts = /^(\d+)\/(\d+) ready$/.exec(n.state);
  if (counts && Number(counts[2]) === 0) return 'observed';
  if (counts)
    return Number(counts[1]) >= Number(counts[2]) && Number(counts[2]) > 0
      ? 'ready'
      : 'attention';
  if (
    ['Failed', 'Failed attempts', 'Pending', 'Lost', 'Error'].includes(n.state)
  )
    return 'attention';
  if (['Running', 'Bound', 'Complete', 'Ready', 'Succeeded'].includes(n.state))
    return 'ready';
  return 'observed';
}
const clip = (s: string, length = 29) =>
  s.length > length ? s.slice(0, length - 1) + '…' : s;
export function ProjectMap({
  topology,
  resources = [],
  inspect,
}: {
  topology: Topology;
  resources?: Resource[];
  inspect?: (resource: Resource) => void;
}) {
  const [query, setQuery] = useState(''),
    [namespace, setNamespace] = useState('all'),
    [kind, setKind] = useState('all');
  const [zoom, setZoom] = useState(1),
    [selectedId, setSelected] = useState<string>(),
    [focus, setFocus] = useState(false),
    [view, setView] = useState('Diagram');
  const graph = useMemo(() => {
    const nodes = [...topology.nodes],
      edges = [...topology.edges];
    for (const resource of resources.filter(
      r => r.kind === 'application' && r.access?.namedURL,
    )) {
      const targets = nodes.filter(
        n =>
          n.consoleResourceId === resource.id &&
          ['Deployment', 'StatefulSet', 'Job'].includes(n.kind),
      );
      if (!targets.length) continue;
      const id = `Route/${resource.id}`;
      nodes.push({
        id,
        kind: 'Route',
        name: resource.name,
        namespace: targets[0].namespace,
        state: 'Configured',
        url: resource.access!.namedURL,
        consoleResourceId: resource.id,
      });
      for (const target of targets)
        edges.push({
          from: id,
          to: target.id,
          relationship: 'configured endpoint',
        });
    }
    return { nodes, edges };
  }, [topology, resources]);
  const selected = graph.nodes.find(n => n.id === selectedId);
  const adjacent = new Set(
    graph.edges
      .filter(e => e.from === selectedId || e.to === selectedId)
      .flatMap(e => [e.from, e.to]),
  );
  const nodes = graph.nodes.filter(
    n =>
      (namespace === 'all' || n.namespace === namespace) &&
      (kind === 'all' || n.kind === kind) &&
      `${n.name} ${n.kind} ${n.namespace}`
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (!focus || !selectedId || adjacent.has(n.id) || n.id === selectedId),
  );
  const visible = new Set(nodes.map(n => n.id));
  const edges = graph.edges.filter(
    e => visible.has(e.from) && visible.has(e.to),
  );
  const groups = columns.map((_, index) =>
    nodes
      .filter(n => column(n) === index)
      .sort((a, b) =>
        `${a.namespace}/${a.name}`.localeCompare(`${b.namespace}/${b.name}`),
      ),
  );
  const positions = new Map(
    groups.flatMap((group, col) =>
      group.map(
        (n, row) => [n.id, { x: col * 290 + 15, y: row * 105 + 55 }] as const,
      ),
    ),
  );
  const height = Math.max(260, ...groups.map(g => g.length * 105 + 65));
  const related = selected
    ? graph.edges.filter(e => e.from === selected.id || e.to === selected.id)
    : [];
  const resource = selected?.consoleResourceId
    ? resources.find(r => r.id === selected.consoleResourceId)
    : undefined;
  const reset = () => {
    setQuery('');
    setNamespace('all');
    setKind('all');
    setFocus(false);
    setSelected(undefined);
    setZoom(1);
  };
  return (
    <Panel
      title="Live infrastructure map"
      subtitle="Inspect observed relationships, including workloads deployed with kubectl, Helm or Git."
    >
      <div className="hc-topology-toolbar">
        <label className="hc-search">
          <Icon name="search" />
          <input
            aria-label="Search map"
            placeholder="Find a resource or namespace…"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </label>
        <label>
          Namespace
          <select
            value={namespace}
            onChange={e => setNamespace(e.target.value)}
          >
            <option value="all">All namespaces</option>
            {[...new Set(graph.nodes.map(n => n.namespace))].sort().map(n => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          Resource type
          <select
            aria-label="Map resource type"
            value={kind}
            onChange={e => setKind(e.target.value)}
          >
            <option value="all">All types</option>
            {[...new Set(graph.nodes.map(n => n.kind))].sort().map(k => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <Button onClick={reset}>Reset map</Button>
      </div>
      {topology.truncated && (
        <Notice>
          Partial map: {topology.totalNodes ?? 'more'} observed resources exceed
          the display bound or connection limit. Up to {topology.limit}{' '}
          Kubernetes resources and 120 relationships are shown.
        </Notice>
      )}
      <div className="hc-topology-controls">
        <div className="hc-tabs" role="tablist" aria-label="Map display">
          {['Diagram', 'Connections'].map(t => (
            <button
              key={t}
              role="tab"
              aria-selected={view === t}
              onClick={() => setView(t)}
            >
              {t}
            </button>
          ))}
        </div>
        <span>
          {nodes.length} resources · {edges.length} relationships
        </span>
        {view === 'Diagram' && (
          <div className="hc-row">
            <Button
              aria-label="Zoom out map"
              disabled={zoom <= 0.6}
              onClick={() => setZoom(z => Math.max(0.6, z - 0.2))}
            >
              −
            </Button>
            <span>{Math.round(zoom * 100)}%</span>
            <Button
              aria-label="Zoom in map"
              disabled={zoom >= 2}
              onClick={() => setZoom(z => Math.min(2, z + 0.2))}
            >
              +
            </Button>
            <Button onClick={() => setZoom(1)}>Fit view</Button>
          </div>
        )}
      </div>
      <div className="hc-topology-layout">
        <div className="hc-topology-main">
          {!nodes.length ? (
            <Empty
              title={
                graph.nodes.length
                  ? 'No matching resources'
                  : 'Your environment is ready for ideas'
              }
            >
              {graph.nodes.length
                ? 'Reset the filters or search another name.'
                : 'Workloads, service selectors and persistent volumes appear after deployment.'}
            </Empty>
          ) : view === 'Diagram' ? (
            <div
              className="hc-topology-canvas"
              tabIndex={0}
              role="region"
              aria-label="Scrollable infrastructure diagram"
            >
              <svg
                viewBox={`0 0 1160 ${height}`}
                style={{ width: `${zoom * 100}%`, minWidth: 1000 * zoom }}
                aria-label="Observed infrastructure relationships"
                role="group"
              >
                {columns.map((label, i) => (
                  <text
                    key={label}
                    x={i * 290 + 20}
                    y={25}
                    className="hc-topology-column"
                  >
                    {label}
                  </text>
                ))}
                {edges.map((e, i) => {
                  const a = positions.get(e.from)!,
                    b = positions.get(e.to)!;
                  const active =
                    !selectedId || e.from === selectedId || e.to === selectedId;
                  return (
                    <path
                      key={`${e.from}-${e.to}-${i}`}
                      className={`hc-topology-edge ${
                        active ? 'hc-topology-edge-active' : ''
                      } ${
                        e.relationship === 'configured endpoint'
                          ? 'hc-topology-edge-configured'
                          : ''
                      }`}
                      d={`M ${a.x + 250} ${a.y + 39} C ${a.x + 290} ${
                        a.y + 39
                      }, ${b.x - 40} ${b.y + 39}, ${b.x} ${b.y + 39}`}
                    >
                      <title>{`${e.relationship}: ${
                        graph.nodes.find(n => n.id === e.from)?.name
                      } → ${
                        graph.nodes.find(n => n.id === e.to)?.name
                      }`}</title>
                    </path>
                  );
                })}
                {nodes.map(n => {
                  const p = positions.get(n.id)!;
                  return (
                    <g
                      key={n.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`Inspect ${n.kind} ${n.namespace}/${n.name}`}
                      aria-pressed={selectedId === n.id}
                      className={`hc-topology-node ${
                        selectedId === n.id ? 'hc-topology-selected' : ''
                      } ${
                        selectedId && !adjacent.has(n.id) && selectedId !== n.id
                          ? 'hc-topology-dim'
                          : ''
                      }`}
                      onClick={() => setSelected(n.id)}
                      onKeyDown={e => {
                        if (['Enter', ' '].includes(e.key)) {
                          e.preventDefault();
                          setSelected(n.id);
                        }
                      }}
                    >
                      <title>{`${n.kind} ${n.namespace}/${n.name}: ${n.state}`}</title>
                      <rect x={p.x} y={p.y} width={250} height={78} rx={12} />
                      <circle
                        cx={p.x + 230}
                        cy={p.y + 20}
                        r={4}
                        className={`hc-topology-${tone(n)}`}
                      />
                      <text
                        x={p.x + 14}
                        y={p.y + 24}
                        className="hc-topology-name"
                      >
                        {clip(n.name)}
                      </text>
                      <text x={p.x + 14} y={p.y + 44}>
                        {n.kind} · {clip(n.namespace, 18)}
                      </text>
                      <text x={p.x + 14} y={p.y + 63}>
                        {clip(n.state, 34)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          ) : (
            <div className="hc-tablewrap">
              <table aria-label="Observed infrastructure connections">
                <thead>
                  <tr>
                    <th>From</th>
                    <th>Relationship</th>
                    <th>To</th>
                  </tr>
                </thead>
                <tbody>
                  {edges.map((e, i) => (
                    <tr key={i}>
                      <td>
                        <Button onClick={() => setSelected(e.from)}>
                          {graph.nodes.find(n => n.id === e.from)?.name}
                        </Button>
                      </td>
                      <td>{e.relationship}</td>
                      <td>
                        <Button onClick={() => setSelected(e.to)}>
                          {graph.nodes.find(n => n.id === e.to)?.name}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!edges.length && (
                <Empty title="No declared connections in this selection">
                  Nodes may exist without matching service selectors or mounted
                  storage.
                </Empty>
              )}
            </div>
          )}
          <div className="hc-topology-legend">
            <span>● Ready / complete</span>
            <span>● Needs attention</span>
            <span>● Observed / configured</span>
            <span>Solid: selector, mount or configuration reference</span>
            <span>Dashed: configured application endpoint</span>
          </div>
        </div>
        <aside
          className="hc-topology-inspector"
          aria-label="Map resource inspector"
        >
          {selected ? (
            <>
              <div className="hc-row hc-between">
                <span className="hc-eyebrow">RESOURCE DETAILS</span>
                <Button
                  aria-label="Clear map selection"
                  onClick={() => {
                    setSelected(undefined);
                    setFocus(false);
                  }}
                >
                  Close
                </Button>
              </div>
              <h3>{selected.name}</h3>
              <p>
                {selected.kind} · {selected.namespace}
              </p>
              <Badge value={selected.state} />
              <dl className="hc-details">
                <div>
                  <dt>Source</dt>
                  <dd>
                    {selected.source ??
                      (selected.kind === 'Route'
                        ? 'Console route configuration'
                        : 'Environment API')}
                  </dd>
                </div>
                {selected.storage && (
                  <div>
                    <dt>Requested storage</dt>
                    <dd>{selected.storage}</dd>
                  </div>
                )}
                {Boolean(selected.ports?.length) && (
                  <div>
                    <dt>Ports</dt>
                    <dd>{selected.ports!.join(', ')}</dd>
                  </div>
                )}
                {selected.images?.map(image => (
                  <div key={image}>
                    <dt>Container image</dt>
                    <dd className="hc-wrap">{image}</dd>
                  </div>
                ))}
              </dl>
              {selected.url && (
                <a
                  className="hc-button"
                  href={selected.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open configured endpoint ↗
                </a>
              )}
              {resource && inspect && (
                <Button onClick={() => inspect(resource)}>
                  Open console resource
                </Button>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={focus}
                  onChange={e => setFocus(e.target.checked)}
                />{' '}
                Focus connected resources
              </label>
              <h4>Declared relationships</h4>
              {related.length ? (
                <ul>
                  {related.map((edge, i) => {
                    const other = graph.nodes.find(
                      n =>
                        n.id ===
                        (edge.from === selected.id ? edge.to : edge.from),
                    );
                    return (
                      <li key={i}>
                        <small>
                          {edge.from === selected.id ? 'Outgoing' : 'Incoming'}{' '}
                          · {edge.relationship}
                        </small>
                        <button onClick={() => setSelected(other?.id)}>
                          {other?.kind} · {other?.name}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p>
                  No selector, mount or configuration relationship was observed.
                  This does not mean the application has no runtime
                  dependencies.
                </p>
              )}
            </>
          ) : (
            <div className="hc-topology-help">
              <Icon name="map" />
              <h3>Your system, at a glance.</h3>
              <p>
                Select a node to inspect its state, images, ports, storage and
                declared relationships. Use filters to narrow a busy
                environment.
              </p>
              <p>
                Scroll the canvas to pan. Tab to a node and press Enter to
                inspect it.
              </p>
            </div>
          )}
        </aside>
      </div>
      <p className="hc-topology-note">
        {topology.meaning}. Routes show configuration, not a successful
        connectivity probe. This is not measured traffic, a guarantee of
        reachability, or an inferred application dependency diagram. Secret
        values and configuration contents are excluded.
      </p>
    </Panel>
  );
}
