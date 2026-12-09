import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from '@testing-library/react';
import { RegistryCleanup } from './console/RegistryCleanup';
afterEach(cleanup);
const repo = 't-owned/app';
const preview = {
  repository: repo,
  previewId: 'preview',
  policy: '',
  candidates: [{ digest: 'sha256:example', pushedAt: '2020-01-01', size: 10 }],
  blockers: [],
  note: 'GC separate',
};
test('cleanup previews first and requires explicit confirmation before removing artifacts', async () => {
  const calls: string[] = [];
  const api = async <T,>(path: string, options?: RequestInit) => {
    calls.push((options?.method ?? 'GET') + ' ' + path);
    return (
      options?.method === 'POST' ? { deleted: ['sha256:example'] } : preview
    ) as T;
  };
  render(<RegistryCleanup api={api} repositories={[{ name: repo }]} />);
  expect(
    screen.queryByRole('button', {
      name: 'Confirm removal of untagged artifacts',
    }),
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'Preview untagged cleanup' }),
  );
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Confirm removal of untagged artifacts',
    }),
  );
  await waitFor(() => expect(calls).toContain('POST /registry/cleanup'));
});
test('an inventory blocker prevents confirmation', async () => {
  const api = async <T,>() =>
    ({ ...preview, blockers: ['Custom controllers block cleanup'] } as T);
  render(<RegistryCleanup api={api} repositories={[{ name: repo }]} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Preview untagged cleanup' }),
  );
  expect(
    await screen.findByRole('button', {
      name: 'Confirm removal of untagged artifacts',
    }),
  ).toBeDisabled();
});
