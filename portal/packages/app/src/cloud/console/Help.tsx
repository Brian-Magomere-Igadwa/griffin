import { Button, Icon, IconName, Notice, Panel } from './ui';
import { View } from './model';

export function DeploymentGuide({ go }: { go: (view: View) => void }) {
  return (
    <div className="hc-stack">
      <Panel
        title="Your first deployment"
        subtitle="From a container image to your own running application."
      >
        <div className="hc-help-step">
          <h3>1. Create an environment</h3>
          <p>
            Open Environments and create your isolated workspace. Follow its
            operation until it is Ready. Your account's current limits appear in
            the creation form. You do not need Talos files or physical-cluster
            credentials.
          </p>
          <Button onClick={() => go('environments')}>Open environments</Button>
        </div>
        <div className="hc-help-step">
          <h3>2. Deploy an application</h3>
          <p>
            Choose your Ready environment, a public image or an image from your
            own private registry project, and its listening port. The image must
            run without root and fit the environment quota. Prefer an immutable
            image digest. Follow the creation operation; when Ready, open its
            access link. A named endpoint serves the application at /. The
            original gateway link requires support for its URL prefix.
          </p>
          <Button onClick={() => go('resources')}>Open resources</Button>
        </div>
        <div className="hc-help-step">
          <h3>3. Add private data services</h3>
          <p>
            Choose PostgreSQL, S3, Valkey or RabbitMQ from the service library.
            Download credentials only when needed and keep them private.
            Applications inside the same environment use these private
            endpoints; they are not public browser addresses.
          </p>
          <Button onClick={() => go('services')}>Open service library</Button>
        </div>
        <div className="hc-help-step">
          <h3>4. Check health and usage</h3>
          <p>
            Open a resource for workload health, bounded logs and operation
            progress. Activity shows provisioning outcomes. Usage & billing
            shows sampled consumption and demonstration credits with no real
            charges. Missing metrics are gaps, not zero usage.
          </p>
          <Button onClick={() => go('usage')}>Open usage & billing</Button>
        </div>
      </Panel>
      <Panel title="Build and deliver your own product">
        <div className="hc-help-step">
          <p>
            Connect your GitHub identity and selected repositories from Actions
            runners, then enable your workspace's private registry project.
            Store only its scoped push credential in your repository's encrypted
            Actions secrets. Images stay in household Harbor; CI outputs can use
            your private S3 artifact target when enabled.
          </p>
          <p>
            Follow the runner's supported daemonless build reference. These
            ephemeral runners do not provide a privileged Docker daemon or a
            general Dockerfile builder. Jobs share the host kernel and are for
            trusted collaborators, not arbitrary hostile code.
          </p>
          <Button onClick={() => go('runners')}>Open Actions runners</Button>
          <Button onClick={() => go('registry')}>Open private registry</Button>
        </div>
      </Panel>
      <Panel title="Bring your own tools">
        <div className="hc-help-step">
          <p>
            Download your Ready environment's kubeconfig for access to its
            virtual Kubernetes cluster. Select that file explicitly in kubectl;
            it does not grant access to physical nodes. Custom manifests remain
            subject to the platform's security, networking and resource quotas.
          </p>
          <p>
            Container images and standard Kubernetes APIs provide a portable
            starting point for other clouds. AWS IAM, load balancers, managed
            service APIs and storage classes need provider-specific
            configuration. Your projects lists workloads from your own manifests
            and Helm charts, and supports tenant-local Git reconciliation. These
            routes use your environment's Kubernetes APIs; cloud-specific
            Terraform resources, CloudFormation, ARM and other provider APIs
            require adaptation rather than automatic translation.
          </p>
        </div>
      </Panel>
      <Panel title="Household DNS & named applications">
        <div className="hc-help-step">
          <p>
            On the household network, set your device's DNS servers to{' '}
            <strong>192.0.2.10</strong> and <strong>192.0.2.11</strong>. No
            router change is required. Keep the household CA installed from the
            first-connection guide. Restore automatic DNS when using another
            network.
          </p>
          <p>
            On macOS: System Settings → Wi-Fi → Details → DNS. On Windows: your
            network adapter's DNS settings. Use these two household resolvers
            together; mixing a public resolver can make private names fail
            intermittently.
          </p>
          <p>
            Applications get an owned name under{' '}
            <strong>apps.homelab.infra</strong>. Open a Ready application and
            choose <strong>Named endpoint</strong>. Names derive from the
            immutable application ID; another tenant cannot claim them. Named
            routes serve the application at /, with trusted HTTPS on port 443.
          </p>
          <p>
            The original Open application link continues to work without DNS
            setup. Your application endpoint is household-accessible, just like
            its original gateway URL; add application authentication for private
            content. Databases and other managed services remain private.
          </p>
          <details>
            <summary>Operator DNS troubleshooting</summary>
            <pre>dig @192.0.2.10 cloud.homelab.infra</pre>
          </details>
          <p>
            The console sign-in origin remains the existing IP/port for now. DNS
            names do not change your identity or grant extra permissions.
          </p>
        </div>
      </Panel>
      <Panel title="Before deleting anything">
        <div className="hc-help-step">
          <p>
            Export important data first. Delete applications and services before
            deleting an environment. Service volumes are retained for operator
            recovery; retention is not a backup, and retained volumes still
            consume capacity. Keep failed operation details for the operator
            instead of repeatedly creating replacements.
          </p>
        </div>
      </Panel>
    </div>
  );
}

