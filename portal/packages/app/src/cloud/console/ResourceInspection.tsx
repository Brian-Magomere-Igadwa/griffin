import { ReactNode, useCallback, useId, useState } from 'react';
import { CloudApi, Limits, Operation, Resource, Usage } from './types';
import { Badge, Button, Notice, Panel } from './ui';
import { usePoll } from './api';
import { Diagnostics } from './Diagnostics';
import { OperationProgress } from './OperationProgress';
import { UsageView } from './Metering';

const tabs = ['Overview', 'Metrics', 'Logs', 'Settings'] as const;

function ResourceMetrics({
  resource,
  api,
  resources,
  limits,
}: {
  resource: Resource;
  api: CloudApi;
  resources: Resource[];
  limits: Limits;
}) {
  const load = useCallback(
    (signal: AbortSignal) => api<Usage>('/usage', { signal }),
    [api],
  );
  const usage = usePoll(load, true, 30000);
  const environmentId =
    resource.kind === 'environment' ? resource.id : resource.environment_id;
  const environment = resources.find(
    item => item.kind === 'environment' && item.id === environmentId,
  );
  const scopedUsage = usage.data && {
    samples: usage.data.samples.filter(
      sample => sample.environmentId === environmentId,
    ),
  };
  return (
    <div className="hc-stack">
      <Notice>
        These are environment totals, including other workloads and the
        environment control plane. They are not measurements of this individual
        resource. Storage represents allocated capacity.
      </Notice>
      <Button icon="refresh" onClick={usage.refresh} disabled={usage.loading}>
        Refresh metrics
      </Button>
      {usage.error && (
        <Notice error>
          {usage.error}. Retained measurements may be stale.
        </Notice>
      )}
      {usage.loading && <p role="status">Loading environment measurements…</p>}
      {environment ? (
        <UsageView
          usage={scopedUsage}
          resources={[environment]}
          limits={limits}
        />
      ) : (
        <Notice>
          No owned environment is available for these measurements.
        </Notice>
      )}
    </div>
  );
}

export function ResourceInspection({
  resource,
  api,
  resources,
  operations,
  canReadLogs,
  actions,
  environmentContents,
  limits,
}: {
  resource: Resource;
  api: CloudApi;
  resources: Resource[];
  operations: Operation[];
  canReadLogs: boolean;
  actions: ReactNode;
  environmentContents?: ReactNode;
  limits: Limits;
}) {
  const prefix = useId();
  const [tab, setTab] = useState<(typeof tabs)[number]>('Overview');
  const latest = operations
    .filter(operation => operation.resource_id === resource.id)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  const details = (
    <dl className="hc-details">
      <div>
        <dt>Resource ID</dt>
        <dd>{resource.id}</dd>
      </div>
      <div>
        <dt>Environment</dt>
        <dd>
          {resources.find(item => item.id === resource.environment_id)?.name ??
            resource.environment_id ??
            'Top-level environment'}
        </dd>
      </div>
      {resource.spec.image && (
        <div>
          <dt>Container image</dt>
          <dd>{resource.spec.image}</dd>
        </div>
      )}
      {resource.spec.port && (
        <div>
          <dt>HTTP port</dt>
          <dd>{resource.spec.port}</dd>
        </div>
      )}
      {resource.spec.engine && (
        <div>
          <dt>Service engine</dt>
          <dd>{resource.spec.engine}</dd>
        </div>
      )}
      {resource.spec.budget && (
        <div>
          <dt>Recorded environment allocation</dt>
          <dd>
            {resource.spec.budget.cpuMillicores} mCPU ·{' '}
            {resource.spec.budget.memoryMiB} MiB RAM ·{' '}
            {resource.spec.budget.storageGiB} GiB storage
          </dd>
        </div>
      )}
    </dl>
  );
  return (
    <div className="hc-stack hc-resource-inspection">
      <div
        className="hc-tabs hc-resource-tabs"
        role="tablist"
        aria-label="Resource sections"
      >
        {tabs.map(value => (
          <button
            key={value}
            id={`${prefix}-${value}`}
            aria-controls={`${prefix}-panel`}
            role="tab"
            type="button"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
          >
            {value}
          </button>
        ))}
      </div>
      <div
        id={`${prefix}-panel`}
        role="tabpanel"
        aria-labelledby={`${prefix}-${tab}`}
        className="hc-stack hc-resource-tabpanel"
      >
        {tab === 'Overview' && (
          <>
            <Panel
              title={resource.name}
              subtitle={resource.kind}
              action={actions}
            >
              <div className="hc-pad">
                <Badge value={resource.phase} />
                {resource.status_message && <p>{resource.status_message}</p>}
                {details}
              </div>
            </Panel>
            {latest && (
              <OperationProgress operation={latest} resource={resource} />
            )}
            <Diagnostics
              resource={resource}
              api={api}
              view="health"
              canReadLogs={canReadLogs}
            />
            {environmentContents}
          </>
        )}
        {tab === 'Metrics' && (
          <ResourceMetrics
            resource={resource}
            api={api}
            resources={resources}
            limits={limits}
          />
        )}
        {tab === 'Logs' &&
          (resource.kind === 'environment' ? (
            <Notice>
              Open an application or service to inspect its owned workload logs.
            </Notice>
          ) : !canReadLogs ? (
            <Notice>Your workspace role cannot read workload logs.</Notice>
          ) : (
            <Diagnostics
              resource={resource}
              api={api}
              view="logs"
              canReadLogs
            />
          ))}
        {tab === 'Settings' && (
          <Panel
            title="Resource configuration"
            subtitle="Recorded specification and the actions available to your current role."
            action={actions}
          >
            <div className="hc-pad">
              {details}
              <Notice>
                Resource changes are checked against current ownership and
                capacity by the server.
              </Notice>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
