# Infrastructure (`oci/`)

Status: written, not applied. Nothing exists in OCI yet; the root applies only after
the [bootstrap](bootstrap.md) is done and the owner approves the first plan.

[`oci/`](../oci/) is the OpenTofu root for OCI, run by the
[`OCI` workflow](../.github/workflows/oci.yml) in GitHub Actions. It follows section 1
of [issue 11](https://github.com/risu729/nebus/issues/11) and
[ADR 0001](adr/0001-talos-on-oci-with-omni.md).

## How it runs

- Region `ap-osaka-1`, the tenancy's home region. Everything is created in
  compartment `nebus`, whose quotas allow only A1 compute (4 OCPU, 24 GB).
- State: R2 bucket `nebus-tfstate` of Cloudflare account `risu`, key
  `oci/terraform.tfstate`, through the `s3` backend with a lock object next to it
  (`use_lockfile`). OpenTofu encrypts the state and saved plans with a key derived from
  a passphrase (`pbkdf2`, `aes_gcm`, enforced). The bucket, its tokens and the
  passphrase are made by hand outside any root
  ([bootstrap step 8](bootstrap.md#8-state-bucket-and-github-environments)), so no
  root manages its own state.
- PRs that touch `oci/` (or the workflow, `mise.toml` or `mise.lock`) get a plan in
  GitHub environment `oci-plan`: R2 token `nebus-tfstate-read`, which cannot write, so
  the plan runs with `-lock=false`, and the API key of IAM user `nebus-terraform-read`,
  whose group may only read compartment `nebus`. Code in a PR can read these secrets,
  so none of them can change the state or OCI.
- A merge to `main` plans and applies in environment `oci-apply`, which only `main` can
  use: R2 token `nebus-tfstate-write` and the API key of `nebus-terraform`, whose group
  may manage only inside compartment `nebus`
  ([bootstrap step 5](bootstrap.md#5-iam-user-group-and-policy)). Applies queue and are
  never cancelled. The apply is automatic (owner decision 2026-12-09 13:27 UTC (22:27
  JST)). An agent merges an `oci/` PR only after the owner approved its scope and its
  plan shows exactly that change; a plan that replaces an instance is never merged
  without the owner. Renovate never automerges `oci/`
  ([development](development.md#updating-dependencies)).
- Variables come from the job's environment as `TF_VAR_` variables: `tenancy_ocid`,
  `user_ocid`, `fingerprint` and `compartment_ocid` (environment variables), and
  `private_key` and `state_passphrase` (environment secrets). `private_key` is
  ephemeral, so it never reaches the state or a saved plan.
- The repository and its Actions logs are public. The jobs discard OpenTofu's standard
  output, which carries attribute values, and write only a table of the changed
  resources' addresses and actions to the job summary
  ([`plan-summary.sh`](../.github/scripts/plan-summary.sh)). Errors still reach the log.

## Emergency apply

If GitHub Actions is unavailable or the workflow itself is broken, the owner can run
the same root from their PC with the same state:

```sh
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...   # Bitwarden: nebus tfstate R2 write
export TF_VAR_state_passphrase=...                       # Bitwarden: nebus tfstate passphrase
export TF_VAR_tenancy_ocid=... TF_VAR_user_ocid=... TF_VAR_fingerprint=... TF_VAR_compartment_ocid=...
export TF_VAR_private_key="$(cat <key of nebus-terraform>)"
mise exec -- tofu -chdir=oci init -lockfile=readonly
mise exec -- tofu -chdir=oci plan -out=tfplan
mise exec -- tofu -chdir=oci apply tfplan
```

The OCIDs and the fingerprint are the `oci-apply` environment's variables. The private
key of `nebus-terraform` is not kept anywhere but GitHub: add a new API key to the user
for this (bootstrap step 6), and delete it afterwards. Nothing in this path depends on
a Terraform root, so a broken root or workflow cannot lock the owner out of the state.

## Order

Phase 2 takes two merges, because the workflow does not convert images:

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

None yet. After the first apply, record here the workflow run, the resources it created,
and a check that the default security list has no rules.