type PlatformApp = {
  name: string;
  icon: IconName;
  description: string;
  access: string;
  links: { label: string; href?: string; view?: View }[];
};

const platformApps: PlatformApp[] = [
  {
    name: 'Argo CD',
    icon: 'projects',
    description:
      'GitOps applications, desired state and deployment synchronization.',
    access: 'Argo account permissions apply',
    links: [{ label: 'Open Argo CD ↗', href: '/argocd/' }],
  },
  {
    name: 'Authentik',
    icon: 'shield',
    description: 'Sign-in, account settings and the identity portal.',
    access: 'Identity administration requires its own permission',
    links: [{ label: 'Open Authentik ↗', href: '/auth/if/user/' }],
  },
  {
    name: 'Harbor / private registry',
    icon: 'registry',
    description:
      'Private image projects, repository inventory and advisory vulnerability scans. Workspace owners manage their scoped credentials in Private registry.',
    access:
      'Harbor account permissions · household DNS and trusted CA required',
    links: [
      { label: 'Open Harbor ↗', href: 'https://registry.homelab.infra/' },
    ],
  },
  {
    name: 'Grafana',
    icon: 'usage',
    description:
      'Platform dashboards for nodes, workloads, storage and delivery. Prometheus supplies metrics; Loki supplies retained logs.',
    access: 'Platform administrator access',
    links: [{ label: 'Open Grafana dashboards ↗', href: '/grafana/' }],
  },
  {
    name: 'Observability',
    icon: 'overview',
    description:
      'Inspect observed service health, collection targets and monitoring coverage.',
    access: 'Platform administrator',
    links: [{ label: 'Open observability', view: 'admin-observability' }],
  },
  {
    name: 'Retained logs',
    icon: 'logs',
    description:
      'Investigate platform container output retained in Loki. Workspace members use their own isolated Logs page.',
    access: 'Platform administrator',
    links: [{ label: 'Open platform logs', view: 'admin-logs' }],
  },
  {
    name: 'Alerts',
    icon: 'notifications',
    description:
      'See current platform alerts and investigate their causes. External delivery is intentionally unconfigured.',
    access: 'Platform administrator',
    links: [{ label: 'Open alerts', view: 'admin-alerts' }],
  },
  {
    name: 'Actions runners',
    icon: 'runners',
    description:
      'Inspect ephemeral platform and enrolled tenant pools. Workspace owners connect selected repositories from their Actions runners page.',
    access: 'Platform inventory · trusted collaborators only',
    links: [{ label: 'Open Actions runners', view: 'admin-runners' }],
  },
  {
    name: 'Storage inventory',
    icon: 'database',
    description:
      'Inspect persistent claims, volumes and observed ownership. Tenant S3 artifacts use SeaweedFS; private images use Harbor.',
    access: 'Platform administrator',
    links: [{ label: 'Open storage inventory', view: 'admin-storage' }],
  },
  {
    name: 'Software catalog',
    icon: 'services',
    description:
      'Browse registered software entities and their ownership. Deploy and inspect live workloads from Your projects.',
    access: 'Catalog access follows the signed-in account',
    links: [
      { label: 'Open software catalog ↗', href: '/catalog' },
      { label: 'Open your projects', view: 'projects' },
    ],
  },
];

