import { useCallback, useState } from 'react';
import type { CloudApi } from './types';
import { usePoll } from './api';
import { Panel, Button, Notice, Badge } from './ui';
type Image = {
  digest: string;
  tags: string[];
  scan: {
    status: string;
    severity: string | null;
    total: number | null;
    counts: Record<string, number>;
    finishedAt: string | null;
  };
};
type Finding = {
  id: string;
  severity: string;
  package: string;
  version: string;
  fixVersion: string;
};
export function RegistryImages({
  api,
  repositories,
}: {
  api: CloudApi;
  repositories: { name: string }[];
}) {
  const [choice, setChoice] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [report, setReport] = useState<{
      digest: string;
      total: number;
      findings: Finding[];
    } | null>(null);
  const repository = choice || repositories[0]?.name || '';
  const load = useCallback(
    (signal: AbortSignal) =>
      api<{ artifacts: Image[]; policy: string }>(
        '/registry/artifacts?repository=' + encodeURIComponent(repository),
        { signal },
      ),
    [api, repository],
  );
  const state = usePoll(load, !!repository, 15000);
  async function scan(digest: string) {
    setBusy(true);
    setError('');
    try {
      await api('/registry/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repository, digest }),
      });
      state.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Scan could not start');
    } finally {
      setBusy(false);
    }
  }
  async function findings(digest: string) {
    setBusy(true);
    setError('');
    try {
      const result = await api<{ total: number; findings: Finding[] }>(
        '/registry/findings?repository=' +
          encodeURIComponent(repository) +
          '&digest=' +
          encodeURIComponent(digest),
      );
      setReport({ digest, ...result });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Findings unavailable');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel
      title="Image vulnerability scans"
      subtitle="Advisory policy · scans do not block deployments · one platform scan request per minute"
    >
      {(error || state.error) && <Notice error>{error || state.error}</Notice>}
      {!repositories.length ? (
        <p>Push an image to inspect and scan it here.</p>
      ) : (
        <>
          <label>
            Image repository
            <select
              value={repository}
              onChange={e => {
                setChoice(e.target.value);
                setReport(null);
              }}
            >
              {repositories.map(r => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <p>
            Latest 20 artifacts. An unscanned, pending or failed image is not a
            clean result. Scan results describe the database used at scan time.
          </p>
          <table aria-label="Private image scans">
            <thead>
              <tr>
                <th>Image</th>
                <th>Scan</th>
                <th>Findings</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {state.data?.artifacts.map(image => (
                <tr key={image.digest}>
                  <td>
                    <strong>{image.tags.join(', ') || 'Untagged'}</strong>
                    <br />
                    <code>{image.digest.slice(0, 23)}…</code>
                  </td>
                  <td>
                    <Badge value={image.scan.status} />
                    <br />
                    {image.scan.severity ?? 'No severity reported'}
                  </td>
                  <td>{image.scan.total ?? 'Not available'}</td>
                  <td>
                    <Button
                      disabled={
                        busy ||
                        ['Pending', 'Running', 'Scheduled'].includes(
                          image.scan.status,
                        )
                      }
                      onClick={() => scan(image.digest)}
                    >
                      Scan image
                    </Button>
                    <Button
                      disabled={busy || image.scan.status !== 'Success'}
                      onClick={() => findings(image.digest)}
                    >
                      View findings
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button disabled={busy} onClick={state.refresh}>
            Refresh image scans
          </Button>
          {report && (
            <>
              <h3>Vulnerability findings</h3>
              <p>
                Showing {report.findings.length} of {report.total}. Images
                without reported findings may still contain risks outside
                scanner coverage.
              </p>
              <table aria-label="Image vulnerability findings">
                <thead>
                  <tr>
                    <th>Identifier</th>
                    <th>Severity</th>
                    <th>Package</th>
                    <th>Installed</th>
                    <th>Fix version</th>
                  </tr>
                </thead>
                <tbody>
                  {report.findings.map((f, i) => (
                    <tr key={i}>
                      <td>{f.id}</td>
                      <td>{f.severity}</td>
                      <td>{f.package}</td>
                      <td>{f.version}</td>
                      <td>{f.fixVersion}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </Panel>
  );
}
