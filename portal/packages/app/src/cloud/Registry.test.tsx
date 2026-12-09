import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from '@testing-library/react';
import { Registry } from './console/Registry';
afterEach(cleanup);
test('registry credential changes require owner access and explicit confirmation', async () => {
  const calls: string[] = [];
  const api = async <T,>(path: string) => {
    calls.push(path);
    return {
      enabled: true,
      host: 'registry.homelab.infra',
      project: 'owned',
      repositories: [],
      pushCredential: {
        revoked: false,
        expiresAt: 2000000000,
        revocationPending: false,
      },
    } as T;
  };
  render(<Registry api={api} owner />);
  fireEvent.click(screen.getByRole('tab', { name: 'Push & pull access' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Rotate push credential' }),
  );
  expect(calls).not.toContain('/registry/push-credentials/rotate');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm rotation' }));
  await waitFor(() =>
    expect(calls).toContain('/registry/push-credentials/rotate'),
  );
});
test('non-owners cannot query or operate registry credentials', () => {
  const api = jest.fn();
  render(<Registry api={api} owner={false} />);
  expect(screen.getByText(/available to workspace owners/)).toBeInTheDocument();
  expect(api).not.toHaveBeenCalled();
});

test('pull renewal requires confirmation and uses its separate endpoint', async () => {
  const calls: string[] = [];
  const api = async <T,>(path: string) => {
    calls.push(path);
    return {
      enabled: true,
      repositories: [],
      project: 'owned',
      host: 'registry.homelab.infra',
      pullCredential: { expiresAt: 2000000000, renewalPending: false },
    } as T;
  };
  render(<Registry api={api} owner />);
  fireEvent.click(screen.getByRole('tab', { name: 'Push & pull access' }));
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Renew application pull access',
    }),
  );
  expect(calls).not.toContain('/registry/pull-credentials/renew');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm pull renewal' }));
  await waitFor(() =>
    expect(calls).toContain('/registry/pull-credentials/renew'),
  );
});
