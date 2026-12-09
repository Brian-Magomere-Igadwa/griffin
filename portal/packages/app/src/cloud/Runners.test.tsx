import { render, screen, cleanup } from '@testing-library/react';
import { ActionsRunners } from './console/Runners';
afterEach(cleanup);
test('idle scale-to-zero pool links real job history and keeps tenant enrollment explicitly disabled', async () => {
  const api = jest
    .fn()
    .mockResolvedValue({
      checkedAt: '2026-10-25T20:00:00Z',
      poolsAvailable: true,
      runnersAvailable: true,
      tenantEnrollment: 'not-enabled',
      pools: [
        {
          name: 'griffin-platform',
          namespace: 'physical-runners',
          repository: 'https://github.com/owner/repo',
          minimum: 0,
          maximum: 1,
          state: 'Running',
        },
      ],
      runners: [],
    });
  render(<ActionsRunners api={api} />);
  await screen.findByText('No runner currently allocated');
  expect(
    screen.getByRole('link', { name: 'Open workflows and job history ↗' }),
  ).toHaveAttribute('href', 'https://github.com/owner/repo/actions');
  expect(
    screen.getByText(/installing the tenant GitHub App alone cannot allocate/),
  ).toBeInTheDocument();
});
test('unavailable inventory is not represented as a healthy idle pool', async () => {
  const api = jest
    .fn()
    .mockResolvedValue({
      poolsAvailable: false,
      runnersAvailable: false,
      pools: [],
      runners: [],
    });
  render(<ActionsRunners api={api} />);
  await screen.findByText(/Runner inventory is unavailable or incomplete/);
  expect(screen.queryByText('No runner currently allocated')).toBeNull();
});
