import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from '@testing-library/react';
import { RetainedLogs } from './console/RetainedLogs';
afterEach(cleanup);
test('log searches use the selected resource and literal text, not caller log selectors', async () => {
  const api = jest
    .fn()
    .mockResolvedValue({
      checkedAt: '2026-10-24T12:00:00Z',
      retentionHours: 24,
      minutes: 60,
      limit: 200,
      limited: false,
      lines: [
        {
          timestamp: '1792843200000000000',
          pod: 'old-pod',
          container: 'application',
          text: 'example retained error',
        },
      ],
    });
  render(
    <RetainedLogs
      api={api}
      resources={[
        {
          id: 'app-one',
          kind: 'application',
          name: 'demo',
          environment_id: 'env',
          phase: 'Ready',
          status_message: null,
          spec: {},
        },
      ]}
    />,
  );
  await screen.findByText('example retained error');
  fireEvent.change(screen.getByLabelText('Contains text'), {
    target: { value: 'error' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search logs' }));
  await waitFor(() =>
    expect(
      api.mock.calls.some(
        ([path]) =>
          path.includes('resource=app-one') && path.includes('search=error'),
      ),
    ).toBe(true),
  );
});
test('viewer logs are hidden and do not issue queries', () => {
  const api = jest.fn();
  render(<RetainedLogs api={api} permitted={false} />);
  expect(screen.queryByRole('button', { name: 'Search logs' })).toBeNull();
  expect(api).not.toHaveBeenCalled();
});
