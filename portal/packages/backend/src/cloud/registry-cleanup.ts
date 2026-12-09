import { createHash, randomUUID } from 'node:crypto';
import { CloudError, type Owner } from './model';
import type { CloudStore } from './store';
import { workspaceAccess } from './workspaces';
import { ownedRegistryRepository, registryHost } from './registry-scope';

type Call = (method: string, path: string, body?: unknown) => Promise<any>;
type Connect = (
  id: string,
) => Promise<{ connection: { get(path: string): Promise<any> } } | undefined>;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const workloadPaths = [
  '/api/v1/pods',
  '/apis/apps/v1/deployments',
  '/apis/apps/v1/statefulsets',
  '/apis/apps/v1/daemonsets',
  '/apis/apps/v1/replicasets',
  '/apis/batch/v1/jobs',
  '/apis/batch/v1/cronjobs',
  '/api/v1/replicationcontrollers',
];

/** Only untagged artifacts qualify. Tagged rollback releases are always retained. */
export function cleanupCandidates(
  artifacts: any[],
  protectedDigests: Set<string>,
  now: number,
) {
  const sorted = [...artifacts].sort(
    (a, b) => Date.parse(b.push_time) - Date.parse(a.push_time),
  );
  return sorted
    .filter(
      (a, index) =>
        index >= 10 &&
        digestPattern.test(a.digest) &&
        Number.isFinite(Date.parse(a.push_time)) &&
        Date.parse(a.push_time) <= now - 7 * 86400000 &&
        (a.tags === null || (Array.isArray(a.tags) && a.tags.length === 0)) &&
        !protectedDigests.has(a.digest),
    )
    .map(a => ({
      digest: a.digest as string,
      pushedAt: a.push_time as string,
      size: Number(a.size) || 0,
    }));
}

function images(value: any, result: Set<string>) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.image === 'string') result.add(value.image);
  if (typeof value.imageID === 'string') result.add(value.imageID);
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) child.forEach(v => images(v, result));
    else if (child && typeof child === 'object') images(child, result);
  }
}

export class RegistryCleanup {
  private readonly store: CloudStore;
  private readonly call: Call;
  private readonly connect: Connect;
  constructor(store: CloudStore, call: Call, connect: Connect) {
    this.store = store;
    this.call = call;
    this.connect = connect;
  }

