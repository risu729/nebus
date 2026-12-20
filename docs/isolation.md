# Pod isolation

## Verification

Run [Isolation check](../.github/workflows/isolation-check.yml) on `main` before
rolling out the [metadata deny](https://github.com/risu729/nebus/issues/192). It
also runs on changes to the probes. The `omni` environment issues the same
short-lived administrative kubeconfig as
[Cluster check](cluster.md#cluster-check). The workflow removes it on exit.
Review changes to this workflow, the
[script](../.github/scripts/check-isolation.sh) and
[fixtures](../.github/isolation/) as cluster administration.

The script checks cluster health and Cilium settings. In particular,
`enable-non-default-deny-policies` must be true. It reports per-node allocatable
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
   Each resolves a public name. OCI can provide DNS at the metadata address. If
   any peer lists that address as a nameserver, stop before applying the deny
   and check
   [Talos host DNS forwarding](https://github.com/siderolabs/talos/blob/v1.14.8/internal/app/machined/pkg/controllers/network/hostdns_config.go).
2. Check whether a TCP connection to `169.254.169.254:80` opens on each
   peer. In the baseline run it must succeed. Close the connection without
   sending an HTTP request or reading any data.
3. Each peer listens on TCP ports 8080 and 8081. A namespaced NetworkPolicy
   admits the client on 8080 only. A fourth pod resolves a service and a
   public name via CoreDNS. For each of the six peer IPs, check that 8080
   accepts connections before and after 8081 times out. A refused
   connection does not count as a policy drop.
4. Delete the test namespace on exit and check cluster readiness again.
   Each pod has a four-minute deadline even if a runner is lost. In that
   case inspect and remove only the namespace matching
   `isolation-check-<run ID>-<run attempt>` after confirming the run ended.

Keep raw diagnostics private. Record results and any limits of the test in
the [isolation issue](https://github.com/risu729/nebus/issues/192).
