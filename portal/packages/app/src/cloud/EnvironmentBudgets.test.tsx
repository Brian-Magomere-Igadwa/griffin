import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  within,
} from '@testing-library/react';
import { EnvironmentBudgets } from './console/EnvironmentBudgets';
import { CloudApi } from './console/types';
const initial = { cpuMillicores: 1000, memoryMiB: 2048, storageGiB: 10 };
const inventory = {
  checkedAt: '2026-10-23T00:00:00Z',
  minimum: { cpuMillicores: 500, memoryMiB: 1024, storageGiB: 2 },
  maximum: { cpuMillicores: 2000, memoryMiB: 4096, storageGiB: 20 },
  pool: { cpuMillicores: 4000, memoryMiB: 8192, storageGiB: 40 },
  environments: [
    {
      id: 'env-a',
      name: 'product-one',
      tenantRef: 'workspace-a',
      phase: 'Ready',
      revision: 2,
      desired: initial,
      enforced: initial,
      used: { cpuMillicores: 300, memoryMiB: 768, storageGiB: 2 },
    },
  ],
};
afterEach(cleanup);
beforeAll(() =>
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    value: () => '12345678-1234-4234-8234-123456789abc',
    configurable: true,
  }),
);
test('budget editor submits explicit revision/idempotency, preserves failed inputs and distinguishes configured/enforced values', async () => {
  const calls: [string, RequestInit | undefined][] = [];
  let deny = true;
  const api = (async (path, init) => {
    calls.push([path, init]);
    if (init?.method === 'PATCH') {
      if (deny) throw new Error('Current requests exceed selected budget');
      return { phase: 'Queued' };
    }
    return inventory;
  }) as CloudApi;
  render(<EnvironmentBudgets api={api} />);
  await screen.findByRole('button', { name: 'Edit capacity' });
  const table = screen.getByRole('table', {
    name: 'Environment capacity budgets',
  });
  expect(
    within(table).getByRole('columnheader', { name: 'Enforced' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit capacity' }));
  fireEvent.change(screen.getByLabelText('CPU requests (mCPU)'), {
    target: { value: '1500' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Queue capacity update' }),
  );
  await screen.findByText('Current requests exceed selected budget');
  expect(
    (screen.getByLabelText('CPU requests (mCPU)') as HTMLInputElement).value,
  ).toBe('1500');
  const mutation = calls.find(([, init]) => init?.method === 'PATCH')!;
  expect(mutation[0]).toBe('/admin/environments/env-a/budget');
  expect(JSON.parse(mutation[1]!.body as string)).toEqual({
    budget: { ...initial, cpuMillicores: 1500 },
    revision: 2,
  });
  expect(new Headers(mutation[1]!.headers).has('Idempotency-Key')).toBe(true);
  deny = false;
  fireEvent.click(
    screen.getByRole('button', { name: 'Queue capacity update' }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Queue capacity update' }),
    ).toBeNull(),
  );
  expect(screen.getByText(/Budget update queued/)).toBeTruthy();
});
