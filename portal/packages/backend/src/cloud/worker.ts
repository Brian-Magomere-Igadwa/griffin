import { PrivateRegistry, registryHost } from './registry';
import { serviceCredentials, serviceManifests, serviceName } from './services';
import { CloudError } from './model';
import { assertBudgetUsage, budgetApplied, budgetPath } from './budgets';
import type { CloudStore, OperationRow, ResourceRow } from './store';
import type { DesiredStateGit, DesiredFiles } from './git';
import {
  KubernetesConnection,
  KubernetesError,
  guestConnection,
  selectApplicationService,
} from './kubernetes';
import {
  namespaceFor,
  environmentApp,
  applicationApp,
  environmentManifests,
  applicationManifests,
  environmentAccessManifests,
  clusterRegistrationPermissions,
  applicationGitOps,
  applicationIngress,
  artifactAccess,
  applicationHostname,
  workloadName,
} from './templates';

const list = (items: unknown[]) =>
  JSON.stringify({ apiVersion: 'v1', kind: 'List', items }, null, 2);
const applicationPath = (name: string) =>
  `/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/${name}`;
const healthy = (app: any) =>
  app?.status?.sync?.status === 'Synced' &&
  app?.status?.health?.status === 'Healthy';

// Only explicitly public conflicts are shown; subprocess/HTTP errors stay private.
const provisioningConflicts = new Map([
  [
    'Choose a namespace without an unmanaged homelab-registry Secret',
    'An existing image-pull Secret is not managed by Griffin. Rename it in your environment before retrying.',
  ],
  [
    'Enable your private registry first',
    'Enable your private registry before retrying this application.',
  ],
  [
    'Pull credential state needs operator recovery',
    'Application pull access needs platform administrator recovery before retrying.',
  ],
  [
    'Registry ownership mismatch',
    'Registry ownership verification failed; contact the platform administrator.',
  ],
  [
    'Registry project mismatch',
    'Registry project verification failed; contact the platform administrator.',
  ],
]);

export class CloudWorker {
  private readonly store: CloudStore;
  private readonly git: DesiredStateGit;
  private readonly host: KubernetesConnection;
  private readonly repository: string;
  private readonly guests: typeof guestConnection;
  private lastRefresh = 0;
  constructor(
    store: CloudStore,
    git: DesiredStateGit,
    host: KubernetesConnection,
    repository: string,
    guests = guestConnection,
  ) {
    this.store = store;
    this.git = git;
    this.host = host;
    this.repository = repository;
    this.guests = guests;
  }

  async tick() {
    await this.store.exclusive(async () => {
      if (Date.now() - this.lastRefresh > 60_000) {
        this.lastRefresh = Date.now();
        for (const environment of await this.store.readyEnvironments()) {
          // Keep Argo's virtual credential synchronized when the export Secret rotates.
          try {
            const guest = await this.guests(this.host, environment.id);
            if (guest) await this.registerCluster(environment, guest);
          } catch {
            /* A temporary outage must not prevent unrelated queued operations. */
          }
        }
      }
      const operation = await this.store.claim();
      if (!operation) return;
      try {
        await this.reconcile(operation);
      } catch (error) {
        // Never send subprocess output, kubeconfig, tokens or HTTP bodies to clients or logs.
        const conflict =
          error instanceof CloudError && error.status === 409
            ? provisioningConflicts.get(error.message)
            : undefined;
        const timedOut =
          Date.now() - new Date(operation.created_at).getTime() > 30 * 60_000;
        await this.store.settle(
          operation,
          conflict || timedOut ? 'Failed' : 'Reconciling',
          conflict || timedOut
            ? 'Error'
            : operation.action === 'delete'
            ? 'Deleting'
            : 'Provisioning',
          undefined,
          conflict ??
            (timedOut
              ? 'Provisioning did not complete within 30 minutes; contact the platform operator.'
              : 'Waiting for the platform controller; retrying automatically.'),
        );
      }
    });
  }

  private async publish(operation: OperationRow, files: DesiredFiles) {
    return this.git.publish(
      files,
      operation.id,
      operation.tenant_ref,
      async () => Boolean(await this.store.current(operation)),
    );
  }

