import { CloudError } from './model';
export type EnvironmentBudget = {
  cpuMillicores: number;
  memoryMiB: number;
  storageGiB: number;
};
export const defaultBudget: EnvironmentBudget = {
  cpuMillicores: 1000,
  memoryMiB: 2048,
  storageGiB: 10,
};
export const minimumBudget: EnvironmentBudget = {
  cpuMillicores: 500,
  memoryMiB: 1024,
  storageGiB: 2,
};
export const maximumBudget: EnvironmentBudget = {
  cpuMillicores: 2000,
  memoryMiB: 4096,
  storageGiB: 20,
};
// Keep the existing four-default-environment envelope. This is admission, not a
// promise of free physical disk or per-node placement; retained PVs still cost space.
export const budgetPool: EnvironmentBudget = {
  cpuMillicores: 4000,
  memoryMiB: 8192,
  storageGiB: 40,
};
export const budgetKeys = Object.keys(
  defaultBudget,
) as (keyof EnvironmentBudget)[];
export function validateBudget(input: unknown): EnvironmentBudget {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new CloudError(400, 'Supply CPU, memory and storage budgets');
  const value = input as EnvironmentBudget;
  if (
    Object.keys(value).length !== 3 ||
    budgetKeys.some(
      key =>
        !Number.isSafeInteger(value[key]) ||
        value[key] < minimumBudget[key] ||
        value[key] > maximumBudget[key],
    )
  )
    throw new CloudError(
      400,
      'Budget values must be whole numbers within platform minimums and maximums',
    );
  return Object.fromEntries(
    budgetKeys.map(key => [key, value[key]]),
  ) as EnvironmentBudget;
}
export const effectiveBudget = (value: unknown) =>
  value == null ? { ...defaultBudget } : validateBudget(value);
export function budgetHard(budget: EnvironmentBudget) {
  return {
    'requests.cpu': `${budget.cpuMillicores}m`,
    'requests.memory':
      budget.memoryMiB % 1024 === 0
        ? `${budget.memoryMiB / 1024}Gi`
        : `${budget.memoryMiB}Mi`,
    'requests.storage': `${budget.storageGiB}Gi`,
  };
}
