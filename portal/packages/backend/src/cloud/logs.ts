import { request } from 'node:http';
import type { CloudStore } from './store';
import { CloudError, resourceId, type Owner } from './model';
import { namespaceFor } from './templates';

export const logNamespaces = [
  'kube-system',
  'argocd',
  'physical-portal',
  'physical-authentik',
  'traefik',
  'local-path-storage',
  'physical-observability',
  'physical-monitoring',
  'physical-registry',
  'physical-dns',
  'cert-manager',
  'physical-runners',
  'physical-runner-system',
  'physical-tenant-runners',
  'physical-tenant-runner-system',
];
export function logInput(input: Record<string, unknown>) {
  if (
    Object.keys(input).some(
      k => !['resource', 'namespace', 'window', 'search'].includes(k),
    )
  )
    throw new CloudError(400, 'Unsupported log search fields');
  const minutes =
    input.window === undefined || input.window === '1h'
      ? 60
      : input.window === '6h'
      ? 360
      : input.window === '24h'
      ? 1440
      : 0;
  if (
    !minutes ||
    (input.search !== undefined &&
      (typeof input.search !== 'string' ||
        input.search.length > 200 ||
        /[\u0000-\u001f]/.test(input.search)))
  )
    throw new CloudError(
      400,
      'Choose 1h, 6h or 24h and a search of up to 200 characters',
    );
  return { minutes, search: (input.search as string | undefined) ?? '' };
}
export function logQuery(
  namespace: string,
  resource: string | undefined,
  search: string,
) {
  return `{namespace=${JSON.stringify(namespace)}${
    resource ? `,resource_id=${JSON.stringify(resource)}` : ''
  }}${search ? ` |= ${JSON.stringify(search)}` : ''}`;
}
export function lokiRequest(path: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: 'loki.physical-observability.svc',
        port: 3100,
        path,
        timeout: 18000,
      },
      res => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 1024 * 1024)
            req.destroy(new Error('Log response exceeds limit'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error('Log backend unavailable'));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('Invalid log response'));
          }
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Log query timeout')));
    req.on('error', reject);
    req.end();
  });
}
export class LogSearch {
  private readonly store: Pick<CloudStore, 'get'>;
  private readonly query: typeof lokiRequest;
  constructor(store: Pick<CloudStore, 'get'>, query = lokiRequest) {
    this.store = store;
    this.query = query;
  }
  async search(
    owner: Owner | undefined,
    input: Record<string, unknown>,
    now = new Date(),
  ) {
    // Resolve resource ownership first, including historical logs of deleted resources.
    let namespace: string;
    let resource: string | undefined;
    if (owner) {
      if (typeof input.resource !== 'string')
        throw new CloudError(400, 'Choose an application or service');
      const target = await this.store.get(owner, resourceId(input.resource));
      if (target.kind === 'environment' || !target.environment_id)
        throw new CloudError(400, 'Choose an application or service');
      if (input.namespace !== undefined)
        throw new CloudError(
          400,
          'Tenant namespaces are resolved by the server',
        );
      namespace = namespaceFor(target.environment_id);
      resource = target.id;
    } else {
      if (
        typeof input.namespace !== 'string' ||
        !logNamespaces.includes(input.namespace) ||
        input.resource !== undefined
      )
        throw new CloudError(400, 'Choose a platform namespace');
      namespace = input.namespace;
    }
    const { minutes, search } = logInput(input);
    const params = new URLSearchParams({
      query: logQuery(namespace, resource, search),
      start: String(BigInt(now.getTime() - minutes * 60000) * 1000000n),
      end: String(BigInt(now.getTime()) * 1000000n),
      direction: 'backward',
      limit: '200',
    });
    try {
      const result = await this.query(`/loki/api/v1/query_range?${params}`);
      if (
        result?.status !== 'success' ||
        result.data?.resultType !== 'streams' ||
        !Array.isArray(result.data.result)
      )
        throw new Error('Invalid log response');
      const lines = result.data.result
        .flatMap((stream: any) => {
          if (
            stream.stream?.namespace !== namespace ||
            (resource && stream.stream?.resource_id !== resource)
          )
            throw new Error('Log scope mismatch');
          return (stream.values ?? []).map(([timestamp, text]: string[]) => ({
            timestamp,
            text: String(text).slice(0, 16384),
            pod: String(stream.stream.pod ?? ''),
            container: String(stream.stream.container ?? ''),
          }));
        })
        .sort((a: any, b: any) =>
          a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0,
        )
        .slice(0, 200);
      let bytes = 0;
      const bounded = lines.filter((line: any) => {
        bytes += Buffer.byteLength(line.text);
        return bytes <= 128 * 1024;
      });
      return {
        checkedAt: now.toISOString(),
        namespace,
        retentionHours: 24,
        minutes,
        limit: 200,
        limited: lines.length >= 200 || bounded.length < lines.length,
        lines: bounded,
      };
    } catch {
      throw new CloudError(
        503,
        'Retained logs are unavailable; retry after the collector and log store are Ready',
      );
    }
  }
}
