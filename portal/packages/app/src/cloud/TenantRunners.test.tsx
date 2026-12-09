import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import { TenantActionsRunners } from './console/TenantRunners';
afterEach(cleanup);
test('non-owner cannot query repository credentials or configure pools', () => {
  const api = jest.fn();
  render(<TenantActionsRunners api={api} owner={false} />);
  expect(
    screen.getByText(/require workspace owner access/),
  ).toBeInTheDocument();
  expect(api).not.toHaveBeenCalled();
});
test('owner selects verified repository ID without supplying workspace, URL, installation or credentials', async () => {
  const calls: any[] = [];
  const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    calls.push([path, init]);
    return {
      available: true,
      connection: { login: 'developer' },
      verificationAvailable: true,
      repositories: [{ id: '123', name: 'owner/project' }],
      pool: null,
      runners: [],
      installUrl:
        'https://github.com/apps/griffin-tenant-runners/installations/new',
    } as T;
  };
  render(<TenantActionsRunners api={api} owner />);
  fireEvent.click(screen.getByRole('tab', { name: 'Workflow setup' }));
  await screen.findByText('owner/project');
  expect(
    screen.getByRole('link', { name: 'Build and deploy a private image ↗' }),
  ).toHaveAttribute(
    'href',
    'https://github.com/Brian-Magomere-Igadwa/griffin/blob/main/SETUP.md#deploy-a-project',
  );
  fireEvent.change(screen.getByLabelText('Private repository'), {
    target: { value: '123' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Enable repository runner' }),
  );
  await waitFor(() =>
    expect(calls.some(([p]) => p === '/runners/pool')).toBe(true),
  );
  expect(
    JSON.parse(calls.find(([p]) => p === '/runners/pool')[1].body),
  ).toEqual({ repositoryId: '123' });
  expect(calls.find(([p]) => p === '/runners/pool')[1].headers).toEqual({
    'Content-Type': 'application/json',
  });
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Disconnect GitHub and stop runners',
    }),
  );
  expect(calls.some(([, i]) => i?.method === 'DELETE')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect' }));
  await waitFor(() =>
    expect(calls.some(([, i]) => i?.method === 'DELETE')).toBe(true),
  );
});

test('contextual connect opens setup and overview does not invent workflow results', async () => {
  const api = jest.fn().mockResolvedValue({
    available: true,
    connection: null,
    verificationAvailable: true,
    repositories: [],
    pool: null,
    runners: [],
    runnerObservationAvailable: true,
    installUrl:
      'https://github.com/apps/griffin-tenant-runners/installations/new',
  });
  render(<TenantActionsRunners api={api} owner />);
  await screen.findByText('Connect your first repository');
  expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(screen.queryByText(/2 minutes 9 seconds/)).not.toBeInTheDocument();
  fireEvent(window, new Event('griffin:connect-repository'));
  expect(screen.getByRole('tab', { name: 'Workflow setup' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(
    screen.getByRole('button', { name: 'Connect GitHub account' }),
  ).toBeInTheDocument();
  expect(api.mock.calls.every(([, init]) => !init?.method)).toBe(true);
  fireEvent.click(screen.getByRole('tab', { name: 'Artifact publishing' }));
  expect(screen.getByText('Connect a repository first')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Connect GitHub account' }),
  ).not.toBeInTheDocument();
});
