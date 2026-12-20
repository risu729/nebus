# nebus

Personal Kubernetes cluster on Oracle Cloud Infrastructure (OCI).

OpenTofu provisions [the OCI resources](oci/). Omni manages three Talos control
planes with dual-stack Cilium from the
[cluster template](omni/cluster-template.yaml).
[Flux](docs/flux.md) reconciles [the cluster root](kubernetes/clusters/nebus/)
from main. See
[cluster progress](docs/README.md#cluster-progress) for verification and open
work.

[`hosts/tamia/`](hosts/tamia/) is the NixOS configuration of the home server
tamia ([ADR 0002](docs/adr/0002-tamia-on-nixos.md), [runbook](docs/tamia.md)).

Start with [the documentation index](docs/README.md) and
[the development guide](docs/development.md).
