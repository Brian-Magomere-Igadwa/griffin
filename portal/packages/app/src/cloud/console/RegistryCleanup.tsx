import { useState } from 'react';
import type { CloudApi } from './types';
import { Button, Notice, Panel } from './ui';
type Preview = {
  repository: string;
  previewId: string;
  policy: string;
  blockers: string[];
  candidates: { digest: string; pushedAt: string; size: number }[];
  note: string;
};
export function RegistryCleanup({
  api,
  repositories,
}: {
  api: CloudApi;
  repositories: { name: string }[];
}) {
  const [repository, setRepository] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const chosen = repository || repositories[0]?.name || '';
  async function run(apply: boolean) {
    setBusy(true);
    setError('');
    setResult('');
    try {
      if (apply && preview) {
        const response = await api<{ deleted: string[] }>('/registry/cleanup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            repository: preview.repository,
            previewId: preview.previewId,
            confirm: 'DELETE_UNTAGGED_IMAGES',
          }),
        });
        setResult(
          `${response.deleted.length} untagged artifacts removed. Registry garbage collection is separate.`,
        );
        setPreview(null);
      } else {
        setPreview(
          await api<Preview>(
            '/registry/cleanup?repository=' + encodeURIComponent(chosen),
          ),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Registry cleanup failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel
      title="Image retention and cleanup"
      subtitle="Preview first · tagged releases are retained"
    >
      <p>
        Keep every tagged image, the newest 10 artifacts and everything younger
        than 7 days. Cleanup checks owned environment workloads and blocks
        deletion if inventory is incomplete or custom controllers could hide
        image references.
      </p>
      {error && <Notice error>{error}</Notice>}
      {result && <Notice>{result}</Notice>}
      {!repositories.length ? (
        <p>Push images before reviewing retention.</p>
      ) : (
        <>
          <label>
            Cleanup repository
            <select
              value={chosen}
              onChange={e => {
                setRepository(e.target.value);
                setPreview(null);
              }}
            >
              {repositories.map(r => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <Button disabled={busy} onClick={() => run(false)}>
            Preview untagged cleanup
          </Button>
          {preview && (
            <>
              <p>
                {preview.candidates.length} old untagged artifacts qualify
                before safety blockers. Tagged releases are retained.
              </p>
              {preview.blockers.map(b => (
                <Notice key={b} error>
                  {b}
                </Notice>
              ))}
              {preview.candidates.length > 0 && (
                <ul>
                  {preview.candidates.slice(0, 20).map(c => (
                    <li key={c.digest}>
                      <code>{c.digest}</code> · pushed{' '}
                      {new Date(c.pushedAt).toLocaleDateString()}
                    </li>
                  ))}
                </ul>
              )}
              <p>
                {preview.note} This removes up to 20 artifacts per confirmation.
                Removal is permanent; keep recovery copies.
              </p>
              <Button
                danger
                disabled={
                  busy ||
                  !!preview.blockers.length ||
                  !preview.candidates.length
                }
                onClick={() => run(true)}
              >
                Confirm removal of untagged artifacts
              </Button>
            </>
          )}
        </>
      )}
    </Panel>
  );
}
