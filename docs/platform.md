# Workload design and evidence

Use the [cluster roadmap](https://github.com/risu729/nebus/issues/11) for
progress and [ADR 0001](adr/0001-talos-on-oci-with-omni.md) for decisions.
The December 2026 review compared the documented interfaces below on the
assumption of one public Git repository, three Arm64 control planes and an
outbound tunnel. The [cluster tests](cluster.md#verification) measured the
empty cluster. Application sizing and authentication are still to be tested.

## Scope

On 2026-12-20 at 20:15 UTC (2026-12-21 05:15 JST), the owner prioritized
[ARC](arc.md) and planned to host Vaultwarden and Infisical later.
[Vaultwarden](vaultwarden.md) has an accepted design. Infisical is on hold and
needs a durable queue and a compatibility check. Provisioning disks, backup
buckets or application routes needs the owner's approval for each change.

The [internet exit](exit.md) serves selected clients' outbound traffic. The
[application tunnel](tunnel.md) for inbound HTTP is independent. ARC needs
neither tunnel.

## What a rebuild needs

[Omni installs Cilium](cluster.md#cilium) before Flux needs networking.
[Flux bootstrap](flux.md) seeds the
operator and its FluxInstance once. Check the handover to Flux before making
changes through HelmRelease. Otherwise, two reconcilers could undo each
other's updates. Review changes to the Git source, reconciliation paths and
service accounts as cluster administration. Disable remote bases so a change
outside the reviewed tree cannot silently replace a base.

- The public HTTPS source needs no Git credential in the cluster. Publishing
  signed OCI artifacts would add a registry publisher, signing workflow and
  verification policy. Revisit that cost if several clusters need to consume
  the same immutable release.
- [SOPS decryption](https://github.com/risu729/nebus/issues/191) needs a
  [dedicated identity](bootstrap.md#10-age-key-pair). Use the nebus key
  alone. The old owner key can read tamia history. A service hosted on this
  cluster cannot be the only way to retrieve its own bootstrap credentials.
  An external secrets service would also require a bootstrap identity.
- Keep the SOPS identity and independent backup access available during a
  [recovery rehearsal](https://github.com/risu729/nebus/issues/200). A new
  machine needs a valid join path after the original token is retired. Check
  the available Omni recovery role and CA rotation requirements before
  relying on emergency access. An Omni outage has not been rehearsed here.

### After losing a node or the cluster

Rehearse this in a clean, isolated environment with synthetic data
([recovery issue](https://github.com/risu729/nebus/issues/200)). The whole
sequence has not been rehearsed.

- **One node.** Make sure that the lost node cannot come back by itself. Check
  the etcd quorum before replacing a machine. Follow
  [new nodes and rebuilds](bootstrap.md#new-nodes-and-rebuilds) with a new
  short-lived join token.
- **The whole cluster.** Access to Git, OCI, the state backend, the keys, the
  backups and Omni must work from outside the cluster. Provision the nodes and
  check Omni, Talos and Cilium. Then bootstrap Flux, load the age identity and
  check decryption and isolation. Restore volumes and application data last, and
  keep applications stopped until the data is checked. Record the time to the
  first usable data, the age of that data and the manual steps.
- **etcd.** Omni can store
  [etcd backups](https://docs.siderolabs.com/omni/cluster-management/etcd-backups)
  in an S3 bucket that the owner supplies. The cluster template configures none.
  The
  [restore](https://docs.siderolabs.com/omni/cluster-management/restore-etcd-of-a-cluster-managed-by-cluster-templates)
  needs the original cluster in Omni and removes its control planes first. An
  etcd backup does not contain volume data.
- **Omni is unavailable.** Leave healthy workloads running.
  [Break glass](https://docs.siderolabs.com/omni/security-and-authentication/break-glass-emergency-access)
  on the hosted service needs Sidero's support, and its operator role cannot
  apply a new machine config. After using it, rotate the Talos and Kubernetes
  CAs with the owner's approval. Without that access, rebuild separately
  and switch over only when the old cluster can no longer act.

## Where to authenticate

The December 9–10 review distinguished access to an HTTP endpoint from
permissions inside the application. Recheck plan support, client versions
and claims before enabling any route. The [application tunnel](tunnel.md)
can check Access tokens only.

| Surface | Finding and acceptance test |
| --- | --- |
| Omni, kubectl and talosctl | The [Omni SAML guide](https://docs.siderolabs.com/omni/security-and-authentication/using-saml-with-omni/overview) placed SAML outside the Hobby tier reviewed. Keep management on Omni. A second public API path would bypass that access policy. |
| Flux and Hubble UIs | Gate any exposed hostname with Access and verify the [Access token at the connector](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/). For [Flux OIDC](https://fluxoperator.dev/docs/web-ui/web-config-api/), verify issuer, scopes and identity claims separately from Kubernetes RBAC. Test a read-only user and an unauthorized reconciliation. Do not assume every login method supplies groups. |
| Vaultwarden | The admin page stays closed. If it is ever opened, put an Access rule on its path ahead of the general route and keep admin authentication. Keep native clients working without an interactive proxy challenge. Before considering [OIDC](https://github.com/dani-garcia/vaultwarden/wiki/Enabling-SSO-support-using-OpenId-Connect), verify the email verification claim and mobile redirects. |
| Infisical | Check [SSO licensing](https://infisical.com/docs/documentation/platform/sso/overview). An Access session alone does not authenticate a caller to Infisical. Check the [CLI header support](https://infisical.com/docs/cli/faq) and the operator's in-cluster path separately. |

For applications that trust `CF-Connecting-IP`, block direct requests from other
pods ([publishing an application](tunnel.md#publish-an-application)). Test a
connector request and a request from a different namespace with a synthetic
header.

The [internet exit](exit.md)
originates connections itself. The [tamia deployment](tamia.md#what-runs)
shows why a forwarding rule alone cannot isolate those connections. Verify
private destinations stay inaccessible even when client split-tunnel
exclusions change. Check both IP families and DNS in each virtual network.

## What the load test covers

[Scenario 3](cluster.md#verification) stressed both single-core nodes with
CPU and writes on the boot volumes. The slowest WAL fsync p99 reached
10.3 ms against the 10 ms target. Scenarios 4 and 5 produced 2 and 21
etcd warnings, respectively. No leader changed. Capacity estimates must
account for storage latency even when there is free memory.

The
[OCI Balanced volume specification](https://docs.oracle.com/en-us/iaas/Content/Block/Concepts/blockvolumeperformance.htm)
used in the review gives roughly 3,000 IOPS and 24 MB/s for 50 GB at 60 IOPS/GB
and 480 KB/s/GB. These are estimates. CPU and memory limits do not isolate disk
I/O. In the [runner trials](arc-trials.md), moving cold downloads and
extraction to memory reduced sampled ephemeral storage from about 1.8 GiB
to a few MiB per runner. The cache restore used a small synthetic marker.
[Recheck latency](arc.md#measure-and-drain) with real storage traffic before
increasing concurrency.

The [runner set](arc.md#capacity) reserves 3 GiB per active job and caps
each at 4 GiB. Three jobs can reserve 9 GiB across the cluster. Only two
runners can be placed while a node is unavailable.

The initial memory estimate was about 8 GB across 24 GB, excluding CI peaks.
Check scheduling on the remaining two nodes during a drain. Aggregate free
memory cannot move a node-local volume to another node.

- [Vaultwarden](vaultwarden.md) needs separate recovery of attachments and the
  database. Verify the same synthetic vault and attachment after both restores.
- [Infisical](https://github.com/risu729/nebus/issues/156) needs durable queue
  state. Check
  [Redis requirements](https://infisical.com/docs/self-hosting/configuration/requirements)
  against Valkey before adoption. AOF with no eviction protects queued work
  across a restart but cannot recover a lost disk. Keep the
  [encryption key](https://infisical.com/docs/self-hosting/configuration/envars)
  outside the cluster. A new one cannot decrypt existing data.
- [Immich](immich.md) is not planned for now. Storage and its cost are the
  main obstacle.
