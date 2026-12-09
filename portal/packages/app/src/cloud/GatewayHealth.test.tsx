import { render, screen, cleanup } from '@testing-library/react';
import { GatewayHealth } from './console/GatewayHealth';
afterEach(cleanup);
test('shows observed certificate expiry and preserves unavailable peer state', () => {
  const root = {
    validFrom: '2026-01-01T00:00:00Z',
    expiresAt: '2027-01-01T00:00:00Z',
    daysRemaining: 60,
    fingerprint: 'AA:BB',
  };
  const { rerender } = render(
    <GatewayHealth
      gateway={{
        checkedAt: '2026-10-21T00:00:00Z',
        origin: 'https://cluster.example',
        state: 'Ready',
        statusCode: 200,
        latencyMs: 20,
        root,
        certificate: { ...root, daysRemaining: 7 },
      }}
    />,
  );
  expect(
    screen.getByRole('table', { name: 'Gateway certificates' }),
  ).toBeTruthy();
  expect(screen.getByText('Expiring')).toBeTruthy();
  expect(screen.getByText('7 days')).toBeTruthy();
  rerender(
    <GatewayHealth
      gateway={{
        checkedAt: '2026-10-21T00:00:00Z',
        origin: 'https://cluster.example',
        state: 'Unavailable',
        statusCode: null,
        latencyMs: 5000,
        root,
        certificate: null,
      }}
    />,
  );
  expect(screen.queryByText('7 days')).toBeNull();
  expect(
    screen.getByText(/Gateway certificate could not be verified/),
  ).toBeTruthy();
  expect(
    screen.getByText(/external outage detection remain separate/),
  ).toBeTruthy();
});
