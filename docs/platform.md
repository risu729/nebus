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
Prepare offline proposals for private Gateway routing, node-local storage
and PostgreSQL recovery. Vaultwarden needs a separate attachment restore.
Infisical also needs a durable queue and a compatibility check. Neither
application is part of this rollout. Provisioning disks, backup buckets or
application routes needs a separate decision.

At 20:24 UTC (2026-12-21 05:24 JST), the owner deferred creation of the
[Osaka exit](https://github.com/risu729/nebus/issues/158). Keep the proposed
[virtual network](https://github.com/risu729/infra/pull/565) and its
connector inactive. This exit serves selected clients' outbound traffic.
The [application tunnel](https://github.com/risu729/nebus/issues/196)
for inbound HTTP is independent. ARC needs neither tunnel.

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

## Where to authenticate

The December 9–10 review distinguished access to an HTTP endpoint from
permissions inside the application. Recheck plan support, client versions
and claims before enabling any route. The
[Gateway issue](https://github.com/risu729/nebus/issues/197) tracks integration.

| Surface | Finding and acceptance test |
| --- | --- |
| Omni, kubectl and talosctl | The [Omni SAML guide](https://docs.siderolabs.com/omni/security-and-authentication/using-saml-with-omni/overview) placed SAML outside the Hobby tier reviewed. Keep management on Omni. A second public API path would bypass that access policy. |
| Flux and Hubble UIs | Gate any exposed hostname with Access and verify the [Access token at the connector](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/). For [Flux OIDC](https://fluxoperator.dev/docs/web-ui/web-config-api/), verify issuer, scopes and identity claims separately from Kubernetes RBAC. Test a read-only user and an unauthorized reconciliation. Do not assume every login method supplies groups. |
| Vaultwarden | Test an Access rule for the admin path ahead of the general route. Retain admin authentication. Keep native clients working without an interactive proxy challenge. Before considering [OIDC](https://github.com/dani-garcia/vaultwarden/wiki/Enabling-SSO-support-using-OpenId-Connect), verify the email verification claim and mobile redirects. |
| Infisical | Check [SSO licensing](https://infisical.com/docs/documentation/platform/sso/overview). An Access session alone does not authenticate a caller to Infisical. Check the [CLI header support](https://infisical.com/docs/cli/faq) and the operator's in-cluster path separately. |

For applications that trust `CF-Connecting-IP`, block direct requests to
both hops. Test a connector request and a request from a different namespace
with a synthetic header. Cilium represents Gateway traffic with the ingress
identity. Check the identity as well as the listener's allowed route
namespaces. After an operator restart, verify the Gateway still serves routes
([upstream report](https://github.com/cilium/cilium/issues/48083)).

The [virtual network exit](https://github.com/risu729/nebus/issues/158)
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

The initial memory estimate was about 8 GB across 24 GB, excluding CI peaks.
The [runner set](arc.md#capacity) reserves 3 GiB per active job and caps
each at 4 GiB. Three jobs can reserve another 9 GiB across the cluster.
Check scheduling on the remaining two nodes during a drain. Only two
runners can be placed while a node is unavailable. Aggregate free
memory cannot move a node-local volume to another node.

- [Vaultwarden](https://github.com/risu729/nebus/issues/155) needs separate
  recovery of attachments and the database. Verify the same synthetic vault
  and attachment after both restores.
- [Infisical](https://github.com/risu729/nebus/issues/156) needs durable queue
  state. Check
  [Redis requirements](https://infisical.com/docs/self-hosting/configuration/requirements)
  against Valkey before adoption. AOF with no eviction protects queued work
  across a restart but cannot recover a lost disk.
- [Immich](https://github.com/risu729/nebus/issues/157) needs a storage
  decision before a pilot. The review estimated 6–8 GB with machine learning
  and 10–20% overhead for generated media. Recheck the
  [requirements](https://docs.immich.app/install/requirements) and
  [PostgreSQL extensions](https://docs.immich.app/administration/postgres-standalone)
  before sharing a database cluster.
