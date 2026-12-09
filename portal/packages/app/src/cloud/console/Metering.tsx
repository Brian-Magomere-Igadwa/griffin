import { useCallback, useEffect, useRef, useState } from 'react';
import { Bill, CloudApi, Usage, Resource, Limits, History } from './types';
import { usePoll } from './api';
import {
  credits,
  date,
  format,
  GIB,
  numeric,
  uniqueSamples,
  percentage,
} from './model';
import { Button, Empty, Meter, Notice, Panel, Stat } from './ui';
export function UsageView({
  usage,
  resources,
  limits,
}: {
  usage?: Usage;
  resources: Resource[];
  limits: Limits;
}) {
  const samples = uniqueSamples(usage?.samples ?? []);
  return (
    <Panel
      title="Environment consumption"
      subtitle="Measured CPU and RAM; allocated persistent storage. Includes environment control planes."
    >
      {!samples.length ? (
        <Empty title="Waiting for measurements">
          Usage will appear once the platform has observed an environment.
        </Empty>
      ) : (
        <div className="hc-pad hc-stack">
          {samples.map(s => {
            const budget =
              resources.find(r => r.id === s.environmentId)?.spec.budget ??
              limits;
            return (
              <section key={s.environmentId} className="hc-usage-env">
                <div className="hc-row hc-between">
                  <h3>
                    {resources.find(r => r.id === s.environmentId)?.name ??
                      s.environmentId}
                  </h3>
                  <span className={`hc-tag ${s.stale ? 'hc-tag-warn' : ''}`}>
                    {s.stale ? 'Stale measurement' : 'Measured'}
                  </span>
                </div>
                <p className="hc-muted">Observed {date(s.sampledAt)}</p>
                <Meter
                  label="CPU usage"
                  value={numeric(s.cpuNanoCores, 1e9)}
                  limit={budget.cpuMillicores / 1000}
                  unit="cores"
                  stale={s.stale}
                />
                <Meter
                  label="Memory usage"
                  value={numeric(s.memoryBytes, GIB)}
                  limit={budget.memoryMiB / 1024}
                  unit="GiB"
                  stale={s.stale}
                />
                <Meter
                  label="Storage allocation"
                  value={numeric(s.allocatedStorageBytes, GIB)}
                  limit={budget.storageGiB}
                  unit="GiB"
                  stale={s.stale}
                />
                <p className="hc-muted">
                  Requests: {format(numeric(s.details?.requestedCpuNano, 1e9))}{' '}
                  CPU · {format(numeric(s.details?.requestedMemoryBytes, GIB))}{' '}
                  GiB RAM · {s.details?.podCount ?? 'Unavailable'} pods
                </p>
              </section>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
type BillingView = 'all' | 'Overview' | 'Usage breakdown' | 'Budget & rates';
const billingTabs = ['Overview', 'Usage breakdown', 'Budget & rates'] as const;

/** Keep the preview's distinct views while showing only the live API's accounting dimensions. */
export function UsageDashboard({
  api,
  usage,
  resources,
  limits,
}: {
  api: CloudApi;
  usage?: Usage;
  resources: Resource[];
  limits: Limits;
}) {
  const [tab, setTab] = useState<(typeof billingTabs)[number]>('Overview');
  const id = (value: string) =>
    `usage-${value.toLowerCase().replace(/[^a-z]+/g, '-')}`;
  return (
    <div className="hc-stack">
      <Notice>
        Practice cloud economics. No real bill. Measured compute, reserved
        storage and unmetered dimensions are shown separately.
      </Notice>
      <div
        className="hc-tabs"
        role="tablist"
        aria-label="Usage and billing sections"
      >
        {billingTabs.map(value => (
          <button
            key={value}
            type="button"
            role="tab"
            id={id(value)}
            aria-controls="usage-panel"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
          >
            {value}
          </button>
        ))}
      </div>
      <div
        id="usage-panel"
        role="tabpanel"
        aria-labelledby={id(tab)}
        className="hc-stack"
      >
        <Billing
          api={api}
          view={tab}
          title={
            tab === 'Overview'
              ? 'This month, at a glance'
              : tab === 'Usage breakdown'
              ? 'Where the credits come from'
              : 'Budget and rate basis'
          }
        />
        {tab === 'Overview' && (
          <>
            <HistoryPanel api={api} />
            <UsageView usage={usage} resources={resources} limits={limits} />
          </>
        )}
        {tab === 'Budget & rates' && (
          <Panel
            title="Environment allocation"
            subtitle="Capacity budgets are separate from simulated billing. They are not a spending limit or a payment."
          >
            {resources.filter(resource => resource.kind === 'environment')
              .length ? (
              <div className="hc-pad hc-stack">
                {resources
                  .filter(resource => resource.kind === 'environment')
                  .map(resource => {
                    const budget = resource.spec.budget ?? limits;
                    return (
                      <section key={resource.id} className="hc-usage-env">
                        <h3>{resource.name}</h3>
                        <p>
                          {format(budget.cpuMillicores / 1000)} cores ·{' '}
                          {format(budget.memoryMiB / 1024)} GiB RAM ·{' '}
                          {format(budget.storageGiB)} GiB storage
                        </p>
                        <small>
                          {resource.spec.budget
                            ? 'Recorded environment allocation'
                            : 'Platform default environment allocation'}
                        </small>
                      </section>
                    );
                  })}
              </div>
            ) : (
              <Empty title="No environment allocation yet">
                Create an environment to see its recorded capacity budget.
              </Empty>
            )}
          </Panel>
        )}
      </div>
    </div>
  );
}

function rateCredits(value: string | undefined): string {
  if (value === undefined || !/^\d+$/.test(value)) return 'Unavailable';
  const amount = BigInt(value);
  const fraction = String(amount % 1000000000n)
    .padStart(9, '0')
    .replace(/0+$/, '')
    .padEnd(2, '0');
  return `${amount / 1000000000n}.${fraction}`;
}

function dimensionTotal(
  bill: Bill,
  key: 'cpuNanoCredits' | 'memoryNanoCredits' | 'storageNanoCredits',
) {
  if (!(bill.lines ?? []).every(line => /^\d+$/.test(line[key])))
    return undefined;
  return bill.lines
    .reduce((sum, line) => sum + BigInt(line[key]), 0n)
    .toString();
}

function BillingTotals({ bill }: { bill: Bill }) {
  return (
    <div className="hc-stats hc-billing-stats">
      <Stat
        title="Measured CPU"
        value={credits(dimensionTotal(bill, 'cpuNanoCredits'))}
        unit="credits"
        detail="Observed compute intervals"
        icon="usage"
      />
      <Stat
        title="Measured memory"
        value={credits(dimensionTotal(bill, 'memoryNanoCredits'))}
        unit="credits"
        detail="Observed memory intervals"
        icon="memory"
      />
      <Stat
        title="Reserved storage"
        value={credits(dimensionTotal(bill, 'storageNanoCredits'))}
        unit="credits"
        detail="Allocated volume capacity over time"
        icon="storage"
      />
    </div>
  );
}

export function Billing({
  api,
  path = '/billing',
  title = 'Simulated billing',
  view = 'all',
}: {
  api: CloudApi;
  path?: string;
  title?: string;
  view?: BillingView;
}) {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const load = useCallback(
    (signal: AbortSignal) =>
      api<Bill>(`${path}?month=${encodeURIComponent(month)}`, { signal }),
    [api, path, month],
  );
  const bill = usePoll(load, true, 60000);
  const breakdown = view === 'all' || view === 'Usage breakdown';
  const rates = view === 'all' || view === 'Budget & rates';
  return (
    <Panel
      title={title}
      subtitle="Demonstration estimates. There are no real charges."
      action={
        <label className="hc-month">
          Month (UTC)
          <input
            type="month"
            value={month}
            onChange={event => {
              if (/^20\d\d-(0[1-9]|1[0-2])$/.test(event.target.value))
                setMonth(event.target.value);
            }}
          />
        </label>
      }
    >
      {bill.error && (
        <Notice error>{bill.error}. Any previous estimate may be stale.</Notice>
      )}
      {bill.loading && (
        <p className="hc-pad" role="status">
          Loading estimate…
        </p>
      )}
      {bill.data && (
        <>
          {view !== 'Budget & rates' && (
            <>
              <div className="hc-billtotal">
                <span className="hc-eyebrow">{month}</span>
                <strong>
                  {credits(bill.data.totalNanoCredits)}{' '}
                  <small>DEMO credits</small>
                </strong>
                <p>{bill.data.method}</p>
              </div>
              <div className="hc-pad">
                <BillingTotals bill={bill.data} />
              </div>
            </>
          )}
          {breakdown && (
            <>
              <div className="hc-pad">
                <p>
                  Recorded workspace charges are grouped by billing dimension
                  and rate version. Per-resource charge attribution and raw
                  billable unit totals are not provided by the current
                  accounting API.
                </p>
              </div>
              <div className="hc-tablewrap">
                <table aria-label="Simulated billing breakdown">
                  <thead>
                    <tr>
                      <th>Billing dimension</th>
                      <th>Rate version</th>
                      <th>Credits</th>
                      <th>Recorded rate</th>
                      <th>Observation coverage</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(bill.data.lines ?? []).flatMap(line => {
                      const rate =
                        bill.data!.rates?.find(
                          item => item.version === line.rate_version,
                        )?.card ??
                        (bill.data!.currentRate?.version === line.rate_version
                          ? bill.data!.currentRate
                          : undefined);
                      return (
                        [
                          [
                            'Measured CPU',
                            line.cpuNanoCredits,
                            rate?.cpu.nanoCredits,
                            'core-hour',
                          ],
                          [
                            'Measured memory',
                            line.memoryNanoCredits,
                            rate?.memory.nanoCredits,
                            'GiB-hour',
                          ],
                          [
                            'Reserved storage',
                            line.storageNanoCredits,
                            rate?.storage.nanoCredits,
                            'allocated GiB-hour',
                          ],
                        ] as const
                      ).map(([label, amount, price, unit]) => (
                        <tr key={`${line.rate_version}-${label}`}>
                          <td>{label}</td>
                          <td>{line.rate_version}</td>
                          <td>{credits(amount)}</td>
                          <td>
                            {price === undefined
                              ? 'Unavailable'
                              : `${rateCredits(price)} / ${unit}`}
                          </td>
                          <td>
                            {format(numeric(line.environmentCoverageMs, 60000))}{' '}
                            environment-min
                          </td>
                        </tr>
                      ));
                    })}
                  </tbody>
                </table>
              </div>
              {!bill.data.lines?.length && (
                <p className="hc-pad">
                  No billable measured intervals this month. This is not proof
                  of zero resource usage.
                </p>
              )}
              <div className="hc-pad hc-billnotes">
                <p>
                  Coverage is the sum of observed environment time, shared by
                  the dimensions in each rate version. Do not add repeated
                  coverage cells. The period total includes all recorded
                  dimensions.
                </p>
              </div>
            </>
          )}
          {rates && (
            <div className="hc-pad hc-billnotes">
              <h3>Rates and accounting rules</h3>
              {bill.data.currentRate && (
                <section className="hc-usage-env">
                  <h3>Current rate · {bill.data.currentRate.version}</h3>
                  <p>
                    CPU: {rateCredits(bill.data.currentRate.cpu.nanoCredits)} /
                    core-hour
                  </p>
                  <p>
                    Memory:{' '}
                    {rateCredits(bill.data.currentRate.memory.nanoCredits)} /
                    GiB-hour
                  </p>
                  <p>
                    Storage:{' '}
                    {rateCredits(bill.data.currentRate.storage.nanoCredits)} /
                    allocated GiB-hour
                  </p>
                </section>
              )}
              {(bill.data.rates ?? []).map(rate => (
                <details key={rate.version}>
                  <summary>Recorded rate · {rate.version}</summary>
                  <div>
                    <p>
                      CPU: {rateCredits(rate.card.cpu.nanoCredits)} / core-hour
                    </p>
                    <p>
                      Memory: {rateCredits(rate.card.memory.nanoCredits)} /
                      GiB-hour
                    </p>
                    <p>
                      Storage: {rateCredits(rate.card.storage.nanoCredits)} /
                      allocated GiB-hour
                    </p>
                  </div>
                </details>
              ))}
              <p>
                Historical estimates retain their original rate. Current rates
                do not reprice earlier observations.
              </p>
              {view === 'Budget & rates' && (
                <p>
                  A configurable monthly spending budget is not connected to
                  this view. Environment capacity allocations are listed below.
                </p>
              )}
            </div>
          )}
          <div className="hc-pad hc-billnotes">
            <h3>Not included in this total</h3>
            <p>
              {bill.data.unmetered?.join(', ') ||
                'Unmetered dimensions not reported'}
              .
            </p>
            <p>
              Unavailable intervals are not billed. Unmetered is not the same as
              measured zero.
            </p>
          </div>
        </>
      )}
    </Panel>
  );
}
export function ObservationChart({
  stamp,
  cpu,
  memory,
  stale = false,
  history,
  title = 'Resource observations',
  subtitle = 'Observed in this browser session; not historical monitoring.',
}: {
  history?: { time: string; cpu: number | null; memory: number | null }[];
  title?: string;
  subtitle?: string;
  stamp?: string;
  cpu: number | null;
  memory: number | null;
  stale?: boolean;
}) {
  const [points, setPoints] = useState<
    { time: string; cpu: number | null; memory: number | null }[]
  >([]);
  const [series, setSeries] = useState<'cpu' | 'memory'>('cpu');
  const [width, setWidth] = useState(420);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!stamp || stale || (cpu === null && memory === null)) return;
    setPoints(previous =>
      previous.some(p => p.time === stamp)
        ? previous
        : [...previous, { time: stamp, cpu, memory }].slice(-60),
    );
  }, [stamp, cpu, memory, stale]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(entries =>
      setWidth(Math.max(240, entries[0].contentRect.width)),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const displayed = history ?? points;
  const plotted = displayed.map((p, i) => ({
    value: p[series],
    index: i,
    time: p.time,
  }));
  const observed = plotted.filter(
    (p): p is typeof p & { value: number } => p.value !== null,
  );
  const max = Math.max(100, ...observed.map(p => p.value));
  const left = 42,
    right = width - 16,
    top = 14,
    bottom = 128;
  const x = (i: number) =>
    displayed.length < 2
      ? (left + right) / 2
      : left + (i / (displayed.length - 1)) * (right - left);
  const y = (value: number) => bottom - (value / max) * (bottom - top);
  // Break paths at unavailable observations rather than implying continuity through missing data.
  let drawing = false;
  const segments = plotted
    .map(p => {
      if (p.value === null) {
        drawing = false;
        return '';
      }
      const command = drawing ? 'L' : 'M';
      drawing = true;
      return `${command}${x(p.index)},${y(p.value)}`;
    })
    .join(' ');
  return (
    <Panel
      title={title}
      subtitle={subtitle}
      action={
        <div className="hc-segments">
          {(['cpu', 'memory'] as const).map(key => (
            <button
              key={key}
              type="button"
              aria-pressed={series === key}
              onClick={() => setSeries(key)}
            >
              {key === 'cpu' ? 'CPU' : 'Memory'}
            </button>
          ))}
        </div>
      }
    >
      <div className="hc-chart" ref={ref}>
        {!observed.length ? (
          <Empty title="Waiting for telemetry">
            A chart appears when measured utilization is available.
          </Empty>
        ) : (
          <>
            <div className="hc-chartvalue">
              {format(observed[observed.length - 1].value)}
              <small>% of allocation</small>
            </div>
            <svg
              width="100%"
              height="164"
              viewBox={`0 0 ${width} 164`}
              role="img"
              aria-label={`${
                series === 'cpu' ? 'CPU' : 'Memory'
              } utilization, ${observed.length} observed samples`}
            >
              <title>
                Observed utilization (%) over time; gaps indicate missing
                measurements
              </title>
              {[0, max / 2, max].map(v => (
                <g key={v}>
                  <line
                    className="hc-chartgrid"
                    x1={left}
                    x2={right}
                    y1={y(v)}
                    y2={y(v)}
                  />
                  <text x={4} y={y(v) + 4}>
                    {format(v, 0)}%
                  </text>
                </g>
              ))}
              <path className="hc-chartline" d={segments} />
              {observed.map(p => (
                <circle
                  key={p.time}
                  cx={x(p.index)}
                  cy={y(p.value)}
                  r={observed.length === 1 ? 4 : 2}
                >
                  <title>
                    {date(p.time)}: {format(p.value)}%
                  </title>
                </circle>
              ))}
              <text x={left} y={155}>
                {new Date(displayed[0].time).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </text>
              <text x={right} y={155} textAnchor="end">
                {displayed.length > 1
                  ? new Date(
                      displayed[displayed.length - 1].time,
                    ).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : 'First observation'}
              </text>
            </svg>
          </>
        )}
      </div>
    </Panel>
  );
}

export function HistoryPanel({
  api,
  admin = false,
}: {
  api: CloudApi;
  admin?: boolean;
}) {
  const [window, setWindow] = useState('1h');
  const load = useCallback(
    (signal: AbortSignal) =>
      api<History>(
        `${admin ? '/admin/history' : '/usage/history'}?window=${window}`,
        { signal },
      ),
    [api, admin, window],
  );
  const history = usePoll(load, true, 60000);
  const points = (history.data?.points ?? []).map(p => ({
    time: p.time,
    cpu: percentage(numeric(p.cpuNanoCores), numeric(p.cpuLimitNano)),
    memory: percentage(numeric(p.memoryBytes), numeric(p.memoryLimitBytes)),
  }));
  return (
    <section
      aria-label={
        admin ? 'Platform utilization history' : 'Workspace utilization history'
      }
    >
      <div className="hc-history-toolbar">
        <label>
          History window{' '}
          <select value={window} onChange={e => setWindow(e.target.value)}>
            <option value="1h">Last hour</option>
            <option value="6h">Last 6 hours</option>
            <option value="24h">Last 24 hours</option>
          </select>
        </label>
        <span className="hc-muted">
          5-minute averages · stored on the platform
        </span>
        <Button icon="refresh" onClick={history.refresh}>
          Refresh history
        </Button>
      </div>
      {history.error && (
        <Notice error>{history.error}. History may be stale.</Notice>
      )}
      {history.loading && <p role="status">Loading stored observations…</p>}
      <ObservationChart
        cpu={null}
        memory={null}
        history={points}
        title={
          admin
            ? 'Platform utilization history'
            : 'Workspace utilization history'
        }
        subtitle="Observed samples persist across reloads. Missing intervals stay as gaps; no measurements are invented."
      />
      <p className="hc-muted hc-history-caption">
        {history.data?.allocation ?? 'Allocation basis unavailable'} ·{' '}
        {admin
          ? 'Node observations retained for 7 days.'
          : 'History covers currently active environments.'}{' '}
        Last fetched {date(history.updated)}.
      </p>
    </section>
  );
}
