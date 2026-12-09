import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import {
  S3Client,
  ListBucketsCommand,
  CreateBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { CloudError, type Owner } from './model';
import type { CloudStore } from './store';
import { guestConnection, type KubernetesConnection } from './kubernetes';
import { serviceCredentials, serviceName } from './services';
import { namespaceFor } from './templates';
export const artifactMaxBytes = 8 * 1024 * 1024;
export function artifactBucket(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(value)
  )
    throw new CloudError(
      400,
      'Use a bucket name of 3–63 lowercase letters, digits or hyphens',
    );
  return value;
}
export function artifactKey(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value ||
    Buffer.byteLength(value) > 1024 ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    throw new CloudError(
      400,
      'Use an object key of 1–1024 bytes without control characters',
    );
  return value;
}
export function selectArtifactPod(
  items: any[],
  id: string,
  environment: string,
) {
  const namespace = namespaceFor(environment),
    name = `${serviceName(id)}-0`;
  const selected = items.filter(
    p =>
      p.metadata?.namespace === namespace &&
      p.metadata?.name === `${name}-x-default-x-environment` &&
      p.metadata?.labels?.['homelab-cloud/service-id'] === id &&
      p.metadata?.labels?.['vcluster.loft.sh/managed-by'] === 'environment' &&
      p.metadata?.annotations?.['vcluster.loft.sh/object-name'] === name &&
      p.metadata?.annotations?.['vcluster.loft.sh/object-namespace'] ===
        'default' &&
      !p.spec?.hostNetwork &&
      !p.metadata?.deletionTimestamp &&
      p.status?.conditions?.some(
        (c: any) => c.type === 'Ready' && c.status === 'True',
      ) &&
      isIP(p.status?.podIP ?? '') === 4,
  );
  if (selected.length !== 1)
    throw new CloudError(503, 'Owned object-storage workload is unavailable');
  return selected[0].status.podIP as string;
}
export class ArtifactService {
  constructor(privateStore: CloudStore, privateHost: KubernetesConnection) {
    this.store = privateStore;
    this.host = privateHost;
  }
  private readonly store: CloudStore;
  private readonly host: KubernetesConnection;
  private async target(owner: Owner, id: string) {
    const resource = await this.store.get(owner, id);
    if (
      resource.kind !== 'service' ||
      resource.spec.engine !== 's3' ||
      resource.phase !== 'Ready' ||
      !resource.environment_id
    )
      throw new CloudError(409, 'Choose a Ready S3 service');
    const namespace = namespaceFor(resource.environment_id);
    const pods = await this.host.get(
      `/api/v1/namespaces/${namespace}/pods?labelSelector=${encodeURIComponent(
        `homelab-cloud/service-id=${id}`,
      )}&limit=10`,
    );
    if (!Array.isArray(pods?.items) || pods.metadata?.continue)
      throw new CloudError(
        503,
        'Object-storage workload inventory is unavailable',
      );
    const ip = selectArtifactPod(pods.items, id, resource.environment_id);
    const guest = await guestConnection(this.host, resource.environment_id);
    if (!guest) throw new CloudError(503, 'Environment API is unavailable');
    const credentials = await serviceCredentials(guest.connection, id, 's3');
    return new S3Client({
      region: 'us-east-1',
      endpoint: `http://${ip}:8333`,
      forcePathStyle: true,
      credentials: {
        accessKeyId: credentials.accessKey,
        secretAccessKey: credentials.password,
      },
      maxAttempts: 2,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      requestHandler: { connectionTimeout: 3000, requestTimeout: 15000 },
    });
  }
  private async execute<T>(
    owner: Owner,
    id: string,
    work: (client: S3Client) => Promise<T>,
  ) {
    const client = await this.target(owner, id);
    try {
      return await work(client);
    } catch (error: any) {
      if (error instanceof CloudError) throw error;
      const code = error?.$metadata?.httpStatusCode;
      throw new CloudError(
        code === 404 ? 404 : [409, 412].includes(code) ? 409 : 503,
        code === 404
          ? 'Bucket or object not found'
          : [409, 412].includes(code)
          ? 'This bucket or object already exists; choose another name'
          : 'Object storage is unavailable; check the service and try again',
      );
    } finally {
      client.destroy();
    }
  }
  private audit(owner: Owner, id: string, action: string, details: object) {
    return this.store
      .db('cloud_admin_actions')
      .insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action,
        details: JSON.stringify({ resourceId: id, ...details }),
      });
  }
  async buckets(owner: Owner, id: string) {
    return this.execute(owner, id, async client => {
      const response = await client.send(new ListBucketsCommand({}), {
        abortSignal: AbortSignal.timeout(20000),
      });
      return {
        checkedAt: new Date().toISOString(),
        maxUploadBytes: artifactMaxBytes,
        buckets: (response.Buckets ?? [])
          .slice(0, 100)
          .map(b => ({
            name: b.Name,
            createdAt: b.CreationDate?.toISOString(),
          })),
      };
    });
  }
  async createBucket(owner: Owner, id: string, input: unknown) {
    return this.execute(owner, id, async client => {
      const bucket = artifactBucket(input);
      await client.send(new CreateBucketCommand({ Bucket: bucket }), {
        abortSignal: AbortSignal.timeout(20000),
      });
      await this.audit(owner, id, 'ArtifactBucketCreated', { bucket });
      return { bucket };
    });
  }
  async objects(owner: Owner, id: string, input: Record<string, unknown>) {
    return this.execute(owner, id, async client => {
      if (
        Object.keys(input).some(
          k => !['bucket', 'prefix', 'cursor'].includes(k),
        ) ||
        (input.prefix !== undefined &&
          (typeof input.prefix !== 'string' ||
            Buffer.byteLength(input.prefix) > 1024)) ||
        (input.cursor !== undefined &&
          (typeof input.cursor !== 'string' || input.cursor.length > 4096))
      )
        throw new CloudError(400, 'Invalid object-list filters');
      const result = await client.send(
        new ListObjectsV2Command({
          Bucket: artifactBucket(input.bucket),
          Prefix: input.prefix as string | undefined,
          ContinuationToken: input.cursor as string | undefined,
          MaxKeys: 100,
        }),
        { abortSignal: AbortSignal.timeout(20000) },
      );
      return {
        checkedAt: new Date().toISOString(),
        cursor: result.NextContinuationToken ?? null,
        objects: (result.Contents ?? []).map(o => ({
          key: o.Key,
          size: o.Size,
          modifiedAt: o.LastModified?.toISOString(),
          etag: o.ETag,
        })),
      };
    });
  }
  async upload(
    owner: Owner,
    id: string,
    bucketInput: unknown,
    keyInput: unknown,
    body: unknown,
  ) {
    return this.execute(owner, id, async client => {
      const bucket = artifactBucket(bucketInput),
        key = artifactKey(keyInput);
      if (!Buffer.isBuffer(body) || body.length > artifactMaxBytes)
        throw new CloudError(400, 'Upload a binary file of at most 8 MiB');
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: 'application/octet-stream',
          IfNoneMatch: '*',
        }),
        { abortSignal: AbortSignal.timeout(25000) },
      );
      await this.audit(owner, id, 'ArtifactUploaded', {
        bucket,
        key,
        bytes: body.length,
      });
      return { bucket, key, bytes: body.length };
    });
  }
  async download(
    owner: Owner,
    id: string,
    bucketInput: unknown,
    keyInput: unknown,
  ) {
    return this.execute(owner, id, async client => {
      const bucket = artifactBucket(bucketInput),
        key = artifactKey(keyInput);
      const result = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(25000) },
      );
      if ((result.ContentLength ?? 0) > artifactMaxBytes) {
        result.Body?.transformToWebStream().cancel();
        throw new CloudError(
          413,
          'Use the S3 CLI for downloads larger than 8 MiB',
        );
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      if (!result.Body)
        throw new CloudError(503, 'Object response is unavailable');
      for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
        bytes += chunk.length;
        if (bytes > artifactMaxBytes)
          throw new CloudError(
            413,
            'Use the S3 CLI for downloads larger than 8 MiB',
          );
        chunks.push(Buffer.from(chunk));
      }
      return { key, body: Buffer.concat(chunks) };
    });
  }
  async remove(
    owner: Owner,
    id: string,
    bucketInput: unknown,
    keyInput: unknown,
  ) {
    return this.execute(owner, id, async client => {
      const bucket = artifactBucket(bucketInput),
        key = artifactKey(keyInput);
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), {
        abortSignal: AbortSignal.timeout(20000),
      });
      await this.audit(owner, id, 'ArtifactDeleted', { bucket, key });
    });
  }
}
