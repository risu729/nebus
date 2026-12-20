# Osaka internet exit

On 2026-12-20 at 20:24 UTC (2026-12-21 05:24 JST), the owner kept
[the exit](https://github.com/risu729/nebus/issues/158) at the draft stage.
No tunnel, token or client change is part of this draft. Both Flux
Kustomizations are outside the root's resource list. The separate
[application tunnel](https://github.com/risu729/nebus/issues/196),
Gateway and persistent storage are independent of this work.

## Route selection

[Infra PR #565](https://github.com/risu729/infra/pull/565) proposes a remotely
managed tunnel and a separate opt-in
[virtual network](https://developers.cloudflare.com/cloudflare-one/networks/virtual-networks/),
both named `nebus-exit`. Only this network sends `0.0.0.0/0` and `::/0`
to Osaka. Client Split Tunnel exclusions remain in effect. The private
SSH route and its Access target still go to tamia. Existing residential
hostname routes keep using tamia. Neither `default` nor `tamia-exit`
changes. No public hostname points here.

The [single connector](../kubernetes/exit/connector/deployment.yaml)
originates internet connections. [Cilium](cluster.md#dual-stack)
masquerades them to the pod's current node. The public addresses can
change when the pod moves. `Recreate` avoids two connectors during an
update, at the cost of a brief interruption. There is no automatic
fallback to another exit. Never use the address as a stable allowlist
entry.

## Isolation

The [guard](../kubernetes/exit/guard/) creates a dedicated Restricted
namespace and quota for one connector and one temporary test pod. The
connector has no Kubernetes credentials, host networking, Service or
Linux capabilities. Its read-only Secret volume supplies only the tunnel
token. The
[image](https://github.com/cloudflare/cloudflared/blob/2026.12.2/Dockerfile)
runs as UID and GID 65532 and already disables automatic updates.
[Linux ICMP](https://github.com/cloudflare/cloudflared/blob/2026.12.2/ingress/icmp_linux.go)
uses unprivileged ping sockets. Limit `net.ipv4.ping_group_range` to this
GID for both IP families. Do not grant `NET_RAW`.

The [policy](../kubernetes/exit/guard/policy.yaml) covers every pod in the
namespace. Kubelet uses TCP 2000 for
[process health](https://github.com/cloudflare/cloudflared/blob/2026.12.2/metrics/metrics.go)
and
[edge readiness](https://github.com/cloudflare/cloudflared/blob/2026.12.2/metrics/readiness.go).
Keep diagnostics private. The connector needs CoreDNS and internet egress,
including
[TCP and UDP 7844](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/troubleshoot-tunnels/connectivity-prechecks/).
[Cilium CIDR rules](https://github.com/cilium/cilium/blob/v1.20.6/pkg/policy/api/egress.go)
apply to external destinations. Exclude private, link-local, special-use
and VCN ranges, including the entire OCI IPv6 allocation. Deny host,
remote nodes and the API server explicitly. The
[OCI ingress rules](infrastructure.md#network) protect public IPv4
addresses translated by OCI. Recheck them and the IPv6 prefix before
activation or a network replacement.

## Activation after approval

1. Confirm [isolation](isolation.md), Flux and the
   [nebus SOPS identity](bootstrap.md#10-age-key-pair) are ready. Verify
   the creation rule encrypts Kubernetes Secret data to nebus alone.
   Confirm the owner authorized creation in infra. The portal returned
   HTTP 403 during preflight. Tunnel creation, configuration and token
   retrieval require connector write access. Review any grant separately
   in infra. Verify the remote configuration returns only HTTP 404, the
   virtual network is non-default and the routes match the design.

2. On a trusted machine, retrieve the dedicated connector token privately.
   Run this Bash command from the repository root. Paste just the token
   at the hidden prompt. Never paste the installation command, include
   the token on a command line or send it to CI. The default `create`
   operation refuses to replace an existing file. Only an approved
   [rotation](#recovery) uses `rotate`.

   ```bash
   (
     set +x
     set +a
     set -euo pipefail
     umask 077
     operation=create
     dest=kubernetes/exit/connector/token.sops.yaml
     tmp=$(mktemp --suffix=.sops.yaml "${dest%/*}/.token.XXXXXXXX")
     trap 'rm -f "$tmp"' EXIT
     unset token
     IFS= read -rsp 'nebus-exit token: ' token
     printf '\n'
     [[ -n "$token" && "$token" != *[[:space:]]* ]]
     printf '%s' "$token" |
       mise exec -- kubectl create secret generic cloudflared-token \
         --namespace nebus-exit --from-file=token=/dev/stdin \
         --dry-run=client -o yaml |
       mise exec -- sops encrypt --filename-override "$dest" \
         --input-type yaml --output-type yaml > "$tmp"
     unset token
     mise exec -- bun .github/scripts/check-sops.js "$tmp"
     if [[ "$operation" == rotate ]]; then
       [[ -f "$dest" && ! -L "$dest" ]]
       git ls-files --error-unmatch -- "$dest" >/dev/null
       git diff --quiet HEAD -- "$dest"
       mv -T -- "$tmp" "$dest"
     else
       ln -T -- "$tmp" "$dest"
     fi
   )
   ```

3. Add `token.sops.yaml` to the
   [connector resources](../kubernetes/exit/connector/kustomization.yaml)
   and [exit-guard.yaml](../kubernetes/clusters/nebus/exit-guard.yaml) and
   [exit.yaml](../kubernetes/clusters/nebus/exit.yaml) to the cluster
   root's resources together. Run `mise run fix` and `mise run check`.
   Review the change as cluster administration. On a future approved merge,
   Flux waits for `isolation`, then the guard, then deploys the connector.
   Check each reports Ready at the intended revision. Verify a single
   healthy connector in Cloudflare before selecting the network.

## Verification

The [offline check](../.github/scripts/check-exit.js) renders both bases
without a kubeconfig, checks the activation dependencies, pod constraints
and sample IPv4 and IPv6 destinations. Until the Secret is included,
the [shared check](../.github/scripts/check-inactive.js) also rejects
activation through local Flux child paths and Omni manifests, including
inline YAML. These checks do not establish that the cluster enforces
the policy.

On 2026-12-20 at 20:36 UTC (2026-12-21 05:36 JST), kubectl 1.37.4 and SOPS
3.13.3 produced a Secret in a disposable checkout using the
[age test recipient](https://github.com/FiloSottile/age/blob/v1.4.0/cmd/age/testdata/hybrid.txt)
and a dummy token. The checker accepted complete activation and rejected partial
activation and missing credentials. Mocked Kubernetes and socket responses
exercised the probe's success and failure paths, including cleanup, address
redaction and refused connections. No real credentials or live deployment were
used.

On 2026-12-20 at 22:02 UTC (2026-12-21 07:02 JST), a disposable checkout
with the ARC and isolation manifests accepted the inactive exit and a
complete activation with synthetic ciphertext. The check rejected nested
Flux references through either workload and inline or file-based Omni
manifests that would activate the exit. The Bash command refused to
overwrite existing ciphertext. Rotation succeeded only with a clean
tracked file in the test.

1. Run [OCI network check](../.github/workflows/network-check.yml) and
   manually dispatch [Exit check](../.github/workflows/exit-check.yml)
   on `main`. Review this workflow and its scripts as administrative
   access. It obtains a ten-minute kubeconfig through Omni and deletes it
   on exit. The [script](../.github/scripts/check-exit.sh) checks the
   deployment and creates a [probe](../kubernetes/exit/check/pod.yaml)
   with no mounted credentials under the same policy. It deletes only
   that pod. If interrupted, confirm the run ended and remove its
   `exit-check-` pod after the three-minute deadline.
2. The [socket checks](../.github/scripts/exit-probe.py) expect cluster
   DNS and public dual-stack DNS. They verify TCP 443 on both families
   before and after the negative checks. Connections to the Kubernetes
   API, both internal addresses of each node and OCI metadata
   must time out. No HTTP request goes to those endpoints. A timeout
   alone cannot prove a policy drop. Confirm the denied flows in Hubble
   privately. Do not publish addresses or logs.
3. On one enrolled Cloudflare One Client, save the original virtual
   network ID. Select `warp-cli vnet <nebus-exit ID>` using the ID even
   on Windows. Compare IPv4 and IPv6 egress privately with that node's
   public addresses. Use a site without a hostname override and confirm
   HTTP/3 in browser developer tools. Verify the SSH and residential
   exceptions. Check that a protected destination routed into WARP is
   denied. A Split Tunnel exclusion bypasses the connector and cannot
   test this policy. Restore the original ID and check connectivity.
   Record results and limits in the
   [exit issue](https://github.com/risu729/nebus/issues/158).

## Recovery

Switch clients back to their previous virtual network first. Roll back a
bad deployment through Git. Retain the guard until the connector and any
test pod are gone. For an approved token rotation, use `operation=rotate`
in the [activation command](#activation-after-approval). It replaces
only a clean, tracked file after checking the new encrypted envelope.
Reconcile the Secret, then restart the deployment so the process
reads the new file. For a compromise, also disconnect existing sessions
in Cloudflare. Verify the connector count and repeat the checks. Obtain
approval before removing a namespace, tunnel, route or virtual network.
