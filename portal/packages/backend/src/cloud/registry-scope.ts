import { CloudError } from './model';
export const registryHost = 'registry.homelab.infra';
export function registryProject(tenant: string) {
  if (!/^group:default\/t-[a-f0-9]{40}$/.test(tenant))
    throw new CloudError(403, 'Invalid workspace identity');
  return tenant.slice('group:default/'.length);
}
export function ownedRegistryRepository(tenant: string, input: unknown) {
  const project = registryProject(tenant);
  if (typeof input !== 'string' || !input.startsWith(project + '/'))
    throw new CloudError(403, 'Choose a repository in this workspace');
  const repository = input.slice(project.length + 1);
  if (
    !/^[a-z0-9][a-z0-9._/-]{0,180}$/.test(repository) ||
    repository.split('/').some(s => !s || s === '.' || s === '..')
  )
    throw new CloudError(400, 'Invalid owned repository');
  return {
    project,
    repository,
    path: `/projects/${project}/repositories/${encodeURIComponent(
      encodeURIComponent(repository),
    )}/artifacts`,
  };
}
