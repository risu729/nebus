# Cluster

Status: synced; cluster `nebus` runs (2026-12-12,
[verification](#verification)). The [load test](#load-test) failed narrowly
(2026-12-12); all three nodes stay control planes, with requests and limits on
every application ([control planes](#control-planes)). The connectivity test
passes except four TLS interception tests, which fail on the external test
target, not on this cluster ([Cilium](#cilium)). It runs
[Actions runners](arc.md), the [application tunnel](tunnel.md) and the
[internet exit](exit.md). The applications wait in
[issue 155](https://github.com/risu729/nebus/issues/155) and
[issue 156](https://github.com/risu729/nebus/issues/156), neither of them
scheduled (owner, 2026-12-18 19:48 UTC (2026-12-19 04:48 JST)). Phase 3 of
[issue 11](https://github.com/risu729/nebus/issues/11).

[`omni/cluster-template.yaml`](../omni/cluster-template.yaml) is the cluster:
Omni creates and keeps the Talos and Kubernetes configuration of the three nodes
from it, and holds the cluster's secrets
([ADR 0001](adr/0001-talos-on-oci-with-omni.md)). Nothing in this repository
holds a `talosconfig`, `kubeconfig` or machine config.

## Control planes

All three nodes are control planes and run workloads (owner, 2026-12-12 03:24
UTC (12:24 JST)); there are no workers. etcd keeps working with one member down
only from three members on (one, two, three and five members tolerate 0, 0, 1
and 2 failures; [etcd FAQ](https://etcd.io/docs/v3.6/faq/)), and Omni recommends
at least three control planes for high availability
([cluster templates](https://docs.siderolabs.com/omni/reference/cluster-templates)).
Talos and Kubernetes upgrades then replace one node at a time without stopping
the API.

The cost: Talos asks for 2 cores on a control plane
([system requirements](https://docs.siderolabs.com/talos/v1.14/getting-started/system-requirements)),
and `nebus-2` and `nebus-3` have one
([infrastructure](infrastructure.md#nodes)). Talos does not enforce it, and etcd
runs outside Kubernetes with twice the kubelet's CPU weight
(`pkg/machinery/constants/constants.go` in Talos v1.14.8). Whether one core is
enough was measured by the [load test](#load-test) while the cluster was empty.
It failed narrowly: no etcd leader changed, but the WAL fsync p99 reached 10.3
ms against 10 ms, and etcd logged warnings under the heaviest scenarios
([verification](#verification)). So every application container sets CPU and
memory requests and limits, which keep applications from taking the CPU and
memory etcd needs (they do not limit disk I/O), and the nodes stay control
planes (owner, 2026-12-18 15:43 UTC (2026-12-19 00:43 JST),
[ADR 0001](adr/0001-talos-on-oci-with-omni.md#decision)).
[Namespace quotas](isolation.md#namespaces) apply to the workloads that
declare them. There is no cluster-wide admission check for these limits.

| Machine (Omni UUID) | Host | OCPU | OCI instance |
| --- | --- | --- | --- |
| `4ed1e53f-113e-4641-88fc-e6c5f41c5caa` | `nebus-1` | 2 | `ocid1.instance.oc1.ap-osaka-1.anvwsljrgmynxaychk666644iqjn2askzzr3z7izel664wh3crr3royfv5fa` |
| `d47f720b-b2ab-40af-a6a1-c848fec91d96` | `nebus-2` | 1 | `ocid1.instance.oc1.ap-osaka-1.anvwsljrgmynxayc6spio5po7putrist32nr2nz33hbmy7ha6tc6cmaysj3a` |
| `04975690-bff1-4065-a6ac-436e51611f57` | `nebus-3` | 1 | `ocid1.instance.oc1.ap-osaka-1.anvwsljrgmynxaycbavhvoboetpkmenxbtopp4i5avxmi2hc7nbdlv7x5p2a` |

Each machine was matched to its instance by the `instance_id` in its Omni
`MachineStatus` (platform metadata) on 2026-12-12 03:17 UTC (12:17 JST). The
template names the machines; no machine class is used, so an unknown machine
never joins. It sets no install disk: the nodes booted from the Talos disk
image, so Omni resolves each machine's install disk to its system disk,
`/dev/sda` on the boot volume
(`internal/backend/runtime/omni/controllers/omni/installdisk/resolve.go` in Omni
v1.14.2).

## Template

| Setting | Value | Why |
| --- | --- | --- |
| Talos | `v1.14.8` | The version the nodes booted |
| Kubernetes | `v1.37.4` | Owner decision 2026-12-09 15:41 UTC ([ADR 0001](adr/0001-talos-on-oci-with-omni.md)); Talos v1.14 supports 1.32 to 1.37 (`pkg/machinery/compatibility/talos114`) |
| `KubeFlannelCNIConfig` | deleted | Cilium is the CNI |
| `KubeProxyConfig` | `enabled: false` | Cilium replaces kube-proxy |
| `KubeNetworkConfig` | pods `10.244.0.0/16`, `fc00:db8:10::/56`; services `10.96.0.0/12`, `fc00:db8:20::/112` | [Dual-stack](#dual-stack) |
| `KubeNodeConfig` | the `node-role.kubernetes.io/control-plane` taint deleted | Workloads run on the control planes |
| etcd `extraArgs` | `listen-metrics-urls: http://127.0.0.1:2381` | etcd metrics for the [load test](#load-test), on loopback only; Talos sets no metrics URL by default |
| `VolumeConfig` `EPHEMERAL` | `maxSize: 20GB` | Leaves [31.4 GB](https://github.com/risu729/nebus/actions/runs/52010502747) of the boot volume for other volumes. Talos creates EPHEMERAL once the node has a config (none in maintenance mode), so the cap must be in the first sync |
| `systemExtensions` | `siderolabs/drbd` | The kernel module that replicates [Piraeus](adr/0003-vaultwarden-on-replicated-storage.md) volumes. Omni installs the image with it and restarts one node at a time. The [OCI image](infrastructure.md) has no extensions, so a new node gets it from Omni too |
| `RawVolumeConfig` `linstor` | 20 GB on the system disk | An unformatted partition, `/dev/disk/by-partlabel/r-linstor`, for Piraeus. About 11 GB stay free |
| `KernelModuleConfig` | `drbd` with `usermode_helper=disabled`, `drbd_transport_tcp`, `dm-thin-pool` | [Piraeus on Talos](https://piraeus.io/docs/stable/how-to/talos/) needs DRBD without helper programs. Thin volumes need `dm-thin-pool` |

The patches use Talos 1.14's documents for Kubernetes (`KubeNetworkConfig` and
the rest), which Talos generates for a 1.14 cluster instead of the `cluster`
section of the `v1alpha1` document; etcd has no such document yet. Omni forbids
patching the documents that hold the cluster's identity and keys
(`KubeClusterConfig`, the CA documents and `KubeEtcdEncryptionConfig`). Talos's
own defaults stay: KubePrism on port 7445, workload isolation
(`SecurityProfileConfig`), and OCI's DNS and NTP from the Oracle platform.

Checked on 2026-12-12: `omnictl cluster template validate` passes, and
`talosctl gen config` v1.14.8 with the patches applied gives a control-plane
config that `talosctl validate --mode cloud` accepts, without Flannel, with
kube-proxy off, both ranges, no control-plane taint, the etcd flag and EPHEMERAL
capped at 20 GB. The extension, the raw volume and the kernel modules passed the
same checks with v1.14.9 on 2026-12-26, with `--strict`.

### Dual-stack

Kubernetes gets an IPv6 range next to each IPv4 one (owner, 2026-12-12 02:17 UTC
(11:17 JST), [ADR 0001](adr/0001-talos-on-oci-with-omni.md)). The ranges are
Talos's defaults for each family (`pkg/machinery/constants/constants.go`); none
overlaps the VCN's `10.0.0.0/16` or its IPv6 `/56`. Pod addresses are private
(`fc00:db8:10::/56`), so Cilium masquerades pod IPv6 traffic to the node's
global address (`enable-ipv6-masquerade`, the chart's default), as it does for
IPv4.

With a service range of each family, Talos lets the kubelet pick one node IP of
each: the VNIC's `10.0.0.x` and its `2603:c023:1f:8900::/64` address.
SideroLink's address is never picked
(`internal/app/machined/pkg/controllers/k8s/nodeip_config.go` and
`network/node_address.go`).

## Cilium

Omni applies the rendered Cilium manifest once the API server answers, in mode
`full`: it keeps every object in step with the file and prunes objects removed
from it (owner decision 4, 2026-12-09,
[ADR 0001](adr/0001-talos-on-oci-with-omni.md)). Sidero's guide recommends
installing the CNI this way on Omni
([deploying Cilium](https://docs.siderolabs.com/kubernetes-guides/cni/deploying-cilium)).

- [`omni/cilium/Chart.yaml`](../omni/cilium/Chart.yaml) only pins the chart
  (Cilium 1.20.6 from `oci://quay.io/cilium/charts`), so Renovate can update it.
- [`omni/cilium/values.yaml`](../omni/cilium/values.yaml) holds the values: the
  guide's Talos settings (`ipam.mode: kubernetes`, no kube-proxy through
  KubePrism, the capabilities without `SYS_MODULE`, no cgroup mount),
  `ipv6.enabled`, `hubble.tls.auto.method: cronJob`, so the render holds no
  keys and is the same every time, the [MTU](#mtu), and `rollOutCiliumPods`, so
  a changed setting restarts the agents, one node at a time.
- `mise run omni:render` writes
  [`omni/cilium/cilium.yaml`](../omni/cilium/cilium.yaml); `mise run omni:check`
  (part of `mise run check`) fails when the committed file differs from a fresh
  render, and validates the template offline.

Cilium 1.20 tests Kubernetes up to 1.36
([requirements](https://docs.cilium.io/en/v1.20/network/kubernetes/requirements/)).
The initial plan to recreate the empty cluster on 1.36 if connectivity failed
was retired after investigating the four failures on 1.37
([ADR 0001](adr/0001-talos-on-oci-with-omni.md)).

The test passed except four TLS interception tests
([verification](#verification)). Envoy's upstream TLS 1.2 handshakes with
`one.one.one.one` fail with `BAD_ECC_CERT`. BoringSSL raises it in TLS 1.2 when
the server's ECDSA certificate is on a curve the client did not offer
(`ssl_check_leaf_certificate` in `ssl/ssl_cert.cc`), and Envoy's client offers
X25519 and P-256 by default (`ClientContextConfigImpl::DEFAULT_CURVES` in Envoy
1.39). Which certificate Cloudflare served is not confirmed: the ECDSA
certificates for `one.one.one.one` in
[crt.sh](https://crt.sh/?q=one.one.one.one) are on P-256. Restarting Envoy, and
Cilium 1.20.6 with every pod replaced, changed nothing. So the failure lies
between the test's external target and Envoy's defaults, not in Kubernetes 1.37
or this cluster: the cluster stays on 1.37 and the four tests are known failures
(owner, 2026-12-18 19:42 UTC (2026-12-19 04:42 JST)). Nothing in nebus uses TLS
interception.

### MTU

`MTU: 1500` gives pods 1450 bytes, after 50 for VXLAN. Without it, Cilium takes
the smallest MTU among the interfaces it selects
([`manager.go`](https://github.com/cilium/cilium/blob/v1.20.6/pkg/mtu/manager.go)).
That is probably SideroLink's WireGuard interface with 1280, which leaves pods
1230. On 2026-12-24
[a probe](https://github.com/risu729/nebus/actions/runs/51656591123) in a pod
could not send UDP packets of 1280 bytes with "don't fragment" (`EMSGSIZE`), so
the MTU was below 1280, the least that IPv6 needs. QUIC handshakes failed too:
`cloudflared` waited
[three and a half minutes](https://github.com/risu729/nebus/actions/runs/51655007902)
at each start before it fell back to TCP. 1500 is the size that works on the way
to the internet, and OCI's network allows more.

[The setting](https://github.com/risu729/nebus/pull/288) went live on 2026-12-25
at 03:53 UTC (12:53 JST). All three agents were updated and ready
[within two minutes](https://github.com/risu729/nebus/actions/runs/51720318122).
The [isolation check](isolation.md#verification) now requires 1450 for the
routes to the internet, over IPv4 and IPv6, on every node.

## Delivery

- PRs: `Check configuration and documentation` runs `mise run check`, which
  includes `omni:check`. Nothing on a PR reaches Omni.
- Main: [`omni.yml`](../.github/workflows/omni.yml) runs after a merge that
  touches `omni/` or the workflow, and on manual dispatch. Tool updates in the
  mise files do not sync, and a mise version update in the workflow syncs the
  unchanged template: they change no cluster state, and
  `Check configuration and documentation` validates the template with the new
  `omnictl` and Helm on their PRs. In environment `omni` (`main` only, no
  required reviewer;
  [bootstrap](bootstrap.md#9-github-environment-and-omni-service-account)) it
  repeats `omni:check`, logs `omnictl cluster template diff`, runs `sync`, and
  waits up to 20 minutes for `status` to report the cluster ready. The template
  holds no secrets, so its diff may be logged in this public repository. One
  sync runs at a time; a newer pending run replaces an older pending one, which
  syncs a later commit anyway.
- A merge to `main` therefore changes the cluster. An agent merges a change to
  `omni/` only after the owner approved it, except Renovate's updates below.

### Updates

The [Renovate configuration](../.github/renovate.json) uses JSONata to read
`talos.version` and `kubernetes.version` from the template's `Cluster` document.
Renovate proposes patch updates for both and chart updates for Cilium in
`Chart.yaml`. All three require manual review (decision 12,
[ADR 0001](adr/0001-talos-on-oci-with-omni.md)). Minor and major Talos and
Kubernetes updates are turned off: they are planned upgrades, checked against
Talos's supported Kubernetes range first. A Cilium update leaves `cilium.yaml`
stale, so its `Check configuration and documentation` fails until an agent runs
`mise run omni:render` on the branch and reviews the change; then it merges like
Renovate's `oci/` PRs ([merging](delivery.md#merging)). Omni upgrades Talos and
Kubernetes one node at a time.

### Restarting nodes one at a time

Talos upgrades, extension changes and some machine configuration changes restart
nodes. Omni takes one node at a time, but it can start the next one before the
Kubernetes pods and storage of the last one are back. This
[happened on 2026-12-27](vaultwarden.md#order-of-work). While two nodes are
down, etcd has no majority and DRBD pauses writes to replicated volumes. Both
continue when a second node returns, so expect a short stop, not lost data.
That is DRBD's design and has not been tried here with two nodes.

- Before merging a change that restarts nodes, run
  [Storage check](vaultwarden.md#storage-check). It does not look at existing
  volumes yet. Add that before the first application uses one.
- To be sure that each node is back before the next restarts, lock the other
  machines in the template with `kind: Machine`, `name: <machine ID>` and
  `locked: true`. Omni then
  [changes nothing on them](https://github.com/siderolabs/omni/blob/v1.15.2/client/pkg/omnictl/cluster/machine.go#L29-L45).
  Unlock one at a time in later merges, with the Storage check in between. This
  has not been tried here either.

Omni also offers
[health checks between nodes](https://docs.siderolabs.com/omni/cluster-management/gate-talos-upgrades-with-healthchecks).
They are not used. They do not cover configuration changes, and in Omni 1.15.2
they reliably hold only the first node. While a node upgrades, Omni
[skips the checks](https://github.com/siderolabs/omni/blob/v1.15.2/internal/backend/runtime/omni/controllers/omni/talosupgrade/status.go#L396-L418)
and still publishes a free slot, which the next node
[can take](https://github.com/siderolabs/omni/blob/v1.15.2/internal/backend/runtime/omni/controllers/omni/machineconfig/status.go#L1729-L1797)
before the checks run again. This was read from the source, not observed.

## Cluster check

Run [Cluster check](../.github/workflows/cluster-check.yml) manually from
`main` after a sync or when investigating readiness. It also runs when a
change to the check itself lands. The job only reads state. Wait for a
concurrent rollout to finish before interpreting a transient failure.

- [Kubernetes readiness](../.github/scripts/check-cluster.sh) checks the API,
  three Ready nodes with dual-stack addresses and pod ranges, and the rollout
  status of Cilium, Envoy, the Cilium operator and CoreDNS. It logs no node
  addresses. The `omni` environment still holds an Operator credential and the
  temporary kubeconfig still uses Omni's default `system:masters` group.
  Treat changes to the job as administrative. The token lasts ten minutes
  and the job removes the file on exit.
- [Omni enrollment](../.github/scripts/check-enrollment.sh) compares the
  registered machine IDs with the template and checks for persistent
  per-machine credentials. It reports the shared token's state from status
  resources only. Follow the [enrollment review](bootstrap.md#enrollment-review)
  for a warning or mismatch.
- [Disk layout](../.github/scripts/check-disks.sh) prints the size and end of
  every partition on each node's boot volume and the space outside them, from
  Talos's `discoveredvolumes`. It also fails unless the
  [kernel modules](#template) for Piraeus are loaded on every node. It logs no
  node addresses, and the job removes its `talosconfig` on exit.

On 2026-12-20 18:46 UTC (2026-12-21 03:46 JST) the owner approved retiring
the empty-cluster tests. The former
[connectivity workflow](https://github.com/risu729/nebus/blob/37b99c7/.github/workflows/cluster-check.yml)
created privileged namespaces and could restart Envoy. The current check
does not exercise network policies or the external TLS interception target.
See [Cilium](#cilium) and [verification](#verification) for those results.

## Load test

The retired
[load test](https://github.com/risu729/nebus/blob/37b99c7/.github/workflows/load-test.yml)
was designed for the empty cluster. It created privileged workloads and rebooted
a control plane. Reproduce it only in an isolated environment. The
[script](https://github.com/risu729/nebus/blob/37b99c7/.github/scripts/load-test.sh)
applied
[these manifests](https://github.com/risu729/nebus/tree/37b99c7/.github/load-test)
in a privileged namespace.

- a DaemonSet of scrapers on the host network, which read etcd's metrics on
  `127.0.0.1:2381` and the node's own kube-apiserver's on `127.0.0.1:6443`
  ([`scrape.sh`](https://github.com/risu729/nebus/blob/37b99c7/.github/load-test/scrape.sh))
  at the start and end of every scenario, through a ClusterRole for `/metrics`.
  It sums the mutating buckets in the pod, so it prints a few dozen lines.
  `kubectl exec` runs it over SPDY (`KUBECTL_REMOTE_COMMAND_WEBSOCKETS=false`)
  instead of WebSocket, and tries each node three times. A wait for the scrapers
  retries errors for up to 15 minutes, and the run fails if they are not ready
  at the start;
- etcd's recommended `fio` run on each node, once, before the scenarios;
- the scenario pods, added one file at a time and never removed, so each
  scenario adds to the last. The pods are Alpine (pinned by digest) and install
  `stress-ng`, `fio` or `curl` with `apk` when they start.

| Scenario | Load |
| --- | --- |
| 0 | Nothing (half the length, the baseline) |
| 1 | `stress-ng --cpu 1` on `nebus-2`, no requests or limits |
| 2 | 1, plus random 64 KiB direct writes on the same node (`fio` into an `emptyDir`, on EPHEMERAL on the same boot volume as etcd) |
| 3 | 2 on `nebus-2` and `nebus-3` |
| 4 | 3, plus 10 ConfigMaps created and deleted per second ([`churn.sh`](https://github.com/risu729/nebus/blob/37b99c7/.github/load-test/churn.sh) on `nebus-3`, one curl connection per second, with a Role for ConfigMaps in `load-test` only; a slow second delays the next, so the report shows the rate reached) |
| 5 | 4, while `nebus-1` reboots (`talosctl reboot`, a sixth of the way in): the two 1-core nodes must elect a leader and carry on |

It passes when:

- every node answers both snapshots of every scenario, except `nebus-1` at the
  end of scenario 5, and no etcd or kube-apiserver restarts (its counters go
  down) except `nebus-1`'s in scenario 5, which must restart;
- `etcd_server_leader_changes_seen_total` does not grow in scenarios 0 to 4, and
  in 5 grows once only if `nebus-1` led at its start (`etcd_server_is_leader`),
  read on `nebus-2` and `nebus-3`;
- the p99 of `etcd_disk_wal_fsync_duration_seconds` stays under 10 ms on every
  node ([etcd FAQ](https://etcd.io/docs/v3.6/faq/),
  [metrics](https://etcd.io/docs/v3.6/metrics/));
- the p99 of mutating (`POST`, `PUT`, `PATCH`, `DELETE`, `APPLY`)
  `apiserver_request_duration_seconds` over the three API servers stays at or
  under 1 s (the
  [Kubernetes API call latency SLO](https://github.com/kubernetes/community/blob/master/sig-scalability/slos/slos.md));
- etcd logs no `slow fdatasync` or `took too long` warnings;
- etcd's recommended `fio` run
  (`--rw=write --ioengine=sync --fdatasync=1 --size=22m --bs=2300`) on each node
  gives an fdatasync p99 under 10 ms.

[`load-test-report.py`](https://github.com/risu729/nebus/blob/37b99c7/.github/scripts/load-test-report.py)
computes the p99s from the change in each histogram between the two snapshots,
as Prometheus's `histogram_quantile()` does, counting `nebus-1`'s from zero
after its reboot. etcd's log is saved after every scenario and before the
reboot, because Talos keeps it in memory. The report goes to the run's summary,
also after a failed run (with the scenarios that finished), and the job fails
when a criterion fails. Afterwards the job deletes the namespace and the
ClusterRole and its binding (label `app.kubernetes.io/name=nebus-load-test`),
also when the test failed.

## Verification

- 2026-12-12 04:12 UTC (13:12 JST), the first sync after
  [PR 105](https://github.com/risu729/nebus/pull/105) merged
  ([run](https://github.com/risu729/nebus/actions/runs/48929365115)): `sync`
  created the cluster, its six config patches, manifest group
  `cluster-nebus-cilium`, machine set `nebus-control-planes` and its three
  nodes. `status` reported the cluster `RUNNING Ready (3/3)` with
  `Kubernetes Upgrade Done` about two minutes later. A node becomes Ready only
  with a working CNI, so Cilium was running; the connectivity test followed in a
  separate run.

- 2026-12-12 04:42 UTC (13:42 JST), the first
  [cluster check](https://github.com/risu729/nebus/actions/runs/48932160794):
  every node had an `InternalIP` and a pod range of each family, and
  `cilium status` was ready. The connectivity test ran until the job's old
  60-minute limit cancelled it at 05:42 UTC (14:42 JST), in test 109 of 138
  (`dns-only`): the 69 tests that finished passed and 39 were skipped. It
  decided nothing about Kubernetes 1.36 yet.

- 2026-12-12 05:45 UTC (14:45 JST), a trial
  [load test](https://github.com/risu729/nebus/actions/runs/48937946408) with
  `minutes: 2`. The scenarios, the etcd `fio` run and the reboot of `nebus-1`
  (back in about 100 seconds) all ran, but 28 of the 36 scrapes failed:
  `kubectl exec` over WebSocket through Omni's proxy ended with
  `websocket: close 1006 (abnormal closure)`. Right after the reboot the proxy
  also answered `proxy error` once, which cost no data. The failures followed
  the node (`nebus-3` 12 of 12, `nebus-1` all 11 before its reboot, `nebus-2` 5
  of 12), each about six seconds in: a limit on size or on time in the proxy,
  not yet told apart. [PR 109](https://github.com/risu729/nebus/pull/109)
  answered with SPDY, retries, a summed histogram and the time of each failed
  try; whether that is enough is for the next trial.

- 2026-12-12 09:49 UTC (18:49 JST), a second trial
  [load test](https://github.com/risu729/nebus/actions/runs/48959797521) with
  `minutes: 2`, after [PR 109](https://github.com/risu729/nebus/pull/109): every
  scrape succeeded on its first try, so SPDY and the summed histogram fixed the
  scrapes.

- 2026-12-12 10:13 UTC (19:13 JST) to 13:03 UTC (22:03 JST), the
  [load test](https://github.com/risu729/nebus/actions/runs/48961901064) with
  `minutes: 30`. It failed narrowly:

  | Scenario | Leader changes | WAL fsync p99 (slowest node) | Mutating API p99 | etcd warnings | ConfigMaps per second (created / deleted) | Result |
  | --- | --- | --- | --- | --- | --- | --- |
  | 0 | 0 | 5.4 ms (`nebus-2`) | 24.8 ms | 0 | | pass |
  | 1 | 0 | 9.2 ms (`nebus-2`) | 24.9 ms | 0 | | pass |
  | 2 | 0 | 7.9 ms (`nebus-2`) | 24.9 ms | 0 | | pass |
  | 3 | 0 | 10.3 ms (`nebus-3`) | 24.9 ms | 0 | | fail |
  | 4 | 0 | 7.9 ms (`nebus-3`) | 24.9 ms | 2 | 10.0 / 10.0 | fail |
  | 5 | 0 | 7.9 ms (`nebus-3`) | 32.3 ms | 21 | 9.6 / 9.6 | fail |

  etcd's `fio` run gave fdatasync p99s of 1.7, 3.9 and 2.5 ms on `nebus-1`,
  `nebus-2` and `nebus-3`. No leader changed, even while `nebus-1` rebooted
  (12:38 UTC (21:38 JST), back in about 80 seconds), and the API's p99 stayed
  below 35 ms against the 1 s objective. The failures are a WAL fsync p99 0.3 ms
  over 10 ms with disk and CPU load on both 1-core nodes, and etcd warnings in
  scenarios 4 and 5. The report counts the warnings but does not show their
  text.

- 2026-12-12 13:20 UTC (22:20 JST), a
  [cluster check](https://github.com/risu729/nebus/actions/runs/48979150129)
  after the load test: dual-stack passed, but `cilium status` failed on 97
  `cilium-operator` pods in phase `Failed` (reason `NodeShutdown`) left by the
  reboot of `nebus-1`, so the connectivity test did not run.
  [PR 138](https://github.com/risu729/nebus/pull/138) added the step that
  deletes them.

- 2026-12-18 15:39 UTC (2026-12-19 00:39 JST), a
  [cluster check](https://github.com/risu729/nebus/actions/runs/50328890681):
  dual-stack passed, the new step deleted the failed operator pods,
  `cilium status` was ready, and the connectivity test finished in 55 minutes
  with 5 of 82 tests failed (13 of 1167 actions) and 56 skipped:
  - `client-egress-l7-tls-headers-sni`, `client-egress-l7-tls-headers`,
    `client-egress-l7-extra-tls-headers` and
    `client-egress-l7-tls-headers-port-range`: every client pod's request to
    `one.one.one.one` through TLS interception got HTTP
    503. The first of them passed in the
    [first cluster check](https://github.com/risu729/nebus/actions/runs/48932160794)
    on 2026-12-12 with the same Talos, Kubernetes and Cilium versions; the
    other three ran only now. The runs below found the cause.
  - `check-log-errors`: one warning of the Cilium agent from 2026-12-12 12:40
    UTC (21:40 JST), during the reboot of `nebus-1`,
    `Attempt to remove non-existing IP from ipcache layer` (2 occurrences).

- 2026-12-18 17:31 UTC (2026-12-19 02:31 JST), a
  [cluster check](https://github.com/risu729/nebus/actions/runs/50350231630) of
  the four TLS interception tests only, with the diagnostics of
  [PR 141](https://github.com/risu729/nebus/pull/141): all 12 requests got 503.
  The clients' TLS to Envoy succeeded, but every upstream connection from Envoy
  to `1.1.1.1` and `1.0.0.1` failed (`upstream_cx_connect_fail` and
  `ssl.connection_error` 384 and 192 on two nodes, no `fail_verify`). Envoy also
  warned that its initial SDS fetch of a `Secret` timed out.

- 2026-12-18 18:01 UTC (2026-12-19 03:01 JST), the same tests after restarting
  every Envoy pod
  ([run](https://github.com/risu729/nebus/actions/runs/50355811350),
  [PR 146](https://github.com/risu729/nebus/pull/146)): the same failures.

- 2026-12-18 18:34 UTC (2026-12-19 03:34 JST), the same tests on Cilium 1.20.6
  ([run](https://github.com/risu729/nebus/actions/runs/50361988554),
  [PR 131](https://github.com/risu729/nebus/pull/131)), which replaced every
  agent, operator and Envoy pod: the same failures.

- 2026-12-18 19:13 UTC (2026-12-19 04:13 JST), the same tests with Envoy's
  loggers `connection` and `pool` at debug
  ([run](https://github.com/risu729/nebus/actions/runs/50368997347),
  [PR 151](https://github.com/risu729/nebus/pull/151)): all 288 upstream
  handshakes with `1.1.1.1` and `1.0.0.1` failed with
  `TLS_error:|268435563:SSL routines:OPENSSL_internal:BAD_ECC_CERT`; the loggers
  were set back to `info` afterwards. See [Cilium](#cilium) for what it means.
