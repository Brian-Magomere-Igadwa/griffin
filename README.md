<div align="center">

# griffin.

### Your own little cloud.

Deploy a project. Give it a home. See what it is doing.

[Explore the code](portal/packages/backend/src/cloud) · [Download the demo](https://github.com/Brian-Magomere-Igadwa/griffin/raw/refs/heads/main/demo/index.html) · [Build your own](SETUP.md)

</div>

![Griffin workspace overview in dark mode](assets/screenshots/workspace.png)

I built Griffin so my family and I could deploy projects on our own hardware,
without sharing cluster-admin credentials or remembering a collection of ports.
It brings the pieces together: a place to run an application, build its image,
keep its data, and understand what is happening when something goes wrong.

The platform runs on physical Talos machines. This repository is the curated
source and reference infrastructure behind it.

## A project, from commit to running service

```mermaid
flowchart LR
    A[GitHub repository] --> B[Ephemeral Actions runner]
    B --> C[Private Harbor image]
    C --> D[Tenant application]
    B --> E[S3 build artifacts]
    D --> F[Logs · metrics · infrastructure map]
    classDef build fill:#f1e8df,stroke:#8b624b,color:#322922
    classDef run fill:#edf6ef,stroke:#357a65,color:#234c40
    class A,B,C,E build
    class D,F run
```

| In your workspace | Behind the scenes |
| --- | --- |
| Create environments and deploy applications | Tenant Kubernetes APIs, ownership checks, quotas and Git reconciliation |
| Connect repositories and build private images | Selected-repository GitHub App enrollment, ephemeral runners and project-scoped Harbor access |
| Add databases, queues, caches and object storage | PostgreSQL, RabbitMQ, Valkey and S3-compatible SeaweedFS |
| Run a small Linux machine | KubeVirt/CDI, Debian / Ubuntu Server, persistent disks and scoped SSH access |
| Review and apply port restrictions | Per-resource TCP/UDP/CIDR deny rules, with preview and revocation inside platform boundaries |
| See resources, activity and usage | Workload diagnostics, topology, CPU/RAM history and simulated billing |
| Operate the platform in one place | Capacity, identity, Grafana, platform apps, maintenance and encrypted recovery tooling |

Two workspaces and a separate GitHub account have completed the build, private
push, deployment, update and Pod-recovery journey on the physical deployment.
Debian/Ubuntu SSH and persistent restarts, plus firewall deny/revoke checks, have
also passed on the physical cluster.

## Take a look around

<table>
  <tr>
    <td width="50%"><img src="assets/screenshots/topology.png" alt="Workspace infrastructure map in light mode"><br><strong>See how a project fits together.</strong></td>
    <td width="50%"><img src="assets/screenshots/platform.png" alt="Platform administration overview"><br><strong>Keep an eye on the whole platform.</strong></td>
  </tr>
</table>

<details>
<summary>On a phone, too</summary>
<br>
<img src="assets/screenshots/mobile.png" width="330" alt="Griffin mobile workspace with bottom navigation">
</details>

The gallery is captured from the interactive UI preview with fictional data.
[Download the demo](https://github.com/Brian-Magomere-Igadwa/griffin/raw/refs/heads/main/demo/index.html)
and open it in your browser: switch themes, explore tenant/admin pages and try
resource-creation flows. It uses sample data and does not connect to the household cluster. You can also download `demo/index.html` and open it offline.

## Under the hood

![Griffin technology stack](assets/stack.svg)

```mermaid
flowchart TB
    Developer[Developer] --> Portal[Griffin control center]
    Identity[Authentik · OIDC] --> Portal
    Portal --> State[(PostgreSQL)]
    Portal --> Git[Private desired-state repository]
    Git --> Argo[Argo CD]
    Argo --> Tenant[vCluster environments]
    Tenant --> Network[Cilium · Traefik]
    Tenant --> Disk[Node-local persistent volumes]
    Portal --> VM[KubeVirt machines]
    VM --> Disk
    subgraph Physical[Talos Linux · Kubernetes]
        Tenant
        Network
        Disk
        VM
    end
    Telemetry[Prometheus · Loki · Grafana] --- Physical
```

I used Kubernetes APIs where portability matters, GitOps for desired state, and
a custom Backstage console to make those tools usable together. Harbor images
and S3 artifacts stay separate. Identity, ownership and network policy are checked
across workspace boundaries; installing the GitHub App alone grants no runner.

## Make it yours

[The setup guide](SETUP.md) covers the source layout, local development and the
inputs to adapt for your hardware. The manifests use documentation addresses and
empty trust placeholders: this is a reference build, not a one-command installer.

The current scope is a trusted household platform: one control plane, local
storage and a one-VM pilot. It is not a hostile-code sandbox or an AWS API
emulator. Public ingress is not enabled by these manifests.

Apache-2.0 · [License](LICENSE) · [Third-party notices](licenses/THIRD-PARTY.txt) · [Security](.github/SECURITY.md)
