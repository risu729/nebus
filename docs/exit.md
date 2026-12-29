# Internet exit

A Cloudflare One Client that selects the virtual network `nebus-exit` reaches
the internet from this cluster in OCI Osaka, over IPv4 and IPv6: client →
Cloudflare → one `cloudflared` pod → the internet. A client on `tamia-exit` uses
it for IPv6 only, because tamia has no IPv6 egress. On 2026-12-25 at 05:55 UTC
(14:55 JST) the owner approved creating it, after
[deferring it on 2026-12-20](https://github.com/risu729/nebus/issues/158).

[infra](https://github.com/risu729/infra/blob/main/docs/network-adoption.md#nebus-exit-virtual-network)
owns the tunnel, the virtual network and its routes, and says which traffic
keeps using tamia. This repository runs the
[connector](../kubernetes/exit/deployment.yaml). The
[application tunnel](tunnel.md) is separate: its connector reaches applications
and few internet ports, and this one reaches the whole internet and no
application.

## Address

There is one connector, so all traffic leaves from the public addresses of the
node that runs it. They change when the pod moves to another node. Never put
them on an allowlist. An update stops the old pod before the new one starts.
When a node is drained or lost, two pods can run for a short time. Either way,
open connections drop. While no connector runs, clients on `nebus-exit` have no
internet connection and must select another network, and clients on `tamia-exit`
have IPv4 only. Nothing switches them.

## Isolation

`cloudflared` connects to any address that a client asks for, so a client
reaches whatever the pod may reach. The [policy](../kubernetes/exit/policy.yaml)
therefore allows only public addresses, on any port and protocol. It allows no
private, link-local, special-use or VCN address, no node, no Kubernetes API and
no application. That includes the cluster's DNS, so the pod uses public
resolvers. Only Kubelet's probes may connect to the pod. The
[check](../.github/scripts/check-cloudflared.js) tests sample addresses.

No network policy covers a connection from the pod to its own address, where
`cloudflared` serves its metrics and diagnostics. The Gateway rule
`private_addresses` in
[infra](https://github.com/risu729/infra/blob/main/cloudflare/network-routing.tf)
blocks private addresses: a TCP connection may still open, but Gateway closes it
before any data passes.

The pod has no API token and no Linux capability. `ping` through the exit needs
none either: `cloudflared` uses
[unprivileged ICMP sockets](https://github.com/cloudflare/cloudflared/blob/2026.12.2/ingress/icmp_linux.go),
and containerd
[allows them by default](https://github.com/containerd/containerd/blob/v2.3.8/internal/cri/config/config_unix.go).

The CPU request is small on purpose. When a node is busy, etcd and the API
server come before the exit.

## The token

The connector uses the token of its own tunnel, stored in
`kubernetes/exit/token.sops.yaml`. It is made, rotated and revoked like
[the application tunnel's token](tunnel.md#the-token). In the infra workflow,
choose `nebus-exit`.

## Turn it off

Switch clients on `nebus-exit` to another virtual network first, and remove the
IPv6 route of `tamia-exit` in infra. Then remove `exit.yaml` from the
[cluster root](../kubernetes/clusters/nebus/kustomization.yaml) and
`token.sops.yaml` from the
[exit's resources](../kubernetes/exit/kustomization.yaml) in one PR. Flux
deletes the namespace.

## Verification

On 2026-12-25
[the Flux check](https://github.com/risu729/nebus/actions/runs/51745918435)
passed with one healthy connector, and the owner's Windows PC checked both
virtual networks:

| Check | `nebus-exit`, 07:20 UTC (16:20 JST) | `tamia-exit`, 07:50 UTC (16:50 JST) |
| --- | --- | --- |
| IPv4 leaves from | Oracle, Osaka | Home connection |
| IPv6 leaves from | Oracle, Osaka | Oracle, Osaka |
| 25 MB download, once | 174 Mbps over IPv4, 184 Mbps over IPv6 | 63 Mbps over IPv4, 174 Mbps over IPv6 |
| HTTP/3 in Chrome | Works | Not tested |
| `ping` over both families | Works | Works |
| Cluster addresses, and the node's public IPv6 address on port 6443 | Time out | Time out |
| tamia's SSH port | Answers | Answers |

These checks do not show whether the Gateway rule or the network policy stopped
a connection. What happens when the pod moves or stops was not tested.
