# Internet exit

A Cloudflare One Client that selects the virtual network `nebus-exit` reaches
the internet from this cluster in OCI Osaka, over IPv4 and IPv6: client →
Cloudflare → one `cloudflared` pod → the internet. On 2026-12-25 at 05:55 UTC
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
them on an allowlist. An update or a drain stops the old pod before the new one
starts, which drops open connections. While no connector runs, clients on this
network have no internet connection and must select another one. Nothing
switches them.

## Isolation

The [policy](../kubernetes/exit/policy.yaml) allows cluster DNS and any port and
protocol of a public address. It allows no private, link-local, special-use or
VCN address, no node, no Kubernetes API and no application. Only Kubelet's
probes may connect to the pod. The
[check](../.github/scripts/check-cloudflared.js) tests sample addresses against
it.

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

Switch clients back to their previous virtual network first. Then remove
`exit.yaml` from the
[cluster root](../kubernetes/clusters/nebus/kustomization.yaml) and
`token.sops.yaml` from the
[exit's resources](../kubernetes/exit/kustomization.yaml) in one PR. Flux
deletes the namespace.
