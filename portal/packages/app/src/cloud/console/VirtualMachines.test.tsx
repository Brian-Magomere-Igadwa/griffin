import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { VirtualMachines } from './VirtualMachines';
import { CloudApi } from './types';
const running = {
  id: 'vm-a',
  name: 'actual-machine',
  phase: 'Running',
  desired: 'Running',
  message: null,
  ssh: { host: '192.0.2.10', port: 31022, username: 'debian' },
};
function fixture(machines = [running], occupied = true) {
  const writes: { path: string; body: unknown }[] = [];
  const api: CloudApi = async <T,>(
    path: string,
    init?: RequestInit,
  ): Promise<T> => {
    if (init?.method === 'POST') {
      writes.push({ path, body: JSON.parse(String(init.body)) });
      return {} as T;
    }
    return {
      available: true,
      capacity: { maximum: 1, occupied },
      images: [
        { id: 'debian-13', name: 'Debian 13' },
        { id: 'ubuntu-24.04', name: 'Ubuntu Server 24.04 LTS' },
      ],
      machines,
    } as T;
  };
  return { api, writes };
}
it('shows real machine state in compact cards and confirms lifecycle interruption before posting', async () => {
  const f = fixture();
  render(<VirtualMachines api={f.api} owner />);
  await screen.findByRole('heading', { name: 'actual-machine' });
  expect(
    screen.getByText('Running', { selector: '.hc-badge' }),
  ).toBeInTheDocument();
  expect(screen.queryByLabelText('Machine name')).not.toBeInTheDocument();
  expect(screen.queryByText(/ssh -i/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reboot' }));
  expect(f.writes).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm reboot' }));
  await waitFor(() =>
    expect(f.writes).toEqual([
      { path: '/virtual-machines/vm-a/reboot', body: {} },
    ]),
  );
  fireEvent.click(screen.getByRole('tab', { name: 'SSH & access' }));
  expect(
    await screen.findByLabelText('actual-machine SSH connection'),
  ).toHaveTextContent('ssh -i ~/.ssh/your-key -p 31022 debian@192.0.2.10');
  fireEvent.click(screen.getByRole('button', { name: 'Delete VM and disk' }));
  expect(f.writes).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
  await waitFor(() =>
    expect(f.writes[1]).toEqual({
      path: '/virtual-machines/vm-a/delete',
      body: { confirm: 'DELETE VM AND DISK' },
    }),
  );
});
it('opens creation only on request and preserves the existing public-key request body', async () => {
  const f = fixture([], false);
  render(<VirtualMachines api={f.api} owner />);
  await screen.findByText('Your next Linux machine');
  expect(screen.queryByLabelText('Machine name')).not.toBeInTheDocument();
  fireEvent(window, new Event('griffin:create-machine'));
  fireEvent.change(screen.getByLabelText('Machine name'), {
    target: { value: 'new-machine' },
  });
  fireEvent.change(screen.getByLabelText('SSH public key'), {
    target: { value: 'ssh-ed25519 AAAAtest user@device' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Create virtual machine' }),
  );
  await waitFor(() =>
    expect(f.writes).toEqual([
      {
        path: '/virtual-machines',
        body: {
          name: 'new-machine',
          sshPublicKey: 'ssh-ed25519 AAAAtest user@device',
          os: 'debian-13',
        },
      },
    ]),
  );
  await waitFor(() =>
    expect(screen.queryByLabelText('Machine name')).not.toBeInTheDocument(),
  );
});
it('keeps occupied creation and non-owner controls unavailable without leaking SSH commands', async () => {
  const f = fixture();
  render(<VirtualMachines api={f.api} owner={false} administrator />);
  await screen.findByRole('heading', { name: 'actual-machine' });
  const tabs = screen.getByRole('tablist', {
    name: 'Virtual machine sections',
  });
  expect(
    within(tabs).getByRole('tab', { name: 'VM inventory' }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Reboot' }),
  ).not.toBeInTheDocument();
  fireEvent(window, new Event('griffin:create-machine'));
  expect(screen.queryByLabelText('Machine name')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Capacity policy' }));
  expect(screen.queryByText(/ssh -i/)).not.toBeInTheDocument();
  expect(f.writes).toHaveLength(0);
});
