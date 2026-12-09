import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RemoteAccess } from './RemoteAccess';
import { CloudApi, Resource } from './types';
const app = {
  id: 'app-a',
  kind: 'application',
  name: 'storefront',
  phase: 'Ready',
  spec: {},
  environment_id: 'env-a',
  status_message: null,
} as Resource;
function fixture(connections: object[] = []) {
  const writes: unknown[] = [];
  const api: CloudApi = async <T,>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    if (init?.method === 'PUT') {
      writes.push(JSON.parse(String(init.body)));
      return {} as T;
    }
    return (
      path === '/virtual-machines'
        ? { machines: [{ id: 'vm-a', name: 'my-linux', phase: 'Running' }] }
        : { connections }
    ) as T;
  };
  return { api, writes };
}
it('requires explicit public confirmation and does not offer public VM access', async () => {
  const f = fixture();
  render(<RemoteAccess api={f.api} resources={[app]} owner />);
  fireEvent.change(screen.getByLabelText('Resource'), {
    target: { value: 'application:app-a' },
  });
  fireEvent.change(screen.getByLabelText('Access mode'), {
    target: { value: 'public' },
  });
  expect(screen.getByRole('button', { name: 'Request access' })).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Request access' }));
  await waitFor(() =>
    expect(f.writes).toEqual([
      {
        resourceId: 'app-a',
        kind: 'application',
        mode: 'public',
        confirmPublic: true,
      },
    ]),
  );
  await screen.findByRole('option', { name: 'my-linux · vm' });
  fireEvent.change(screen.getByLabelText('Resource'), {
    target: { value: 'vm:vm-a' },
  });
  expect(
    screen.queryByRole('option', { name: 'Public HTTPS website' }),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText('Access mode')).toHaveValue('private');
});
it('shows pending enrollment honestly, and disabling sends no destination or credentials', async () => {
  const f = fixture([
    {
      id: 'access-a',
      resource_id: 'app-a',
      kind: 'application',
      mode: 'private',
      phase: 'AwaitingSetup',
      hostname: null,
      message: 'Awaiting enrollment',
    },
  ]);
  render(<RemoteAccess api={f.api} resources={[app]} owner />);
  await screen.findByText('AwaitingSetup');
  expect(screen.getByText('No confirmed endpoint')).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'Disable remote access' }),
  );
  await waitFor(() =>
    expect(f.writes).toEqual([
      { resourceId: 'app-a', kind: 'application', mode: 'workspace' },
    ]),
  );
});
it('viewers can inspect endpoints but cannot request or disable them', async () => {
  const f = fixture([
    {
      id: 'access-a',
      resource_id: 'app-a',
      kind: 'application',
      mode: 'private',
      phase: 'Connected',
      hostname: 'access-a.tailtest.ts.net',
      message: null,
    },
  ]);
  render(<RemoteAccess api={f.api} resources={[app]} owner={false} />);
  await screen.findByRole('link', {
    name: 'https://access-a.tailtest.ts.net ↗',
  });
  expect(
    screen.queryByRole('button', { name: 'Disable remote access' }),
  ).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Resource')).not.toBeInTheDocument();
});
