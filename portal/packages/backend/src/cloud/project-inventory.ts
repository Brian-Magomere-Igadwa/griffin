import { CloudError, type Owner } from './model';
import type { CloudStore } from './store';
import type { KubernetesConnection } from './kubernetes';
type Connect = (
  id: string,
) => Promise<{ connection: Pick<KubernetesConnection, 'get'> } | undefined>;
const sources = [
  ['Deployment', '/apis/apps/v1/deployments'],
  ['StatefulSet', '/apis/apps/v1/statefulsets'],
  ['Job', '/apis/batch/v1/jobs'],
  ['Pod', '/api/v1/pods'],
  ['Service', '/api/v1/services'],
  ['PersistentVolumeClaim', '/api/v1/persistentvolumeclaims'],
  ['ConfigMap', '/api/v1/configmaps'],
] as const;
export function projectObject(kind: string, object: any) {
  const meta = object.metadata ?? {},
    spec = object.spec ?? {},
    status = object.status ?? {};
  const labels = { ...spec.template?.metadata?.labels, ...meta.labels };
  const managed = Boolean(
    labels['homelab-cloud/application-id'] ||
      labels['homelab-cloud/service-id'],
  );
  const containers = spec.template?.spec?.containers ?? spec.containers ?? [];
  let state = status.phase ?? 'Observed';
  if (
    kind === 'Pod' &&
    status.phase === 'Running' &&
    !(status.conditions ?? []).some(
      (c: any) => c.type === 'Ready' && c.status === 'True',
    )
  )
    state = 'Running · readiness unconfirmed';
  if (['Deployment', 'StatefulSet'].includes(kind))
    state = `${status.readyReplicas ?? 0}/${spec.replicas ?? 1} ready`;
  if (kind === 'Job')
    state = status.succeeded
      ? 'Complete'
      : status.failed
      ? 'Failed attempts'
      : 'Active';
  if (kind === 'Service') state = spec.type ?? 'ClusterIP';
  return {
    kind,
    consoleResourceId: (() => {
      const value =
        labels['homelab-cloud/application-id'] ??
        labels['homelab-cloud/service-id'];
      return typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          value,
        )
        ? value
        : null;
    })(),
    name: String(meta.name ?? ''),
    namespace: String(meta.namespace ?? ''),
    source: managed ? 'Console-labelled' : 'External',
    state,
    images: containers
      .slice(0, 10)
      .map((c: any) => String(c.image ?? '').slice(0, 300)),
    storage:
      kind === 'PersistentVolumeClaim'
        ? spec.resources?.requests?.storage ?? null
        : null,
    ports:
      kind === 'Service'
        ? (spec.ports ?? [])
            .slice(0, 10)
            .map((p: any) => `${p.port}/${p.protocol ?? 'TCP'}`)
        : [],
    createdAt: meta.creationTimestamp ?? null,
  };
}
export async function projectInventory(
  store: Pick<CloudStore, 'get'>,
  connect: Connect,
  owner: Owner,
  id: string,
) {
  // Resolve ownership before obtaining any credentials or querying a virtual API.
  const environment = await store.get(owner, id);
  if (environment.kind !== 'environment' || environment.phase !== 'Ready')
    throw new CloudError(409, 'Choose a Ready environment');
  const guest = await connect(environment.id);
  if (!guest) throw new CloudError(503, 'Environment API is unavailable');
  const groups = await Promise.all(
    sources.map(async ([kind, path]) => {
      const result = await guest.connection.get(path + '?limit=200');
      if (!Array.isArray(result?.items) || result.metadata?.continue)
        throw new CloudError(
          503,
          'Project inventory is unavailable or exceeds 200 objects of one kind',
        );
      const objects = result.items.filter(
        (o: any) =>
          o.metadata?.namespace &&
          !['kube-system', 'kube-public', 'kube-node-lease'].includes(
            o.metadata.namespace,
          ) &&
          !(
            kind === 'Service' &&
            o.metadata.namespace === 'default' &&
            o.metadata.name === 'kubernetes'
          ),
      );
      return { kind, objects };
    }),
  );
  return {
    checkedAt: new Date().toISOString(),
    environmentId: id,
    objects: groups.flatMap(g =>
      g.objects.map((o: any) => projectObject(g.kind, o)),
    ),
    topology: projectTopology(groups),
    scope:
      'Owned virtual environment; system namespaces and Secret contents excluded',
  };
}