  private async registerCluster(
    resource: ResourceRow,
    guest: NonNullable<Awaited<ReturnType<typeof guestConnection>>>,
  ) {
    const name = environmentApp(resource.id);
    const namespace = await this.host.get(
      `/api/v1/namespaces/${guest.namespace}`,
    );
    if (!namespace?.metadata?.uid)
      throw new Error('Environment namespace is not ready');
    const path = `/api/v1/namespaces/argocd/secrets/${name}`;
    const stringData = {
      name,
      server: guest.server,
      project: 'tenant-workloads',
      namespaces: 'default',
      clusterResources: 'false',
      config: JSON.stringify({
        bearerToken: guest.token,
        tlsClientConfig: { insecure: false, caData: guest.encodedCa },
      }),
    };
    const secret = {
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'Opaque',
      metadata: {
        name,
        namespace: 'argocd',
        labels: {
          'argocd.argoproj.io/secret-type': 'cluster',
          'homelab-cloud/environment-id': resource.id,
        },
        ownerReferences: [
          {
            apiVersion: 'v1',
            kind: 'Namespace',
            name: guest.namespace,
            uid: namespace.metadata.uid,
          },
        ],
      },
      stringData,
    };
    const existing = await this.host.get(path);
    if (existing) {
      if (
        existing.metadata.labels?.['homelab-cloud/environment-id'] !==
        resource.id
      )
        throw new Error('Cluster registration ownership mismatch');
      if (
        Object.entries(stringData).some(
          ([key, value]) =>
            existing.data?.[key] !== Buffer.from(value).toString('base64'),
        )
      ) {
        await this.host.call(
          'PATCH',
          path,
          secret,
          'application/merge-patch+json',
        );
      }
    } else {
      try {
        await this.host.call(
          'POST',
          '/api/v1/namespaces/argocd/secrets',
          secret,
        );
      } catch (error) {
        if (!(error instanceof KubernetesError && error.status === 409))
          throw error;
      }
    }
  }

