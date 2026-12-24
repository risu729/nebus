# Application tunnel

HTTP traffic from the internet enters through the Cloudflare tunnel `nebus`:
Cloudflare → two `cloudflared` pods → the application's Service. The tunnel
connects outbound, so
[OCI accepts no inbound traffic](infrastructure.md#network). The
[outbound exit](https://github.com/risu729/nebus/issues/158) uses a separate
tunnel.

**Not active yet.** The tunnel and its [token](#the-token) do not exist, and
Flux does not deploy the connector. Follow
[the tunnel issue](https://github.com/risu729/nebus/issues/196).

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
connector for this tunnel and receive its traffic. The owner encrypts it once
for [the cluster key](bootstrap.md#10-age-key-pair). No agent or workflow reads
it.

1. In the Cloudflare dashboard, open the tunnel `nebus`. Copy the install
   command for Docker, which is one line and contains the token.

2. From the repository root, run the
   [helper](../.github/scripts/encrypt-tunnel.js) and paste the command at the
   prompt. Nothing is shown while pasting. The helper takes the token out of the
   command. It refuses an incomplete token and one from another tunnel.

   ```sh
   mise exec -- bun .github/scripts/encrypt-tunnel.js TUNNEL_ID
   ```

3. Commit `kubernetes/cloudflared/token.sops.yaml`. Add it to the
   [resources](../kubernetes/cloudflared/kustomization.yaml) and add
   [`cloudflared.yaml`](../kubernetes/clusters/nebus/cloudflared.yaml) to the
   [cluster root](../kubernetes/clusters/nebus/kustomization.yaml) in the same
   change. The [check](../.github/scripts/check-cloudflared.js) rejects one
   without the other.

To rotate the token, refresh it in Cloudflare, run the helper with `--rotate`,
merge the new file and restart the Deployment. Connected pods keep running, but
the old token
[cannot open new connections](https://developers.cloudflare.com/tunnel/reference/tunnel-tokens/).
A pod that restarts before the new token arrives stays down, so prepare the new
file and merge it soon. After a leak, also disconnect the existing connectors in
Cloudflare. That takes the applications offline until the new token is deployed.

## Availability

The two pods always run on different nodes, and a drain evicts one at a time.
Each keeps its own connections to Cloudflare, so one pod is enough to serve
traffic. Readiness fails while a pod has no connection. Liveness does not, so
losing Cloudflare does not restart a running pod. A pod that starts while DNS is
unavailable exits and is retried.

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

The lab does not cover Arm64, IPv6 or a working tunnel.