export function projectTopology(groups: { kind: string; objects: any[] }[]) {
  const id = (kind: string, o: any) =>
    `${kind}/${o.metadata.namespace}/${o.metadata.name}`;
  const allNodes = groups.flatMap(g =>
    g.objects
      .filter(
        o =>
          o.metadata.namespace !== 'griffin-delivery' &&
          (g.kind !== 'Pod' ||
            !(o.metadata.ownerReferences ?? []).some((ref: any) =>
              ['ReplicaSet', 'StatefulSet', 'Job', 'DaemonSet'].includes(
                ref.kind,
              ),
            )),
      )
      .map(o => ({ id: id(g.kind, o), ...projectObject(g.kind, o) })),
  );
  const nodes = allNodes.slice(0, 60);
  const edges: { from: string; to: string; relationship: string }[] = [];
  const controllers = groups.filter(g =>
    ['Deployment', 'StatefulSet', 'Job', 'Pod'].includes(g.kind),
  );
  for (const service of groups.find(g => g.kind === 'Service')?.objects ?? []) {
    const selector = service.spec?.selector ?? {};
    if (!Object.keys(selector).length) continue;
    for (const g of controllers)
      for (const c of g.objects)
        if (
          c.metadata.namespace === service.metadata.namespace &&
          Object.entries(selector).every(
            ([k, v]) =>
              (c.spec?.template?.metadata?.labels ?? c.metadata?.labels)?.[
                k
              ] === v,
          )
        )
          edges.push({
            from: id('Service', service),
            to: id(g.kind, c),
            relationship: 'selects',
          });
  }
  for (const g of controllers)
    for (const c of g.objects)
      for (const volume of (c.spec?.template?.spec ?? c.spec)?.volumes ?? []) {
        const kind = volume.persistentVolumeClaim
          ? 'PersistentVolumeClaim'
          : volume.configMap
          ? 'ConfigMap'
          : null;
        const name =
          volume.persistentVolumeClaim?.claimName ?? volume.configMap?.name;
        if (kind && name) {
          const target = groups
            .find(x => x.kind === kind)
            ?.objects.find(
              o =>
                o.metadata.namespace === c.metadata.namespace &&
                o.metadata.name === name,
            );
          if (target)
            edges.push({
              from: id(g.kind, c),
              to: id(kind, target),
              relationship: 'mounts',
            });
        }
      }
  for (const g of controllers)
    for (const c of g.objects)
      for (const container of [
        ...((c.spec?.template?.spec ?? c.spec)?.containers ?? []),
        ...((c.spec?.template?.spec ?? c.spec)?.initContainers ?? []),
      ]) {
        const names = [
          ...(container.envFrom ?? []).map((e: any) => e.configMapRef?.name),
          ...(container.env ?? []).map(
            (e: any) => e.valueFrom?.configMapKeyRef?.name,
          ),
        ];
        for (const name of new Set(names.filter(Boolean))) {
          const target = groups
            .find(g => g.kind === 'ConfigMap')
            ?.objects.find(
              o =>
                o.metadata.namespace === c.metadata.namespace &&
                o.metadata.name === name,
            );
          if (target)
            edges.push({
              from: id(g.kind, c),
              to: id('ConfigMap', target),
              relationship: 'reads configuration',
            });
        }
      }
  for (const c of groups.find(g => g.kind === 'StatefulSet')?.objects ?? [])
    for (const claim of c.spec?.volumeClaimTemplates ?? [])
      for (const pvc of groups.find(g => g.kind === 'PersistentVolumeClaim')
        ?.objects ?? [])
        if (
          pvc.metadata.namespace === c.metadata.namespace &&
          pvc.metadata.name.startsWith(
            `${claim.metadata.name}-${c.metadata.name}-`,
          ) &&
          /^[0-9]+$/.test(
            pvc.metadata.name.slice(
              `${claim.metadata.name}-${c.metadata.name}-`.length,
            ),
          )
        )
          edges.push({
            from: id('StatefulSet', c),
            to: id('PersistentVolumeClaim', pvc),
            relationship: 'claim-template match',
          });
  const ids = new Set(nodes.map(n => n.id));
  const uniqueEdges = [
    ...new Map(
      edges
        .filter(e => ids.has(e.from) && ids.has(e.to))
        .map(e => [`${e.from}|${e.to}|${e.relationship}`, e]),
    ).values(),
  ];
  return {
    nodes,
    edges: uniqueEdges.slice(0, 120),
    totalNodes: allNodes.length,
    truncated: allNodes.length > nodes.length || uniqueEdges.length > 120,
    limit: 60,
    meaning:
      'Observed service selectors, declared storage mounts and configuration references; not measured traffic or inferred application dependencies',
  };
}