  async preview(owner: Owner, input: unknown) {
    await workspaceAccess(this.store.db, owner, 'owner');
    const owned = ownedRegistryRepository(owner.tenantRef, input);
    const protectedDigests = new Set<string>();
    const observed = new Set<string>();
    const resources = await this.store
      .db('cloud_resources')
      .where({ tenant_ref: owner.tenantRef })
      .whereNot({ phase: 'Deleted' });
    for (const resource of resources) images(resource.spec, observed);
    const blockers: string[] = [];
    for (const environment of resources.filter(r => r.kind === 'environment')) {
      if (environment.phase !== 'Ready') {
        blockers.push('An environment is not Ready; cleanup is blocked.');
        continue;
      }
      const guest = await this.connect(environment.id);
      if (!guest)
        throw new CloudError(
          503,
          'Environment inventory unavailable; cleanup is blocked',
        );
      for (const path of workloadPaths) {
        const listing = await guest.connection.get(path + '?limit=200');
        if (!Array.isArray(listing?.items) || listing.metadata?.continue)
          throw new CloudError(
            503,
            'Workload inventory unavailable or truncated; cleanup is blocked',
          );
        for (const object of listing.items) images(object, observed);
      }
      // Arbitrary CRDs can hold dormant image references that the built-in inventory
      // cannot resolve. Do not infer that absence from Pods means safe to delete.
      const custom = await guest.connection.get(
        '/apis/apiextensions.k8s.io/v1/customresourcedefinitions?limit=1',
      );
      if (!Array.isArray(custom?.items))
        throw new CloudError(
          503,
          'Custom-controller inventory unavailable; cleanup is blocked',
        );
      if (custom.items.length || custom.metadata?.continue)
        blockers.push(
          'An environment has custom resource definitions; automatic deletion is blocked because dormant image references cannot be proven absent.',
        );
    }
    for (const image of observed) {
      const match =
        image.match(/(?:@|\/\/)(sha256:[a-f0-9]{64})$/) ??
        image.match(/^(sha256:[a-f0-9]{64})$/);
      if (match) protectedDigests.add(match[1]);
    }
    const artifacts: any[] = [];
    for (let page = 1; page <= 11; page++) {
      const result = await this.call(
        'GET',
        `${owned.path}?page=${page}&page_size=100&with_tag=true`,
      );
      if (!Array.isArray(result))
        throw new CloudError(503, 'Registry inventory unavailable');
      if (page === 11 && result.length)
        throw new CloudError(
          409,
          'Repository exceeds the 1000-artifact cleanup limit',
        );
      artifacts.push(...result);
      if (result.length < 100) break;
    }
    // Resolve desired tagged references too, even when a workload has not started.
    for (const artifact of artifacts) {
      if (
        (artifact.tags ?? []).some((tag: any) =>
          observed.has(`${registryHost}/${input}:${tag.name}`),
        )
      )
        protectedDigests.add(artifact.digest);
    }
    const candidates = cleanupCandidates(
      artifacts,
      protectedDigests,
      Date.now(),
    );
    const previewId = createHash('sha256')
      .update(JSON.stringify({ repository: input, candidates, blockers }))
      .digest('hex');
    return {
      repository: input as string,
      previewId,
      candidates,
      blockers: [...new Set(blockers)],
      policy:
        'Keep every tagged artifact, newest 10 artifacts, artifacts younger than 7 days and observed workload digests. Custom controllers and incomplete inventory block deletion.',
      reclaimableBytes: candidates.reduce((sum, c) => sum + c.size, 0),
      note: 'Artifact removal does not immediately free disk space; Harbor garbage collection is separate.',
    };
  }

  async apply(owner: Owner, input: any) {
    if (
      !input ||
      Object.keys(input).sort().join(',') !== 'confirm,previewId,repository' ||
      input.confirm !== 'DELETE_UNTAGGED_IMAGES'
    )
      throw new CloudError(
        400,
        'Preview and explicitly confirm untagged-image cleanup first',
      );
    const preview = await this.preview(owner, input.repository);
    if (preview.previewId !== input.previewId)
      throw new CloudError(409, 'Inventory changed; review a fresh preview');
    if (preview.blockers.length)
      throw new CloudError(
        409,
        'Cleanup blocked by incomplete image-reference coverage',
      );
    const owned = ownedRegistryRepository(owner.tenantRef, input.repository);
    const deleted: string[] = [];
    for (const candidate of preview.candidates.slice(0, 20)) {
      // Re-read immediately before deletion to reject changed tags. Harbor does not
      // offer atomic inventory/deletion; owners must pause concurrent publication.
      const artifact = await this.call(
        'GET',
        `${owned.path}/${candidate.digest}?with_tag=true`,
      );
      if (
        !(
          artifact?.tags === null ||
          (Array.isArray(artifact?.tags) && artifact.tags.length === 0)
        ) ||
        artifact.digest !== candidate.digest
      )
        throw new CloudError(
          409,
          'An artifact changed; stop and review a fresh preview',
        );
      await this.call('DELETE', `${owned.path}/${candidate.digest}`);
      deleted.push(candidate.digest);
      await this.store.db('cloud_admin_actions').insert({
        id: randomUUID(),
        actor_ref: owner.userRef,
        target_ref: owner.tenantRef,
        action: 'RegistryUntaggedArtifactDeleted',
        details: JSON.stringify({
          repository: input.repository,
          digest: candidate.digest,
        }),
      });
    }
    return {
      deleted,
      remainingCandidates: Math.max(
        0,
        preview.candidates.length - deleted.length,
      ),
      garbageCollection:
        'Administrator scheduled operation; not run by this request',
    };
  }
}
