import { useCallback, useEffect, useState, useRef } from 'react';
import { CloudApi, Resource } from './types';
import { usePoll } from './api';
import { Button, Empty, Icon, Notice, Panel } from './ui';
import { RunnerArtifacts } from './RunnerArtifacts';
import { date, format } from './model';
type Buckets = {
  maxUploadBytes: number;
  buckets: { name: string; createdAt: string }[];
};
type Objects = {
  cursor: string | null;
  objects: { key: string; size: number; modifiedAt: string; etag: string }[];
};
export function Artifacts({
  api,
  resources,
  owner,
}: {
  api: CloudApi;
  resources: Resource[];
  owner: boolean;
}) {
  const services = resources.filter(
    r => r.kind === 'service' && r.spec.engine === 's3' && r.phase === 'Ready',
  );
  const [tab, setTab] = useState('Buckets');
  const [target, setTarget] = useState('');
  const selected = services.some(s => s.id === target)
    ? target
    : services[0]?.id ?? '';
  const [bucket, setBucket] = useState('');
  const [newBucket, setNewBucket] = useState('');
  const [prefix, setPrefix] = useState('');
  const [filter, setFilter] = useState('');
  const [cursor, setCursor] = useState('');
  const [file, setFile] = useState<File>();
  const fileInput = useRef<HTMLInputElement>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [deleting, setDeleting] = useState('');
  useEffect(() => {
    setBucket('');
    setCursor('');
    setFile(undefined);
    setKey('');
    setDeleting('');
    setMessage('');
    setError('');
    setFilter('');
    setPrefix('');
  }, [selected]);
  const base = `/services/${encodeURIComponent(selected)}/artifacts`;
  const loadBuckets = useCallback(
    (signal: AbortSignal) => api<Buckets>(`${base}/buckets`, { signal }),
    [api, base],
  );
  const buckets = usePoll(loadBuckets, owner && Boolean(selected), 60000);
  const activeBucket = buckets.data?.buckets.some(b => b.name === bucket)
    ? bucket
    : buckets.data?.buckets[0]?.name ?? '';
  const loadObjects = useCallback(
    (signal: AbortSignal) =>
      api<Objects>(
        `${base}/objects?${new URLSearchParams({
          bucket: activeBucket,
          prefix: filter,
          ...(cursor ? { cursor } : {}),
        })}`,
        { signal },
      ),
    [api, base, activeBucket, filter, cursor],
  );
  const objects = usePoll(
    loadObjects,
    owner && tab === 'Recent files' && Boolean(activeBucket),
    60000,
  );
  const loadRunners = useCallback(
    (signal: AbortSignal) =>
      api<{ pool: { state: string } | null }>('/runners', { signal }),
    [api],
  );
  const runners = usePoll(loadRunners, owner && tab === 'CI publishing', 30000);
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Artifact operation failed');
    } finally {
      setBusy(false);
    }
  };
  const objectPath = (objectKey: string) =>
    `${base}/object?${new URLSearchParams({
      bucket: activeBucket,
      key: objectKey,
    })}`;
  if (!owner)
    return (
      <Notice>
        Workspace owners can browse artifacts. Developers can consume S3 from
        their environment workloads using credentials supplied by the owner.
      </Notice>
    );
  return (
    <div className="hc-stack hc-artifacts">
      <div className="hc-tabs" role="tablist" aria-label="Artifact sections">
        {['Buckets', 'Recent files', 'CI publishing'].map(name => (
          <button
            role="tab"
            key={name}
            id={`artifacts-tab-${name.split(' ')[0]}`}
            aria-selected={tab === name}
            aria-controls="artifacts-section"
            onClick={() => {
              setTab(name);
              setDeleting('');
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div
        id="artifacts-section"
        role="tabpanel"
        aria-labelledby={`artifacts-tab-${tab.split(' ')[0]}`}
        className="hc-stack"
      >
        {tab === 'CI publishing' ? (
          <>
            {runners.error && <Notice error>{runners.error}</Notice>}
            {runners.loading ? (
              <p role="status">Checking runner authorization…</p>
            ) : (
              <RunnerArtifacts
                api={api}
                active={runners.data?.pool?.state === 'Active'}
              />
            )}
          </>
        ) : (
          <Panel
            title={tab === 'Buckets' ? 'Your private buckets' : 'Recent files'}
            subtitle="Your private S3 storage, connected to the console. Browser transfers are limited to 8 MiB per file; use an S3 client inside the environment for larger files."
          >
            <div className="hc-pad">
              {!services.length ? (
                <Empty title="Create an S3 service first">
                  Add S3 from the service library, then return here when it is
                  Ready.
                </Empty>
              ) : (
                <>
                  <div className="hc-logcontrols">
                    <label>
                      S3 service
                      <select
                        value={selected}
                        disabled={busy}
                        onChange={e => setTarget(e.target.value)}
                      >
                        {services.map(s => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Bucket
                      <select
                        value={activeBucket}
                        disabled={busy}
                        onChange={e => {
                          setBucket(e.target.value);
                          setCursor('');
                          setDeleting('');
                        }}
                      >
                        {buckets.data?.buckets.map(b => (
                          <option key={b.name} value={b.name}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Button
                      icon="refresh"
                      onClick={() => {
                        buckets.refresh();
                        objects.refresh();
                      }}
                      disabled={busy}
                    >
                      Refresh files
                    </Button>
                  </div>
                  {error && <Notice error>{error}</Notice>}
                  {message && <p role="status">{message}</p>}
                  {buckets.error && <Notice error>{buckets.error}</Notice>}
                  {tab === 'Buckets' && (
                    <>
                      <div className="hc-bucket-grid">
                        {buckets.data?.buckets.map(item => (
                          <button
                            key={item.name}
                            className="hc-bucket-card"
                            onClick={() => {
                              setBucket(item.name);
                              setCursor('');
                              setTab('Recent files');
                            }}
                          >
                            <span className="hc-tileicon">
                              <Icon name="storage" />
                            </span>
                            <span>
                              <strong>{item.name}</strong>
                              <small>Created {date(item.createdAt)}</small>
                            </span>
                            <Icon name="arrow" />
                          </button>
                        ))}
                      </div>
                      {buckets.data && !buckets.data.buckets.length && (
                        <Empty title="A place for your build outputs">
                          Create a private bucket for files and CI artifacts.
                        </Empty>
                      )}
                      <form
                        className="hc-logcontrols hc-artifact-create"
                        onSubmit={e => {
                          e.preventDefault();
                          run(async () => {
                            await api(`${base}/buckets`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ bucket: newBucket }),
                            });
                            setBucket(newBucket);
                            setNewBucket('');
                            buckets.refresh();
                            setMessage('Bucket created.');
                          });
                        }}
                      >
                        <label>
                          New bucket name
                          <input
                            value={newBucket}
                            minLength={3}
                            maxLength={63}
                            pattern="[a-z0-9][a-z0-9-]{1,61}[a-z0-9]"
                            required
                            disabled={busy}
                            onChange={e => setNewBucket(e.target.value)}
                          />
                        </label>
                        <Button type="submit" disabled={busy || !newBucket}>
                          Create bucket
                        </Button>
                      </form>
                    </>
                  )}
                  {tab === 'Recent files' && !activeBucket && (
                    <Empty title="Create a bucket first">
                      Add a bucket in the Buckets tab, then upload files here.
                    </Empty>
                  )}
                  {tab === 'Recent files' && activeBucket && (
                    <>
                      <p className="hc-muted">
                        Files in the selected bucket, ordered by object key.
                        Choose a bucket or filter by prefix to narrow this view.
                      </p>
                      <details className="hc-artifact-upload">
                        <summary>Upload a file</summary>
                        <div>
                          <form
                            className="hc-logcontrols"
                            onSubmit={e => {
                              e.preventDefault();
                              run(async () => {
                                if (!file || file.size > 8388608)
                                  throw Error('Choose a file of at most 8 MiB');
                                await api(objectPath(key), {
                                  method: 'POST',
                                  headers: {
                                    'Content-Type': 'application/octet-stream',
                                  },
                                  body: file,
                                });
                                objects.refresh();
                                setMessage(`Uploaded ${key}.`);
                                setFile(undefined);
                                if (fileInput.current)
                                  fileInput.current.value = '';
                                setKey('');
                              });
                            }}
                          >
                            <label>
                              File
                              <input
                                type="file"
                                ref={fileInput}
                                disabled={busy}
                                onChange={e => {
                                  const next = e.target.files?.[0];
                                  setFile(next);
                                  setKey(next?.name ?? '');
                                }}
                              />
                            </label>
                            <label>
                              Object key
                              <input
                                value={key}
                                maxLength={1024}
                                required
                                disabled={busy}
                                onChange={e => setKey(e.target.value)}
                              />
                            </label>
                            <Button
                              type="submit"
                              disabled={busy || !file || !key}
                            >
                              Upload new file
                            </Button>
                          </form>
                          <p className="hc-muted">
                            Uploads create new keys and reject replacement of
                            existing files. No automatic expiration is
                            configured for your artifacts; delete files
                            deliberately or manage lifecycle using the S3 API.
                          </p>
                        </div>
                      </details>
                      <form
                        className="hc-logcontrols"
                        onSubmit={e => {
                          e.preventDefault();
                          setFilter(prefix);
                          setCursor('');
                          objects.refresh();
                        }}
                      >
                        <label>
                          Key prefix
                          <input
                            value={prefix}
                            maxLength={1024}
                            onChange={e => setPrefix(e.target.value)}
                          />
                        </label>
                        <Button type="submit" disabled={busy}>
                          Filter files
                        </Button>
                      </form>
                      {objects.error && (
                        <Notice error>
                          {objects.error}. Previous inventory may be stale.
                        </Notice>
                      )}
                      {objects.loading && <p role="status">Loading files…</p>}
                      <div className="hc-tablewrap">
                        <table aria-label="Stored artifacts">
                          <thead>
                            <tr>
                              <th>Object key</th>
                              <th>Size</th>
                              <th>Modified</th>
                              <th>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {objects.data?.objects.map(o => (
                              <tr key={o.key}>
                                <td className="hc-wrap">{o.key}</td>
                                <td>{format(o.size / 1024)} KiB</td>
                                <td>{date(o.modifiedAt)}</td>
                                <td>
                                  <Button
                                    icon="download"
                                    disabled={busy}
                                    onClick={() =>
                                      run(async () => {
                                        const blob = await api<Blob>(
                                          objectPath(o.key),
                                        );
                                        const url = URL.createObjectURL(blob);
                                        const link =
                                          document.createElement('a');
                                        link.href = url;
                                        link.download =
                                          o.key.split('/').pop() || 'artifact';
                                        document.body.appendChild(link);
                                        link.click();
                                        link.remove();
                                        setTimeout(
                                          () => URL.revokeObjectURL(url),
                                          1000,
                                        );
                                      })
                                    }
                                  >
                                    Download
                                  </Button>
                                  <Button
                                    danger
                                    disabled={busy}
                                    onClick={() => setDeleting(o.key)}
                                  >
                                    Delete
                                  </Button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {objects.data && !objects.data.objects.length && (
                          <Empty title="No objects in this view">
                            Upload a file or change the prefix filter.
                          </Empty>
                        )}
                      </div>
                      <div className="hc-row">
                        <Button
                          disabled={!cursor || busy}
                          onClick={() => setCursor('')}
                        >
                          First page
                        </Button>
                        <Button
                          disabled={!objects.data?.cursor || busy}
                          onClick={() => setCursor(objects.data!.cursor!)}
                        >
                          Next 100 files
                        </Button>
                      </div>
                      {deleting && (
                        <Notice>
                          <strong>Permanently delete “{deleting}”?</strong>
                          <p>
                            This removes the stored object. The console provides
                            no undo.
                          </p>
                          <Button
                            danger
                            disabled={busy}
                            onClick={() =>
                              run(async () => {
                                await api(objectPath(deleting), {
                                  method: 'DELETE',
                                });
                                setDeleting('');
                                objects.refresh();
                                setMessage('Object deleted.');
                              })
                            }
                          >
                            Confirm permanent deletion
                          </Button>
                          <Button
                            disabled={busy}
                            onClick={() => setDeleting('')}
                          >
                            Cancel
                          </Button>
                        </Notice>
                      )}
                    </>
                  )}
                  <Notice>
                    Artifacts stay on the S3 service volume. They are separate
                    from container images and GitHub Actions artifacts. Storage
                    is private to this environment; retained volumes are not a
                    backup.
                  </Notice>
                </>
              )}
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
