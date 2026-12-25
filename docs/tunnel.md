# Application tunnel

HTTP traffic from the internet enters through the Cloudflare tunnel `nebus`:
Cloudflare → two `cloudflared` pods → the application's Service. The tunnel
connects outbound, so
[OCI accepts no inbound traffic](infrastructure.md#network). The
[outbound exit](https://github.com/risu729/nebus/issues/158) uses a separate
tunnel.

On 2026-12-24 at 14:39 UTC (23:39 JST) the owner chose this path without a
[Cilium Gateway](adr/0001-talos-on-oci-with-omni.md#decision). The tunnel
already selects a Service by hostname and path and answers everything else with
404. Traffic between applications uses Services and needs no Gateway either.

## Who controls what

| Part | Where |
| --- | --- |
| Tunnel, hostnames, paths and Access | [infra](https://github.com/risu729/infra/blob/main/cloudflare/network-tunnel.tf) |
| Connector pods and which applications they may reach | [`kubernetes/cloudflared/`](../kubernetes/cloudflared/) |
| Which pods may reach an application | The application's own namespace |

Anyone who can change the tunnel in infra can send a hostname to any address the
[connector policy](../kubernetes/cloudflared/policy.yaml) allows. That policy
allows cluster DNS, the internet on ports 443 and 7844, and each application
listed in it. It does not allow the Kubernetes API, the nodes, private addresses
or other applications.

The connector passes `CF-Connecting-IP` through. An application may trust the
header only if its policy admits nothing but the connector.

## Publish an application

1. In the application's namespace, add a CiliumNetworkPolicy that admits only
   the connector on the application's port.

   ```yaml
   ingress:
     - fromEndpoints:
         - matchLabels:
             k8s:io.kubernetes.pod.namespace: cloudflared
             k8s:app.kubernetes.io/name: cloudflared
       toPorts:
         - ports:
             - port: '8080'
               protocol: TCP
   ```

2. Add the matching egress rule to the
   [connector policy](../kubernetes/cloudflared/policy.yaml).

3. In infra, add the hostname, its Access application if it needs one, and an
   ingress rule to `http://<service>.<namespace>.svc.cluster.local:<port>`. For
   a hostname behind Access, set `access.required` with its audience tag, as
   [desk](https://github.com/risu729/infra/blob/main/cloudflare/network-tunnel.tf)
   does. The connector then rejects requests without a valid Access token.

Remove a hostname in the reverse order.

## The token

The connector needs one secret, the tunnel token. Whoever holds it can run a
connector for this tunnel and receive its traffic. A
[workflow in infra](https://github.com/risu729/infra/blob/main/docs/token-management.md#encrypt-the-nebus-tunnel-token)
reads it from Cloudflare and prints it encrypted for
[the cluster key](bootstrap.md#10-age-key-pair). The result is
[`token.sops.yaml`](../kubernetes/cloudflared/token.sops.yaml). Nobody copies
the token by hand. The [check](../.github/scripts/check-cloudflared.js) rejects
the connector without it.

To rotate the token, rotate it in Cloudflare, run the workflow, merge the new
file and restart the Deployment. Connected pods keep running, but the old token
[cannot open new connections](https://developers.cloudflare.com/tunnel/reference/tunnel-tokens/).
A pod that restarts before the new token arrives stays down, so merge the new
file right away. After a leak, also disconnect the existing connectors in
Cloudflare. That takes the applications offline until the new token is deployed.

## Availability

The two pods always run on different nodes, and a drain evicts one at a time.
Each keeps its own connections to Cloudflare, so one pod is enough to serve
traffic. Readiness fails while a pod has no connection. Liveness does not, so
losing Cloudflare does not restart a running pod. A pod that starts while DNS is
unavailable exits and is retried. The manual [Flux check](flux.md) verifies that
both pods are healthy.

To take everything offline, change the ingress rules in infra to
`http_status:404`. To roll back a bad connector update, revert it in Git.

## Verification

### Lab on 2026-12-24

These results are from kind with three nodes, Kubernetes 1.37.0 and Cilium
1.20.6 with [this repository's settings](../omni/cilium/values.yaml), on x86-64
and IPv4 only. `cloudflared` ran with an invalid token and never reached
Cloudflare. A test pod with the connector's label made the requests.

| From | To | Result |
| --- | --- | --- |
| Connector | The published application's Service | 200, `CF-Connecting-IP` unchanged |
| Connector | An unlisted application, by Service and by pod address | Timeout |
| Connector | Kubernetes API, kubelet and `169.254.169.254` | Timeout |
| Connector | Public address on port 443 and 7844 | Not blocked by the policy |
| Connector | Public address on port 80 | Timeout |
| Another pod in the connector's namespace | The published application | Timeout |
| A pod in another namespace | The published application and the connector's port 2000 | Timeout |

The port for the probes opened only after DNS lookups, which were slow and
partly failed in the lab. It took about 15 to 25 seconds, close to the 30
seconds that the liveness probe allows. The pods also exited because the lab
could not look up Cloudflare's SRV records. The
[Deployment](../kubernetes/cloudflared/deployment.yaml) therefore has a startup
probe that allows two minutes. With only two nodes available, an update left its
extra pod pending while the old pods stayed.

The lab does not cover Arm64, IPv6 or a working tunnel. The cluster test does.

### Cluster on 2026-12-24

[A disposable service](https://github.com/risu729/nebus/pull/280) was published
at [a temporary hostname](https://github.com/risu729/infra/pull/752) behind
Access, for the owner only. Both are removed again. The cluster ran Kubernetes
1.37.4, Cilium 1.20.6 and `cloudflared` 2026.12.2. A browser signed in to Access
and a client without a session made the requests.

| Check | Result |
| --- | --- |
| Connectors | Two on different nodes, `linux_arm64`, four connections each to Osaka |
| DNS and HTTPS | IPv4 and IPv6 addresses, a valid certificate, HTTP redirected to HTTPS |
| No session, or an invented token | 302 to the Access login on every path |
| Signed in | 200 from the application |
| Signed in, but the rule expects another application's token | 403 with an empty body, so the connector refused it |
| IPv6 | The client reached Cloudflare over IPv6, and the connector reached a Service with only an IPv6 address |
| Another pod | [Timeout](https://github.com/risu729/nebus/actions/runs/51650358046) on the IPv4 and the IPv6 Service |
| One connector shut down normally in [one run](https://github.com/risu729/nebus/actions/runs/51653102229) and [a second](https://github.com/risu729/nebus/actions/runs/51655007902), for about six and a half minutes in total | About one request a second, none failed |

A sudden loss of a connector or its node was not tested.

A replaced connector took about three and a half minutes to connect, because the
pods' MTU was too small for QUIC. After [the larger MTU](cluster.md#mtu),
[two replacements](https://github.com/risu729/nebus/actions/runs/51721609908) on
2026-12-25 at 04:08 UTC (13:08 JST) were ready within 5 and 3 seconds, each with
four connections over QUIC. This was without published traffic.
