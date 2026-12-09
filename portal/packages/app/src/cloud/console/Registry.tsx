import { RegistryCleanup } from './RegistryCleanup';
import { RegistryImages } from './RegistryImages';
import { useCallback, useState } from 'react';
import { usePoll } from './api';
import type { CloudApi } from './types';
import { Button, Notice, Panel } from './ui';
type RegistryState = {
  enabled: boolean;
  host: string;
  project: string;
  quotaBytes?: number;
  pushCredential?: {
    revoked: boolean;
    expiresAt: number | null;
    revocationPending: boolean;
  };
  pullCredential?: { expiresAt: number | null; renewalPending: boolean };
  repositories?: { name: string; artifacts: number; pushedAt: string }[];
};
export function Registry({ api, owner }: { api: CloudApi; owner: boolean }) {
  const load = useCallback(
    (signal: AbortSignal) => api<RegistryState>('/registry', { signal }),
    [api],
  );
  const state = usePoll(load, owner, 30000);
  const [tab, setTab] = useState('Images');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState<'rotate' | 'revoke' | 'renew' | null>(
      null,
    );
  async function action(credentials: boolean) {
    setBusy(true);
    setError('');
    try {
      if (credentials) {
        const result = await api<{
          host: string;
          project: string;
          username: string;
          password: string;
        }>('/registry/credentials', { method: 'POST' });
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(result, null, 2)], {
            type: 'application/json',
          }),
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = 'homelab-registry-credentials.json';
        link.click();
        URL.revokeObjectURL(url);
      } else {
        await api('/registry', { method: 'POST' });
        state.refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Registry operation failed');
    } finally {
      setBusy(false);
    }
  }
  async function manage(action: 'rotate' | 'revoke' | 'retry' | 'renew') {
    setBusy(true);
    setError('');
    try {
      await api(
        action === 'renew'
          ? '/registry/pull-credentials/renew'
          : `/registry/push-credentials/${action}`,
        { method: 'POST' },
      );
      setConfirm(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Credential operation failed');
    } finally {
      setBusy(false);
      state.refresh();
    }
  }
  if (!owner)
    return (
      <Notice>
        Private registry setup and credentials are available to workspace
        owners.
      </Notice>
    );
  const data = state.data;
  const image = `${data?.host ?? 'registry.homelab.infra'}/${
    data?.project ?? 'YOUR_PROJECT'
  }/my-app:v1`;
  return (
    <div className="hc-stack hc-registry">
      <Notice>
        <strong>Private by default. Yours to build on.</strong>
        <p>
          Images stay in your private Harbor project. GitHub stores only the
          scoped secrets you choose to give a repository.
        </p>
      </Notice>
      <div className="hc-tabs" role="tablist" aria-label="Registry sections">
        {['Images', 'Push & pull access', 'Scanning', 'Cleanup'].map(name => (
          <button
            key={name}
            role="tab"
            id={`registry-tab-${name.split(' ')[0]}`}
            aria-selected={tab === name}
            aria-controls="registry-section"
            onClick={() => {
              setTab(name);
              setConfirm(null);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {tab !== 'Push & pull access' &&
        data?.enabled &&
        (error || state.error) && <Notice error>{error || state.error}</Notice>}
      <div
        id="registry-section"
        role="tabpanel"
        aria-labelledby={`registry-tab-${tab.split(' ')[0]}`}
        className="hc-stack"
      >
        {(tab === 'Push & pull access' || !data?.enabled) && (
          <Panel
            title="Private image registry"
            subtitle="Workspace-scoped OCI images · 1 GiB per project"
          >
            <p>
              Build images locally, push them to your private project and use
              the image address when creating an application. The console
              installs a separate pull-only credential in that application's
              environment.
            </p>
            {(error || state.error) && <Notice>{error || state.error}</Notice>}
            {!data?.enabled ? (
              <Button
                disabled={busy || state.loading}
                onClick={() => action(false)}
              >
                Enable private registry
              </Button>
            ) : (
              <>
                <p>
                  <strong>Project</strong> <code>{data.project}</code>
                </p>
                <Button
                  disabled={busy || data.pushCredential?.revoked}
                  onClick={() => action(true)}
                >
                  Download push credentials
                </Button>
                <p>
                  Push access:{' '}
                  <strong>
                    {data.pushCredential?.revoked ? 'Revoked' : 'Enabled'}
                  </strong>
                  {data.pushCredential?.expiresAt
                    ? ` · expires ${new Date(
                        data.pushCredential.expiresAt * 1000,
                      ).toLocaleDateString()}`
                    : ''}
                  . Application pull credentials are separate.
                </p>
                {data.pushCredential?.revocationPending && (
                  <Notice error>
                    An old push credential still needs remote revocation. Treat
                    it as valid until cleanup succeeds.{' '}
                    <Button disabled={busy} onClick={() => manage('retry')}>
                      Retry credential revocation
                    </Button>
                  </Notice>
                )}
                <p>
                  Application pull access
                  {data.pullCredential?.expiresAt
                    ? ` · expires ${new Date(
                        data.pullCredential.expiresAt * 1000,
                      ).toLocaleDateString()}`
                    : ''}
                  .
                </p>
                {data.pullCredential?.renewalPending && (
                  <Notice error>
                    Pull renewal is pending. Old access is retained until
                    propagation succeeds; retry renewal.
                  </Notice>
                )}
                {!confirm ? (
                  <>
                    <Button disabled={busy} onClick={() => setConfirm('renew')}>
                      {data.pullCredential?.renewalPending
                        ? 'Retry pull renewal'
                        : 'Renew application pull access'}
                    </Button>
                    <Button
                      disabled={busy || data.pushCredential?.revocationPending}
                      onClick={() => setConfirm('rotate')}
                    >
                      {data.pushCredential?.revoked
                        ? 'Create new push credential'
                        : 'Rotate push credential'}
                    </Button>
                    <Button
                      disabled={busy || data.pushCredential?.revoked}
                      onClick={() => setConfirm('revoke')}
                    >
                      Revoke push access
                    </Button>
                  </>
                ) : (
                  <Notice>
                    {confirm === 'renew'
                      ? 'Renew the pull-only credential for this private project, update owned environment credentials, then retire old access. Existing Pods are not restarted.'
                      : confirm === 'rotate'
                      ? 'Replace your project push credential. Update workstation logins and repository secrets with the new download.'
                      : 'Stop project push access and revoke the current credential.'}{' '}
                    Existing images and application pull access are retained.
                    <Button disabled={busy} onClick={() => manage(confirm)}>
                      Confirm{' '}
                      {confirm === 'renew'
                        ? 'pull renewal'
                        : confirm === 'rotate'
                        ? 'rotation'
                        : 'revocation'}
                    </Button>
                    <Button disabled={busy} onClick={() => setConfirm(null)}>
                      Cancel
                    </Button>
                  </Notice>
                )}
                <p>
                  Previously issued registry tokens can remain valid until they
                  expire. Rotation/revocation prevents new authentication with
                  the old credential.
                </p>
                <p>
                  The downloaded file grants push/pull to this project only.
                  Keep it private. Registry administrator access is separate.
                </p>
              </>
            )}
          </Panel>
        )}
        {data?.enabled && (
          <>
            {tab === 'Push & pull access' && (
              <Panel
                title="Build, push and deploy"
                subtitle="Standard Docker / OCI workflow"
              >
                <p>
                  Configure this device's household DNS and trust the local root
                  certificate first (see Deployment guide). Install jq to use
                  these commands. Download credentials above and run:
                </p>
                <pre>{`CREDENTIALS=./homelab-registry-credentials.json
jq -r .password "$CREDENTIALS" | docker login registry.homelab.infra --username "$(jq -r .username "$CREDENTIALS")" --password-stdin
docker build --platform linux/amd64 -t ${image} .
docker push ${image}`}</pre>
                <p>
                  Create an application in this workspace using{' '}
                  <code>{image}</code>. The image must support the platform's
                  non-root, read-only container contract. Building and pushing
                  uses your workstation; workspace Actions runners support the
                  private-image reference workflow. See Actions runners for
                  setup.
                </p>
              </Panel>
            )}
            {tab === 'Scanning' && (
              <RegistryImages
                api={api}
                repositories={data.repositories ?? []}
              />
            )}
            {tab === 'Cleanup' && (
              <RegistryCleanup
                api={api}
                repositories={data.repositories ?? []}
              />
            )}
            {tab === 'Images' && (
              <Panel
                title="Your repositories"
                subtitle="Live Harbor inventory · first 100 repositories"
              >
                {!data.repositories?.length ? (
                  <p>No images pushed yet.</p>
                ) : (
                  <div className="hc-tablewrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Repository</th>
                          <th>Artifacts</th>
                          <th>Last update</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.repositories.map(repo => (
                          <tr key={repo.name}>
                            <td>
                              <code>{repo.name}</code>
                            </td>
                            <td>{repo.artifacts}</td>
                            <td>{repo.pushedAt}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            )}
          </>
        )}
      </div>
    </div>
  );
}