export function PlatformTools({ go }: { go: (view: View) => void }) {
  return (
    <div className="hc-stack">
      <Panel
        title="Platform applications"
        subtitle="Your launchpad for the systems behind griffin."
      >
        <Notice>
          These are configured entry points, not live health indicators. Check
          Observability for observed health. Each application keeps its own
          authorization; a launcher link does not grant additional access.
        </Notice>
        <div className="hc-platform-apps">
          {platformApps.map(app => (
            <article className="hc-platform-app" key={app.name}>
              <div className="hc-platform-app-icon">
                <Icon name={app.icon} />
              </div>
              <h3>{app.name}</h3>
              <p>{app.description}</p>
              <p className="hc-platform-app-meta">{app.access}</p>
              <div className="hc-platform-app-links">
                {app.links.map(link =>
                  link.href ? (
                    <a
                      className="hc-button"
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      key={link.label}
                    >
                      {link.label}
                    </a>
                  ) : (
                    <Button
                      key={link.label}
                      onClick={() => link.view && go(link.view)}
                    >
                      {link.label}
                    </Button>
                  ),
                )}
              </div>
            </article>
          ))}
        </div>
      </Panel>
      <Panel
        title="Maintenance & recovery"
        subtitle="Use guarded controls and keep a recovery copy outside the cluster."
      >
        <div className="hc-help-step">
          <p>
            Maintenance provides guarded node reboot controls and backup
            freshness. Final signing/encryption migrations and API CA rotations
            are verified. Encrypted off-node captures and SQL restore checks run
            through the Mac's scheduled backup program; it is not an AI agent
            and cannot capture while the Mac is asleep or disconnected.
          </p>
          <p>
            An encrypted recovery copy still needs independent custody away from
            this Mac, with its decryption key recoverable outside the cluster.
            Current addresses are accepted for this release. Whole-cluster
            shutdown and remote power-on are not provided here; Wake-on-LAN is
            deferred.
          </p>
          <Button onClick={() => go('admin-maintenance')}>
            Open maintenance
          </Button>
        </div>
        <details id="hc-argo-access" className="hc-help-step">
          <summary>Operator recovery: Argo CD tunnel</summary>
          <p>
            Use /argocd/ normally. If its gateway route is unavailable, an
            operator can create a loopback-only tunnel:
          </p>
          <pre>
            kubectl --context homelab-cloud-physical -n argocd port-forward
            svc/argocd-server 8080:443 --address 127.0.0.1
          </pre>
          <a
            href="https://localhost:8080/argocd/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open Argo CD after starting the tunnel ↗
          </a>
          <p>
            Use your Argo account and verify server trust. A localhost
            certificate name mismatch needs operator investigation; keep normal
            access on the trusted gateway. Tenant accounts do not need operator
            Kubernetes credentials.
          </p>
        </details>
      </Panel>
    </div>
  );
}

