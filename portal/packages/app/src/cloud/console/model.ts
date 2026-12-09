import { Capacity, Resource, Sample } from './types';
export const GIB = 1073741824;
export function numeric(value: unknown, divisor = 1): number | null {
  if (value == null || value === '') return null;
  const number = Number(value) / divisor;
  return Number.isFinite(number) && number >= 0 ? number : null;
}
export function format(value: number | null | undefined, digits = 1): string {
  return value == null || !Number.isFinite(value)
    ? 'Unavailable'
    : value.toLocaleString(undefined, { maximumFractionDigits: digits });
}
export function sumKnown(values: (number | null)[]): number | null {
  // Missing observations must never turn into measured zero or an understated total.
  return !values.length || values.some(v => v === null)
    ? null
    : values.reduce<number>((a, b) => a + (b ?? 0), 0);
}
export function percentage(
  value: number | null,
  limit: number | null,
): number | null {
  return value === null || limit === null || limit <= 0
    ? null
    : (value / limit) * 100;
}
export function credits(value: string | null | undefined): string {
  if (value == null || !/^\d+$/.test(value)) return 'Unavailable';
  const n = BigInt(value);
  // Round using integer arithmetic rather than losing precision in a float.
  const hundredths = (n + 5000000n) / 10000000n;
  return `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')}`;
}
export function date(value: string | null | undefined): string {
  if (!value) return 'Not observed';
  const d = new Date(value);
  return Number.isNaN(d.valueOf()) ? 'Not observed' : d.toLocaleString();
}
export function groupTenants(capacity?: Capacity) {
  const result = new Map<string, Capacity['environments']>();
  for (const environment of capacity?.environments ?? []) {
    const group = result.get(environment.tenant_ref) ?? [];
    group.push(environment);
    result.set(environment.tenant_ref, group);
  }
  return [...result].map(([ref, environments]) => ({
    ref,
    environments,
    label: environments[0]?.tenant_label,
  }));
}
export function environmentMembers(resources: Resource[], id: string) {
  return resources.filter(
    resource =>
      resource.environment_id === id && resource.kind !== 'environment',
  );
}
export function latestSample(samples: Sample[], id: string) {
  return samples
    .filter(sample => sample.environmentId === id)
    .sort(
      (a, b) =>
        new Date(b.sampledAt).valueOf() - new Date(a.sampledAt).valueOf(),
    )[0];
}
export function uniqueSamples(samples: Sample[]): Sample[] {
  return [...new Set(samples.map(s => s.environmentId))].map(id =>
    latestSample(samples, id),
  );
}
export const tenantViews = [
  'overview',
  'environments',
  'resources',
  'infrastructure',
  'services',
  'activity',
  'logs',
  'artifacts',
  'registry',
  'runners',
  'machines',
  'projects',
  'networking',
  'usage',
  'settings',
  'guide',
  'team',
] as const;
export const adminViews = [
  'admin-overview',
  'admin-nodes',
  'admin-tenants',
  'admin-capacity',
  'admin-roadmap',
  'admin-tools',
  'admin-runners',
  'admin-machines',
  'admin-observability',
  'admin-maintenance',
  'admin-identities',
  'admin-workloads',
  'admin-activity',
  'admin-alerts',
  'admin-logs',
  'admin-storage',
  'admin-network',
] as const;
export type View = (typeof tenantViews)[number] | (typeof adminViews)[number];
export function parseView(search: string): View {
  const value = new URLSearchParams(search).get('view') ?? 'overview';
  return [...tenantViews, ...adminViews].includes(value as View)
    ? (value as View)
    : 'overview';
}
export function resourcePath(id: string) {
  return encodeURIComponent(id);
}
