import { render, screen } from '@testing-library/react';
import { OperationProgress } from './console/OperationProgress';
test('operation progress reflects recorded Git revision and failure without implying completion', () => {
  render(
    <OperationProgress
      operation={{
        id: 'op',
        resource_id: 'app',
        action: 'create',
        phase: 'Failed',
        created_at: '2026-10-20T12:00:00Z',
        attempts: 2,
        git_revision: 'abc123456789def',
      }}
    />,
  );
  expect(screen.getByText('Revision abc123456789')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('operation failed');
  expect(screen.queryByText('Operation completed')).not.toBeInTheDocument();
  expect(screen.getByText(/Worker attempts 2/)).toBeVisible();
});
