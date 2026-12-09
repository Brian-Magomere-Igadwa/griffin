import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from '@testing-library/react';
import { HistoryPanel } from './console/Metering';
import { CloudApi } from './console/types';

test('stored charts preserve gaps, change bounded windows and survive view remount', async () => {
  const calls: string[] = [];
  const api: CloudApi = async <T,>(path: string): Promise<T> => {
    calls.push(path);
    return {
      allocation: 'Current allocation',
      points: [
        {
          time: '2026-10-20T11:50:00Z',
          cpuNanoCores: '100',
          memoryBytes: '200',
          cpuLimitNano: '1000',
          memoryLimitBytes: '1000',
        },
        {
          time: '2026-10-20T11:55:00Z',
          cpuNanoCores: null,
          memoryBytes: null,
          cpuLimitNano: null,
          memoryLimitBytes: null,
        },
        {
          time: '2026-10-20T12:00:00Z',
          cpuNanoCores: '300',
          memoryBytes: '400',
          cpuLimitNano: '1000',
          memoryLimitBytes: '1000',
        },
      ],
    } as T;
  };
  const view = render(<HistoryPanel api={api} />);
  await screen.findByRole('img', {
    name: 'CPU utilization, 2 observed samples',
  });
  expect(
    document.querySelector('.hc-chartline')?.getAttribute('d')?.match(/M/g),
  ).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('History window'), {
    target: { value: '24h' },
  });
  await waitFor(() => expect(calls).toContain('/usage/history?window=24h'));
  view.unmount();
  render(<HistoryPanel api={api} />);
  await screen.findByRole('img', {
    name: 'CPU utilization, 2 observed samples',
  });
  expect(screen.getByText('30')).toBeVisible();
  expect(calls.every(path => !path.startsWith('/admin'))).toBe(true);
  cleanup();
});

test('usage overview, recorded breakdown and budget/rates show distinct live data without invented resource charges', async () => {
  const { UsageDashboard } = await import('./console/Metering');
  const calls: string[] = [];
  const api: CloudApi = async <T,>(path: string): Promise<T> => {
    calls.push(path);
    if (path.startsWith('/billing?'))
      return {
        totalNanoCredits: '6000000000',
        method: 'Sampled estimate; missing intervals are not billed.',
        lines: [
          {
            rate_version: 'v1',
            cpuNanoCredits: '1000000000',
            memoryNanoCredits: '2000000000',
            storageNanoCredits: '3000000000',
            environmentCoverageMs: '60000',
          },
        ],
        rates: [
          {
            version: 'v1',
            card: {
              cpu: { nanoCredits: '1000000000' },
              memory: { nanoCredits: '2000000000' },
              storage: { nanoCredits: '1000000' },
            },
          },
        ],
        currentRate: {
          version: 'v2',
          cpu: { nanoCredits: '4000000000' },
          memory: { nanoCredits: '5000000000' },
          storage: { nanoCredits: '6000000000' },
        },
        unmetered: ['network transfer'],
      } as T;
    if (path.startsWith('/usage/history?'))
      return { points: [], allocation: 'Current allocation' } as T;
    throw new Error('Unexpected API request');
  };
  render(
    <UsageDashboard
      api={api}
      usage={{ samples: [] }}
      resources={[]}
      limits={{ cpuMillicores: 1000, memoryMiB: 2048, storageGiB: 10 }}
    />,
  );
  await screen.findByText('6.00');
  expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(
    screen.queryByRole('table', { name: 'Simulated billing breakdown' }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Month (UTC)'), {
    target: { value: '2026-11' },
  });
  await waitFor(() => expect(calls).toContain('/billing?month=2026-11'));
  fireEvent.click(screen.getByRole('tab', { name: 'Usage breakdown' }));
  await screen.findByRole('table', { name: 'Simulated billing breakdown' });
  expect(screen.getByText(/Per-resource charge attribution/)).toBeVisible();
  expect(screen.getByText('1.00 / core-hour')).toBeVisible();
  expect(screen.getByText('0.001 / allocated GiB-hour')).toBeVisible();
  expect(screen.queryByText('4.00 / core-hour')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Month (UTC)')).toHaveValue('2026-11');
  fireEvent.click(screen.getByRole('tab', { name: 'Budget & rates' }));
  expect(
    screen.queryByRole('table', { name: 'Simulated billing breakdown' }),
  ).not.toBeInTheDocument();
  expect(screen.getByText('Current rate · v2')).toBeVisible();
  expect(screen.getByText('CPU: 4.00 / core-hour')).toBeVisible();
  expect(
    screen.getByText(/monthly spending budget is not connected/),
  ).toBeVisible();
  expect(calls.every(path => !path.startsWith('/admin'))).toBe(true);
});
