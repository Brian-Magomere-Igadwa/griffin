import { createHash } from 'node:crypto';
import type { EnvironmentBudget } from './budget-model';

export class CloudError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Owner = { userRef: string; tenantRef: string };
export type ResourceKind = 'environment' | 'application' | 'service';
export type ServiceEngine = 'postgresql' | 's3' | 'valkey' | 'rabbitmq';
export type ResourceInput = {
  budget?: EnvironmentBudget;
  budgetReservation?: EnvironmentBudget;
  kind: ResourceKind;
  name: string;
  environmentId?: string;
  engine?: ServiceEngine;
  image?: string;
  port?: number;
};

// Only the validated identity service calls this; request bodies never supply ownership.
export function ownerFromIdentity(
  userRef: string,
  ownershipRefs: string[],
): Owner {
  const match = /^user:default\/u-([a-f0-9]{40})$/.exec(userRef);
  if (!match) throw new CloudError(403, 'Unsupported account identity');
  const tenantRef = `group:default/t-${match[1]}`;
  if (!ownershipRefs.includes(tenantRef)) {
    throw new CloudError(403, 'Account has no verified tenant ownership');
  }
  return { userRef, tenantRef };
}

export function resourceId(value: string): string {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      value,
    )
  ) {
    throw new CloudError(400, 'Invalid resource identifier');
  }
  return value;
}

export function requestKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) {
    throw new CloudError(
      400,
      'Supply an Idempotency-Key of 8–128 letters, digits, underscores or hyphens',
    );
  }
  return value;
}

export function validateInput(
  kind: ResourceKind,
  value: unknown,
): ResourceInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CloudError(400, 'Expected a resource object');
  }
  const body = value as Record<string, unknown>;
  const keys =
    kind === 'environment'
      ? ['name']
      : kind === 'service'
      ? ['name', 'environmentId', 'engine']
      : ['name', 'environmentId', 'image', 'port'];
  if (Object.keys(body).some(key => !keys.includes(key))) {
    throw new CloudError(400, 'Unsupported resource fields');
  }
  if (
    typeof body.name !== 'string' ||
    !/^[a-z][a-z0-9-]{0,38}[a-z0-9]$|^[a-z]$/.test(body.name)
  ) {
    throw new CloudError(
      400,
      'Use a lowercase resource name of 1–40 letters, digits or hyphens',
    );
  }
  if (kind === 'environment') return { kind, name: body.name };
  if (typeof body.environmentId !== 'string')
    throw new CloudError(400, 'Choose an environment');
  const environmentId = resourceId(body.environmentId);
  if (kind === 'service') {
    if (
      !['postgresql', 's3', 'valkey', 'rabbitmq'].includes(
        body.engine as string,
      )
    )
      throw new CloudError(400, 'Choose a supported service engine');
    return {
      kind,
      name: body.name,
      environmentId,
      engine: body.engine as ServiceEngine,
    };
  }
  if (
    typeof body.image !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,255}$/.test(body.image)
  ) {
    throw new CloudError(400, 'Supply a valid container image reference');
  }
  if (
    typeof body.port !== 'number' ||
    !Number.isInteger(body.port) ||
    body.port < 1024 ||
    body.port > 65535
  ) {
    throw new CloudError(
      400,
      'Choose an unprivileged application port between 1024 and 65535',
    );
  }
  return {
    kind,
    name: body.name,
    environmentId,
    image: body.image,
    port: body.port,
  };
}

export function inputHash(input: ResourceInput): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export const limits = {
  environmentsPerTenant: 1,
  environmentsGlobal: 4,
  applicationsPerEnvironment: 4,
  servicesPerEnvironment: 4,
  environment: { cpuMillicores: 1000, memoryMiB: 2048, storageGiB: 10 },
};
