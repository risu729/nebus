# Infrastructure (`oci/`)

Status: written, not applied. Nothing exists in OCI yet; the root applies only after
the [bootstrap](bootstrap.md) is done and the owner approves the first plan.

[`oci/`](../oci/) is the Terraform root for OCI, run by HCP Terraform workspace `nebus`
(organization `risu729`). It follows section 1 of
[issue 11](https://github.com/risu729/nebus/issues/11) and
[ADR 0001](adr/0001-talos-on-oci-with-omni.md).

## How it runs

- Region `ap-osaka-1`, the tenancy's home region. Everything is created in
  compartment `nebus`, whose quotas allow only A1 compute (4 OCPU, 24 GB).
- The provider signs in as IAM user `nebus-terraform` with an API key. Its group may
  act only inside compartment `nebus`
  ([bootstrap step 5](bootstrap.md#5-iam-user-group-and-policy)).
- Variables come from the workspace: `tenancy_ocid`, `user_ocid`, `fingerprint`,
  `compartment_ocid`, and `private_key`, which is sensitive and ephemeral, so it never
  reaches the state or a saved plan.
- PRs that touch `oci/` get a speculative plan. A merge to `main` applies automatically
  (owner decision 2026-12-09 13:27 UTC (22:27 JST)). An agent merges an `oci/` PR only
  after the owner approved its scope and its plan shows exactly that change; a plan that
  replaces an instance is never merged without the owner. Renovate never automerges
  `oci/` ([development](development.md#updating-dependencies)).

## Order

Phase 2 takes two merges, because HCP runs cannot convert images:

1. Network and the image bucket (this root today).
2. After an agent converts Image Factory's `oracle-arm64` image to a stream-optimized
   VMDK and the owner uploads it to bucket `nebus-images`: the image import
   (`oci_core_image`, `oci_core_shape_management`) and the three A1 instances, with
   the Omni join config as user data.

## Network

| Resource | What it is |
| --- | --- |
| `oci_core_vcn.nebus` | VCN `nebus`, `10.0.0.0/16`, IPv4 only |
| `oci_core_internet_gateway.nebus` | Internet gateway for outbound traffic |
| `oci_core_default_route_table.nebus` | The VCN's default route table: `0.0.0.0/0` to the internet gateway |
| `oci_core_default_security_list.nebus` | The VCN's default security list, emptied |
| `oci_core_subnet.nodes` | Regional public subnet `nodes`, `10.0.0.0/24`, with the default route table and security list |
| `oci_core_network_security_group.nodes` | NSG `nodes` for the instances |
| `oci_core_network_security_group_security_rule.nodes_ingress_vcn` | Ingress: all protocols from `10.0.0.0/16` |
| `oci_core_network_security_group_security_rule.nodes_egress_all` | Egress: all protocols to `0.0.0.0/0` |

Nothing accepts connections from the internet. Nodes reach Omni over TCP 443 and UDP
51820, and `cloudflared` reaches Cloudflare, all outbound. The NSG's rules are
stateful, so replies come back in. A new VCN's default security list allows SSH from
anywhere and some ICMP; the empty `oci_core_default_security_list` removes those
rules, and the NSG holds the rules that remain. There is no NAT gateway: each node's
ephemeral public IPv4 address is used for its outbound traffic only.

IPv6 and DNS labels are left out. IPv6 is decided with the later exit VM (section 8 of
[issue 11](https://github.com/risu729/nebus/issues/11)); a VCN can get it without being
recreated. A DNS label can be set only when a VCN or subnet is created, and nothing in
the design resolves nodes by VCN hostname: Talos uses OCI's resolver at
`169.254.169.254` for outside names.

OCI deletes the default route table and security list only with the VCN. Removing
`oci_core_default_route_table.nebus` or `oci_core_default_security_list.nebus` from the
configuration does not delete them: the provider empties them instead. For the route
table that removes the default route, and the nodes lose their way to Omni and
Cloudflare.

## Image bucket

`oci_objectstorage_bucket.images` is bucket `nebus-images` in the tenancy's Object
Storage namespace (`data.oci_objectstorage_namespace.this`), with the provider's
defaults: private, Standard tier, no versioning. It holds one Talos image of about
1 GB, inside the 10 GB of Standard storage that is free for this Pay As You Go tenancy.

## Verification

None yet. After the first apply, record here the HCP run, the resources it created,
and a check that the default security list has no rules.
