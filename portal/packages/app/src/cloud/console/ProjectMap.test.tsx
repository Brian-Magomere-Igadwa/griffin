import {
  render,
  screen,
  fireEvent,
  cleanup,
  within,
} from '@testing-library/react';
import { ProjectMap, Topology } from './ProjectMap';
import { InfrastructureMap } from './InfrastructureMap';
import { Resource } from './types';
afterEach(cleanup);
const id = '11111111-1111-4111-8111-111111111111';
const app: Resource = {
  id,
  kind: 'application',
  name: 'web',
  environment_id: 'env',
  phase: 'Ready',
  spec: {},
  status_message: null,
  access: { namedURL: 'https://web.example.test/' },
};
const graph: Topology = {
  limit: 60,
  meaning: 'Observed selectors and mounts',
  nodes: [
    {
      id: 'svc',
      kind: 'Service',
      name: 'web-svc',
      namespace: 'project',
      state: 'ClusterIP',
      ports: ['8080/TCP'],
    },
    {
      id: 'app',
      kind: 'Deployment',
      name: 'web',
      namespace: 'project',
      state: '0/1 ready',
      images: ['example/web:v1'],
      consoleResourceId: id,
    },
    {
      id: 'disk',
      kind: 'PersistentVolumeClaim',
      name: 'data',
      namespace: 'project',
      state: 'Bound',
      storage: '1Gi',
    },
    {
      id: 'unrelated',
      kind: 'ConfigMap',
      name: 'other',
      namespace: 'different',
      state: 'Observed',
    },
  ],
  edges: [
    { from: 'svc', to: 'app', relationship: 'selects' },
    { from: 'app', to: 'disk', relationship: 'mounts' },
  ],
};
test('map inspects declared relationships and only links a matched owned console resource', () => {
  const inspect = jest.fn();
  render(<ProjectMap topology={graph} resources={[app]} inspect={inspect} />);
  fireEvent.keyDown(
    screen.getByRole('button', { name: 'Inspect Deployment project/web' }),
    { key: 'Enter' },
  );
  const inspector = screen.getByRole('complementary', {
    name: 'Map resource inspector',
  });
  expect(within(inspector).getByText('example/web:v1')).toBeInTheDocument();
  fireEvent.click(
    within(inspector).getByRole('button', { name: 'Open console resource' }),
  );
  expect(inspect).toHaveBeenCalledWith(app);
  fireEvent.click(
    within(inspector).getByLabelText('Focus connected resources'),
  );
  expect(
    screen.queryByRole('button', { name: 'Inspect ConfigMap different/other' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Connections' }));
  expect(
    screen.getByRole('table', { name: 'Observed infrastructure connections' }),
  ).toHaveTextContent('mounts');
});
test('map filters, zooms, resets and does not invent routes for unmatched resource labels', () => {
  render(
    <ProjectMap topology={graph} resources={[{ ...app, id: 'foreign' }]} />,
  );
  expect(
    screen.queryByRole('button', { name: /Inspect Route/ }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in map' }));
  expect(screen.getByText('120%')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search map'), {
    target: { value: 'missing' },
  });
  expect(screen.getByText('No matching resources')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reset map' }));
  expect(
    screen.getByRole('button', { name: 'Inspect Deployment project/web' }),
  ).toBeInTheDocument();
});
test('live map does not query credentials or inventory without a Ready environment', () => {
  const api = jest.fn();
  render(
    <InfrastructureMap
      api={api}
      resources={[]}
      chosenEnvironment={null}
      chooseEnvironment={() => {}}
      inspect={() => {}}
    />,
  );
  expect(api).not.toHaveBeenCalled();
  expect(
    screen.getByText('Create an environment to begin'),
  ).toBeInTheDocument();
});
