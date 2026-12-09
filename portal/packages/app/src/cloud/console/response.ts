export class CloudError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = 'CloudError';
  }
}
export async function readCloudResponse<T>(
  response: Response,
  init?: RequestInit,
): Promise<T> {
  const expected = new Headers(init?.headers).get('X-Cloud-Workspace');
  if (
    response.ok &&
    expected &&
    response.headers.get('X-Cloud-Workspace') !== expected
  )
    throw new CloudError(
      'Workspace response could not be verified. Refresh after the portal rollout completes.',
      503,
    );
  if (
    response.ok &&
    response.headers.get('Content-Type')?.split(';')[0] ===
      'application/octet-stream'
  )
    return (await response.blob()) as T;
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    throw new CloudError(
      `The server returned an unreadable response (${response.status}).`,
      response.status,
    );
  }
  if (!response.ok)
    throw new CloudError(
      data && typeof data === 'object' && 'error' in data
        ? String(data.error)
        : `Request failed (${response.status})`,
      response.status,
    );
  return data as T;
}
