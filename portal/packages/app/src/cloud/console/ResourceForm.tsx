import { useEffect, useId, useRef, useState } from 'react';
import { Dialog, DialogContent } from '@material-ui/core';
import { Button, Icon, Notice } from './ui';
import { Resource, Status } from './types';
import { resourcePath } from './model';
export type FormIntent = {
  kind: 'environment' | 'application' | 'service';
  resource?: Resource;
  engine?: string;
};
export const engines = [
  ['postgresql', 'PostgreSQL', 'A private relational database.'],
  ['s3', 'Object storage', 'S3-compatible storage for your files.'],
  ['valkey', 'Valkey', 'A private cache for your applications.'],
  ['rabbitmq', 'RabbitMQ', 'A message queue for background work.'],
] as const;
export function ResourceForm({
  intent,
  resources,
  status,
  busy,
  error,
  close,
  submit,
}: {
  intent: FormIntent;
  resources: Resource[];
  status: Status;
  busy: boolean;
  error?: string;
  close: () => void;
  submit: (path: string, method: string, body: unknown) => Promise<boolean>;
}) {
  const prefix = useId();
  const [name, setName] = useState(intent.resource?.name ?? '');
  const [environmentId, setEnvironment] = useState(
    intent.resource?.environment_id ?? '',
  );
  const [image, setImage] = useState(intent.resource?.spec.image ?? '');
  const [port, setPort] = useState(String(intent.resource?.spec.port ?? 8080));
  const [engine, setEngine] = useState(intent.engine ?? 'postgresql');
  const [reviewing, setReviewing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (reviewing) heading.current?.focus();
  }, [reviewing]);
  const ready = resources.filter(
    r => r.kind === 'environment' && r.phase === 'Ready',
  );
  const maxEnvironments =
    resources.filter(r => r.kind === 'environment').length >=
    status.limits.environmentsPerTenant;
  const maxApps =
    resources.filter(
      r => r.kind === 'application' && r.environment_id === environmentId,
    ).length >= status.limits.applicationsPerEnvironment;
  const maxServices =
    resources.filter(
      r => r.kind === 'service' && r.environment_id === environmentId,
    ).length >= status.limits.servicesPerEnvironment;
  const blocked =
    !status.enabled ||
    status.workspace?.role === 'viewer' ||
    (intent.kind === 'environment' && status.workspace?.role === 'developer') ||
    (intent.kind === 'environment' && maxEnvironments) ||
    (intent.kind !== 'environment' && !ready.length && !intent.resource) ||
    (intent.kind === 'application' && maxApps && !intent.resource) ||
    (intent.kind === 'service' && maxServices && !intent.resource);
  const title = intent.resource
    ? `Update ${intent.resource.name}`
    : intent.kind === 'environment'
    ? 'Create an environment'
    : intent.kind === 'application'
    ? 'Deploy an application'
    : 'Create a service';
  const environmentName =
    resources.find(resource => resource.id === environmentId)?.name ??
    environmentId;
  const summary: [string, string][] = [
    ['Name', name],
    [
      'Type',
      intent.kind === 'environment'
        ? 'Isolated environment'
        : intent.kind === 'application'
        ? 'Application'
        : engines.find(([value]) => value === engine)?.[1] ?? engine,
    ],
    ...(intent.kind !== 'environment'
      ? ([['Environment', environmentName]] as [string, string][])
      : []),
    ...(intent.kind === 'application'
      ? ([
          ['Container image', image],
          ['HTTP port', port],
        ] as [string, string][])
      : []),
    ...(intent.kind === 'service'
      ? ([['Persistent storage', '1 GiB']] as [string, string][])
      : []),
  ];
  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) close();
      }}
      fullWidth
      maxWidth="sm"
      aria-labelledby={`${prefix}-title`}
      PaperProps={{ className: 'hc-dialog-paper' }}
    >
      <DialogContent>
        <form
          className={`hc-form ${reviewing ? 'hc-reviewing' : ''}`}
          onSubmit={async event => {
            event.preventDefault();
            if (busy || blocked) return;
            if (!reviewing) {
              setReviewing(true);
              return;
            }
            const editing = intent.resource;
            const body =
              intent.kind === 'environment'
                ? { name }
                : intent.kind === 'application'
                ? { name, environmentId, image, port: Number(port) }
                : { name, environmentId, engine };
            const path = editing
              ? `/applications/${resourcePath(editing.id)}`
              : `/${
                  intent.kind === 'environment'
                    ? 'environments'
                    : intent.kind === 'application'
                    ? 'applications'
                    : 'services'
                }`;
            if (await submit(path, editing ? 'PUT' : 'POST', body)) close();
          }}
        >
          <div className="hc-dialoghead">
            <div>
              <span className="hc-eyebrow">Your workspace</span>
              <h2 id={`${prefix}-title`} ref={heading} tabIndex={-1}>
                {reviewing ? 'Review your request' : title}
              </h2>
              <p className="hc-muted">
                {reviewing
                  ? 'Step 2 of 2 · confirm before applying'
                  : 'Step 1 of 2 · configure, then review'}
              </p>
            </div>
            <Button icon="close" onClick={close} disabled={busy}>
              Close
            </Button>
          </div>
          <ol className="hc-review-steps" aria-label="Request steps">
            <li aria-current={!reviewing ? 'step' : undefined}>
              1 · Configure
            </li>
            <li aria-current={reviewing ? 'step' : undefined}>2 · Review</li>
          </ol>
          {error && (
            <Notice error>{error} You can retry this submission.</Notice>
          )}
          {blocked && (
            <Notice>
              {!status.enabled
                ? 'Provisioning is not enabled.'
                : intent.kind === 'environment'
                ? 'Your environment allocation is full.'
                : !ready.length
                ? 'Create an environment and wait for it to become Ready first.'
                : intent.kind === 'service'
                ? 'This environment has reached its service limit.'
                : 'This environment has reached its application limit.'}
            </Notice>
          )}
          {reviewing && (
            <section className="hc-review-impact" aria-label="Request review">
              <dl className="hc-review-summary">
                {summary.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <Notice>
                {intent.kind === 'application'
                  ? intent.resource
                    ? 'This replaces the application image. A single-replica update may briefly interrupt access. Existing service volumes are retained.'
                    : 'This creates an application inside your selected environment. Existing applications and service volumes are retained.'
                  : intent.kind === 'service'
                  ? 'This creates a single-instance service with persistent storage inside your environment. It shares the environment budget and is not highly available.'
                  : 'This creates an isolated environment within your workspace allocation.'}{' '}
                The server checks current capacity and ownership when you
                confirm; this review does not reserve resources.
              </Notice>
            </section>
          )}
          <div hidden={reviewing} className="hc-config-fields">
            <p className="hc-muted">
              Your limits: {status.limits.environmentsPerTenant} environments ·{' '}
              {status.limits.applicationsPerEnvironment} applications and{' '}
              {status.limits.servicesPerEnvironment} services per environment.
              Physical capacity and environment budgets also apply.
            </p>
            <label htmlFor={`${prefix}-name`}>
              Name
              <input
                id={`${prefix}-name`}
                aria-label="Name"
                required
                pattern="[a-z][a-z0-9-]*"
                maxLength={40}
                value={name}
                disabled={busy || Boolean(intent.resource)}
                onChange={e => setName(e.target.value)}
                placeholder="my-project"
              />
              <small>
                Lowercase letters, numbers, and hyphens; start with a letter.
              </small>
            </label>
            {intent.kind !== 'environment' && (
              <label htmlFor={`${prefix}-env`}>
                Environment
                <select
                  id={`${prefix}-env`}
                  required
                  value={environmentId}
                  disabled={busy || Boolean(intent.resource)}
                  onChange={e => setEnvironment(e.target.value)}
                >
                  <option value="">Choose an environment</option>
                  {ready.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                  {intent.resource &&
                    !ready.some(r => r.id === environmentId) && (
                      <option value={environmentId}>
                        {resources.find(r => r.id === environmentId)?.name ??
                          environmentId}
                      </option>
                    )}
                </select>
              </label>
            )}
            {intent.kind === 'application' && (
              <>
                <label htmlFor={`${prefix}-image`}>
                  Container image
                  <input
                    id={`${prefix}-image`}
                    aria-label="Container image"
                    required
                    value={image}
                    disabled={busy}
                    onChange={e => setImage(e.target.value)}
                    placeholder="registry.example.com/my-app:version"
                  />
                  <small>
                    Use a publicly pullable image that runs without root and
                    supports a URL prefix.
                  </small>
                </label>
                <label htmlFor={`${prefix}-port`}>
                  HTTP port
                  <input
                    id={`${prefix}-port`}
                    required
                    type="number"
                    min={1024}
                    max={65535}
                    value={port}
                    disabled={busy}
                    onChange={e => setPort(e.target.value)}
                  />
                </label>
              </>
            )}
            {intent.kind === 'service' && (
              <>
                <label htmlFor={`${prefix}-engine`}>
                  Service engine
                  <select
                    id={`${prefix}-engine`}
                    value={engine}
                    disabled={busy}
                    onChange={e => setEngine(e.target.value)}
                  >
                    {engines.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <Notice>
                  Each service uses 1 GiB persistent storage and shares the
                  environment budget. Services are single-instance. Deletion
                  revokes access; retained data requires operator recovery.
                </Notice>
              </>
            )}
          </div>
          <div className="hc-formfooter">
            <Button
              onClick={reviewing ? () => setReviewing(false) : close}
              disabled={busy}
            >
              {reviewing ? 'Back to configuration' : 'Cancel'}
            </Button>
            <Button
              primary
              type="submit"
              disabled={busy || blocked}
              icon="arrow"
            >
              {busy
                ? 'Submitting…'
                : !reviewing
                ? intent.resource
                  ? 'Review update'
                  : 'Review resource'
                : intent.resource
                ? 'Update application'
                : 'Create resource'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
export function DeleteResource({
  resource,
  busy,
  error,
  close,
  submit,
}: {
  resource: Resource;
  busy: boolean;
  error?: string;
  close: () => void;
  submit: () => Promise<boolean>;
}) {
  const [confirm, setConfirm] = useState('');
  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) close();
      }}
      fullWidth
      maxWidth="sm"
      aria-labelledby="hc-delete-title"
      PaperProps={{ className: 'hc-dialog-paper' }}
    >
      <DialogContent>
        <form
          className="hc-form"
          onSubmit={async e => {
            e.preventDefault();
            if (confirm === resource.name && !busy && (await submit())) close();
          }}
        >
          <div className="hc-dialoghead">
            <div>
              <span className="hc-eyebrow">Resource deletion</span>
              <h2 id="hc-delete-title">Delete {resource.name}?</h2>
            </div>
            <Icon name="delete" />
          </div>
          <Notice error>
            Access will be revoked. Retained storage requires operator cleanup.
            The server may reject deletion when child resources remain.
          </Notice>
          {error && <Notice error>{error}</Notice>}
          <label>
            Type <strong>{resource.name}</strong> to confirm
            <input
              required
              autoComplete="off"
              value={confirm}
              disabled={busy}
              onChange={e => setConfirm(e.target.value)}
            />
          </label>
          <div className="hc-formfooter">
            <Button onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              danger
              disabled={busy || confirm !== resource.name}
            >
              {busy ? 'Deleting…' : 'Delete resource'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
