import { randomBytes } from 'node:crypto';
import { CloudError, type ResourceInput, type ServiceEngine } from './model';
import { KubernetesError, type KubernetesConnection } from './kubernetes';

export const s3MasterConfig =
  '[master.volume_growth]\ncopy_1 = 1\ncopy_2 = 1\ncopy_3 = 1\ncopy_other = 1\n';

export const serviceCatalog = {
  postgresql: {
    image: 'postgres:18.6-alpine3.24',
    port: 5432,
    uid: 70,
    memory: '256Mi',
    requestMemory: '256Mi',
    mount: '/var/lib/postgresql',
  },
  s3: {
    image: 'chrislusf/seaweedfs:4.48',
    port: 8333,
    uid: 1000,
    memory: '512Mi',
    requestMemory: '256Mi',
    mount: '/data',
  },
  valkey: {
    image: 'valkey/valkey:9.1.2-alpine',
    port: 6379,
    uid: 999,
    memory: '128Mi',
    requestMemory: '128Mi',
    mount: '/data',
  },
  rabbitmq: {
    image: 'rabbitmq:4.2.9-alpine',
    port: 5672,
    uid: 999,
    memory: '512Mi',
    requestMemory: '256Mi',
    mount: '/var/lib/rabbitmq',
  },
};
export const serviceName = (id: string) =>
  `svc-${id.replaceAll('-', '').slice(0, 20)}`;
export const credentialName = (id: string) => `${serviceName(id)}-credentials`;

// Secret material is generated directly in the owning virtual API, never written to Git.
export async function serviceCredentials(
  connection: KubernetesConnection,
  id: string,
  engine: ServiceEngine,
  create = false,
) {
  const name = credentialName(id);
  const path = `/api/v1/namespaces/default/secrets/${name}`;
  let secret = await connection.get(path);
  if (!secret && create) {
    const password = randomBytes(32).toString('hex');
    const accessKey = randomBytes(16).toString('hex');
    const data: Record<string, string> = {
      username: 'cloud',
      password,
      accessKey,
    };
    data[
      'valkey.conf'
    ] = `bind 0.0.0.0\nport 6379\nrequirepass ${password}\nappendonly yes\ndir /data\nmaxmemory 80mb\nmaxmemory-policy noeviction\n`;
    data[
      'rabbitmq.conf'
    ] = `default_user = cloud\ndefault_pass = ${password}\nvm_memory_high_watermark.absolute = 256MiB\ndisk_free_limit.absolute = 64MB\n`;
    data['master.toml'] = s3MasterConfig;
    data['s3.json'] = JSON.stringify({
      identities: [
        {
          name: 'cloud',
          credentials: [{ accessKey, secretKey: password }],
          actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'],
        },
      ],
    });
    try {
      await connection.call('POST', '/api/v1/namespaces/default/secrets', {
        apiVersion: 'v1',
        kind: 'Secret',
        type: 'Opaque',
        metadata: {
          name,
          namespace: 'default',
          labels: {
            'homelab-cloud/service-id': id,
            'homelab-cloud/service-engine': engine,
          },
        },
        stringData: data,
      });
    } catch (error) {
      if (!(error instanceof KubernetesError && error.status === 409))
        throw error;
    }
    secret = await connection.get(path);
  }
  if (
    !secret ||
    secret.metadata?.labels?.['homelab-cloud/service-id'] !== id ||
    secret.metadata?.labels?.['homelab-cloud/service-engine'] !== engine
  )
    throw new CloudError(503, 'Service credentials are unavailable');
  const decode = (key: string) =>
    Buffer.from(secret.data?.[key] ?? '', 'base64').toString();
  if (
    !/^[a-f0-9]{64}$/.test(decode('password')) ||
    decode('username') !== 'cloud' ||
    !/^[a-f0-9]{32}$/.test(decode('accessKey'))
  )
    throw new CloudError(503, 'Service credentials are invalid');
  if (engine === 's3' && decode('master.toml') !== s3MasterConfig) {
    await connection.call(
      'PATCH',
      path,
      {
        data: { 'master.toml': Buffer.from(s3MasterConfig).toString('base64') },
      },
      'application/merge-patch+json',
    );
  }
  return {
    username: decode('username'),
    password: decode('password'),
    accessKey: decode('accessKey'),
  };
}

