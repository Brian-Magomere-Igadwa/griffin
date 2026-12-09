import { request, Agent } from 'node:https';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { namespaceFor, workloadName } from './templates';

// A virtual administrator can label extra Services with an existing application ID.
// Require the pinned syncer's generated identity and the curated Service contract.
export function selectApplicationService(
  services: any[],
  id: string,
  namespace: string,
  port: number,
) {
  const name = workloadName(id);
  return services.find(
    service =>
      service.metadata?.namespace === namespace &&
      service.metadata?.name === `${name}-x-default-x-environment` &&
      service.metadata?.labels?.['homelab-cloud/application-id'] === id &&
      service.metadata?.labels?.['vcluster.loft.sh/managed-by'] ===
        'environment' &&
      service.metadata?.annotations?.['vcluster.loft.sh/object-name'] ===
        name &&
      service.metadata?.annotations?.['vcluster.loft.sh/object-namespace'] ===
        'default' &&
      service.spec?.type === 'ClusterIP' &&
      !service.spec.externalName &&
      !service.spec.externalIPs?.length &&
      service.spec.clusterIP !== 'None' &&
      service.spec.selector?.app === name &&
      service.spec.ports?.length === 1 &&
      service.spec.ports[0].port === port &&
      service.spec.ports[0].targetPort === 'http',
  );
}

export class KubernetesError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Kubernetes request failed (${status})`);
    this.status = status;
  }
}

export class KubernetesConnection {
  private readonly server: string;
  private readonly ca: string;
  private readonly token: () => Promise<string>;
  constructor(server: string, ca: string, token: () => Promise<string>) {
    if (!server.startsWith('https://'))
      throw new Error('Kubernetes TLS is required');
    this.server = server;
    this.ca = ca;
    this.token = token;
  }

  async call(
    method: string,
    path: string,
    body?: unknown,
    contentType = 'application/json',
  ): Promise<any> {
    if (!path.startsWith('/') || path.startsWith('//'))
      throw new Error('Invalid Kubernetes request path');
    const token = await this.token();
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = request(
        new URL(path, this.server),
        {
          method,
          agent: new Agent({ ca: this.ca, rejectUnauthorized: true }),
          timeout: 10_000,
          headers: {
            Authorization: `Bearer ${token.trim()}`,
            ...(payload
              ? {
                  'Content-Type': contentType,
                  'Content-Length': Buffer.byteLength(payload),
                }
              : {}),
          },
        },
        res => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > 2 * 1024 * 1024) {
              req.destroy(new Error('Kubernetes response exceeded size limit'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            if ((res.statusCode ?? 500) >= 400) {
              reject(new KubernetesError(res.statusCode ?? 500));
              return;
            }
            const text = Buffer.concat(chunks).toString('utf8');
            try {
              resolve(JSON.parse(text));
            } catch {
              resolve(text);
            }
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () =>
        req.destroy(new Error('Kubernetes request timed out')),
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async get(path: string): Promise<any | undefined> {
    try {
      return await this.call('GET', path);
    } catch (error) {
      if (error instanceof KubernetesError && error.status === 404)
        return undefined;
      throw error;
    }
  }
}

export async function hostConnection() {
  const directory = '/etc/homelab-cloud/kubernetes';
  const ca = await readFile(`${directory}/ca.crt`, 'utf8');
  return new KubernetesConnection('https://kubernetes.default.svc', ca, () =>
    readFile(`${directory}/token`, 'utf8'),
  );
}

export async function guestConnection(
  host: KubernetesConnection,
  environmentId: string,
) {
  const namespace = namespaceFor(environmentId);
  const secret = await host.get(
    `/api/v1/namespaces/${namespace}/secrets/environment-access`,
  );
  if (!secret?.data?.config) return undefined;
  const yaml = Buffer.from(secret.data.config, 'base64').toString('utf8');
  const config = parse(yaml, { maxAliasCount: 20, uniqueKeys: true });
  const cluster = config?.clusters?.[0]?.cluster;
  const token = config?.users?.[0]?.user?.token;
  const expectedServer = `https://environment.${namespace}.svc:443`;
  if (
    cluster?.server !== expectedServer ||
    cluster?.['insecure-skip-tls-verify'] ||
    typeof token !== 'string' ||
    !token
  ) {
    throw new Error('Unexpected tenant API access configuration');
  }
  const encodedCa = cluster['certificate-authority-data'];
  if (typeof encodedCa !== 'string' || encodedCa.length > 64 * 1024)
    throw new Error('Missing tenant API CA');
  const ca = Buffer.from(encodedCa, 'base64').toString('utf8');
  return {
    connection: new KubernetesConnection(expectedServer, ca, async () => token),
    ca,
    encodedCa,
    token,
    namespace,
    server: expectedServer,
  };
}
