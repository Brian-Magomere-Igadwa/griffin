import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ResourceForm } from './ResourceForm';
import { Resource, Status } from './types';

const status: Status = {
  enabled: true,
  administrator: false,
  workspace: { tenantRef: 'tenant-a', role: 'owner' },
  limits: {
    environmentsPerTenant: 2,
    applicationsPerEnvironment: 3,
    servicesPerEnvironment: 4,
    environment: { cpuMillicores: 1000, memoryMiB: 2048, storageGiB: 10 },
  },
};
const environment: Resource = {
  id: 'env-a',
  kind: 'environment',
  name: 'production',
  environment_id: null,
  phase: 'Ready',
  status_message: null,
  spec: {},
};

it('reviews a configured application without applying, preserves edits and retries the same request', async () => {
  const submit = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const close = jest.fn();
  render(
    <ResourceForm
      intent={{ kind: 'application' }}
      resources={[environment]}
      status={status}
      busy={false}
      close={close}
      submit={submit}
    />,
  );
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'store' },
  });
  fireEvent.change(screen.getByLabelText('Environment'), {
    target: { value: 'env-a' },
  });
  fireEvent.change(screen.getByLabelText('Container image'), {
    target: { value: 'registry.example/store:v2' },
  });
  fireEvent.change(screen.getByLabelText('HTTP port'), {
    target: { value: '8081' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review resource' }));
  expect(submit).not.toHaveBeenCalled();
  expect(
    screen.getByRole('heading', { name: 'Review your request' }),
  ).toHaveFocus();
  expect(
    screen.getByRole('region', { name: 'Request review' }),
  ).toHaveTextContent('registry.example/store:v2');
  fireEvent.click(
    screen.getByRole('button', { name: 'Back to configuration' }),
  );
  expect(screen.getByLabelText('Name')).toHaveValue('store');
  expect(screen.getByLabelText('Environment')).toHaveValue('env-a');
  expect(screen.getByLabelText('HTTP port')).toHaveValue(8081);
  fireEvent.click(screen.getByRole('button', { name: 'Review resource' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Create resource' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Create resource' }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls).toEqual([
    [
      '/applications',
      'POST',
      {
        name: 'store',
        environmentId: 'env-a',
        image: 'registry.example/store:v2',
        port: 8081,
      },
    ],
    [
      '/applications',
      'POST',
      {
        name: 'store',
        environmentId: 'env-a',
        image: 'registry.example/store:v2',
        port: 8081,
      },
    ],
  ]);
});

it('retains the existing application update endpoint and body after explicit review', async () => {
  const submit = jest.fn().mockResolvedValue(true);
  render(
    <ResourceForm
      intent={{
        kind: 'application',
        resource: {
          ...environment,
          id: 'app-a',
          kind: 'application',
          name: 'store',
          environment_id: environment.id,
          spec: { image: 'registry.example/store:v1', port: 8080 },
        },
      }}
      resources={[environment]}
      status={status}
      busy={false}
      close={jest.fn()}
      submit={submit}
    />,
  );
  fireEvent.change(screen.getByLabelText('Container image'), {
    target: { value: 'registry.example/store:v2' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review update' }));
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Update application' }));
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith('/applications/app-a', 'PUT', {
      name: 'store',
      environmentId: 'env-a',
      image: 'registry.example/store:v2',
      port: 8080,
    }),
  );
});

it('keeps quota-blocked creation disabled before review', () => {
  const submit = jest.fn();
  render(
    <ResourceForm
      intent={{ kind: 'environment' }}
      resources={[environment]}
      status={{
        ...status,
        limits: { ...status.limits, environmentsPerTenant: 1 },
      }}
      busy={false}
      close={jest.fn()}
      submit={submit}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'Review resource' }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Review resource' }));
  expect(submit).not.toHaveBeenCalled();
  expect(
    screen.queryByRole('region', { name: 'Request review' }),
  ).not.toBeInTheDocument();
});
