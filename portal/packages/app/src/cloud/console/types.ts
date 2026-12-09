import type { OperationsHealth } from './OperationalHealth';
export type Resource = {
  access?: { namedURL: string };
  id: string;
  kind: 'environment' | 'application' | 'service';
  name: string;
  environment_id: string | null;
  phase: string;
  status_message: string | null;
  spec: { image?: string; port?: number; engine?: string; budget?: Limits };
};
export type Operation = {
  actor_ref?: string | null;
  updated_at?: string;
  attempts?: number;
  git_revision?: string | null;
  id: string;
  resource_id: string;
  action: string;
  phase: string;
  created_at: string;
};
export type Limits = {
  cpuMillicores: number;
  memoryMiB: number;
  storageGiB: number;
};
export type ResourceQuota = {
  environmentsPerTenant: number;
  applicationsPerEnvironment: number;
  servicesPerEnvironment: number;
};
export type Status = {
  workspace?: { tenantRef: string; role: 'owner' | 'developer' | 'viewer' };
  enabled: boolean;
  administrator: boolean;
  limits: ResourceQuota & {
    environment: Limits;
  };
};
export type Sample = {
  environmentId: string;
  sampledAt: string;
  stale: boolean;
  cpuNanoCores: string | null;
  memoryBytes: string | null;
  allocatedStorageBytes: string | null;
  details: {
    requestedCpuNano?: string;
    requestedMemoryBytes?: string;
    podCount?: number;
  };
};
export type Usage = { samples: Sample[] };
export type History = {
  source: string;
  minutes: number;
  bucketSeconds: number;
  sampledAt: string;
  allocation: string;
  points: {
    time: string;
    cpuNanoCores: string | null;
    memoryBytes: string | null;
    cpuLimitNano: string | null;
    memoryLimitBytes: string | null;
    observations: number;
  }[];
};
export type PlatformHealth = {
  operations?: OperationsHealth;
  checkedAt: string;
  gateway?: {
    checkedAt: string;
    origin: string;
    state: string;
    statusCode: number | null;
    latencyMs: number;
    root: CertificateObservation;
    certificate: CertificateObservation | null;
  };
  components: {
    name: string;
    namespace: string;
    state: string;
    workloads: {
      name: string;
      node: string | null;
      ready: boolean;
      phase: string;
      restarts: number;
      reasons: string[];
    }[];
  }[];
};
export type CertificateObservation = {
  validFrom: string;
  expiresAt: string;
  daysRemaining: number;
  fingerprint: string;
};
export type NodeCapacity = {
  role?: string;
  address?: string | null;
  operatingSystem?: string | null;
  kubernetesVersion?: string | null;
  activePods?: number;
  tenantPods?: number;
  otherPods?: number;
  name: string;
  ready: boolean;
  cpuNanoCores: string | null;
  memoryBytes: string | null;
  requestedCpuNano: string | null;
  requestedMemoryBytes: string | null;
  allocatableCpuNano: string | null;
  allocatableMemoryBytes: string | null;
  measuredAt: string | null;
};
export type TenantEnvironment = {
  tenant_label?: string | null;
  id: string;
  name: string;
  tenant_ref: string;
  phase: string;
  usage: {
    cpu_nano: string | null;
    memory_bytes: string | null;
    sampled_at: string;
  } | null;
};
export type Capacity = {
  nodes: NodeCapacity[];
  environments: TenantEnvironment[];
};
export type RateCard = {
  cpu: { nanoCredits: string };
  memory: { nanoCredits: string };
  storage: { nanoCredits: string };
};
export type Bill = {
  totalNanoCredits: string;
  method: string;
  currentRate: RateCard & { version: string };
  lines: {
    rate_version: string;
    cpuNanoCredits: string;
    memoryNanoCredits: string;
    storageNanoCredits: string;
    environmentCoverageMs: string | null;
  }[];
  rates: { version: string; card: RateCard }[];
  unmetered: string[];
};
export type Health = {
  checkedAt: string;
  state: string;
  scope: string;
  pods: {
    name: string;
    ready: boolean;
    phase: string;
    terminating: boolean;
    containers: {
      name: string;
      ready: boolean;
      restarts: number;
      reason?: string;
      previousReason?: string;
    }[];
  }[];
};
export type Logs = { text: string; checkedAt: string };
export type CloudApi = <T>(path: string, init?: RequestInit) => Promise<T>;
export type PollState<T> = {
  data?: T;
  error?: string;
  updated?: string;
  loading: boolean;
  refresh: () => void;
};
