import { CloudError } from './model';
import type { KubernetesConnection } from './kubernetes';
import { namespaceFor } from './templates';
import { quantity } from './usage';
type Environment = {
  id: string;
  name: string;
  tenant_ref: string;
  phase: string;
};
type Host = Pick<KubernetesConnection, 'get'>;
const platformNamespaces = new Set([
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
]);
function ownership(namespace: string | undefined, environments: Environment[]) {
  const environment = environments.find(e => namespaceFor(e.id) === namespace);
  return environment
    ? {
        type: 'Tenant',
        tenantRef: environment.tenant_ref,
        environment: environment.name,
        environmentPhase: environment.phase,
      }
    : {
        type: platformNamespaces.has(namespace ?? '')
          ? 'Platform'
          : 'Unregistered / retained',
        tenantRef: null,
        environment: null,
        environmentPhase: null,
      };
}
async function list(host: Host, path: string): Promise<any[]> {
  const result = await host.get(`${path}?limit=1000`);
  if (!Array.isArray(result?.items) || result.metadata?.continue)
    throw new CloudError(
      503,
      'Platform inventory is unavailable or exceeds its bounded limit',
    );
  return result.items;
}
export async function storageInventory(
  host: Host,
  environments: Environment[],
) {
  const [volumes, claims, classes] = await Promise.all([
    list(host, '/api/v1/persistentvolumes'),
    list(host, '/api/v1/persistentvolumeclaims'),
    list(host, '/apis/storage.k8s.io/v1/storageclasses'),
  ]);
  return {
    checkedAt: new Date().toISOString(),
    volumes: volumes.map(v => ({
      name: v.metadata.name,
      namespace: v.spec.claimRef?.namespace ?? null,
      claim: v.spec.claimRef?.name ?? null,
      capacityBytes: v.spec.capacity?.storage
        ? quantity(v.spec.capacity.storage).toString()
        : null,
      phase: v.status?.phase ?? 'Unknown',
      reclaimPolicy: v.spec.persistentVolumeReclaimPolicy ?? 'Unknown',
      storageClass: v.spec.storageClassName ?? null,
      nodes: [
        ...new Set<string>(
          (v.spec.nodeAffinity?.required?.nodeSelectorTerms ?? []).flatMap(
            (t: any) =>
              (t.matchExpressions ?? [])
                .filter(
                  (e: any) =>
                    e.key === 'kubernetes.io/hostname' && e.operator === 'In',
                )
                .flatMap((e: any) => e.values ?? []),
          ),
        ),
      ],
      ownership: ownership(v.spec.claimRef?.namespace, environments),
    })),
    claims: claims.map(c => ({
      name: c.metadata.name,
      namespace: c.metadata.namespace,
      phase: c.status?.phase ?? 'Unknown',
      volume: c.spec.volumeName ?? null,
      requestedBytes: c.spec.resources?.requests?.storage
        ? quantity(c.spec.resources.requests.storage).toString()
        : null,
      ownership: ownership(c.metadata.namespace, environments),
    })),
    storageClasses: classes.map(c => ({
      name: c.metadata.name,
      provisioner: c.provisioner,
      reclaimPolicy: c.reclaimPolicy ?? 'Delete',
      bindingMode: c.volumeBindingMode ?? 'Immediate',
      allowExpansion: Boolean(c.allowVolumeExpansion),
    })),
  };
}
export async function networkInventory(
  host: Host,
  environments: Environment[],
) {
  const [ingresses, services, policies] = await Promise.all([
    list(host, '/apis/networking.k8s.io/v1/ingresses'),
    list(host, '/api/v1/services'),
    list(host, '/apis/networking.k8s.io/v1/networkpolicies'),
  ]);
  return {
    checkedAt: new Date().toISOString(),
    ingresses: ingresses.map(i => ({
      name: i.metadata.name,
      namespace: i.metadata.namespace,
      ingressClass: i.spec.ingressClassName ?? null,
      hosts: (i.spec.rules ?? []).map((r: any) => r.host).filter(Boolean),
      tlsHosts: (i.spec.tls ?? []).flatMap((t: any) => t.hosts ?? []),
      paths: (i.spec.rules ?? []).flatMap((r: any) =>
        (r.http?.paths ?? []).map((p: any) => ({
          path: p.path ?? '/',
          service: p.backend?.service?.name ?? null,
        })),
      ),
      ownership: ownership(i.metadata.namespace, environments),
    })),
    services: services
      .filter(
        s => s.spec?.type === 'NodePort' || s.spec?.type === 'LoadBalancer',
      )
      .map(s => ({
        name: s.metadata.name,
        namespace: s.metadata.namespace,
        type: s.spec.type,
        ports: (s.spec.ports ?? []).map((p: any) => ({
          port: p.port,
          nodePort: p.nodePort ?? null,
          protocol: p.protocol ?? 'TCP',
        })),
        addresses: (s.status?.loadBalancer?.ingress ?? [])
          .map((i: any) => i.ip ?? i.hostname)
          .filter(Boolean),
        ownership: ownership(s.metadata.namespace, environments),
      })),
    policies: policies.map(p => ({
      name: p.metadata.name,
      namespace: p.metadata.namespace,
      types: p.spec?.policyTypes ?? [],
      selectsAllPods:
        Object.keys(p.spec?.podSelector?.matchLabels ?? {}).length === 0 &&
        !p.spec?.podSelector?.matchExpressions?.length,
      ownership: ownership(p.metadata.namespace, environments),
    })),
  };
}
