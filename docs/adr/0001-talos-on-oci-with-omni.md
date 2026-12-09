# ADR 0001: Talos Linux on OCI, managed by Omni

- Status: accepted (owner decisions of 2026-12-08 and 2026-12-09, listed below)
- Date: 2026-12-08 and 2026-12-09 (UTC); each decision below gives its Japan time

## Context

The cluster design of 2026-04-03, the first version of
[issue 11](https://github.com/risu729/nebus/issues/11), ran Talos Linux on three OCI
`VM.Standard.A1.Flex` nodes and configured it from GitHub Actions: a runner opened the
Talos API port 50000 in an NSG for its own IP, generated `talosconfig` from secrets and
ran `talosctl apply-config` and `flux bootstrap`. `cloudflared` ran on every node as a
Talos system extension built into the boot image. Nothing of it was implemented on
`main`, and the repository was archived at the owner's request on 2026-11-17 10:30
UTC (19:30 JST).

When the work restarted on 2026-12-08, the owner asked for a managed way to run Talos
and for the first goal: a Kubernetes cluster on OCI.

## Options considered

Managing Talos:

- `talosctl` only: everything is possible, with the most manual steps, and the Talos
  API must be reachable from wherever it runs (the first version's ephemeral NSG rule).
- Terraform's `siderolabs/talos` provider: machine configs, bootstrap and kubeconfig as
  code next to the OCI resources; upgrades stay manual, and the Talos API must still be
  reachable from HCP Terraform.
- talhelper or talm: generate machine configs from a file or templates; they are applied
  with `talosctl` (talm also works with Omni).
- Cluster API's Talos providers: need a separate management cluster, and Sidero Labs
  handed them to the community on 2026-08-19, recommending Omni or Terraform instead.
- Omni (Sidero Labs): nodes connect out to Omni over SideroLink (WireGuard), and Omni
  creates, configures, upgrades and backs up the cluster from a cluster template. SaaS
  Hobby is free for up to 10 nodes and 2 users; self-hosting under BSL 1.1 is free for
  non-production use, and production use needs an agreement with Sidero Labs. Omni is
  chosen, as SaaS on the Hobby plan.

Running `cloudflared`:

- Talos system extension on every node (the first version): runs outside Kubernetes,
  but its version follows Talos patch releases, the extension is community-maintained,
  its token sits in the machine config, and it cannot resolve cluster DNS names.
- Deployment inside the cluster, as in Cloudflare's Kubernetes guide: the token is a
  Kubernetes Secret, its image tag is updated independently of Talos, and it reaches
  Services by cluster DNS name. Ingress then depends on Kubernetes and the CNI, as the
  applications behind it already do. Chosen.

Where to start:

- A Proxmox VE host at home: not now. The first goal is the cluster on OCI.

## Decision

- 2026-12-08 08:08 UTC (17:08 JST): Talos Linux is managed with Omni, and the
  infrastructure is written in Terraform.
- 2026-12-08 10:01 UTC (19:01 JST): no Proxmox VE for now; the first goal is a
  Kubernetes cluster on OCI with Omni and Talos.
- 2026-12-08 11:07 UTC (20:07 JST): `cloudflared` runs inside the cluster as a
  Deployment, not as a Talos system extension.
- 2026-12-08 16:18 UTC (2026-12-09 01:18 JST): this repository is reused after being
  archived. Superseded designs are not kept in the file tree; Git history keeps them.
- 2026-12-09 13:27 UTC (22:27 JST), answering open decisions 1, 6 and 8 of
  [issue 11](https://github.com/risu729/nebus/issues/11):
  - Omni runs as SaaS on the Hobby plan (free, up to 10 nodes and 2 users), not
    self-hosted.
  - The three A1 nodes get 2, 1 and 1 OCPU (8 GB each), using the tenancy's fourth free
    OCPU and giving one control plane Talos's 2-core minimum.
  - The HCP workspace applies `oci/` automatically after a merge. An agent merges an
    `oci/` change only after the owner approved its scope and the PR's plan shows
    exactly that change.
- 2026-12-09 13:53 UTC (22:53 JST), answering open decision 12 of
  [issue 11](https://github.com/risu729/nebus/issues/11): Renovate does not automerge
  updates under `oci/`, `omni/` and `kubernetes/`, or in the workflow that holds the
  Omni service account key. Tooling updates keep the shared preset's automerge. The
  `packageRules` entry lands with the first of those files.

The rest of the design (credentials, the cluster template, secrets, storage, backups,
applications) is proposed in [issue 11](https://github.com/risu729/nebus/issues/11)
and is recorded here or in its own ADR once the owner approves it.

## Consequences

- Nothing in OCI listens on the internet: nodes reach Omni over outbound TCP 443 and UDP
  51820, and `cloudflared` reaches Cloudflare outbound. The ephemeral NSG rule for
  GitHub Actions, `talosconfig` in CI and the `cloudflared` extension in the boot image
  are dropped.
- Omni holds the cluster's secrets and is its management plane. An Omni outage stops
  changes and upgrades through Omni; the nodes and workloads keep running (expected, not
  yet tested).
- Omni's join token and service account key become credentials to protect.
- With automatic apply, a merge to `main` changes OCI, so infrastructure and cluster
  updates wait for review. Issue 11 also proposes ignoring instance user data and the
  boot image after creation, so that running nodes are not replaced.
- The Talos boot image needs no extensions.

## Verification

None yet: no infrastructure exists. Evidence is recorded in `docs/` as each phase of
[issue 11](https://github.com/risu729/nebus/issues/11) is applied.