  private async reconcile(operation: OperationRow) {
    const resource = await this.store.current(operation);
    if (!resource) {
      await this.store.settle(operation, 'Superseded');
      return;
    }
    const root = `root/${resource.kind === 'environment' ? 'env' : 'app'}-${
      resource.id
    }.json`;
    const workload = `workloads/${resource.id}/manifest.json`;
    if (operation.action === 'delete') {
      let revision = await this.publish(operation, { [root]: null });
      if (!revision) {
        await this.store.settle(operation, 'Superseded');
        return;
      }
      const child = await this.host.get(
        applicationPath(
          resource.kind === 'environment'
            ? environmentApp(resource.id)
            : applicationApp(resource.id),
        ),
      );
      const namespace =
        resource.kind === 'environment'
          ? await this.host.get(
              `/api/v1/namespaces/${namespaceFor(resource.id)}`,
            )
          : undefined;
      // Keep source manifests available until the child's deletion finalizer finishes.
      if (!child && resource.kind !== 'environment') {
        revision = await this.publish(operation, {
          [root]: null,
          [workload]: null,
        });
        if (!revision) {
          await this.store.settle(operation, 'Superseded');
          return;
        }
      }
      await this.store.settle(
        operation,
        child || namespace ? 'Reconciling' : 'Succeeded',
        child || namespace ? 'Deleting' : 'Deleted',
        revision,
      );
      return;
    }
    const owner = await this.store.owner(operation.tenant_ref);
    let files: DesiredFiles;
    let ready = false;
    if (resource.kind === 'environment') {
      const quota = resource.spec.budget
        ? await this.host.get(budgetPath(resource.id))
        : undefined;
      if (resource.spec.budget && operation.action === 'update')
        assertBudgetUsage(quota, resource.spec.budget);
      const manifests = [
        ...environmentManifests(
          resource.id,
          owner,
          resource.name,
          resource.spec.budget,
        ),
        ...clusterRegistrationPermissions(resource.id),
      ];
      if (
        !operation.git_revision &&
        (operation.action === 'create' ||
          !(await this.host.get(
            `/api/v1/namespaces/${namespaceFor(resource.id)}`,
          )))
      ) {
        const revision = await this.publish(operation, {
          [root]: list(manifests),
        });
        await this.store.settle(
          operation,
          revision ? 'Reconciling' : 'Superseded',
          revision ? 'Provisioning' : undefined,
          revision,
        );
        return;
      }
      const guest = await this.guests(this.host, resource.id);
      if (guest) {
        await guest.connection.call('GET', '/readyz');
        await this.registerCluster(resource, guest);
        manifests.push(...environmentAccessManifests(resource.id, guest.ca));
        const ingress = await this.host.get(
          `/apis/networking.k8s.io/v1/namespaces/${guest.namespace}/ingresses/environment-api`,
        );
        ready =
          healthy(
            await this.host.get(applicationPath(environmentApp(resource.id))),
          ) &&
          Boolean(ingress) &&
          (!resource.spec.budget || budgetApplied(quota, resource.spec.budget));
      }
      files = { [root]: list(manifests) };
    } else if (resource.kind === 'service') {
      if (!resource.environment_id || !resource.spec.engine)
        throw new Error('Service has no environment or engine');
      const guest = await this.guests(this.host, resource.environment_id);
      if (!guest) throw new Error('Environment API is not ready');
      await serviceCredentials(
        guest.connection,
        resource.id,
        resource.spec.engine,
        true,
      );
      files = {
        [root]: list([
          applicationGitOps(
            resource.id,
            resource.environment_id,
            this.repository,
          ),
          ...(resource.spec.engine === 's3'
            ? [artifactAccess(resource.id, resource.environment_id)]
            : []),
        ]),
        [workload]: list(serviceManifests(resource.id, resource.spec)),
      };
      const state = await guest.connection.get(
        `/apis/apps/v1/namespaces/default/statefulsets/${serviceName(
          resource.id,
        )}`,
      );
      ready =
        healthy(
          await this.host.get(applicationPath(applicationApp(resource.id))),
        ) &&
        state?.status?.observedGeneration >= state?.metadata?.generation &&
        state?.status?.readyReplicas === 1;
    } else {
      if (!resource.environment_id)
        throw new Error('Application has no environment');
      const guest = await this.guests(this.host, resource.environment_id);
      if (!guest) throw new Error('Environment API is not ready');
      if (resource.spec.image?.startsWith(`${registryHost}/`)) {
        await new PrivateRegistry(this.store, this.host).connect(
          resource.tenant_ref,
          resource.environment_id,
        );
      }
      const appName = workloadName(resource.id);
      const deployment = await guest.connection.get(
        `/apis/apps/v1/namespaces/default/deployments/${appName}`,
      );
      const services = await this.host.get(
        `/api/v1/namespaces/${
          guest.namespace
        }/services?labelSelector=${encodeURIComponent(
          `homelab-cloud/application-id=${resource.id}`,
        )}`,
      );
      const service = selectApplicationService(
        services?.items ?? [],
        resource.id,
        guest.namespace,
        resource.spec.port!,
      );
      const manifests = [
        applicationGitOps(
          resource.id,
          resource.environment_id,
          this.repository,
        ),
        ...(service
          ? applicationIngress(
              resource.id,
              resource.environment_id,
              service.metadata.name,
              resource.spec.port!,
            )
          : []),
      ];
      files = {
        [root]: list(manifests),
        [workload]: list(applicationManifests(resource.id, resource.spec)),
      };
      ready =
        healthy(
          await this.host.get(applicationPath(applicationApp(resource.id))),
        ) &&
        Boolean(service) &&
        deployment?.spec?.template?.spec?.containers?.[0]?.image ===
          resource.spec.image &&
        deployment?.status?.observedGeneration >=
          deployment?.metadata?.generation &&
        deployment?.status?.updatedReplicas === 1 &&
        deployment?.status?.readyReplicas === 1;
      if (ready) {
        const ingress = await this.host.get(
          `/apis/networking.k8s.io/v1/namespaces/${
            guest.namespace
          }/ingresses/${applicationApp(resource.id)}`,
        );
        const path = ingress?.spec?.rules?.[0]?.http?.paths?.[0];
        ready =
          path?.path === `/apps/${resource.id}` &&
          path?.backend?.service?.name === service.metadata.name &&
          path?.backend?.service?.port?.number === resource.spec.port;
        if (ready) {
          const named = await this.host.get(
            `/apis/networking.k8s.io/v1/namespaces/${
              guest.namespace
            }/ingresses/${applicationApp(resource.id)}-named`,
          );
          const rule = named?.spec?.rules?.[0],
            namedPath = rule?.http?.paths?.[0];
          ready =
            rule?.host === applicationHostname(resource.id) &&
            namedPath?.path === '/' &&
            namedPath?.backend?.service?.name === service.metadata.name &&
            namedPath?.backend?.service?.port?.number === resource.spec.port;
        }
      }
    }
    const revision = await this.publish(operation, files);
    if (!revision) {
      await this.store.settle(operation, 'Superseded');
      return;
    }
    if (ready) {
      const namespace = namespaceFor(
        resource.kind === 'environment'
          ? resource.id
          : resource.environment_id!,
      );
      const policy = await this.host.get(
        `/apis/cilium.io/v2/namespaces/${namespace}/ciliumnetworkpolicies/${
          resource.kind !== 'application'
            ? 'workload-access'
            : applicationApp(resource.id)
        }`,
      );
      ready =
        resource.kind !== 'application'
          ? Boolean(policy && !policy.spec?.ingress?.length)
          : policy?.spec?.endpointSelector?.matchLabels?.[
              'k8s:homelab-cloud/application-id'
            ] === resource.id &&
            policy?.spec?.ingress?.[0]?.toPorts?.[0]?.ports?.[0]?.port ===
              String(resource.spec.port);
    }
    if (
      !ready &&
      Date.now() - new Date(operation.created_at).getTime() > 30 * 60_000
    ) {
      await this.store.settle(
        operation,
        'Failed',
        'Error',
        revision,
        'The resource did not become ready within 30 minutes; inspect controller status before retrying.',
      );
    } else
      await this.store.settle(
        operation,
        ready ? 'Succeeded' : 'Reconciling',
        ready ? 'Ready' : 'Provisioning',
        revision,
      );
  }
}
