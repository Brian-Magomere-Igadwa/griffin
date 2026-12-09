import { useCallback, useState } from 'react';
import type { CloudApi } from './types';
import { usePoll } from './api';
import { Button, Notice, Panel } from './ui';
type State = {
  services: { id: string; name: string }[];
  target: { resource_id: string; bucket: string; git_ref: string } | null;
};
export function RunnerArtifacts({
  api,
  active,
}: {
  api: CloudApi;
  active: boolean;
}) {
  const load = useCallback(
    (signal: AbortSignal) => api<State>('/runners/artifacts', { signal }),
    [api],
  );
  const state = usePoll(load, true, 30000);
  const [serviceId, setService] = useState(''),
    [bucket, setBucket] = useState(''),
    [gitRef, setRef] = useState('refs/heads/main'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function save(remove = false) {
    setBusy(true);
    setError('');
    try {
      await api('/runners/artifacts', {
        method: remove ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(!remove
          ? { body: JSON.stringify({ serviceId, bucket, gitRef }) }
          : {}),
      });
      state.refresh();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Artifact configuration failed',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel
      title="CI artifact storage"
      subtitle="Keep build outputs in your own S3 service without putting storage passwords in GitHub."
    >
      {(error || state.error) && <Notice error>{error || state.error}</Notice>}
      {state.data?.target && (
        <>
          <p>
            Publishing enabled to <strong>{state.data.target.bucket}</strong>{' '}
            from <code>{state.data.target.git_ref}</code>. Browse these files in
            Artifacts under <code>ci/</code>.
          </p>
          <Button disabled={busy} onClick={() => save(true)}>
            Disable CI artifact publishing
          </Button>
        </>
      )}
      {!active ? (
        <Notice>
          Runner authorization must be Active before configuring publishing.
        </Notice>
      ) : (
        <>
          <label>
            Artifact S3 service
            <select
              value={serviceId}
              onChange={e => setService(e.target.value)}
            >
              <option value="">Choose a Ready S3 service</option>
              {state.data?.services.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Existing artifact bucket
            <input
              value={bucket}
              onChange={e => setBucket(e.target.value)}
              placeholder="build-artifacts"
            />
          </label>
          <label>
            Allowed Git branch ref
            <input value={gitRef} onChange={e => setRef(e.target.value)} />
          </label>
          <Button
            disabled={busy || !serviceId || !bucket || !gitRef}
            onClick={() => save()}
          >
            Save CI artifact destination
          </Button>
          <p>
            Create the bucket in Artifacts first. Uploads are at most 8 MiB
            each, scoped to this repository, branch and workflow run. Workflows
            request short-lived GitHub identity tokens; storage credentials stay
            inside Griffin.
          </p>
          <a
            href="https://github.com/Brian-Magomere-Igadwa/griffin/blob/master/examples/tenant-ci/s3-artifacts.yml"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open the S3 publishing workflow ↗
          </a>
        </>
      )}
    </Panel>
  );
}
