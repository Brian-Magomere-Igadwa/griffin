import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import { GitDeployments } from './console/GitDeployments';
afterEach(cleanup);
test('viewer sees metadata without repository creation or private keys', async () => {
  const api = jest.fn().mockResolvedValue({ deployments: [] });
  render(<GitDeployments api={api} resources={[]} owner={false} />);
  await waitFor(() => expect(api).toHaveBeenCalled());
  expect(
    screen.queryByRole('button', { name: 'Connect Git deployment' }),
  ).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/private key/i)).not.toBeInTheDocument();
});
test('disconnect is confirmed and retains the deployed workload contract', async () => {
  const api = jest
    .fn()
    .mockResolvedValue({
      deployments: [
        {
          id: 'owned',
          name: 'app',
          phase: 'Ready',
          desired: 'Active',
          spec: {
            repository: 'ssh://git@github.com/me/app.git',
            revision: 'main',
            path: '.',
            mode: 'manifests',
            namespace: 'default',
          },
          public_key: 'ssh-ed25519 public',
          revision: 'main@sha1:abc',
          message: null,
        },
      ],
    });
  render(<GitDeployments api={api} resources={[]} owner />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Disconnect Git' }),
  );
  expect(api.mock.calls.some(([, r]) => r?.method === 'POST')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect' }));
  await waitFor(() =>
    expect(
      api.mock.calls.some(([p]) => p === '/git-deployments/owned/disconnect'),
    ).toBe(true),
  );
});
