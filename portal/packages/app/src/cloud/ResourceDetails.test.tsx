import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import ResourceDetails from './ResourceDetails';

const resource = {
  id: 'owned-id',
  name: 'My app',
  kind: 'application',
  phase: 'Ready',
};
const health = {
  checkedAt: '2026-10-19T12:00:00Z',
  state: 'Degraded',
  scope: 'Kubernetes workload readiness',
  pods: [
    {
      name: 'my-pod',
      ready: false,
      phase: 'Running',
      terminating: false,
      containers: [
        {
          name: 'application',
          ready: false,
          restarts: 3,
          reason: 'CrashLoopBackOff',
        },
      ],
    },
  ],
};
const logs = {
  checkedAt: health.checkedAt,
  text: '<script>owned text, not executable HTML</script>',
};

afterEach(() => jest.useRealTimers());

it('distinguishes provisioning from degraded live readiness and renders accessible, escaped logs', async () => {
  const api = jest.fn(async path => (path.endsWith('/health') ? health : logs));
  render(<ResourceDetails resource={resource} api={api} close={() => {}} />);
  expect(await screen.findByText('Live: Degraded')).toBeInTheDocument();
  expect(screen.getByText(/Provisioning operation: Ready/)).toBeInTheDocument();
  expect(screen.getByText(/CrashLoopBackOff/)).toBeInTheDocument();
  expect(screen.getByLabelText('Workload Pod')).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByLabelText('Workload logs')).toHaveTextContent(logs.text),
  );
  expect(document.querySelector('script')).toBeNull();
  fireEvent.click(screen.getByLabelText('Previous container instance'));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/resources/owned-id/logs?pod=my-pod&previous=true',
    ),
  );
});

it('marks retained observations stale when the next live refresh fails', async () => {
  jest.useFakeTimers();
  let observations = 0;
  const api = jest.fn(async path => {
    if (!path.endsWith('/health')) return logs;
    if (++observations > 1) throw Error('Environment unavailable');
    return health;
  });
  const view = render(
    <ResourceDetails resource={resource} api={api} close={() => {}} />,
  );
  await act(async () => {});
  expect(screen.getByText('Live: Degraded')).toBeInTheDocument();
  await act(async () => {
    jest.advanceTimersByTime(10000);
  });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'previous observation below may be stale',
  );
  expect(screen.getByText('Live: Degraded')).toBeInTheDocument();
  view.unmount();
  const count = api.mock.calls.length;
  await act(async () => {
    jest.advanceTimersByTime(30000);
  });
  expect(api.mock.calls).toHaveLength(count);
});

it('ignores an obsolete log response after switching container instance', async () => {
  let resolveOld!: (value: typeof logs) => void;
  const old = new Promise<typeof logs>(resolve => {
    resolveOld = resolve;
  });
  const api = jest.fn(async path =>
    path.endsWith('/health')
      ? health
      : path.endsWith('previous=true')
      ? { ...logs, text: 'previous instance logs' }
      : old,
  );
  render(<ResourceDetails resource={resource} api={api} close={() => {}} />);
  await screen.findByText('Live: Degraded');
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/resources/owned-id/logs?pod=my-pod&previous=false',
    ),
  );
  fireEvent.click(screen.getByLabelText('Previous container instance'));
  await waitFor(() =>
    expect(screen.getByLabelText('Workload logs')).toHaveTextContent(
      'previous instance logs',
    ),
  );
  await act(async () => {
    resolveOld({ ...logs, text: 'obsolete response' });
  });
  expect(screen.getByLabelText('Workload logs')).not.toHaveTextContent(
    'obsolete response',
  );
});

it('shows virtual API reachability without offering physical control-plane logs', async () => {
  const api = jest.fn(async () => ({
    ...health,
    state: 'Reachable',
    pods: [],
  }));
  render(
    <ResourceDetails
      resource={{ ...resource, kind: 'environment' }}
      api={api}
      close={() => {}}
    />,
  );
  expect(await screen.findByText('Live: Reachable')).toBeInTheDocument();
  expect(screen.queryByText('Recent workload logs')).not.toBeInTheDocument();
  expect(api).toHaveBeenCalledTimes(1);
});
