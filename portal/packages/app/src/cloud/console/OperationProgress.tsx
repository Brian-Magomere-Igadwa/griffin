import { Operation, Resource } from './types';
import { date } from './model';
import { Badge, Panel } from './ui';
export function OperationProgress({
  operation,
  resource,
}: {
  operation: Operation;
  resource?: Resource;
}) {
  const terminal = ['Succeeded', 'Failed', 'Superseded'].includes(
    operation.phase,
  );
  const attempted =
    (operation.attempts ?? 0) > 0 ||
    ['Applying', 'Reconciling', 'Succeeded'].includes(operation.phase);
  const stages = [
    {
      name: 'Accepted',
      complete: true,
      detail: 'Request recorded by the platform',
    },
    {
      name: 'Worker',
      complete: attempted,
      detail: attempted ? 'Processing started' : 'Waiting for a worker',
    },
    {
      name: 'GitOps',
      complete: Boolean(operation.git_revision),
      detail: operation.git_revision
        ? `Revision ${operation.git_revision.slice(0, 12)}`
        : 'No Git revision reported',
    },
    {
      name: 'Complete',
      complete: operation.phase === 'Succeeded',
      detail:
        operation.phase === 'Succeeded'
          ? 'Operation completed'
          : terminal
          ? operation.phase
          : 'Waiting for reconciliation',
    },
  ];
  return (
    <Panel
      title={`${operation.action} operation`}
      subtitle={resource?.name ?? operation.resource_id}
      action={<Badge value={operation.phase} />}
    >
      <ol className="hc-progress" aria-label="Operation progress">
        {stages.map((stage, index) => (
          <li
            key={stage.name}
            className={stage.complete ? 'hc-progress-complete' : ''}
          >
            <span aria-hidden="true">{stage.complete ? '✓' : index + 1}</span>
            <div>
              <strong>{stage.name}</strong>
              <p>{stage.detail}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="hc-pad hc-muted">
        <p>
          Started {date(operation.created_at)} · Updated{' '}
          {date(operation.updated_at)} · Worker attempts{' '}
          {operation.attempts ?? 'Not reported'}
        </p>
        {operation.actor_ref && <p>Requested by {operation.actor_ref}</p>}
        {operation.phase === 'Failed' && (
          <p role="alert">
            The operation failed. Inspect the resource status and live
            diagnostics before retrying.
          </p>
        )}
        {operation.phase === 'Superseded' && (
          <p>A newer resource generation replaced this operation.</p>
        )}
        {resource?.status_message && <p>{resource.status_message}</p>}
        <p>
          This shows recorded operation milestones. Live health is checked
          separately; no estimated percentage is shown.
        </p>
      </div>
    </Panel>
  );
}
