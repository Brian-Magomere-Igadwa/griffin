import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from '@testing-library/react';
import { Artifacts } from './console/Artifacts';
afterEach(cleanup);
const resources = [
  {
    id: 's3-id',
    kind: 'service' as const,
    name: 'files',
    phase: 'Ready',
    environment_id: 'env',
    status_message: null,
    spec: { engine: 's3' },
  },
];
test('artifact browser connects to owned S3 buckets and creates a named bucket', async () => {
  const api = jest.fn().mockImplementation(async (path, init) =>
    init?.method
      ? { bucket: 'new-bucket' }
      : path.endsWith('/buckets')
      ? {
          maxUploadBytes: 8388608,
          buckets: [{ name: 'builds', createdAt: '2026-10-24' }],
        }
      : {
          cursor: null,
          objects: [
            {
              key: 'hello.txt',
              size: 12,
              modifiedAt: '2026-10-24',
              etag: 'abc',
            },
          ],
        },
  );
  render(<Artifacts api={api} resources={resources} owner />);
  fireEvent.click(screen.getByRole('tab', { name: 'Recent files' }));
  await screen.findByText('hello.txt');
  fireEvent.click(screen.getByRole('tab', { name: 'Buckets' }));
  fireEvent.change(screen.getByLabelText('New bucket name'), {
    target: { value: 'new-bucket' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create bucket' }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      '/services/s3-id/artifacts/buckets',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ bucket: 'new-bucket' }),
      }),
    ),
  );
});
test('nonowners cannot query artifacts or see mutation controls', () => {
  const api = jest.fn();
  render(<Artifacts api={api} resources={resources} owner={false} />);
  expect(api).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Create bucket' })).toBeNull();
});
