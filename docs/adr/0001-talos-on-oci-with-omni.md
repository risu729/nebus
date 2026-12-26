# ADR 0001: Talos Linux on OCI, managed by Omni

- Status: accepted (owner decisions of 2026-12-08 and 2026-12-09, listed below)
- Date: 2026-12-08 and 2026-12-09 (UTC); each decision below gives its Japan
  time

## Context

The cluster design of 2026-04-03, the first version of
[issue 11](https://github.com/risu729/nebus/issues/11), ran Talos Linux on three
OCI `VM.Standard.A1.Flex` nodes and configured it from GitHub Actions: a runner
opened the Talos API port 50000 in an NSG for its own IP, generated
`talosconfig` from secrets and ran `talosctl apply-config` and `flux bootstrap`.
`cloudflared` ran on every node as a Talos system extension built into the boot
image. Nothing of it was implemented on `main`, and the repository was archived
at the owner's request on 2026-11-17 10:30 UTC (19:30 JST).

When the work restarted on 2026-12-08, the owner asked for a managed way to run
Talos and for the first goal: a Kubernetes cluster on OCI.

## Options considered

Managing Talos:

- `talosctl` only: everything is possible, with the most manual steps, and the
  Talos API must be reachable from wherever it runs (the first version's
  ephemeral NSG rule).
- Terraform's `siderolabs/talos` provider: machine configs, bootstrap and
  kubeconfig as code next to the OCI resources; upgrades stay manual, and the
  Talos API must still be reachable from HCP Terraform.
- talhelper or talm: generate machine configs from a file or templates; they are
  applied with `talosctl` (talm also works with Omni).
- Cluster API's Talos providers: need a separate management cluster, and Sidero
  Labs handed them to the community on 2026-08-19, recommending Omni or
  Terraform instead.
- Omni (Sidero Labs): nodes connect out to Omni over SideroLink (WireGuard), and
  Omni creates, configures, upgrades and backs up the cluster from a cluster
  template. SaaS Hobby is free for up to 10 nodes and 2 users; self-hosting
  under BSL 1.1 is free for non-production use, and production use needs an
  agreement with Sidero Labs. Omni is chosen, as SaaS on the Hobby plan.

Running `cloudflared`:

- Talos system extension on every node (the first version): runs outside
  Kubernetes, but its version follows Talos patch releases, the extension is
  community-maintained, its token sits in the machine config, and it cannot
  resolve cluster DNS names.
- Deployment inside the cluster, as in Cloudflare's Kubernetes guide: the token
  is a Kubernetes Secret, its image tag is updated independently of Talos, and
  it reaches Services by cluster DNS name. Ingress then depends on Kubernetes
  and the CNI, as the applications behind it already do. Chosen.

Where to start:

- A Proxmox VE host at home: not now. The first goal is the cluster on OCI.

## Decision

- 2026-12-08 08:08 UTC (17:08 JST): Talos Linux is managed with Omni, and the
  infrastructure is written in Terraform.
- 2026-12-08 10:01 UTC (19:01 JST): no Proxmox VE for now; the first goal is a
  Kubernetes cluster on OCI with Omni and Talos.
- 2026-12-08 11:07 UTC (20:07 JST): `cloudflared` runs inside the cluster as a
  Deployment, not as a Talos system extension.
- 2026-12-08 16:18 UTC (2026-12-09 01:18 JST): this repository is reused after
  being archived. Superseded designs are not kept in the file tree; Git history
  keeps them.
- 2026-12-09 13:27 UTC (22:27 JST), answering open decisions 1, 6 and 8 of
  [issue 11](https://github.com/risu729/nebus/issues/11):
  - Omni runs as SaaS on the Hobby plan (free, up to 10 nodes and 2 users), not
    self-hosted.
  - The three A1 nodes get 2, 1 and 1 OCPU (8 GB each), using the tenancy's
    fourth free OCPU and giving one control plane Talos's 2-core minimum.
  - The HCP workspace applies `oci/` automatically after a merge. An agent
    merges an `oci/` change only after the owner approved its scope and the PR's
    plan shows exactly that change.
- 2026-12-09 13:53 UTC (22:53 JST), answering open decision 12 of
  [issue 11](https://github.com/risu729/nebus/issues/11): Renovate does not
  automerge updates under `oci/`, `omni/` and `kubernetes/`, or in the workflow
  that holds the Omni service account key. Tooling updates keep the shared
  preset's automerge. Implemented for `oci/` with that root and for `omni/` and
  its workflow with the cluster template; `kubernetes/` follows when it lands.
- 2026-12-09 14:42 UTC (23:42 JST), accepting the recommendations for open
  decisions 2, 3, 4, 5, 7, 9, 10 and 11 of
  [issue 11](https://github.com/risu729/nebus/issues/11):
  - Terraform reaches OCI with an API signing key of a dedicated IAM user,
    passed from an ephemeral sensitive HCP variable, because HCP's dynamic
    credentials do not support OCI. The user's group has permissions only inside
    compartment `nebus`, whose quotas allow no compute shape except A1 (4 OCPU
    and 24 GB). A budget alert, a rotation date for the key and an alert when a
    key is added to the user go with it. Workload identity replaces the key once
    the OCI provider can read HCP's token
    ([oracle/terraform-provider-oci#2649](https://github.com/oracle/terraform-provider-oci/issues/2649)).
  - Secrets in Git are encrypted with SOPS and age and decrypted by Flux.
  - Omni keeps Cilium after bootstrap, through the cluster template in `full`
    mode: the CNI exists before Flux, and one owner avoids a hand-over.
  - Backups and files go to Cloudflare R2, not OCI Object Storage, for its
    larger free request allowance and a copy at another provider.
  - Flux alone delivers the applications; there is no Argo CD, which cannot
    decrypt SOPS and costs about 1 GB of memory.
  - Speculative plans of same-repository branches, Renovate's included, run with
    the OCI key in this public repository, with the guards in issue 11: fork PRs
    never plan, only the owner and agents push branches, plan output is visible
    only in HCP, and the quotas cap what a leaked key can start. (Since
    2026-12-10 PR plans use a read-only key instead; see below.)
  - PostgreSQL is one CloudNativePG cluster with a database per application, for
    half the memory of a cluster per application; a separate cluster only for an
    application that needs its own version or schedule. Redis is one Valkey
    without a volume, and there is no MongoDB. Both follow the applications
    listed in issue 11 (Vaultwarden, Docmost and Matrix), which the owner is
    choosing again before any is deployed. (Changed on 2026-12-26; see below.)
- Also at 2026-12-09 14:42 UTC (23:42 JST), the owner asked for PRs from outside
  contributors to be turned off: only collaborators can open PRs in this
  repository ([delivery](../delivery.md#repository-configuration)). This does
  not change the plans above, since fork PRs never plan.
- 2026-12-09 14:57 and 14:58 UTC (23:57 and 23:58 JST): the applications are
  Vaultwarden and Infisical; no Notion alternative, Docmost or Matrix. The
  shared CloudNativePG cluster of open decision 11 of
  [issue 11](https://github.com/risu729/nebus/issues/11) holds the `vaultwarden`
  and `infisical` databases. The Valkey of open decision 5 would now serve
  Infisical, but Infisical requires a persistent Redis (AOF or RDB snapshots,
  `noeviction`), which a Valkey without a volume is not, so its storage is
  decided again.
- 2026-12-09 15:41 UTC (2026-12-10 00:41 JST), on the modernization review of
  the platform:
  - The cluster starts on Kubernetes 1.37, the version Talos 1.14 ships, if it
    works. Cilium 1.20 tests Kubernetes only up to 1.36, so phase 3 runs
    Cilium's connectivity test as soon as the cluster is up; if it fails, the
    still-empty cluster is recreated on 1.36, since Kubernetes cannot be
    downgraded in place.
  - HTTP traffic enters through a Cilium Gateway (Gateway API) behind
    `cloudflared`, and HTTPRoutes in this repository route it.
    CiliumNetworkPolicies let only `cloudflared` reach the Gateway and only the
    Gateway reach the applications. (Changed on 2026-12-24; see below.)
  - Talos workload isolation stays on. Omni generates it for clusters created on
    Talos 1.14 (`SecurityProfileConfig` with `workloadIsolation: true`, the
    Talos machinery default), so the template does not set it and phase 3 checks
    that it is on.
  - The SOPS age key is a post-quantum key (`age1pq1…`).
  - The Flux Operator's web UI is reached only through a login, and its
    in-cluster port is closed to other pods. Which login (Omni's workload proxy
    or Cloudflare Access) follows the owner's request in the same answer to
    unify authentication on Cloudflare Zero Trust where possible, which is being
    reviewed.
- 2026-12-09 16:08 UTC (2026-12-10 01:08 JST), deciding the Valkey storage
  reopened above: Valkey gets a 1 to 2 GB volume from Local Path Provisioner,
  with AOF persistence and `maxmemory-policy noeviction`, which meets
  Infisical's persistence and eviction requirements. Infisical also asks to back
  Redis up and to replicate it, since a single instance is a single point of
  failure; neither is part of this decision, and the volume is tied to one node.
- 2026-12-10 10:02 UTC (19:02 JST), after HashiCorp suspended HCP Terraform on
  2026-12-09 following unauthorized access
  ([HCSEC-2026-64](https://discuss.hashicorp.com/t/hcsec-2026-64-security-update-regarding-hashicorp-ci-systems/78844)):
  HCP Terraform is replaced by GitHub Actions, OpenTofu and R2, which keeps
  secrets and state with providers already in use instead of another SaaS. This
  supersedes the HCP parts of the decisions above; 10:04 UTC (19:04 JST)
  approved the layout:
  - State is in R2 bucket `nebus-tfstate`, encrypted by OpenTofu with a
    passphrase. The bucket, its two tokens (read-only and read-write, both for
    this bucket only) and the passphrase are made by hand outside any root, and
    an owner's emergency apply from their PC needs no workflow.
  - PRs plan in GitHub environment `oci-plan` with the read-only R2 token and
    the API key of a read-only IAM user, `nebus-terraform-read`, since code in a
    PR can read the environment's secrets. A merge to `main` applies
    automatically in environment `oci-apply`, which only `main` can use, with
    the read-write token and the key of `nebus-terraform`.
  - Plan output used to be visible only in HCP; Actions logs of this public
    repository are public, so the workflow logs only the changed resources'
    addresses and actions.
- 2026-12-17: keep direct OpenTofu CLI execution. Use a fresh main plan so the
  real join configuration stays on main and ordinary drift can be reconciled.
  Keep each plan in its own job. Block automatic destructive operations and
  allow only one explicitly approved exception per
  [dispatch](../infrastructure.md#apply-policy). Verify PR previews, test
  synthetic plans and check main after an intended apply.
- 2026-12-12 02:17 UTC (11:17 JST), on where `cloudflared` for the exit runs and
  on IPv6:
  - The cluster is dual-stack, whether or not the exit needs it: the VCN gets an
    Oracle-allocated IPv6 `/56`, subnet `nodes` a `/64` and each node one global
    IPv6 address ([infrastructure](../infrastructure.md#network)), and
    Kubernetes gets IPv6 pod and service ranges next to the IPv4 ones, with
    Cilium in dual-stack mode. The Kubernetes ranges are set in the cluster
    template before the cluster is created.
  - The exit of the Cloudflare virtual network (section 8 of
    [issue 11](https://github.com/risu729/nebus/issues/11)) runs in the cluster,
    not on a separate `VM.Standard.E2.1.Micro`: a `cloudflared` Deployment of
    its own, with its own tunnel and one replica, so the exit's address is one
    node's address at a time. A CiliumNetworkPolicy lets it reach only the
    internet (no private ranges, no `169.254.169.254`, whose metadata holds the
    Omni join config). Cluster DNS was allowed too until 2026-12-25, when the
    [connector](../exit.md#isolation) was built without it. The E2.1.Micro's
    internet bandwidth is at most 50 Mbps
    ([OCI Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)),
    against 1 Gbps per OCPU for A1, and it would add an operating system outside
    Talos.
- 2026-12-12 03:24 UTC (12:24 JST), on the number of control planes: all three
  nodes are control planes and run workloads, although `nebus-2` and `nebus-3`
  have one core against Talos's 2-core minimum. Three etcd members keep the
  cluster working with one node down and let Omni upgrade one node at a time;
  `nebus-1` alone would stop the API whenever it restarts and hold the only copy
  of etcd. A load test on the empty cluster checks that one core is enough
  before any application runs; if it fails, the owner chooses between limiting
  applications and recreating the empty cluster with `nebus-1` as the only
  control plane ([cluster](../cluster.md#control-planes)).
- 2026-12-18 15:43 UTC (2026-12-19 00:43 JST), after the
  [load test](../cluster.md#load-test) failed narrowly: all three nodes stay
  control planes, and every application container in the cluster sets CPU and
  memory requests and limits. No etcd leader changed in any scenario and the
  API's mutating p99 stayed near 32 ms or below, against a limit of 1 s; what
  failed was the WAL fsync p99 (10.3 ms against 10 ms in scenario 3) and etcd's
  warnings in scenarios 4 and 5. Recreating the cluster with `nebus-1` as the
  only control plane would give that up for the loss of etcd's redundancy.
- 2026-12-24 14:39 UTC (23:39 JST): there is no Cilium Gateway. `cloudflared`
  sends each hostname directly to the application's Service, and the rules are
  part of the tunnel's configuration in
  [infra](https://github.com/risu729/infra). CiliumNetworkPolicies let only
  `cloudflared` reach a published application, and let `cloudflared` reach only
  published applications. The tunnel already routes by hostname and path. A
  Gateway would add a component to every request, restart Cilium on all nodes
  and depend on an operator with an
  [open startup problem](https://github.com/cilium/cilium/issues/48083). In
  exchange, publishing an application needs a change in infra as well as here.
  Reconsider it if that becomes a burden, or if requests must be split between
  versions of an application ([application tunnel](../tunnel.md)).
- 2026-12-26 21:14 UTC (12-27 06:14 JST): Vaultwarden uses SQLite on storage
  replicated by Piraeus instead of the shared PostgreSQL cluster. Piraeus takes
  the disk space planned for Local Path Provisioner and needs the DRBD system
  extension ([ADR 0003](0003-vaultwarden-on-replicated-storage.md)). Infisical
  is on hold, so its database and Valkey's volume are decided again if it is
  taken up.

The details (the IAM policy, the cluster template, storage, the phases) are in
[issue 11](https://github.com/risu729/nebus/issues/11) until the files that
implement them land.

## Consequences

- Nothing in OCI listens on the internet: nodes reach Omni over outbound TCP 443
  and UDP 51820, and `cloudflared` reaches Cloudflare outbound. The ephemeral
  NSG rule for GitHub Actions, `talosconfig` in CI and the `cloudflared`
  extension in the boot image are dropped.
- Omni holds the cluster's secrets and is its management plane. An Omni outage
  stops changes and upgrades through Omni; the nodes and workloads keep running
  (expected, not yet tested).
- Omni's join token and service account key become credentials to protect.
- With automatic apply, a merge to `main` changes OCI, so infrastructure and
  cluster updates wait for review. The instances ignore changes to their user
  data and boot image after creation, so that running nodes are not replaced
  ([infrastructure](../infrastructure.md#nodes)).
- The Talos image needs no extensions until Piraeus adds DRBD
  ([ADR 0003](0003-vaultwarden-on-replicated-storage.md)).

## Verification

Evidence is recorded in `docs/` as each phase of
[issue 11](https://github.com/risu729/nebus/issues/11) is applied: the network
and the image bucket in [infrastructure](../infrastructure.md#verification)
(2026-12-10).
