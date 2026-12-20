# Documentation

| Document | Purpose |
| --- | --- |
| [Development](development.md) | Tools, local checks and dependency updates |
| [Delivery](delivery.md) | GitHub Actions, repository settings and merging |
| [Bootstrap](bootstrap.md) | One-time Omni, OCI, state bucket, GitHub and age setup |
| [Infrastructure](infrastructure.md) | OpenTofu for the network, Talos image and nodes |
| [Cluster](cluster.md) | Omni cluster template, Cilium, connectivity and load tests |
| [tamia](tamia.md) | The home server on NixOS: what runs, deployment, secrets and the install |
| [ADRs](adr/) | Accepted design decisions |

Documents describe implemented behavior or explicitly label pending setup. Keep
changes to the configuration and its owning document together.

## Cluster progress

[Issue 11](https://github.com/risu729/nebus/issues/11) outlines the
phases. For current behavior, use the records below. For example,
[GitHub Actions, OpenTofu and R2](bootstrap.md#move-off-hcp-terraform-2026-12-10)
supersede the HCP Terraform design in that issue.

- **Phases 1 and 2.** [Bootstrap](bootstrap.md#record) is complete.
  [OCI verification](infrastructure.md#verification) covers provisioning and
  booting the three nodes. The [network record](infrastructure.md#network)
  covers IPv6.
- **Phase 3 is partly complete.** The
  [cluster is synced](cluster.md#verification). The
  [load test](cluster.md#control-planes) narrowly failed. All three nodes remain
  control planes and each application container needs CPU and memory requests
  and limits. Four [TLS interception tests](cluster.md#cilium) failed. The age
  key was generated during bootstrap. Flux and its SOPS decryption Secret are
  still pending. Check the Omni join token's revocation before closing this
  phase.
- **Ingress and storage.** The application tunnel, Gateway, persistent
  storage and restore test are prerequisites for
  [Vaultwarden](https://github.com/risu729/nebus/issues/155).
  The [virtual network exit](https://github.com/risu729/nebus/issues/158)
  is planned as a separate tunnel.
- **Other candidates.** See
  [Infisical](https://github.com/risu729/nebus/issues/156) and
  [Immich](https://github.com/risu729/nebus/issues/157) for the constraints and
  open questions.

## Decisions

Accepted decisions are ADRs under [`adr/`](adr/):

- [ADR 0001](adr/0001-talos-on-oci-with-omni.md): Talos Linux on OCI, managed by
  Omni, infrastructure in Terraform, `cloudflared` as an in-cluster Deployment.
- [ADR 0002](adr/0002-tamia-on-nixos.md): the home server tamia on NixOS,
  deployed by comin from `hosts/tamia/`.