const capabilities: [string, string, string, View | null][] = [
  [
    'Control center',
    'Available',
    'Tenant resources, operation progress, diagnostics, measured history, simulated billing and administrator capacity/ownership views are connected. Credits are demonstrative, with no real charges.',
    'admin-overview',
  ],
  [
    'Observability',
    'Available',
    'Grafana dashboards, Prometheus metrics, retained Loki logs and the alert pipeline work. Workspace telemetry remains owner-scoped. External alert delivery is intentionally unconfigured; the overview shows observed health and collection gaps.',
    'admin-observability',
  ],
  [
    'Identity & tenants',
    'Final acceptance',
    'Registration, sign-in, invitations, developer/viewer roles, administrator identity inventory and enforced capacity limits work. The independent Linux computer still needs its first environment/application deployment.',
    'admin-identities',
  ],
  [
    'Networking & DNS',
    'Available',
    'Named HTTPS application routes, household DNS guidance, outbound/gateway restrictions, project isolation/peering and observed topology are connected. Current physical addresses are accepted; DHCP exclusion is not independently verified.',
    'admin-network',
  ],
  [
    'Storage & registry',
    'Verified',
    'Managed PostgreSQL, S3, Valkey and RabbitMQ, tenant artifacts, volume inventory, private image delivery, credential renewal, guarded retention and advisory scans are delivered. Recovery evidence is recorded; important data still needs an independent recovery copy.',
    'admin-storage',
  ],
  [
    'Everyday delivery',
    'Verified',
    'Two workspaces and an independent GitHub owner completed runner enrollment, private image build/push, application update and recovery. CI artifact download/content and foreign-access denial passed. Supported daemonless builds do not imply a privileged Docker builder; runners share a host kernel.',
    'admin-runners',
  ],
  [
    'VPS / droplets',
    'Bounded pilot',
    'One persistent Debian VM platform-wide provides owned SSH and start/stop/reboot/delete, with persistence and off-node recovery verified. A VM fleet, VM billing and scheduled/self-service VM backups are outside this release.',
    'admin-machines',
  ],
  [
    'Flexible workspace',
    'Available',
    'Tenant-local manifests, Helm and Git reconciliation work, with workload inventory and live read-only selectors/mount topology. Compatible database engines can be self-operated. AWS/Azure/GCP-specific APIs and templates require adaptation, not automatic translation.',
    'projects',
  ],
  [
    'Maintenance & recovery',
    'Final acceptance',
    'Guarded node reboot, encrypted off-node backups, SQL restore checks and final key rotations are verified. The scheduled Mac backup needs this Mac awake and connected. Independent off-Mac custody remains; the platform has one control plane and local storage, not high availability.',
    'admin-maintenance',
  ],
  [
    'Functions & visual designer',
    'Next release',
    'Lambda-style functions and a draft/validate/apply infrastructure designer remain separately scoped extensions. Their presence on this roadmap does not provide an operational API.',
    null,
  ],
  [
    'Inference & Wake-on-LAN',
    'Deferred',
    'Deferred until future hardware/capacity expansion. Remote boot needs firmware/NIC support and an external always-on sender; these are not current platform controls.',
    null,
  ],
];
export function PlatformRoadmap({ go }: { go: (view: View) => void }) {
  return (
    <Panel
      title="Platform delivery roadmap"
      subtitle="Supported hosting is delivered. Finish independent-device acceptance and recovery-copy custody; extensions stay separately scoped."
    >
      <Notice>
        Current position: final release acceptance. The Linux first deployment
        and an independently stored encrypted recovery copy remain open. A
        capability listed below is not a claim of current health or unlimited
        capacity.
      </Notice>
      <div className="hc-roadmap">
        {capabilities.map(([title, state, detail, view]) => (
          <div key={title}>
            <span className="hc-tag">{state}</span>
            <h3>{title}</h3>
            <p>{detail}</p>
            {view && (
              <Button onClick={() => go(view)}>
                Explore current capability
              </Button>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}
