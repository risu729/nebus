# Documentation

| Document | Purpose |
| --- | --- |
| [Development](development.md) | Tools, local checks and dependency updates |
| [Delivery](delivery.md) | GitHub Actions, repository settings and merging |

Documents describe implemented behavior or explicitly label pending setup. Keep
changes to the configuration and its owning document together.

## Decisions

The owner's design decisions so far. Each lands in an ADR under `docs/adr/` or in its
owning document together with the configuration that implements it.

- 2026-12-08 08:08 UTC (17:08 JST): Talos Linux is managed with Omni, and the
  infrastructure is written in Terraform.
- 2026-12-08 11:07 UTC (20:07 JST): `cloudflared` runs inside the cluster as a
  Deployment, not as a Talos system extension.
- 2026-12-08 10:01 UTC (19:01 JST): no Proxmox VE for now; the first goal is a
  Kubernetes cluster on OCI with Omni and Talos.
- 2026-12-08 16:18 UTC (2026-12-09 01:18 JST): the repository is reused after being
  archived. Superseded designs are not kept in the file tree; Git history keeps them.
  The first work brings CI and repository settings in line with the owner's other
  repositories.
