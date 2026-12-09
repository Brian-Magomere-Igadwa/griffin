import { Maintenance } from './maintenance';
import { bootstrapPage } from './bootstrap';
import { NetworkControls } from './network-controls';
import { RemoteAccess } from './remote-access';
import { GitDeployments } from './git-deployments';
import { projectInventory } from './project-inventory';
import { VirtualMachines } from './virtual-machines';
import { CiArtifacts, ciArtifactPath } from './ci-artifacts';
import { TenantRunners } from './tenant-runners';
import { runnerCallbackPath } from './runner-github';
import { runnerInventory } from './runners';
import { PrivateRegistry } from './registry';
import { resourceAccess } from './templates';
import { ArtifactService } from './artifacts';
import { publicOperation } from './public-operation';
import {
  workspaceScope,
  workspaceAccess,
  workspaceDirectory,
  workspaceTeam,
  inviteWorkspaceMember,
  acceptWorkspaceInvitation,
  revokeWorkspaceInvitation,
  changeWorkspaceMember,
  type WorkspaceRole,
} from './workspaces';
import { tenantQuota, changeQuota } from './quotas';
import { serviceCatalog, serviceCredentials, serviceName } from './services';
import { readFile } from 'node:fs/promises';
import {
  createBackendPlugin,
  coreServices,
} from '@backstage/backend-plugin-api';
import express, {
  Router,
  type Request,
  type Response,
  type NextFunction,
} from 'express';
import {
  CloudError,
  ownerFromIdentity,
  resourceId,
  requestKey,
  validateInput,
  limits,
} from './model';
import { CloudStore } from './store';
import { DesiredStateGit } from './git';
import { hostConnection, guestConnection } from './kubernetes';
import { CloudWorker } from './worker';
import { ResourceDiagnostics } from './diagnostics';
import { AlertService, alertFacts } from './alerts';
import { workloadInventory, platformActivity } from './workloads';
import { identityInventory, renameWorkspace } from './identities';
import { storageInventory, networkInventory } from './inventory';
import { TelemetryService, historyWindow, platformHealth } from './telemetry';
import { probeGateway } from './gateway';
import { operationalHealth } from './operational-health';
import { LogSearch } from './logs';
import { budgetInventory, changeBudget } from './budgets';
import {
  UsageService,
  demoRateCard,
  billingMonth,
  isAdministrator,
  requireAdministrator,
  type RateCard,
} from './usage';