export function serviceManifests(id: string, input: ResourceInput): any[] {
  if (input.kind !== 'service' || !input.engine)
    throw new Error('Expected a managed service');
  const engine = input.engine;
  const catalog = serviceCatalog[engine];
  const name = serviceName(id),
    secret = credentialName(id);
  const labels = { app: name, 'homelab-cloud/service-id': id };
  const envSecret = (key: string) => ({ secretKeyRef: { name: secret, key } });
  const container: any = {
    name: 'service',
    image: catalog.image,
    ports: [{ name: 'service', containerPort: catalog.port }],
    securityContext: {
      allowPrivilegeEscalation: false,
      capabilities: { drop: ['ALL'] },
      readOnlyRootFilesystem: true,
    },
    resources: {
      requests: {
        cpu: '100m',
        memory: catalog.requestMemory,
        'ephemeral-storage': '128Mi',
      },
      limits: {
        cpu: '250m',
        memory: catalog.memory,
        'ephemeral-storage': '512Mi',
      },
    },
    readinessProbe: { tcpSocket: { port: 'service' }, periodSeconds: 5 },
    startupProbe: {
      tcpSocket: { port: 'service' },
      periodSeconds: 5,
      failureThreshold: 60,
    },
    volumeMounts: [
      { name: 'data', mountPath: catalog.mount },
      { name: 'temporary', mountPath: '/tmp' },
    ],
  };
  if (engine === 'postgresql') {
    container.env = [
      { name: 'POSTGRES_USER', valueFrom: envSecret('username') },
      { name: 'POSTGRES_PASSWORD', valueFrom: envSecret('password') },
      { name: 'POSTGRES_DB', value: 'cloud' },
      { name: 'PGDATA', value: '/var/lib/postgresql/18/docker' },
    ];
    container.volumeMounts.push(
      { name: 'shared-memory', mountPath: '/dev/shm' },
      { name: 'socket', mountPath: '/var/run/postgresql' },
    );
    container.args = [
      'postgres',
      '-c',
      'shared_buffers=32MB',
      '-c',
      'max_connections=30',
    ];
  } else {
    container.volumeMounts.push({
      name: 'configuration',
      mountPath: '/etc/cloud-service',
      readOnly: true,
    });
    if (engine === 'valkey')
      container.args = ['valkey-server', '/etc/cloud-service/valkey.conf'];
    if (engine === 'rabbitmq') {
      // A kubelet fsGroup remount can make the retained cookie group-readable.
      // Repair only this instance's cookie as its existing unprivileged owner.
      container.command = ['sh', '-ec'];
      container.args = [
        'if [ -f /var/lib/rabbitmq/.erlang.cookie ]; then chmod 600 /var/lib/rabbitmq/.erlang.cookie; fi; exec docker-entrypoint.sh rabbitmq-server',
      ];
      container.env = [
        { name: 'RABBITMQ_CONFIG_FILE', value: '/etc/cloud-service/rabbitmq' },
        // Stable for this single-instance service; independent of syncer hostname rewriting.
        { name: 'RABBITMQ_NODENAME', value: 'rabbit@localhost' },
        { name: 'RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS', value: '+S 1:1' },
      ];
    }
    if (engine === 's3') {
      container.command = ['weed'];
      container.args = [
        '-config_dir=/etc/cloud-service',
        'server',
        '-dir=/data',
        '-s3',
        '-s3.port=8333',
        '-s3.config=/etc/cloud-service/s3.json',
        '-ip=127.0.0.1',
        '-ip.bind=0.0.0.0',
        '-volume.max=16',
        '-master.volumeSizeLimitMB=32',
        '-volume.fileSizeLimitMB=8',
        '-master.telemetry=false',
      ];
    }
  }
  return [
    {
      apiVersion: 'v1',
      kind: 'PersistentVolumeClaim',
      metadata: {
        name: `${name}-data`,
        namespace: 'default',
        labels,
        annotations: {
          'argocd.argoproj.io/sync-options': 'Prune=false,Delete=false',
        },
      },
      spec: {
        accessModes: ['ReadWriteOnce'],
        storageClassName: 'local-path',
        resources: { requests: { storage: '1Gi' } },
      },
    },
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name, namespace: 'default', labels },
      spec: {
        selector: { app: name },
        ports: [{ name: 'service', port: catalog.port, targetPort: 'service' }],
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'StatefulSet',
      metadata: { name, namespace: 'default', labels },
      spec: {
        serviceName: name,
        replicas: 1,
        selector: { matchLabels: { app: name } },
        template: {
          metadata: { labels },
          spec: {
            automountServiceAccountToken: false,
            securityContext: {
              runAsNonRoot: true,
              runAsUser: catalog.uid,
              runAsGroup: catalog.uid,
              fsGroup: catalog.uid,
              seccompProfile: { type: 'RuntimeDefault' },
            },
            containers: [container],
            volumes: [
              {
                name: 'data',
                persistentVolumeClaim: { claimName: `${name}-data` },
              },
              { name: 'temporary', emptyDir: { sizeLimit: '128Mi' } },
              ...(engine === 'postgresql'
                ? [
                    {
                      name: 'shared-memory',
                      emptyDir: { medium: 'Memory', sizeLimit: '64Mi' },
                    },
                    { name: 'socket', emptyDir: { sizeLimit: '16Mi' } },
                  ]
                : [{ name: 'configuration', secret: { secretName: secret } }]),
            ],
          },
        },
      },
    },
  ];
}
