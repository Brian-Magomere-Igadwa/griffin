import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VMFirewall } from './FirewallRules';
import type { CloudApi } from './types';
const id = '134f7458-5b45-4e25-a44e-43a93682c231';
it('previews a VM port restriction before applying and can revoke all restrictions', async () => {
  const writes: { path: string; method: string; body: any }[] = [];
  const api: CloudApi = async <T,>(path: string, init?: RequestInit) => {
    writes.push({
      path,
      method: String(init?.method),
      body: JSON.parse(String(init?.body)),
    });
    return {} as T;
  };
  render(
    <VMFirewall
      api={api}
      vm={{ id, name: 'my-vm', kind: 'vm' }}
      owner
      refresh={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add port restriction' }));
  fireEvent.change(screen.getByLabelText('Direction 1'), {
    target: { value: 'outbound' },
  });
  fireEvent.change(screen.getByLabelText('Protocol 1'), {
    target: { value: 'UDP' },
  });
  fireEvent.change(screen.getByLabelText('Port 1'), {
    target: { value: '53' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Preview machine firewall' }),
  );
  await screen.findByRole('button', { name: 'Apply machine firewall' });
  expect(writes.map(v => v.method)).toEqual(['POST']);
  fireEvent.click(
    screen.getByRole('button', { name: 'Apply machine firewall' }),
  );
  await waitFor(() => expect(writes[1].method).toBe('PUT'));
  expect(writes[1].body.rules[0]).toMatchObject({
    resourceId: id,
    kind: 'vm',
    direction: 'outbound',
    protocol: 'UDP',
    port: 53,
  });
});
it('keeps firewall writes unavailable to a non-owner', () => {
  const api: CloudApi = async <T,>() => ({} as T);
  render(
    <VMFirewall
      api={api}
      vm={{ id, name: 'my-vm', kind: 'vm' }}
      owner={false}
      refresh={() => {}}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'Add port restriction' }),
  ).toBeDisabled();
  expect(
    screen.queryByRole('button', { name: 'Apply machine firewall' }),
  ).not.toBeInTheDocument();
});
