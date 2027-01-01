# Pod isolation

## OCI instance metadata

The [isolation Kustomization](../kubernetes/clusters/nebus/isolation.yaml)
reconciles a [Cilium policy](../kubernetes/isolation/metadata.yaml) from the
same Git source as the cluster root. The `kustomize-controller` service
account in `flux-system` can apply cluster-wide resources. Review changes to
that path as cluster administration.

The deny covers all ports and protocols to `169.254.169.254/32` from every
Cilium-managed pod. A namespaced allow cannot override the deny. The policy
sets `enableDefaultDeny.egress: false` so other traffic keeps its existing
rules. Cilium must continue to support
[non-default-deny policies](https://github.com/cilium/cilium/blob/v1.20.6/pkg/policy/api/rule_validation.go#L49-L65).
If disabled, a deny-only policy could cut off unrelated egress. Check the
[rendered Cilium settings](../omni/cilium/cilium.yaml) before updates.

This IPv4 rule does not isolate other private addresses or restrict IPv6.
Each application needs its own allowlist for both families. Restrict ingress,
DNS and outbound destinations, including node addresses, the API server,
other workloads and the VCN. A metadata deny cannot stop a workload from
using an authorized proxy or reading credentials mounted into its own pod.

## Namespaces

[Talos defaults](https://github.com/siderolabs/talos/blob/v1.14.8/pkg/machinery/config/types/k8s/admission_control.go#L77-L100)
enforce Baseline and warn and audit at Restricted outside `kube-system`.
Do not run applications in `default`, Kubernetes infrastructure namespaces
or the namespace of a controller that holds their credentials.

| Namespace | Pod Security Admission and access |
| --- | --- |
| `kube-system` | Talos exemption for cluster infrastructure. The Cilium agent, Envoy and operator require host networking. |
| `flux-system` | Restricted. Trusted deployment controllers require API tokens and elevated permissions. |
| `isolation-check-*` | Restricted. No API token or role. The [quota](../.github/isolation/quota.yaml) admits four small probes. |
| `storage-check-*` | Restricted. No API token, role or network. The [quota](../.github/storage/quota.yaml) admits one pod and a 1 GiB volume. |
| `arc-metrics-*` | Restricted temporary [observer](arc.md#measure-and-drain) with one pod and a dedicated account for `GET /metrics`. |
| `arc-systems` | Require Restricted for the controller and listener. Limit API access to the managed runner installation. |
| `arc-runners` | Require Restricted. Runner pods must have no API token or mounted GitHub App key. |
| `cloudflared` | Require Restricted. The [connector](tunnel.md) holds the tunnel token and no API token. |
| `piraeus-datastore` | Privileged. The [storage pods](vaultwarden.md#piraeus-on-the-cluster) reach the disks, the kernel and, for the operator and controllers, the API. |
| `vaultwarden` | Require Restricted. The [server](vaultwarden.md#vaultwarden-on-the-cluster) holds R2 keys and its signing key, and no API token. It reaches only R2. |
| `matrix` | Privileged, but an [admission policy](../kubernetes/matrix/admission.yaml) requires Restricted of every container except the WARP client. Not deployed yet. The [chat bridges](matrix.md) hold the sessions of the chat services, an R2 key and an Access token, and no API token. They leave only through [WARP and tamia](matrix.md#way-out-through-tamia), except to R2. |
| `nebus-exit` | Require Restricted. The [connector](exit.md) holds its own tunnel token and no API token. |

Each application owns its namespace and policies. Set CPU, memory and
ephemeral storage requests and limits for every container, and cap their totals
and pod count with a ResourceQuota. Allow room for upgrades and controllers.
Disable service account token automounting unless the pod needs the API. For API
clients bind only the necessary operations to a dedicated service account.

The
[pod policy engine](https://github.com/cilium/cilium/blob/v1.20.6/pkg/policy/repository.go#L395-L401)
does not protect the host with the current host firewall setting. Never grant
application pods host networking, host namespaces, host volumes or privileged
containers. The only exception is the device `/dev/net/tun` for the WARP client
in `matrix`. A host compromise or an administrator who can change these policies
is outside this boundary.

## Verification

The [pre-merge check](../.github/scripts/check-flux.js) renders the policy,
checks the exact Pod selection and destination and verifies the supporting
policy mode in the deployed Cilium inputs. A broader rule or unrelated
default deny fails before reconciliation.

Run [Isolation check](../.github/workflows/isolation-check.yml) on `main` after
changing Cilium, Talos DNS or Flux. Changes to the policy, cluster root
manifests or check trigger it automatically. The `omni` environment issues the
same short-lived administrative kubeconfig as
[Cluster check](cluster.md#cluster-check). The workflow removes it on exit.
Its three peers request 20m each, one per node, and a fourth probe 20m more on
any node. Beside a runner, `nebus-3` can have
[only 25m free](arc.md#room-for-a-runner), so run the check when infra's CI is
idle.
Review changes to this workflow, the
[script](../.github/scripts/check-isolation.sh) and
[fixtures](../.github/isolation/) as cluster administration.

The script checks cluster health and Cilium settings. It waits up to three
minutes for the Flux source, root and isolation to agree on the run revision
or the current `main` tip, then verifies the live policy and its Flux ownership.
It reports per-node allocatable
resources and scheduled requests and limits. These are scheduler totals before
starting the probes, not measurements of CPU or memory usage. Disk latency and
the cost of Talos and etcd outside Kubernetes still matter on the
[shared control planes](cluster.md#control-planes).

The workflow creates a separate namespace per run with Restricted Pod
Security Admission, quota and no role grants. The probes have no service
account token and no Linux capabilities. They run as non-root on a read-only
filesystem with the runtime's default seccomp profile.

1. Schedule a peer on each of the three nodes using `dnsPolicy: Default`, the
   same resolver configuration as
   [CoreDNS](https://github.com/siderolabs/talos/blob/v1.14.8/internal/app/machined/pkg/controllers/k8s/internal/k8stemplates/coredns.go).
   Each resolves a public name and connects to GitHub on TCP 443.
   OCI can provide DNS at the metadata address. If any peer lists that
   address as a nameserver, check
   [Talos host DNS forwarding](https://github.com/siderolabs/talos/blob/v1.14.8/internal/app/machined/pkg/controllers/network/hostdns_config.go).
2. Require TCP connections to `169.254.169.254:80` to time out from all
   peers. Never send an HTTP request or read any data. Check that the route from
   each peer to the internet has the expected [MTU](cluster.md#mtu).
3. Verify that Restricted admission rejects a client with host networking
   in a server dry run. Create only the ordinary pod.
4. Each peer listens on TCP ports 8080 and 8081. A namespaced NetworkPolicy
   admits the client on 8080 only. A fourth pod resolves a service and a
   public name via CoreDNS. For each of the six peer IPs, check that 8080
   accepts connections before and after 8081 times out. A refused
   connection does not count as a policy drop.
5. Delete the test namespace on exit and check cluster readiness again.
   Each pod has a four-minute deadline even if a runner is lost. In that
   case inspect and remove only the namespace matching
   `isolation-check-<run ID>-<run attempt>` after confirming the run ended.

Keep raw diagnostics private. Record results and any limits of the test in
the [isolation issue](https://github.com/risu729/nebus/issues/192).

## Baseline

The [pre-policy run](https://github.com/risu729/nebus/actions/runs/50675775690)
on 2026-12-20 at 20:28 UTC (2026-12-21 05:28 JST) used Talos 1.14.8,
Kubernetes 1.37.4 and Cilium 1.20.6. All three peers resolved public DNS
and **could connect** to the metadata port without exchanging application
data. None listed the metadata address as a nameserver. The CoreDNS and
dual-stack ingress checks passed. The workflow removed the namespace and
verified cluster readiness again. Use this positive control when interpreting
subsequent timeouts. A timeout alone cannot distinguish a policy drop from
an unavailable destination.

## After enforcement

[The first check with the deny](https://github.com/risu729/nebus/actions/runs/50685368840)
on 2026-12-20 at 22:00 UTC (2026-12-21 07:00 JST) verified the applied
revision, policy definition and Flux ownership on the same three nodes.
All metadata connections timed out without sending an HTTP request. The
peer DNS checks, CoreDNS, allowed and denied traffic over both IP families,
namespace cleanup and cluster checks passed. Compare with the
[baseline](#baseline) above. This covers Cilium-managed pods. It cannot
establish protection for host-network processes.

[The post-installation check](https://github.com/risu729/nebus/actions/runs/50686219186)
repeated the tests with the controller present. At 22:12 UTC (2026-12-21
07:12 JST), [ARC preflight](arc.md#preflight-on-2026-12-20) verified
runner-image probes under the job policy on all three nodes. It used
the default account with token mounting disabled. Verify the chart's
dedicated account again after activating the scale set.
