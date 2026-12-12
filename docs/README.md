# Documentation

| Document | Purpose |
| --- | --- |
| [Development](development.md) | Tools, local checks and dependency updates |
| [Delivery](delivery.md) | GitHub Actions, repository settings and merging |
| [Bootstrap](bootstrap.md) | Phase 1: the one-time Omni, OCI, state bucket, GitHub and age setup (pending) |
| [Infrastructure](infrastructure.md) | The `oci/` OpenTofu root: network and image bucket (not applied) |
| [Cluster](cluster.md) | Phase 3: the Omni cluster template, Cilium and the load test (not synced) |
| [tamia](tamia.md) | The home server on NixOS: what runs, deployment, secrets and the install |
| [ADRs](adr/) | Accepted design decisions |

Documents describe implemented behavior or explicitly label pending setup. Keep
changes to the configuration and its owning document together.

## Decisions

Accepted decisions are ADRs under [`adr/`](adr/):

- [ADR 0001](adr/0001-talos-on-oci-with-omni.md): Talos Linux on OCI, managed by Omni,
  infrastructure in Terraform, `cloudflared` as an in-cluster Deployment.
- [ADR 0002](adr/0002-tamia-on-nixos.md): the home server tamia on NixOS, deployed by
  comin from `hosts/tamia/`.

The rest of the cluster design is proposed in
[issue 11](https://github.com/risu729/nebus/issues/11) and lands here once the owner
approves it.