export default createBackendPlugin({
  pluginId: 'cloud',
  register(reg) {
    reg.registerInit({
      deps: {
        config: coreServices.rootConfig,
        database: coreServices.database,
        httpRouter: coreServices.httpRouter,
        httpAuth: coreServices.httpAuth,
        userInfo: coreServices.userInfo,
        lifecycle: coreServices.rootLifecycle,
        logger: coreServices.logger,
      },
      async init({
        config,
        database,
        httpRouter,
        httpAuth,
        userInfo,
        lifecycle,
        logger,
      }) {
        const enabled = config.getOptionalBoolean('cloud.enabled') ?? false;
        const administrators =
          config.getOptionalStringArray('cloud.administratorUserRefs') ?? [];
        if (
          administrators.some(
            ref => !/^user:default\/u-[a-f0-9]{40}$/.test(ref),
          )
        )
          throw new Error('Invalid administrator user reference');
        const router = Router();
        router.use((_req, res, next) => {
          res.setHeader('Cache-Control', 'no-store');
          next();
        });
        router.use(express.json({ limit: '16kb' }));
        const route =
          (handler: (req: Request, res: Response) => Promise<unknown>) =>
          (req: Request, res: Response, next: NextFunction) => {
            handler(req, res).catch(next);
          };
        const owner = async (req: Request) => {
          const credentials = await httpAuth
            .credentials(req, { allow: ['user'] })
            .catch(() => {
              throw new CloudError(401, 'Sign in with your cloud account');
            });
          const info = await userInfo.getUserInfo(credentials);
          return ownerFromIdentity(
            info.userEntityRef,
            info.ownershipEntityRefs,
          );
        };
        let statusStore: CloudStore | undefined;
        router.get(
          '/status',
          route(async (req, res) => {
            const identity = await owner(req);
            const selected = statusStore
              ? await workspaceScope(
                  statusStore.db,
                  identity,
                  req.get('X-Cloud-Workspace'),
                )
              : identity;
            res.setHeader('X-Cloud-Workspace', selected.tenantRef);
            const role = statusStore
              ? await workspaceAccess(statusStore.db, selected)
              : 'owner';
            res.json({
              workspace: { tenantRef: selected.tenantRef, role },
              enabled,
              limits: statusStore
                ? {
                    ...limits,
                    ...(await tenantQuota(statusStore.db, selected)),
                  }
                : limits,
              administrator: isAdministrator(identity, administrators),
            });
          }),
        );
        if (enabled) {
          const repository = config.getString('cloud.desiredStateRepository');
          const git = new DesiredStateGit(repository);
          const store = new CloudStore(await database.getClient());
          await store.migrate();
          statusStore = store;
          const publicStore = {
            create: async (...args: Parameters<CloudStore['create']>) =>
              publicOperation(await store.create(...args)),
            change: async (...args: Parameters<CloudStore['change']>) =>
              publicOperation(await store.change(...args)),
          };
          const scope = async (
            req: Request,
            minimum: WorkspaceRole = 'viewer',
          ) => {
            const selected = await workspaceScope(
              store.db,
              await owner(req),
              req.get('X-Cloud-Workspace'),
              minimum,
            );
            req.res?.setHeader('X-Cloud-Workspace', selected.tenantRef);
            return selected;
          };
          router.get(
            '/workspaces',
            route(async (req, res) => {
              const actor = await owner(req);
              await store.ensureTenant(actor);
              res.json(await workspaceDirectory(store.db, actor));
            }),
          );
          router.get(
            '/workspace/team',
            route(async (req, res) => {
              const actor = await scope(req, 'owner');
              await store.ensureTenant(actor);
              res.json(await workspaceTeam(store.db, actor));
            }),
          );
          router.post(
            '/workspace/invitations',
            route(async (req, res) => {
              const actor = await scope(req, 'owner');
              await store.ensureTenant(actor);
              res
                .status(201)
                .json(await inviteWorkspaceMember(store.db, actor, req.body));
            }),
          );
          router.delete(
            '/workspace/invitations/:id',
            route(async (req, res) => {
              await revokeWorkspaceInvitation(
                store.db,
                await scope(req, 'owner'),
                resourceId(req.params.id),
              );
              res.status(204).end();
            }),
          );
          router.post(
            '/workspaces/invitations/:id/accept',
            route(async (req, res) => {
              const actor = await owner(req);
              await store.ensureTenant(actor);
              if (req.body && Object.keys(req.body).length)
                throw new CloudError(
                  400,
                  'Invitation acceptance does not accept role or workspace overrides',
                );
              res.json(
                await acceptWorkspaceInvitation(
                  store.db,
                  actor,
                  resourceId(req.params.id),
                ),
              );
            }),
          );
          router.patch(
            '/workspace/members/:id',
            route(async (req, res) => {
              await changeWorkspaceMember(
                store.db,
                await scope(req, 'owner'),
                resourceId(req.params.id),
                req.body,
              );
              res.status(204).end();
            }),
          );
          router.delete(
            '/workspace/members/:id',
            route(async (req, res) => {
              await changeWorkspaceMember(
                store.db,
                await scope(req, 'owner'),
                resourceId(req.params.id),
                req.body,
                true,
              );
              res.status(204).end();
            }),
          );

          await store.queueGatewayPolicyUpgrade();
          await store.queueTemplateUpgrade('service-storage', '1', {
            kind: 'environment',
          });
          await store.queueTemplateUpgrade(
            's3-volume-growth',
            '1',
            { kind: 'service', engine: 's3' },
            'S3UpgradeQueued',
          );
          await store.queueTemplateUpgrade(
            'rabbitmq-cookie',
            '1',
            { kind: 'service', engine: 'rabbitmq' },
            'RabbitMQUpgradeQueued',
          );
          await store.queueTemplateUpgrade(
            's3-artifact-access',
            '1',
            { kind: 'service', engine: 's3' },
            'ArtifactAccessQueued',
          );
          await store.queueTemplateUpgrade(
            'named-application-route',
            '1',
            { kind: 'application' },
            'NamedRouteUpgradeQueued',
          );
          const host = await hostConnection();
          const registry = new PrivateRegistry(store, host);
          await registry.migrate();
          const computeEnabled =
            config.getOptionalBoolean('cloud.compute.enabled') ?? false;
          const virtualMachines = new VirtualMachines(store, host);
          await virtualMachines.migrate();
          const requireCompute = () => {
            if (!computeEnabled)
              throw new CloudError(503, 'Virtual machine pilot is not enabled');
          };
          router.get(
            '/virtual-machines',
            route(async (req, res) => {
              const actor = await scope(req);
              res.json(
                computeEnabled
                  ? await virtualMachines.inventory(actor)
                  : { available: false, machines: [] },
              );
            }),
          );
          router.get(
            '/admin/virtual-machines',
            route(async (req, res) => {
              const actor = await owner(req);
              requireAdministrator(actor, administrators);
              res.json(await virtualMachines.inventory(actor, true));
            }),
          );
          router.post(
            '/virtual-machines/:id/firewall/preview',
            route(async (req, res) => {
              requireCompute();
              res.json(
                await virtualMachines.firewall(
                  await scope(req, 'owner'),
                  resourceId(req.params.id),
                  req.body,
                ),
              );
            }),
          );
          router.put(
            '/virtual-machines/:id/firewall',
            route(async (req, res) => {
              requireCompute();
              res
                .status(202)
                .json(
                  await virtualMachines.firewall(
                    await scope(req, 'owner'),
                    resourceId(req.params.id),
                    req.body,
                    true,
                  ),
                );
            }),
          );
          router.post(
            '/virtual-machines',
            route(async (req, res) => {
              requireCompute();
              res
                .status(202)
                .json(
                  await virtualMachines.create(
                    await scope(req, 'owner'),
                    req.body,
                  ),
                );
            }),
          );
          router.post(
            '/virtual-machines/:id/:action',
            route(async (req, res) => {
              requireCompute();
              res
                .status(202)
                .json(
                  await virtualMachines.action(
                    await scope(req, 'owner'),
                    resourceId(req.params.id),
                    req.params.action,
                    req.body,
                  ),
                );
            }),
          );
          const vmTimer = setInterval(() => {
            if (computeEnabled)
              virtualMachines
                .reconcile()
                .catch(() => logger.warn('VM pilot reconciliation deferred'));
          }, 10000);
          vmTimer.unref();
          lifecycle.addShutdownHook(() => clearInterval(vmTimer));
          const gitDeployments = new GitDeployments(
            store,
            id => guestConnection(host, id),
            (tenant, environment, namespace) =>
              registry.prepareNamespace(tenant, environment, namespace),
          );
          await gitDeployments.migrate();
          router.get(
            '/git-deployments',
            route(async (req, res) =>
              res.json(await gitDeployments.inventory(await scope(req))),
            ),
          );
          router.post(
            '/git-deployments',
            route(async (req, res) =>
              res
                .status(202)
                .json(
                  await gitDeployments.create(
                    await scope(req, 'owner'),
                    req.body,
                  ),
                ),
            ),
          );
          router.post(
            '/git-deployments/:id/:action',
            route(async (req, res) =>
              res
                .status(202)
                .json(
                  await gitDeployments.action(
                    await scope(req, 'owner'),
                    resourceId(req.params.id),
                    req.params.action,
                  ),
                ),
            ),
          );
          let reconcilingGit = false;
          const gitTimer = setInterval(() => {
            if (reconcilingGit) return;
            reconcilingGit = true;
            gitDeployments
              .reconcile()
              .catch(() => logger.warn('Tenant Git reconciliation deferred'))
              .finally(() => {
                reconcilingGit = false;
              });
          }, 10000);
          gitTimer.unref();
          lifecycle.addShutdownHook(() => clearInterval(gitTimer));
          const networkControls = new NetworkControls(store, host);
          await networkControls.migrate();
          const remoteAccess = new RemoteAccess(store, host);
          await remoteAccess.migrate();
          router.get(
            '/admin/remote-access',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await remoteAccess.administratorInventory());
            }),
          );
          router.get(
            '/remote-access',
            route(async (req, res) =>
              res.json(await remoteAccess.inventory(await scope(req))),
            ),
          );
          router.put(
            '/remote-access',
            route(async (req, res) =>
              res
                .status(202)
                .json(
                  await remoteAccess.change(
                    await scope(req, 'owner'),
                    req.body,
                  ),
                ),
            ),
          );
          router.get(
            '/admin/remote-access/:id/plan',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await remoteAccess.plan(resourceId(req.params.id)));
            }),
          );
          let reconcilingAccess = false;
          const accessTimer = setInterval(() => {
            if (reconcilingAccess) return;
            reconcilingAccess = true;
            remoteAccess
              .reconcile()
              .catch(() => logger.warn('Remote access reconciliation deferred'))
              .finally(() => {
                reconcilingAccess = false;
              });
          }, 10000);
          accessTimer.unref();
          lifecycle.addShutdownHook(() => clearInterval(accessTimer));
          router.get(
            '/environments/:id/network',
            route(async (req, res) =>
              res.json(
                await networkControls.inventory(
                  await scope(req),
                  resourceId(req.params.id),
                ),
              ),
            ),
          );
          router.post(
            '/environments/:id/network/preview',
            route(async (req, res) =>
              res.json(
                await networkControls.preview(
                  await scope(req, 'owner'),
                  resourceId(req.params.id),
                  req.body,
                ),
              ),
            ),
          );
          router.put(
            '/environments/:id/network',
            route(async (req, res) =>
              res
                .status(202)
                .json(
                  await networkControls.change(
                    await scope(req, 'owner'),
                    resourceId(req.params.id),
                    req.body,
                  ),
                ),
            ),
          );
          let reconcilingNetwork = false;
          const networkTimer = setInterval(() => {
            if (reconcilingNetwork) return;
            reconcilingNetwork = true;
            networkControls
              .reconcile()
              .catch(() => logger.warn('Network reconciliation deferred'))
              .finally(() => {
                reconcilingNetwork = false;
              });
          }, 10000);
          networkTimer.unref();
          lifecycle.addShutdownHook(() => clearInterval(networkTimer));
          await store.queueTemplateUpgrade(
            'workspace-firewall-writer',
            '1',
            { kind: 'environment' },
            'NetworkControlUpgradeQueued',
          );
          const runnerEnabled =
            config.getOptionalBoolean('cloud.runners.enabled') ?? false;
          const runners = new TenantRunners(
            store,
            host,
            config.getString('app.baseUrl'),
          );
          await runners.migrate();
          const requireRunners = () => {
            if (!runnerEnabled)
              throw new CloudError(
                503,
                'Tenant runner enrollment is being prepared',
              );
          };
          router.get(
            '/runners',
            route(async (req, res) => {
              const actor = await scope(req, 'owner');
              res.json(
                runnerEnabled
                  ? await runners.inventory(actor)
                  : {
                      available: false,
                      connection: null,
                      repositories: [],
                      pool: null,
                      runners: [],
                    },
              );
            }),
          );
          router.post(
            '/runners/github/connect',
            route(async (req, res) => {
              requireRunners();
              const result = await runners.start(await scope(req, 'owner'));
              res.cookie('griffin_runner_link', result.state, {
                httpOnly: true,
                secure: true,
                sameSite: 'lax',
                path: runnerCallbackPath,
                maxAge: 600000,
              });
              res.json({ url: result.url });
            }),
          );
          router.get(
            '/runners/github/callback',
            route(async (req, res) => {
              requireRunners();
              res.setHeader('Referrer-Policy', 'no-referrer');
              const raw = req.headers.cookie ?? '';
              const values = raw
                .split(';')
                .map(c => c.trim())
                .filter(c => c.startsWith('griffin_runner_link='));
              const cookie =
                values.length === 1
                  ? values[0].slice('griffin_runner_link='.length)
                  : undefined;
              res.clearCookie('griffin_runner_link', {
                httpOnly: true,
                secure: true,
                sameSite: 'lax',
                path: runnerCallbackPath,
              });
              try {
                const actor = await runners.callback(
                  req.query.state,
                  cookie,
                  req.query.code,
                );
                res.redirect(
                  303,
                  '/cloud?view=runners&workspace=' +
                    encodeURIComponent(actor.tenantRef) +
                    '&github=connected',
                );
              } catch {
                res.redirect(303, '/cloud?view=runners&github=failed');
              }
            }),
          );
          httpRouter.addAuthPolicy({
            path: '/runners/github/callback',
            allow: 'unauthenticated',
          });
          router.post(
            '/runners/pool',
            route(async (req, res) => {
              requireRunners();
              res
                .status(202)
                .json(
                  await runners.enable(await scope(req, 'owner'), req.body),
                );
            }),
          );
          router.post(
            '/runners/resume',
            route(async (req, res) => {
              requireRunners();
              await runners.resume(await scope(req, 'owner'));
              res.status(202).end();
            }),
          );
          router.delete(
            '/runners',
            route(async (req, res) => {
              requireRunners();
              await runners.disconnect(await scope(req, 'owner'));
              res.status(202).end();
            }),
          );
          let reconcilingRunners = false;
          const runnerTimer = setInterval(() => {
            if (!runnerEnabled || reconcilingRunners) return;
            reconcilingRunners = true;
            runners
              .reconcile()
              .catch(() =>
                logger.warn(
                  'Tenant runner reconciliation incomplete; authorization remains fail-closed.',
                ),
              )
              .finally(() => {
                reconcilingRunners = false;
              });
          }, 60000);
          runnerTimer.unref();
          lifecycle.addShutdownHook(() => clearInterval(runnerTimer));
          router.get(
            '/registry',
            route(async (req, res) =>
              res.json(await registry.inventory(await scope(req, 'owner'))),
            ),
          );
          router.post(
            '/registry',
            route(async (req, res) =>
              res.json(await registry.enable(await scope(req, 'owner'))),
            ),
          );
          router.post(
            '/registry/pull-credentials/renew',
            route(async (req, res) => {
              res.json(await registry.renewPull(await scope(req, 'owner')));
            }),
          );
          for (const action of ['rotate', 'revoke', 'retry'] as const)
            router.post(
              `/registry/push-credentials/${action}`,
              route(async (req, res) => {
                res.json(
                  await registry.managePush(await scope(req, 'owner'), action),
                );
              }),
            );
          router.get(
            '/registry/cleanup',
            route(async (req, res) => {
              res.json(
                await registry.cleanup(
                  await scope(req, 'owner'),
                  req.query.repository,
                ),
              );
            }),
          );
          router.post(
            '/registry/cleanup',
            route(async (req, res) => {
              res.json(
                await registry.cleanup(
                  await scope(req, 'owner'),
                  req.body,
                  true,
                ),
              );
            }),
          );
          router.get(
            '/registry/artifacts',
            route(async (req, res) =>
              res.json(
                await registry.artifacts(
                  await scope(req, 'owner'),
                  req.query.repository,
                ),
              ),
            ),
          );
          router.get(
            '/registry/findings',
            route(async (req, res) =>
              res.json(
                await registry.findings(
                  await scope(req, 'owner'),
                  req.query.repository,
                  req.query.digest,
                ),
              ),
            ),
          );
          router.post(
            '/registry/scan',
            route(async (req, res) =>
              res
                .status(202)
                .json(await registry.scan(await scope(req, 'owner'), req.body)),
            ),
          );
          router.post(
            '/registry/credentials',
            route(async (req, res) => {
              res.setHeader('Cache-Control', 'no-store');
              res.json(await registry.credentials(await scope(req, 'owner')));
            }),
          );
          const logSearch = new LogSearch(store);
          const artifacts = new ArtifactService(store, host);
          const ciArtifacts = new CiArtifacts(store, artifacts);
          await ciArtifacts.migrate();
          router.get(
            '/runners/artifacts',
            route(async (req, res) => {
              res.json(await ciArtifacts.inventory(await scope(req, 'owner')));
            }),
          );
          router.post(
            '/runners/artifacts',
            route(async (req, res) => {
              requireRunners();
              await ciArtifacts.configure(await scope(req, 'owner'), req.body);
              res.status(204).end();
            }),
          );
          router.delete(
            '/runners/artifacts',
            route(async (req, res) => {
              await ciArtifacts.disable(await scope(req, 'owner'));
              res.status(204).end();
            }),
          );
          router.post(
            ciArtifactPath,
            express.raw({ type: 'application/octet-stream', limit: '8mb' }),
            route(async (req, res) => {
              requireRunners();
              res
                .status(201)
                .json(
                  await ciArtifacts.publish(
                    req.get('X-Griffin-Workflow-Token') ?? '',
                    req.query.filename,
                    req.body,
                  ),
                );
            }),
          );
          httpRouter.addAuthPolicy({
            path: ciArtifactPath,
            allow: 'unauthenticated',
          });

          router.get(
            '/services/:id/artifacts/buckets',
            route(async (req, res) =>
              res.json(
                await artifacts.buckets(
                  await scope(req, 'owner'),
                  resourceId(req.params.id),
                ),
              ),
            ),
          );
          router.post(
            '/services/:id/artifacts/buckets',
            route(async (req, res) => {
              if (
                !req.body ||
                Object.keys(req.body).length !== 1 ||
                !Object.hasOwn(req.body, 'bucket')
              )
                throw new CloudError(400, 'Supply a bucket name');
              res
                .status(201)
                .json(
                  await artifacts.createBucket(
                    await scope(req, 'owner'),
                    resourceId(req.params.id),
                    req.body.bucket,
                  ),
                );
            }),
          );
          router.get(
            '/services/:id/artifacts/objects',
            route(async (req, res) =>
              res.json(
                await artifacts.objects(
                  await scope(req, 'owner'),
                  resourceId(req.params.id),
                  req.query,
                ),
              ),
            ),
          );
          router.post(
            '/services/:id/artifacts/object',
            express.raw({ type: 'application/octet-stream', limit: '8mb' }),
            route(async (req, res) =>
              res
                .status(201)
                .json(
                  await artifacts.upload(
                    await scope(req, 'owner'),
                    resourceId(req.params.id),
                    req.query.bucket,
                    req.query.key,
                    req.body,
                  ),
                ),
            ),
          );
          router.get(
            '/services/:id/artifacts/object',
            route(async (req, res) => {
              const result = await artifacts.download(
                await scope(req, 'owner'),
                resourceId(req.params.id),
                req.query.bucket,
                req.query.key,
              );
              res.setHeader('Content-Type', 'application/octet-stream');
              res.setHeader('X-Content-Type-Options', 'nosniff');
              res.setHeader(
                'Content-Disposition',
                `attachment; filename*=UTF-8''${encodeURIComponent(
                  result.key.split('/').pop() || 'artifact',
                ).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))}`,
              );
              res.send(result.body);
            }),
          );
          router.delete(
            '/services/:id/artifacts/object',
            route(async (req, res) => {
              await artifacts.remove(
                await scope(req, 'owner'),
                resourceId(req.params.id),
                req.query.bucket,
                req.query.key,
              );
              res.status(204).end();
            }),
          );
          router.get(
            '/logs',
            route(async (req, res) =>
              res.json(
                await logSearch.search(
                  await scope(req, 'developer'),
                  req.query,
                ),
              ),
            ),
          );
          router.get(
            '/admin/logs',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await logSearch.search(undefined, req.query));
            }),
          );
          const diagnostics = new ResourceDiagnostics(store, id =>
            guestConnection(host, id),
          );
          const origin = new URL(config.getString('app.baseUrl'));
          if (origin.protocol !== 'https:' || origin.pathname !== '/')
            throw new Error(
              'Cloud access requires a canonical HTTPS app origin',
            );
          const publicCa = await readFile(
            config.getString('cloud.publicCaFile'),
            'utf8',
          );
          if (
            !publicCa.includes('BEGIN CERTIFICATE') ||
            publicCa.includes('PRIVATE KEY')
          )
            throw new Error('Expected a public gateway CA certificate');
          for (const path of ['/bootstrap', '/bootstrap/ca.crt'])
            httpRouter.addAuthPolicy({ path, allow: 'unauthenticated' });
          router.get('/bootstrap', (_req, res) => {
            res.set(
              'Content-Security-Policy',
              "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            );
            res.type('html').send(bootstrapPage(origin.origin, publicCa));
          });
          router.get('/bootstrap/ca.crt', (_req, res) =>
            res
              .type('application/x-pem-file')
              .attachment('griffin-root-ca.crt')
              .send(publicCa),
          );
          const usage = new UsageService(
            store.db,
            host,
            config.getOptional<RateCard>('cloud.billing.rateCard') ??
              demoRateCard,
          );
          await usage.migrate();
          const telemetry = new TelemetryService(store.db);
          await telemetry.migrate();
          const alerts = new AlertService(store.db);
          await alerts.migrate();
          const maintenance = new Maintenance(store, host);
          await maintenance.migrate();
          router.get(
            '/admin/maintenance',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await maintenance.inventory());
            }),
          );
          router.post(
            '/admin/maintenance/reboot',
            route(async (req, res) => {
              const identity = await owner(req);
              requireAdministrator(identity, administrators);
              res
                .status(202)
                .json(await maintenance.reboot(identity.userRef, req.body));
            }),
          );
          let maintenanceRunning = false;
          const maintenanceTimer = setInterval(() => {
            if (maintenanceRunning) return;
            maintenanceRunning = true;
            maintenance
              .reconcile()
              .catch(() => logger.error('Maintenance observation unavailable'))
              .finally(() => {
                maintenanceRunning = false;
              });
          }, 10000);
          maintenanceTimer.unref();
          lifecycle.addShutdownHook(() => clearInterval(maintenanceTimer));
          const observePlatformHealth = async () => {
            const [health, gateway, operations] = await Promise.all([
              platformHealth(host),
              probeGateway(origin, publicCa),
              operationalHealth(host),
            ]);
            return { ...health, gateway, operations };
          };
          let samplingNodes: Promise<void> | undefined;
          const collectNodes = () => {
            if (samplingNodes) return;
            samplingNodes = (async () => {
              const [capacity, health] = await Promise.allSettled([
                usage.capacity(),
                observePlatformHealth(),
              ]);
              if (capacity.status === 'fulfilled')
                await telemetry.recordNodes(capacity.value.nodes);
              await alerts.observe(alertFacts(capacity, health));
            })()
              .catch(() =>
                logger.warn(
                  'Platform observations failed; unavailable intervals remain gaps.',
                ),
              )
              .finally(() => {
                samplingNodes = undefined;
              });
          };
          const nodeTimer = setInterval(collectNodes, 60000);
          nodeTimer.unref();
          collectNodes();
          lifecycle.addShutdownHook(async () => {
            clearInterval(nodeTimer);
            await samplingNodes;
          });
          router.get(
            '/usage/history',
            route(async (req, res) => {
              res.json(
                await telemetry.history(
                  await scope(req),
                  historyWindow(req.query.window),
                ),
              );
            }),
          );
          router.get(
            '/admin/history',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(
                await telemetry.history(
                  undefined,
                  historyWindow(req.query.window),
                ),
              );
            }),
          );
          router.get(
            '/admin/runners',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await runnerInventory(host, runnerEnabled));
            }),
          );
          router.get(
            '/admin/health',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await observePlatformHealth());
            }),
          );
          let collecting: Promise<void> | undefined;
          const collect = () => {
            if (collecting) return;
            collecting = usage
              .collect()
              .catch(() =>
                logger.error(
                  'Usage collection failed; missing intervals will not be billed.',
                ),
              )
              .finally(() => {
                collecting = undefined;
              });
          };
          const usageTimer = setInterval(collect, 60000);
          usageTimer.unref();
          collect();
          lifecycle.addShutdownHook(async () => {
            clearInterval(usageTimer);
            await collecting;
          });
          router.get(
            '/usage',
            route(async (req, res) =>
              res.json(await usage.usage(await scope(req))),
            ),
          );
          router.get(
            '/billing',
            route(async (req, res) =>
              res.json(
                await usage.bill(
                  await scope(req),
                  billingMonth(req.query.month),
                ),
              ),
            ),
          );
          for (const [path, inventory] of [
            ['storage', storageInventory],
            ['network', networkInventory],
          ] as const) {
            router.get(
              `/admin/${path}`,
              route(async (req, res) => {
                requireAdministrator(await owner(req), administrators);
                const environments = await store
                  .db('cloud_resources')
                  .where({ kind: 'environment' })
                  .select('id', 'name', 'tenant_ref', 'phase');
                res.json(await inventory(host, environments));
              }),
            );
          }
          router.get(
            '/admin/identities',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await identityInventory(store.db, administrators));
            }),
          );
          router.get(
            '/admin/budgets',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await budgetInventory(store.db, host));
            }),
          );
          router.patch(
            '/admin/environments/:id/budget',
            route(async (req, res) => {
              const actor = await owner(req);
              requireAdministrator(actor, administrators);
              res
                .status(202)
                .json(
                  publicOperation(
                    await changeBudget(
                      store.db,
                      host,
                      actor.userRef,
                      resourceId(req.params.id),
                      req.body,
                      requestKey(req.get('Idempotency-Key')),
                    ),
                  ),
                );
            }),
          );
          router.patch(
            '/admin/identities/:tenant/quota',
            route(async (req, res) => {
              const actor = await owner(req);
              requireAdministrator(actor, administrators);
              res.json(
                await changeQuota(
                  store.db,
                  actor.userRef,
                  req.params.tenant,
                  req.body,
                ),
              );
            }),
          );
          router.patch(
            '/admin/identities/:tenant/label',
            route(async (req, res) => {
              const actor = await owner(req);
              requireAdministrator(actor, administrators);
              res.json(
                await renameWorkspace(
                  store.db,
                  actor.userRef,
                  req.params.tenant,
                  req.body?.label,
                ),
              );
            }),
          );
          router.get(
            '/admin/workloads',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              const environments = await store
                .db('cloud_resources as r')
                .join('cloud_tenants as t', 't.tenant_ref', 'r.tenant_ref')
                .where({ 'r.kind': 'environment' })
                .select(
                  'r.id',
                  'r.name',
                  'r.tenant_ref',
                  't.display_label as tenant_label',
                );
              res.json(await workloadInventory(host, environments));
            }),
          );
          router.get(
            '/admin/activity',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await platformActivity(store.db));
            }),
          );
          router.get(
            '/admin/alerts',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await alerts.status());
            }),
          );
          router.get(
            '/admin/capacity',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              res.json(await usage.capacity());
            }),
          );
          router.get(
            '/admin/environments/:id/billing',
            route(async (req, res) => {
              requireAdministrator(await owner(req), administrators);
              const resource = await store
                .db('cloud_resources')
                .where({ id: resourceId(req.params.id), kind: 'environment' })
                .first();
              if (!resource) throw new CloudError(404, 'Environment not found');
              const tenant = await store.owner(resource.tenant_ref);
              res.json(await usage.bill(tenant, billingMonth(req.query.month)));
            }),
          );
          const worker = new CloudWorker(store, git, host, repository);
          let stopping = false;
          let running: Promise<void> | undefined;
          const tick = () => {
            if (stopping || running) return;
            running = worker
              .tick()
              .catch(() =>
                logger.error('Cloud reconciliation failed; will retry.'),
              )
              .finally(() => {
                running = undefined;
              });
          };
          const timer = setInterval(tick, 10_000);
          timer.unref();
          lifecycle.addShutdownHook(async () => {
            stopping = true;
            clearInterval(timer);
            await running;
          });
          tick();
          router.get(
            '/resources',
            route(async (req, res) =>
              res.json(
                (await store.list(await scope(req))).map(resourceAccess),
              ),
            ),
          );
          router.get(
            '/resources/:id',
            route(async (req, res) =>
              res.json(
                resourceAccess(
                  await store.get(await scope(req), resourceId(req.params.id)),
                ),
              ),
            ),
          );
          router.get(
            '/resources/:id/health',
            route(async (req, res) =>
              res.json(
                await diagnostics.health(
                  await scope(req),
                  resourceId(req.params.id),
                ),
              ),
            ),
          );
          router.get(
            '/resources/:id/logs',
            route(async (req, res) =>
              res.json(
                await diagnostics.logs(
                  await scope(req, 'developer'),
                  resourceId(req.params.id),
                  req.query.pod,
                  req.query.previous,
                ),
              ),
            ),
          );
          router.get(
            '/operations',
            route(async (req, res) =>
              res.json(
                (await store.operations(await scope(req))).map(publicOperation),
              ),
            ),
          );
          router.get(
            '/operations/:id',
            route(async (req, res) =>
              res.json(
                publicOperation(
                  await store.getOperation(
                    await scope(req),
                    resourceId(req.params.id),
                  ),
                ),
              ),
            ),
          );
          router.post(
            '/environments',
            route(async (req, res) => {
              const identity = await scope(req);
              res
                .status(202)
                .json(
                  await publicStore.create(
                    identity,
                    validateInput('environment', req.body),
                    requestKey(req.get('Idempotency-Key')),
                  ),
                );
            }),
          );
          router.post(
            '/applications',
            route(async (req, res) => {
              const identity = await scope(req);
              res
                .status(202)
                .json(
                  await publicStore.create(
                    identity,
                    validateInput('application', req.body),
                    requestKey(req.get('Idempotency-Key')),
                  ),
                );
            }),
          );
          router.post(
            '/services',
            route(async (req, res) => {
              res
                .status(202)
                .json(
                  await publicStore.create(
                    await scope(req),
                    validateInput('service', req.body),
                    requestKey(req.get('Idempotency-Key')),
                  ),
                );
            }),
          );
          router.get(
            '/services/:id/credentials',
            route(async (req, res) => {
              const resource = await store.get(
                await scope(req, 'owner'),
                resourceId(req.params.id),
              );
              if (
                resource.kind !== 'service' ||
                !resource.spec.engine ||
                resource.phase !== 'Ready'
              )
                throw new CloudError(409, 'Service is not ready');
              const guest = await guestConnection(
                host,
                resource.environment_id!,
              );
              if (!guest)
                throw new CloudError(503, 'Environment API is unavailable');
              const credentials = await serviceCredentials(
                guest.connection,
                resource.id,
                resource.spec.engine,
              );
              res.json({
                engine: resource.spec.engine,
                host: `${serviceName(resource.id)}.default.svc.cluster.local`,
                port: serviceCatalog[resource.spec.engine].port,
                database:
                  resource.spec.engine === 'postgresql' ? 'cloud' : undefined,
                ...credentials,
                scope:
                  'Private to the owning environment; use from its workloads or a virtual-cluster port-forward.',
                retention:
                  'Data and credentials are retained for operator recovery after service deletion; deletion stops the service.',
              });
            }),
          );
          router.put(
            '/applications/:id',
            route(async (req, res) => {
              const identity = await scope(req);
              res
                .status(202)
                .json(
                  await publicStore.change(
                    identity,
                    resourceId(req.params.id),
                    requestKey(req.get('Idempotency-Key')),
                    validateInput('application', req.body),
                  ),
                );
            }),
          );
          router.delete(
            '/resources/:id',
            route(async (req, res) => {
              const identity = await scope(req);
              const deleting = await store.get(
                identity,
                resourceId(req.params.id),
              );
              if (
                deleting.kind === 'environment' &&
                (await store
                  .db('cloud_git_deployments')
                  .where({ environment_id: deleting.id })
                  .whereNot('desired', 'Disconnected')
                  .first())
              )
                throw new CloudError(
                  409,
                  'Disconnect Git deployments before deleting this environment',
                );
              res
                .status(202)
                .json(
                  await publicStore.change(
                    identity,
                    deleting.id,
                    requestKey(req.get('Idempotency-Key')),
                  ),
                );
            }),
          );
          router.get(
            '/environments/:id/workloads',
            route(async (req, res) => {
              res.json(
                await projectInventory(
                  store,
                  id => guestConnection(host, id),
                  await scope(req),
                  resourceId(req.params.id),
                ),
              );
            }),
          );
          router.get(
            '/environments/:id/kubeconfig',
            route(async (req, res) => {
              const resource = await store.get(
                await scope(req, 'owner'),
                resourceId(req.params.id),
              );
              if (resource.kind !== 'environment' || resource.phase !== 'Ready')
                throw new CloudError(409, 'Environment is not ready');
              const guest = await guestConnection(host, resource.id);
              if (!guest)
                throw new CloudError(503, 'Environment API is unavailable');
              // Download contains virtual-cluster credentials only; never the physical host's token.
              res.set('Cache-Control', 'no-store');
              res.set(
                'Content-Disposition',
                `attachment; filename="homelab-${resource.name}.json"`,
              );
              res.json({
                apiVersion: 'v1',
                kind: 'Config',
                clusters: [
                  {
                    name: resource.name,
                    cluster: {
                      server: `${origin.origin}/clusters/${resource.id}`,
                      'certificate-authority-data':
                        Buffer.from(publicCa).toString('base64'),
                    },
                  },
                ],
                users: [{ name: resource.name, user: { token: guest.token } }],
                contexts: [
                  {
                    name: resource.name,
                    context: { cluster: resource.name, user: resource.name },
                  },
                ],
                'current-context': resource.name,
              });
            }),
          );
        }
        router.use((_req, _res, next) =>
          next(
            new CloudError(
              enabled ? 404 : 503,
              enabled
                ? 'Cloud endpoint not found'
                : 'Tenant provisioning is not enabled yet',
            ),
          ),
        );
        router.use(
          (
            error: unknown,
            _req: Request,
            res: Response,
            _next: NextFunction,
          ) => {
            if (error instanceof CloudError)
              res.status(error.status).json({ error: error.message });
            else if (error instanceof SyntaxError)
              res.status(400).json({ error: 'Invalid JSON request' });
            else if (
              typeof error === 'object' &&
              error !== null &&
              'status' in error &&
              error.status === 413
            )
              res.status(413).json({ error: 'Request exceeds the size limit' });
            else
              res.status(500).json({
                error: 'Cloud request failed; contact the platform operator',
              });
          },
        );
        httpRouter.use(router);
      },
    });
  },
});
