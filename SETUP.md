# Build your own Griffin

Start with the demo, then the application, then your own cluster configuration.
The source is a reference implementation extracted from a working physical
homelab. It contains no operator credentials, household certificates or original
Git history.

## Try the interface

Download `demo/index.html` and open it in a browser. No dependencies, account or
backend are required. Its data and operations are simulated.

Or serve it locally:

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory demo
```

## Find the implementation

| Directory | Contents |
| --- | --- |
| `portal/packages/app/src/cloud/` | Tenant/admin console and responsive components |
| `portal/packages/backend/src/cloud/` | Provisioning, ownership, operations, billing, runners and diagnostics |
| `portal/tests/` | Backend integration and policy regression checks |
| `gitops/physical/` | Argo CD application definitions and pinned upstream components |
| `kubernetes/platform/` | Identity, tenancy, registry, monitoring, VM and portal reference manifests |
| `talos/physical/` | Talos networking and kubelet reference patches |
| `examples/` | Tenant CI workflows and sample manifest/Helm projects |

## Work on the application

Use Node.js 24 and the Yarn version declared in `portal/package.json`.

```sh
cd portal
corepack enable
yarn install
```

`portal/app-config.yaml` defines the application URL, OIDC provider and PostgreSQL
connection. Supply `POSTGRES_HOST`, `POSTGRES_USER`, `POSTGRES_PASSWORD`,
`AUTH_SESSION_SECRET` and `AUTH_OIDC_CLIENT_SECRET` through your private local
configuration or environment. Use an OIDC client you control; do not commit its
secret. Set the base URL, CORS origin and provider metadata URL for your setup.

```sh
yarn tsc
yarn workspace backend test --watch=false --runInBand
yarn workspace app test --watch=false --runInBand src/cloud/
yarn build:backend
```

Database integration checks in `portal/tests` also need
`CLOUD_TEST_DATABASE_URL` pointing to a disposable PostgreSQL database. The CI
workflow shows the reference test configuration.

## Adapt the cluster inputs

| Input | What to provide |
| --- | --- |
| Nodes | Your Talos endpoints, interfaces, node names, local disks and storage paths |
| Addresses | Replace `192.0.2.10` / `192.0.2.11` with your own addresses; these are documentation-only examples, including maintenance and VM SSH references in application code |
| Git | Your platform repository and a separate private tenant desired-state repository; update Argo source URLs and revisions |
| Images | Build the portal image, publish it to a registry you control and replace `ghcr.io/example/griffin:replace-with-your-build` |
| Identity | Your Authentik OIDC client, enrollment flow and actual platform administrator identity; the all-zero user reference grants nobody access |
| Trust and DNS | Generate your own CA/certificates and private DNS configuration; replace certificate placeholders and trust bundle inputs |
| Private integrations | Create your own Harbor service/project robots and GitHub Apps/installation credentials; place keys only in private Kubernetes Secrets |
| Recovery | Choose your off-node destination and independently retain both encrypted archives and a recoverable decryption key |

Bootstrap Talos/Kubernetes, storage, Cilium, Argo CD and trust before adopting the
application definitions. Then configure identity, the portal/database, tenancy,
registry, runners and observability in that order. KubeVirt is optional and needs
hardware virtualization plus enough capacity. Review admission policies against
your node names, images and namespaces before enabling them.

Do not bulk-apply the reference tree. Resource names and some internal identifiers
retain `toy-cloud` for compatibility; renaming them requires coordinated identity,
policy, certificate and persistence changes. A clean installation on a different
homelab has not yet been accepted as a supported installer.

## Deploy a project

Use a workspace's Deployment guide for an application or its tenant Kubernetes API
for supported manifests/Helm. The examples show private-image builds, S3 artifact
publishing and small multi-service projects. Use project-only registry credentials
and the runner label issued to that workspace, not a physical-admin kubeconfig.

Data is stored on local volumes. Plan service-specific backups and restores;
a configuration/SQL archive does not include every VM disk or image blob.
