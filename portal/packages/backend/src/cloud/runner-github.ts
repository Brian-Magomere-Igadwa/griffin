import {
  createHash,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto';
import { request } from 'node:https';
import { CloudError } from './model';
export const tenantRunnerAppId = 5451997;
export const runnerCallbackPath = '/api/cloud/runners/github/callback';
export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
export function nonce() {
  return randomBytes(32).toString('base64url');
}
export function seal(value: unknown, key: Buffer, context: string) {
  if (key.length !== 32)
    throw new Error('Runner encryption key must contain 32 bytes');
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), encrypted]).toString('base64');
}
export function unseal(value: string, key: Buffer, context: string) {
  const data = Buffer.from(value, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  d.setAAD(Buffer.from(context));
  d.setAuthTag(data.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([d.update(data.subarray(28)), d.final()]).toString(),
  );
}
// Exact destinations; redirects, arbitrary URLs and remote error bodies are never propagated.
export function githubRequest(
  path: string,
  token?: string,
  body?: Record<string, unknown>,
): Promise<any> {
  const oauth = path === '/login/oauth/access_token';
  if (
    !oauth &&
    (!path.startsWith('/') || path.startsWith('//') || /[\r\n]/.test(path))
  )
    throw new Error('Invalid GitHub path');
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = request(
      {
        hostname: oauth ? 'github.com' : 'api.github.com',
        path,
        method: payload ? 'POST' : 'GET',
        timeout: 15000,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'griffin-tenant-runners',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      res => {
        let size = 0;
        const chunks: Buffer[] = [];
        res.on('data', (b: Buffer) => {
          size += b.length;
          if (size > 2 * 1024 * 1024) req.destroy();
          else chunks.push(b);
        });
        res.on('error', () =>
          reject(new CloudError(503, 'GitHub response interrupted')),
        );
        res.on('end', () => {
          if (res.statusCode !== 200 && res.statusCode !== 201) {
            reject(
              new CloudError(
                res.statusCode === 401 ||
                res.statusCode === 403 ||
                res.statusCode === 404
                  ? 403
                  : 503,
                'GitHub access could not be verified',
              ),
            );
            return;
          }
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString());
            if (result.error) throw Error();
            resolve(result);
          } catch {
            reject(
              new CloudError(503, 'GitHub authorization did not complete'),
            );
          }
        });
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => reject(new CloudError(503, 'GitHub is unavailable')));
    req.end(payload);
  });
}
export function eligibleRepository(repository: any) {
  return (
    Number.isSafeInteger(repository?.id) &&
    repository.id > 0 &&
    repository.private === true &&
    repository.permissions?.admin === true &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository.full_name ?? '') &&
    !repository.archived &&
    !repository.disabled
  );
}
export function authorizationUrl(
  clientId: string,
  origin: string,
  state: string,
  verifier: string,
) {
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: origin + runnerCallbackPath,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    scope: 'offline_access',
  });
  return 'https://github.com/login/oauth/authorize?' + query;
}
