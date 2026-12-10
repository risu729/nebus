# nebus

Personal Kubernetes cluster on Oracle Cloud Infrastructure (OCI).

The repository holds its development tooling and the first part of the OCI
infrastructure in [`oci/`](oci/) (network and image bucket, not applied yet); no
cluster or application configuration exists yet. Talos Linux runs on OCI managed by
Omni, with infrastructure in Terraform
([ADR 0001](docs/adr/0001-talos-on-oci-with-omni.md)); the rest of the design is
proposed in [issue 11](https://github.com/risu729/nebus/issues/11).

[`hosts/tamia/`](hosts/tamia/) is the NixOS configuration of the home server tamia
([ADR 0002](docs/adr/0002-tamia-on-nixos.md), [runbook](docs/tamia.md)), not installed
yet.

Start with [the documentation index](docs/README.md) and
[the development guide](docs/development.md).
