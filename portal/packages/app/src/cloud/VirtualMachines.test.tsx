import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import { VirtualMachines } from './console/VirtualMachines';
afterEach(cleanup);
test('pilot clearly distinguishes unavailable capacity and never offers creation to viewers', async () => {
  const api = jest.fn().mockResolvedValue({
    available: true,
    capacity: { maximum: 1, occupied: false },
    machines: [],
  });
  render(<VirtualMachines api={api} owner={false} />);
  await screen.findByText('Your next Linux machine');
  expect(
    screen.queryByRole('button', { name: 'Create virtual machine' }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText(/VM usage is not included in simulated billing yet/),
  ).toBeInTheDocument();
});
test('VM deletion requires an explicit confirmation and sends only the intended owned identity', async () => {
  const api = jest.fn().mockResolvedValue({
    available: true,
    capacity: { maximum: 1, occupied: true },
    machines: [
      {
        id: 'owned-vm',
        name: 'my-vm',
        phase: 'Running',
        desired: 'Running',
        message: null,
        ssh: null,
      },
    ],
  });
  render(<VirtualMachines api={api} owner />);
  await screen.findByRole('heading', { name: 'my-vm' });
  expect(
    screen.queryByRole('button', { name: 'Delete VM and disk' }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'SSH & access' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Delete VM and disk' }),
  );
  expect(api.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
  await waitFor(() =>
    expect(
      api.mock.calls.some(([p]) => p === '/virtual-machines/owned-vm/delete'),
    ).toBe(true),
  );
  expect(
    JSON.parse(
      api.mock.calls.find(
        ([p]) => p === '/virtual-machines/owned-vm/delete',
      )![1].body,
    ),
  ).toEqual({ confirm: 'DELETE VM AND DISK' });
});
test('administrator inventory uses its protected endpoint without offering tenant lifecycle controls', async () => {
  const api = jest.fn().mockResolvedValue({
    available: true,
    capacity: { maximum: 1, occupied: true },
    machines: [
      {
        id: 'owned-vm',
        name: 'my-vm',
        tenantRef: 'workspace-a',
        phase: 'Running',
        desired: 'Running',
        message: null,
        ssh: null,
      },
    ],
  });
  render(<VirtualMachines api={api} owner={false} administrator />);
  await screen.findByText('workspace-a');
  expect(api.mock.calls[0][0]).toBe('/admin/virtual-machines');
  expect(
    screen.queryByRole('button', { name: 'Delete VM and disk' }),
  ).not.toBeInTheDocument();
});
