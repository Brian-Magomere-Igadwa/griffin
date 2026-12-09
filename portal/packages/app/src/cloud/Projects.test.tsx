import {
  render,
  screen,
  cleanup,
  fireEvent,
  act,
} from '@testing-library/react';
import { Projects } from './console/Projects';
afterEach(cleanup);
test('project inventory does not query an absent environment', async () => {
  const api = jest.fn().mockResolvedValue({ deployments: [] });
  render(<Projects api={api} resources={[]} />);
  expect(screen.getByText('Create an environment first')).toBeInTheDocument();
  await screen.findByText('No Git projects connected');
  expect(api.mock.calls.some(([p]) => p.startsWith('/environments/'))).toBe(
    false,
  );
});
test('external workloads appear without pretending the console manages them', async () => {
  const api = jest.fn().mockImplementation(async (path: string) =>
    path === '/git-deployments'
      ? { deployments: [] }
      : {
          checkedAt: '2026-10-26',
          objects: [
            {
              kind: 'StatefulSet',
              name: 'custom-db',
              namespace: 'my-project',
              source: 'External',
              state: '1/1 ready',
              images: ['mariadb:11.8'],
              storage: null,
              ports: [],
            },
          ],
        },
  );
  render(
    <Projects
      api={api}
      resources={[
        {
          id: 'owned',
          kind: 'environment',
          name: 'dev',
          phase: 'Ready',
          environment_id: null,
          status_message: null,
          spec: {},
        },
      ]}
    />,
  );
  await screen.findByText('custom-db');
  expect(
    api.mock.calls.some(([p]) => p === '/environments/owned/workloads'),
  ).toBe(true);
  expect(screen.getByText('External')).toBeInTheDocument();
  expect(
    screen.getByRole('tab', { name: 'Connected projects' }),
  ).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByLabelText('Repository URL')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Use manifests or Helm' }));
  expect(
    screen.getByText('Your familiar tools, your own environment.'),
  ).toBeInTheDocument();
  expect(screen.queryByText('custom-db')).not.toBeInTheDocument();
  await act(async () => {
    fireEvent(window, new Event('griffin:connect-project'));
  });
  expect(screen.getByRole('tab', { name: 'Deploy with Git' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(
    screen.getByText('Workspace owners manage repository connections.'),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: /delete/i }),
  ).not.toBeInTheDocument();
});
