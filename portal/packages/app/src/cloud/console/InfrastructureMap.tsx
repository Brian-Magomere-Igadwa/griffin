import { useCallback } from 'react';
import { CloudApi, Resource } from './types';
import { usePoll } from './api';
import { Button, Empty, Notice, Panel } from './ui';
import { ProjectMap, Topology } from './ProjectMap';
import { date } from './model';

export function InfrastructureMap({
  api,
  resources,
  chosenEnvironment,
  chooseEnvironment,
  inspect,
}: {
  api: CloudApi;
  resources: Resource[];
  chosenEnvironment: string | null;
  chooseEnvironment: (id: string) => void;
  inspect: (resource: Resource) => void;
}) {
  const environments = resources.filter(r => r.kind === 'environment');
  const environment =
    environments.find(r => r.id === chosenEnvironment) ?? environments[0];
  return (
    <div className="hc-stack">
      <div className="hc-toolbar">
        <label>
          Environment
          <select
            aria-label="Map environment"
            value={environment?.id ?? ''}
            onChange={e => chooseEnvironment(e.target.value)}
          >
            {!environments.length && <option value="">No environments</option>}
            {environments.map(e => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
        {environment && (
          <Button onClick={() => inspect(environment)}>
            Environment details
          </Button>
        )}
      </div>
      {!environment ? (
        <Panel>
          <Empty title="Create an environment to begin">
            Its workloads, services, routes and storage will appear here.
          </Empty>
        </Panel>
      ) : environment.phase !== 'Ready' ? (
        <Panel>
          <Empty title="Waiting for a Ready environment">
            Current provisioning state: {environment.phase}. The live map
            queries your environment API once it is Ready.
          </Empty>
        </Panel>
      ) : (
        <ObservedMap
          key={environment.id}
          api={api}
          environment={environment}
          resources={resources}
          inspect={inspect}
        />
      )}
    </div>
  );
}
function ObservedMap({
  api,
  environment,
  resources,
  inspect,
}: {
  api: CloudApi;
  environment: Resource;
  resources: Resource[];
  inspect: (r: Resource) => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      api<{ environmentId: string; checkedAt: string; topology: Topology }>(
        `/environments/${encodeURIComponent(environment.id)}/workloads`,
        { signal },
      ),
    [api, environment.id],
  );
  const state = usePoll(load, true, 30000);
  const valid = state.data?.environmentId === environment.id;
  return (
    <div className="hc-stack">
      <div className="hc-row hc-between">
        <span className="hc-muted">
          {environment.name} ·{' '}
          {state.loading
            ? 'Refreshing observations…'
            : `Observed ${date(
                valid ? state.data?.checkedAt : undefined,
              )}`}{' '}
          · refreshes every 30 seconds
        </span>
        <Button icon="refresh" disabled={state.loading} onClick={state.refresh}>
          Refresh map
        </Button>
      </div>
      {state.error && (
        <Notice error>
          {state.error}.{' '}
          {valid
            ? 'The retained map may be stale.'
            : 'The live environment could not be observed. No connections have been invented.'}
        </Notice>
      )}
      {state.loading && !valid && (
        <p role="status">
          Discovering owned workloads, service selectors and storage…
        </p>
      )}
      {valid && state.data && (
        <ProjectMap
          topology={state.data.topology}
          resources={resources.filter(r => r.environment_id === environment.id)}
          inspect={inspect}
        />
      )}
    </div>
  );
}
