import { resourceId, type Owner, type ResourceInput } from './model';
import {
  budgetHard,
  effectiveBudget,
  type EnvironmentBudget,
} from './budget-model';

type Manifest = Record<string, unknown>;
export const namespaceFor = (id: string) =>
  `tenant-${resourceId(id).replace(/-/g, '')}`;
export const environmentApp = (id: string) => `cloud-env-${resourceId(id)}`;
export const applicationApp = (id: string) => `cloud-app-${resourceId(id)}`;
export const workloadName = (id: string) =>
  `app-${resourceId(id).replace(/-/g, '').slice(0, 20)}`;

export function environmentManifests(
  id: string,
  owner: Owner,
  name: string,
  budget?: EnvironmentBudget,
): Manifest[] {
  const namespace = namespaceFor(id);
  const tenant = /^group:default\/t-([a-f0-9]{40})$/.exec(owner.tenantRef)?.[1];
  if (!tenant) throw new Error('Invalid internal tenant identity');
  const metadata = (resourceName: string) => ({
    name: resourceName,
    namespace,
  });
  const dns = {
    toEndpoints: [
      {
        matchLabels: {
          'k8s:io.kubernetes.pod.namespace': 'kube-system',
          'k8s:k8s-app': 'kube-dns',
        },
      },
    ],
    toPorts: [
      {
        ports: [
          { port: '53', protocol: 'UDP' },
          { port: '53', protocol: 'TCP' },
        ],
      },
    ],
  };
  const sameNamespace = {
    matchLabels: { 'k8s:io.kubernetes.pod.namespace': namespace },
  };
  return [
    {
      apiVersion: 'v1',
      kind: 'Namespace',
      metadata: {
        name: namespace,
        labels: {
          'homelab-cloud/tenant-id': tenant,
          'homelab-cloud/environment-id': id,
          'pod-security.kubernetes.io/enforce': 'restricted',
          'pod-security.kubernetes.io/enforce-version': 'v1.36',
          'pod-security.kubernetes.io/audit': 'restricted',
          'pod-security.kubernetes.io/warn': 'restricted',
        },
        annotations: {
          'homelab-cloud/display-name': name,
          'homelab-cloud/owner': owner.userRef,
          'argocd.argoproj.io/sync-wave': '-10',
        },
      },
    },
    {
      apiVersion: 'v1',
      kind: 'ResourceQuota',
      metadata: metadata('environment-budget'),
      spec: {
        hard: {
          ...budgetHard(effectiveBudget(budget)),
          'limits.cpu': '4000m',
          'limits.memory': '4Gi',
          'requests.ephemeral-storage': '4Gi',
          'limits.ephemeral-storage': '12Gi',
          pods: '15',
          persistentvolumeclaims: '8',
          services: '20',
          secrets: '30',
          configmaps: '30',
          'services.loadbalancers': '0',
          'services.nodeports': '0',
        },
      },
    },
    {
      apiVersion: 'v1',
      kind: 'LimitRange',
      metadata: metadata('container-defaults'),
      spec: {
        limits: [
          {
            type: 'Container',
            defaultRequest: {
              cpu: '50m',
              memory: '64Mi',
              'ephemeral-storage': '128Mi',
            },
            default: {
              cpu: '500m',
              memory: '512Mi',
              'ephemeral-storage': '1Gi',
            },
          },
        ],
      },
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata: metadata('workspace-firewall-writer'),
      rules: [
        {
          apiGroups: ['cilium.io'],
          resources: ['ciliumnetworkpolicies'],
          verbs: ['create'],
        },
        {
          apiGroups: ['cilium.io'],
          resources: ['ciliumnetworkpolicies'],
          resourceNames: ['workspace-firewall'],
          verbs: ['get', 'update', 'patch', 'delete'],
        },
      ],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata: metadata('workspace-firewall-writer'),
      roleRef: {
        apiGroup: 'rbac.authorization.k8s.io',
        kind: 'Role',
        name: 'workspace-firewall-writer',
      },
      subjects: [
        {
          kind: 'ServiceAccount',
          name: 'portal-provisioner',
          namespace: 'physical-portal',
        },
      ],
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata: metadata('default-deny'),
      spec: { podSelector: {}, policyTypes: ['Ingress', 'Egress'] },
    },
    {
      apiVersion: 'cilium.io/v2',
      kind: 'CiliumNetworkPolicy',
      metadata: metadata('private-environment'),
      spec: {
        endpointSelector: {},
        ingress: [{ fromEndpoints: [sameNamespace] }],
        egress: [{ toEndpoints: [sameNamespace] }, dns],
      },
    },
    {
      apiVersion: 'cilium.io/v2',
      kind: 'CiliumNetworkPolicy',
      metadata: metadata('control-plane-access'),
      spec: {
        endpointSelector: {
          matchLabels: {
            'k8s:io.cilium.k8s.policy.serviceaccount':
              'environment-control-plane',
          },
        },
        ingress: [
          {
            fromEndpoints: ['argocd', 'physical-portal', 'traefik'].map(ns => ({
              matchLabels: { 'k8s:io.kubernetes.pod.namespace': ns },
            })),
            toPorts: [{ ports: [{ port: '8443', protocol: 'TCP' }] }],
          },
        ],
        egress: [
          {
            toEntities: ['kube-apiserver'],
            toPorts: [
              {
                ports: [
                  { port: '443', protocol: 'TCP' },
                  { port: '6443', protocol: 'TCP' },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      apiVersion: 'cilium.io/v2',
      kind: 'CiliumNetworkPolicy',
      metadata: metadata('workload-access'),
      spec: {
        endpointSelector: {
          matchLabels: {
            'k8s:io.cilium.k8s.policy.serviceaccount': 'environment-workload',
          },
        },
        egress: [
          {
            toCIDRSet: [
              {
                cidr: '0.0.0.0/0',
                except: [
                  '10.0.0.0/8',
                  '172.16.0.0/12',
                  '192.168.0.0/16',
                  '100.64.0.0/10',
                  '127.0.0.0/8',
                  '169.254.0.0/16',
                  '224.0.0.0/4',
                ],
              },
            ],
          },
        ],
      },
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata: metadata('console-environment-reader'),
      rules: [
        {
          apiGroups: [''],
          resources: ['secrets'],
          resourceNames: ['environment-access'],
          verbs: ['get'],
        },
        {
          apiGroups: [''],
          resources: ['services', 'pods', 'persistentvolumeclaims'],
          verbs: ['get', 'list'],
        },
        {
          apiGroups: ['apps'],
          resources: ['statefulsets', 'deployments'],
          verbs: ['get', 'list'],
        },
        {
          apiGroups: ['networking.k8s.io'],
          resources: ['ingresses'],
          verbs: ['get'],
        },
        {
          apiGroups: ['cilium.io'],
          resources: ['ciliumnetworkpolicies'],
          verbs: ['get'],
        },
      ],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata: metadata('console-environment-reader'),
      roleRef: {
        apiGroup: 'rbac.authorization.k8s.io',
        kind: 'Role',
        name: 'console-environment-reader',
      },
      subjects: [
        {
          kind: 'ServiceAccount',
          name: 'portal-provisioner',
          namespace: 'physical-portal',
        },
      ],
    },
    {
      apiVersion: 'argoproj.io/v1alpha1',
      kind: 'Application',
      metadata: {
        name: environmentApp(id),
        namespace: 'argocd',
        finalizers: ['resources-finalizer.argocd.argoproj.io'],
        annotations: {
          'argocd.argoproj.io/sync-wave': '10',
          'homelab-cloud/owner': owner.userRef,
        },
      },
      spec: {
        project: 'tenant-control-planes',
        source: {
          repoURL: 'https://charts.loft.sh',
          chart: 'vcluster',
          targetRevision: '0.37.3',
          helm: {
            releaseName: 'environment',
            valuesObject: {
              telemetry: { enabled: false },
              rbac: { enableVolumeSnapshotRules: { enabled: false } },
              controlPlane: {
                coredns: {
                  // Physical kube-dns is the permitted resolver; node-local/LAN DNS is isolated.
                  overwriteConfig: `.:1053 {
    errors
    health
    ready
    rewrite name regex .*\\.nodes\\.vcluster\\.com kubernetes.default.svc.cluster.local
    kubernetes cluster.local in-addr.arpa ip6.arpa {
        pods insecure
        fallthrough in-addr.arpa ip6.arpa
    }
    hosts /etc/coredns/NodeHosts {
        ttl 60
        reload 15s
        fallthrough
    }
    prometheus :9153
    forward . 10.96.0.10
    cache 30
    loop
    reload
    loadbalance
}
import /etc/coredns/custom/*.server`,
                  security: {
                    podSecurityContext: {
                      runAsNonRoot: true,
                      runAsUser: 65532,
                      runAsGroup: 65532,
                      seccompProfile: { type: 'RuntimeDefault' },
                    },
                    containerSecurityContext: {
                      runAsNonRoot: true,
                      allowPrivilegeEscalation: false,
                      readOnlyRootFilesystem: true,
                      capabilities: {
                        drop: ['ALL'],
                        add: ['NET_BIND_SERVICE'],
                      },
                    },
                  },
                },
                proxy: { extraSANs: [`environment.${namespace}.svc`] },
                service: {
                  annotations: {
                    'traefik.ingress.kubernetes.io/service.serversscheme':
                      'https',
                    'traefik.ingress.kubernetes.io/service.serverstransport': `${namespace}-environment-api@kubernetescrd`,
                  },
                },
                distro: {
                  k8s: {
                    securityContext: {
                      runAsNonRoot: true,
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ['ALL'] },
                    },
                  },
                },
                advanced: {
                  serviceAccount: { name: 'environment-control-plane' },
                  workloadServiceAccount: { name: 'environment-workload' },
                },
                statefulSet: {
                  image: { repository: 'loft-sh/vcluster-oss' },
                  resources: {
                    requests: {
                      cpu: '200m',
                      memory: '512Mi',
                      'ephemeral-storage': '1Gi',
                    },
                    limits: {
                      cpu: '1000m',
                      memory: '1Gi',
                      'ephemeral-storage': '2Gi',
                    },
                  },
                  security: {
                    podSecurityContext: {
                      runAsNonRoot: true,
                      runAsUser: 1000,
                      runAsGroup: 1000,
                      fsGroup: 1000,
                      seccompProfile: { type: 'RuntimeDefault' },
                    },
                    containerSecurityContext: {
                      runAsUser: 1000,
                      runAsGroup: 1000,
                      runAsNonRoot: true,
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ['ALL'] },
                    },
                  },
                  persistence: {
                    volumeClaim: {
                      enabled: true,
                      size: '1Gi',
                      storageClass: 'local-path',
                      retentionPolicy: 'Retain',
                    },
                  },
                },
              },
              sync: {
                fromHost: {
                  nodes: { enabled: false, syncBackChanges: false },
                  secrets: { enabled: false },
                  storageClasses: { enabled: true },
                },
                toHost: {
                  serviceAccounts: { enabled: false },
                  ingresses: { enabled: false },
                  pods: { rewriteHosts: { enabled: false } },
                },
              },
              exportKubeConfig: {
                server: `https://environment.${namespace}.svc:443`,
                secret: { name: 'environment-access' },
                serviceAccount: {
                  name: 'console-admin',
                  namespace: 'kube-system',
                  clusterRole: 'cluster-admin',
                },
              },
            },
          },
        },
        destination: { server: 'https://kubernetes.default.svc', namespace },
        syncPolicy: { automated: { prune: true, selfHeal: true } },
      },
    },
  ];
}

// Only the non-secret tenant CA is committed. The tenant bearer token stays in Secrets.
export function environmentAccessManifests(id: string, ca: string): Manifest[] {
  const namespace = namespaceFor(id);
  if (!ca.includes('-----BEGIN CERTIFICATE-----') || ca.includes('PRIVATE KEY'))
    throw new Error('Expected public tenant CA');
  return [
    // Traefik ServersTransport reads a Secret containing public CA data, not a client credential.
    {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'environment-api-ca', namespace },
      type: 'Opaque',
      stringData: { 'ca.crt': ca },
    },
    {
      apiVersion: 'traefik.io/v1alpha1',
      kind: 'ServersTransport',
      metadata: { name: 'environment-api', namespace },
      spec: {
        serverName: `environment.${namespace}.svc`,
        rootCAsSecrets: ['environment-api-ca'],
      },
    },
    {
      apiVersion: 'traefik.io/v1alpha1',
      kind: 'Middleware',
      metadata: { name: 'environment-api-prefix', namespace },
      spec: { stripPrefix: { prefixes: [`/clusters/${id}`] } },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'Ingress',
      metadata: {
        name: 'environment-api',
        namespace,
        annotations: {
          'traefik.ingress.kubernetes.io/router.entrypoints': 'websecure',
          'traefik.ingress.kubernetes.io/router.tls': 'true',
          'traefik.ingress.kubernetes.io/router.middlewares': `${namespace}-environment-api-prefix@kubernetescrd`,
        },
      },
      spec: {
        ingressClassName: 'traefik',
        rules: [
          {
            http: {
              paths: [
                {
                  path: `/clusters/${id}`,
                  pathType: 'Prefix',
                  backend: {
                    service: { name: 'environment', port: { number: 443 } },
                  },
                },
              ],
            },
          },
        ],
      },
    },
  ];
}

export function clusterRegistrationPermissions(id: string): Manifest[] {
  const name = environmentApp(id);
  return [
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata: { name, namespace: 'argocd' },
      rules: [
        {
          apiGroups: [''],
          resources: ['secrets'],
          resourceNames: [name],
          verbs: ['get', 'patch', 'delete'],
        },
      ],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata: { name, namespace: 'argocd' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name },
      subjects: [
        {
          kind: 'ServiceAccount',
          name: 'portal-provisioner',
          namespace: 'physical-portal',
        },
      ],
    },
  ];
}

export function applicationGitOps(
  id: string,
  environmentId: string,
  repository: string,
): Manifest {
  return {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Application',
    metadata: {
      name: applicationApp(id),
      namespace: 'argocd',
      finalizers: ['resources-finalizer.argocd.argoproj.io'],
    },
    spec: {
      project: 'tenant-workloads',
      source: {
        repoURL: repository,
        targetRevision: 'main',
        path: `workloads/${resourceId(id)}`,
      },
      destination: {
        name: environmentApp(environmentId),
        namespace: 'default',
      },
      syncPolicy: { automated: { prune: true, selfHeal: true } },
    },
  };
}

export const applicationHostname = (id: string) =>
  `app-${resourceId(id).replaceAll('-', '')}.apps.homelab.infra`;
export const resourceAccess = <T extends { kind: string; id: string }>(
  resource: T,
) => ({
  ...resource,
  ...(resource.kind === 'application'
    ? { access: { namedURL: `https://${applicationHostname(resource.id)}/` } }
    : {}),
});

export function applicationIngress(
  id: string,
  environmentId: string,
  serviceName: string,
  port: number,
): Manifest[] {
  const namespace = namespaceFor(environmentId);
  if (!/^[a-z0-9][a-z0-9-]{0,252}$/.test(serviceName))
    throw new Error('Unexpected synchronized service name');
  const name = applicationApp(id);
  return [
    {
      apiVersion: 'cilium.io/v2',
      kind: 'CiliumNetworkPolicy',
      metadata: { name, namespace },
      spec: {
        endpointSelector: {
          matchLabels: {
            'k8s:io.cilium.k8s.policy.serviceaccount': 'environment-workload',
            'k8s:homelab-cloud/application-id': id,
          },
        },
        ingress: [
          {
            fromEndpoints: [
              { matchLabels: { 'k8s:io.kubernetes.pod.namespace': 'traefik' } },
            ],
            toPorts: [{ ports: [{ port: String(port), protocol: 'TCP' }] }],
          },
        ],
      },
    },
    {
      apiVersion: 'traefik.io/v1alpha1',
      kind: 'Middleware',
      metadata: { name, namespace },
      spec: { stripPrefix: { prefixes: [`/apps/${id}`] } },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'Ingress',
      metadata: {
        name,
        namespace,
        annotations: {
          'traefik.ingress.kubernetes.io/router.entrypoints': 'websecure',
          'traefik.ingress.kubernetes.io/router.tls': 'true',
          'traefik.ingress.kubernetes.io/router.middlewares': `${namespace}-${name}@kubernetescrd`,
        },
      },
      spec: {
        ingressClassName: 'traefik',
        rules: [
          {
            http: {
              paths: [
                {
                  path: `/apps/${id}`,
                  pathType: 'Prefix',
                  backend: {
                    service: { name: serviceName, port: { number: port } },
                  },
                },
              ],
            },
          },
        ],
      },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'Ingress',
      metadata: {
        name: `${name}-named`,
        namespace,
        annotations: {
          'traefik.ingress.kubernetes.io/router.entrypoints': 'websecure',
          'traefik.ingress.kubernetes.io/router.tls': 'true',
        },
      },
      spec: {
        ingressClassName: 'traefik',
        rules: [
          {
            host: applicationHostname(id),
            http: {
              paths: [
                {
                  path: '/',
                  pathType: 'Prefix',
                  backend: {
                    service: { name: serviceName, port: { number: port } },
                  },
                },
              ],
            },
          },
        ],
      },
    },
  ];
}

export function applicationManifests(
  id: string,
  input: ResourceInput,
): Manifest[] {
  resourceId(id);
  if (input.kind !== 'application' || !input.image || !input.port)
    throw new Error('Expected a validated application');
  const app = workloadName(id);
  const labels = { 'homelab-cloud/application-id': id, app };
  return [
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: app, namespace: 'default' },
      spec: {
        replicas: 1,
        // A full workspace must be able to update without reserving a surge Pod.
        // Single-replica applications briefly lose availability during replacement.
        strategy: {
          type: 'RollingUpdate',
          rollingUpdate: { maxSurge: 0, maxUnavailable: 1 },
        },
        selector: { matchLabels: { app } },
        template: {
          metadata: { labels },
          spec: {
            automountServiceAccountToken: false,
            ...(input.image?.startsWith('registry.homelab.infra/')
              ? { imagePullSecrets: [{ name: 'homelab-registry' }] }
              : {}),
            securityContext: {
              runAsNonRoot: true,
              fsGroup: 1000,
              seccompProfile: { type: 'RuntimeDefault' },
            },
            containers: [
              {
                name: 'application',
                image: input.image,
                ports: [{ containerPort: input.port, name: 'http' }],
                env: [{ name: 'PORT', value: String(input.port) }],
                securityContext: {
                  allowPrivilegeEscalation: false,
                  readOnlyRootFilesystem: true,
                  capabilities: { drop: ['ALL'] },
                },
                resources: {
                  requests: {
                    cpu: '100m',
                    memory: '128Mi',
                    'ephemeral-storage': '256Mi',
                  },
                  limits: {
                    cpu: '500m',
                    memory: '512Mi',
                    'ephemeral-storage': '1Gi',
                  },
                },
                readinessProbe: {
                  tcpSocket: { port: 'http' },
                  periodSeconds: 5,
                },
                volumeMounts: [{ name: 'temporary', mountPath: '/tmp' }],
              },
            ],
            volumes: [{ name: 'temporary', emptyDir: { sizeLimit: '512Mi' } }],
          },
        },
      },
    },
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: app, namespace: 'default', labels },
      spec: {
        selector: { app },
        ports: [{ port: input.port, targetPort: 'http' }],
      },
    },
  ];
}

// A fixed-port path from the trusted portal to an owned S3 Pod; no tenant endpoints are proxied.
export function artifactAccess(id: string, environmentId: string): Manifest {
  return {
    apiVersion: 'cilium.io/v2',
    kind: 'CiliumNetworkPolicy',
    metadata: {
      name: `artifacts-${resourceId(id)}`,
      namespace: namespaceFor(environmentId),
    },
    spec: {
      endpointSelector: { matchLabels: { 'k8s:homelab-cloud/service-id': id } },
      ingress: [
        {
          fromEndpoints: [
            {
              matchLabels: {
                'k8s:io.kubernetes.pod.namespace': 'physical-portal',
                'k8s:io.cilium.k8s.policy.serviceaccount': 'portal-provisioner',
              },
            },
          ],
          toPorts: [{ ports: [{ port: '8333', protocol: 'TCP' }] }],
        },
      ],
    },
  };
}
