# Documentation

| Document | Purpose |
| --- | --- |
| [Development](development.md) | Tools, local checks and dependency updates |
| [Delivery](delivery.md) | GitHub Actions, repository settings and merging |
| [Bootstrap](bootstrap.md) | One-time Omni, OCI, state bucket, GitHub and age setup |
| [Infrastructure](infrastructure.md) | OpenTofu for the network, Talos image and nodes |
| [Cluster](cluster.md) | Omni cluster template, Cilium, connectivity and load tests |
| [Workload design and evidence](platform.md) | Recovery, authentication boundaries and capacity assumptions |
| [Application tunnel](tunnel.md) | How HTTP traffic from the internet reaches applications, and the connector's token |
| [Internet exit](exit.md) | How clients reach the internet from OCI Osaka, and what the connector may reach |
| [Vaultwarden](vaultwarden.md) | Design, trial results, recovery and the order of work |
| [Chat services through Matrix](matrix.md) | Design for reading and writing Slack, LINE and LinkedIn from AI agents. Not deployed |
| [Limits of the chat bridges](matrix-limits.md) | What agents cannot do through the bridges, and why. Not deployed |
| [Matrix bridges](matrix-bridges.md) | Study of reading LINE, Discord, LinkedIn and Slack through Matrix. Not deployed |
| [Slack bridge trial](matrix-slack-trial.md) | Trial of the bridge with a stand-in for Slack, and the owner's decisions |
| [LINE feasibility](matrix-line.md) | What unofficial LINE clients can do, and the account risk |
| [Immich feasibility](immich.md) | Why Immich is not planned for now |
| [Flux delivery](flux.md) | Ownership, bootstrap, reconciliation and recovery through Omni |
| [Pod isolation](isolation.md) | Metadata deny, namespace policy and dual-stack checks |
| [Arm64 runner trials](arc-trials.md) | Job timings, cache and artifact transfer, cluster load and cleanup |
| [Arm64 runners](arc.md) | Isolation, capacity, App setup, verification and rollback |
| [tamia](tamia.md) | The home server on NixOS: what runs, deployment, secrets and the install |
| [ADRs](adr/) | Accepted design decisions |

Documents describe implemented behavior or explicitly label pending setup. Keep
changes to the configuration and its owning document together.

## Cluster progress

The [cluster roadmap](https://github.com/risu729/nebus/issues/11) tracks
dependencies and remaining work. The records below describe what has been
deployed and verified.

- **Phases 1 and 2.** [Bootstrap](bootstrap.md#record) is complete.
  [OCI verification](infrastructure.md#verification) covers provisioning and
  booting the three nodes. The [network record](infrastructure.md#network)
  covers IPv6.
- **Phase 3 is partly complete.** The
  [cluster is synced](cluster.md#verification). The
  [load test](cluster.md#control-planes) narrowly failed. All three nodes remain
  control planes and each application container needs CPU and memory requests
  and limits. Four [TLS interception tests](cluster.md#cilium) failed.
  [Flux reconciliation and recovery](flux.md#verification-on-2026-12-20),
  [cluster decryption](bootstrap.md#restoring-the-cluster-identity) and the
  [metadata deny](isolation.md#after-enforcement) passed their live checks. The
  owner retrieved the
  [SOPS recovery copy](https://github.com/risu729/nebus/issues/191) and
  verified that its public recipient matched the cluster rule. The
  [bootstrap checks](https://github.com/risu729/nebus/issues/193) passed. The
  [Omni audit](bootstrap.md#bootstrap-audit) records the shared token's
  revocation and the checks on both sides of it.
- **Actions runners.** The [infra scale set](arc.md#activation-on-2026-12-21)
  runs up to three jobs at once for
  [all infra jobs except verification](arc.md#workflow-migration), each in a
  disposable Arm64 pod.
  [Load tests](arc-trials.md#memory-backed-workspace-at-400m) covered two bursts
  and concurrent PRs. [Production jobs](arc-trials.md#production-jobs) include
  verified GitHub and Cloudflare applies. Track the remaining
  [credentialed jobs](https://github.com/risu729/nebus/issues/195) during
  authorized operations. Public nebus workflows stay on GitHub-hosted runners
  for recovery.
- **Ingress and storage.** The
  [application tunnel](https://github.com/risu729/nebus/issues/196) and the
  [recovery rehearsal](https://github.com/risu729/nebus/issues/200) come before
  [Vaultwarden](vaultwarden.md#order-of-work), which stores its data on
  [Piraeus](vaultwarden.md#piraeus-on-the-cluster). Only the owner can open
  Vaultwarden, and it has no real data yet.
  [Infisical](https://github.com/risu729/nebus/issues/156) is on hold.
- **Internet exit.** Clients can select [an exit in OCI Osaka](exit.md).
- **Other candidates.** [Immich](immich.md) is not planned for now.

## Decisions

Accepted decisions are ADRs under [`adr/`](adr/):

- [ADR 0001](adr/0001-talos-on-oci-with-omni.md): Talos Linux on OCI, managed by
  Omni, infrastructure in Terraform, `cloudflared` as an in-cluster Deployment.
- [ADR 0002](adr/0002-tamia-on-nixos.md): the home server tamia on NixOS,
  deployed by comin from `hosts/tamia/`.
- [ADR 0003](adr/0003-vaultwarden-on-replicated-storage.md): Vaultwarden with
  SQLite on Piraeus, backed up to R2.
- [ADR 0004](adr/0004-slack-through-matrix.md): Slack for AI agents through a
  Matrix server and a bridge.
- [ADR 0005](adr/0005-chat-services-share-one-way.md): all chat services share
  one sign-in Worker and leave through tamia.
