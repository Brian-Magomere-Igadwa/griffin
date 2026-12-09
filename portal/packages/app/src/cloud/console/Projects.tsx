import { ProjectMap, type Topology } from './ProjectMap';
import { GitDeployments } from './GitDeployments';
import { useCallback, useEffect, useState } from 'react';
import { CloudApi, Resource } from './types';
import { usePoll } from './api';
import { Button, Empty, Notice, Panel } from './ui';
type Inventory = {
  topology?: Topology;
  checkedAt: string;
  objects: {
    kind: string;
    name: string;
    namespace: string;
    source: string;
    state: string;
    images: string[];
    storage: string | null;
    ports: string[];
  }[];
};
export function Projects({
  api,
  resources,
  owner = false,
}: {
  api: CloudApi;
  resources: Resource[];
  owner?: boolean;
}) {
  const environments = resources.filter(
    r => r.kind === 'environment' && r.phase === 'Ready',
  );
  const [tab, setTab] = useState('Connected projects');
  useEffect(() => {
    const connect = () => setTab('Deploy with Git');
    window.addEventListener('griffin:connect-project', connect);
    return () => window.removeEventListener('griffin:connect-project', connect);
  }, []);
  const [chosen, setChosen] = useState(''),
    [query, setQuery] = useState('');
  const environment =
    environments.find(e => e.id === chosen)?.id ?? environments[0]?.id;
  const load = useCallback(
    (signal: AbortSignal) =>
      api<Inventory>(`/environments/${environment}/workloads`, { signal }),
    [api, environment],
  );
  const state = usePoll(load, Boolean(environment), 30000);
  const objects = (state.data?.objects ?? []).filter(o =>
    `${o.kind} ${o.namespace} ${o.name}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <div className="hc-stack">
      <div className="hc-tabs" role="tablist" aria-label="Project sections">
        {['Connected projects', 'Deploy with Git', 'Use manifests or Helm'].map(
          name => (
            <button
              key={name}
              role="tab"
              id={`project-tab-${name.replace(/ /g, '-')}`}
              aria-selected={tab === name}
              aria-controls="project-tabpanel"
              onClick={() => setTab(name)}
            >
              {name}
            </button>
          ),
        )}
      </div>
      <div
        id="project-tabpanel"
        role="tabpanel"
        aria-labelledby={`project-tab-${tab.replace(/ /g, '-')}`}
        className="hc-stack"
      >
        {tab === 'Connected projects' && (
          <Notice>
            <strong>A canvas for different projects.</strong>
            <p>
              Deploy compatible manifests, Helm charts or Git projects. Managed
              templates are a starting point, not the only path. Inventory below
              is observed, not an adoption or deletion control.
            </p>
          </Notice>
        )}
        {tab !== 'Use manifests or Helm' && (
          <GitDeployments
            api={api}
            resources={resources}
            owner={owner}
            section={tab === 'Deploy with Git' ? 'setup' : 'overview'}
          />
        )}
        {tab === 'Use manifests or Helm' && (
          <>
            <Panel
              title="Your familiar tools, your own environment."
              subtitle="See workloads deployed with kubectl, Helm or your own delivery tools, alongside console-managed resources."
            >
              <p>
                Download your environment kubeconfig from Environments. It
                controls that virtual environment only. Apply compatible
                manifests or Helm charts within your quotas; platform security
                and network policies still apply.
              </p>
              <a
                href="https://github.com/Brian-Magomere-Igadwa/griffin/blob/main/SETUP.md#deploy-a-project"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open manifests &amp; Helm guide ↗
              </a>
              <p>
                External workloads are observed here; this page does not adopt
                or delete them. Database engines outside the managed catalog are
                self-operated. Cloud-specific IAM, load balancers and managed
                service definitions require environment-specific configuration.
              </p>
            </Panel>
            <Panel title="Apply inside your environment">
              <p>
                Select the downloaded environment kubeconfig explicitly for both
                tools:
              </p>
              <pre>{`kubectl --kubeconfig ./my-environment.yaml apply -f ./deploy

helm --kubeconfig ./my-environment.yaml upgrade --install my-project ./chart --namespace my-project --create-namespace`}</pre>
              <Notice>
                These commands are examples, not executed by this page. Inspect
                your files and chart dependencies first. Never supply
                physical-cluster administrator credentials.
              </Notice>
            </Panel>
          </>
        )}
        {tab === 'Connected projects' && (
          <>
            {state.error && (
              <Notice error>
                {state.error}. Previous observations may be stale.
              </Notice>
            )}
            {state.data?.topology && (
              <ProjectMap topology={state.data.topology} />
            )}
            <Panel
              title="Observed project resources"
              action={
                <Button disabled={!environment} onClick={state.refresh}>
                  Refresh inventory
                </Button>
              }
            >
              {!environments.length ? (
                <Empty title="Create an environment first">
                  A Ready environment provides your own Kubernetes workspace.
                </Empty>
              ) : (
                <>
                  <div className="hc-toolbar">
                    <label>
                      Environment
                      <select
                        value={environment}
                        onChange={e => setChosen(e.target.value)}
                      >
                        {environments.map(e => (
                          <option key={e.id} value={e.id}>
                            {e.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Filter resources
                      <input
                        value={query}
                        onChange={e => setQuery(e.target.value)}
                        placeholder="Kind, namespace or name"
                      />
                    </label>
                  </div>
                  {state.loading && (
                    <p role="status">Loading observed resources…</p>
                  )}
                  <div className="hc-tablewrap">
                    <table aria-label="Project resources">
                      <thead>
                        <tr>
                          <th>Resource</th>
                          <th>Namespace</th>
                          <th>Origin hint</th>
                          <th>State</th>
                          <th>Image / storage / ports</th>
                        </tr>
                      </thead>
                      <tbody>
                        {objects.map(o => (
                          <tr
                            key={`${environment}/${o.kind}/${o.namespace}/${o.name}`}
                          >
                            <td>
                              {o.name}
                              <small>{o.kind}</small>
                            </td>
                            <td>{o.namespace}</td>
                            <td>{o.source}</td>
                            <td>{o.state}</td>
                            <td className="hc-wrap">
                              {o.images.join(', ') ||
                                o.storage ||
                                o.ports.join(', ') ||
                                '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {!objects.length && !state.loading && !state.error && (
                    <Empty title="No matching resources">
                      Deploy a project or adjust the filter.
                    </Empty>
                  )}
                </>
              )}
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}
