# Infrastructure (`oci/`)

The network, image bucket, Talos image and three nodes have been provisioned.
See [verification](#verification) for the rollout and
[cluster verification](cluster.md#verification) for the Omni sync.

[`oci/`](../oci/) is the OpenTofu root for OCI, run by the
[`CI` workflow](../.github/workflows/ci.yml) for PRs and the
[`OCI` workflow](../.github/workflows/oci.yml) in GitHub Actions. It follows
section 1 of [issue 11](https://github.com/risu729/nebus/issues/11) and
[ADR 0001](adr/0001-talos-on-oci-with-omni.md).

## How it runs

- Region `ap-osaka-1`, the tenancy's home region. Everything is created in
  compartment `nebus`, whose quotas allow only A1 compute (4 OCPU, 24 GB).
- State: R2 bucket `nebus-tfstate` of Cloudflare account `risu`, key
  `oci/terraform.tfstate`, through the `s3` backend with a lock object next to
  it (`use_lockfile`). OpenTofu encrypts the state and saved plans with a key
  derived from a passphrase (`pbkdf2`, `aes_gcm`, enforced). The bucket, its
  tokens and the passphrase are made by hand outside any root
  ([bootstrap step 8](bootstrap.md#8-state-bucket-and-github-environments)), so
  no root manages its own state.
- PRs that touch `oci/` (or the CI or OCI workflow, OCI scripts, `mise.toml` or
  `mise.lock`) require a successful preview in GitHub environment `oci-plan`: R2
  token `nebus-tfstate-read`, which cannot write, so the plan runs with
  `-lock=false`, and the API key of IAM user `nebus-terraform-read`, whose group
  may only read compartment `nebus`. Code in a PR can read these secrets, so
  none of them can change the state or OCI.
- A merge to `main` changing `oci/` plans and applies in environment
  `oci-apply`, which only `main` can use: R2 token `nebus-tfstate-write` and the
  API key of `nebus-terraform`, whose group may manage only inside compartment
  `nebus` ([bootstrap step 5](bootstrap.md#5-iam-user-group-and-policy)). Active
  applies serialize. A newer run can supersede a pending run. The apply is
  automatic (owner decision 2026-12-09 13:27 UTC (22:27 JST)). An agent merges
  an `oci/` PR only after the owner approved its scope and its plan shows
  exactly that change; a plan that replaces an instance is never merged without
  the owner. Renovate never automerges `oci/`
  ([development](development.md#updating-dependencies)).
- Variables come from the job's environment as `TF_VAR_` variables:
  `tenancy_ocid`, `user_ocid`, `fingerprint` and `compartment_ocid` (environment
  variables), and `private_key` and `state_passphrase` (environment secrets).
  `private_key` is ephemeral, so it never reaches the state or a saved plan.
- `omni_join_config`, the nodes' user data, comes from secret `OMNI_JOIN_CONFIG`
  of `oci-apply` only. PR plans pass a placeholder, so no branch can read the
  join token (owner decision 2026-12-10 11:21 UTC (20:21 JST)); the instances
  ignore metadata changes, so the placeholder plans the same actions. The value
  is in the encrypted state.
- The public log records only addresses and action lists in JSON. Raw plans,
  attribute values and provider diagnostics stay off the log. Plan files are
  local to the job. The state passphrase lets PR code decrypt state, so review
  all code and tools that can execute with plan credentials.

### Apply policy

The [CLI script](../.github/scripts/oci.sh) previews PRs and makes a fresh saved
plan with the real inputs on main. Review the intended configuration and expect
a normal apply to reconcile external drift. A computed refresh between runs is
fine. No cross-run equality check is made. A push affecting only tools or
workflow code does not apply.

The [plan check](../.github/scripts/oci-plan.jq) stops automatic apply for
deletion, replacement, forgetting or an unknown operation. For an approved
destructive change, isolate one operation in the PR. After reviewing the blocked
main run and confirming the owner's approval of that exact scope, dispatch OCI
on main with its current full `expected_sha`, the resource `address` and
`operation` (`delete`, `replace` or `forget`). Only the owner account can
dispatch this exception. It replans and allows only that single write. A
different action, extra write, stale main or rerun cannot use the exception. If
the plan is unexpected, investigate and correct it first. If a newer main commit
overtakes a push, review current main and dispatch `reconcile` with its SHA and
no address to retry the ordinary push policy. Continue to obtain approval for
new spending and permission or credential expansion.

## Emergency apply

If GitHub Actions is unavailable or the workflow itself is broken, the owner can
run the same root from their PC with the same state. For a launch, use the
[temporary token procedure](bootstrap.md#new-nodes-and-rebuilds) and its
`name` below. If Actions is down, use the config locally and update the
environment secret before the next automated launch. For a plan with no
launch, a nonempty placeholder suffices. Stop if it plans a new instance.

```sh
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...   # a new R2 token, see below
export TF_VAR_state_passphrase=...                       # Bitwarden: nebus tfstate passphrase
export TF_VAR_tenancy_ocid=... TF_VAR_user_ocid=... TF_VAR_fingerprint=... TF_VAR_compartment_ocid=...
export TF_VAR_private_key="$(cat <key of nebus-terraform>)"
# For a launch only. Otherwise set TF_VAR_omni_join_config to a placeholder.
TF_VAR_omni_join_config=$(omnictl jointoken machine-config --token-name "${name:?}") || exit 1
export TF_VAR_omni_join_config
mise exec -- tofu -chdir=oci init -lockfile=readonly
mise exec -- tofu -chdir=oci plan -out=tfplan
```

Review the saved plan privately against the approved scope. If any instance
will launch, verify the plan used a fresh config and the token is still active.
If it used a placeholder, regenerate the plan with the fresh config first.
Apply only the reviewed plan:

```sh
mise exec -- tofu -chdir=oci apply tfplan
```

The OCIDs and the fingerprint are the `oci-apply` environment's variables. The
R2 tokens and the private key of `nebus-terraform` are not kept anywhere but
GitHub: create an R2 Account API token with Object Read & Write on
`nebus-tfstate` only (bootstrap step 8, item 2) and add a new API key to the
user (bootstrap step 6) for this, and delete both afterwards. Nothing in this
path depends on a Terraform root, so a broken root or workflow cannot lock the
owner out of the state.

## Order

Phase 2 takes two merges, because the workflow does not convert images:

1. Network and the image bucket: applied 2026-12-10.
2. After the Talos image is in bucket `nebus-images` ([below](#talos-image)):
   the image import (`oci_core_image`, `oci_core_shape_management`) and the
   three A1 instances, with the Omni join config as user data.

## Network

| Resource | What it is |
| --- | --- |
| `oci_core_vcn.nebus` | VCN `nebus`, `10.0.0.0/16` and an Oracle-allocated IPv6 `/56` |
| `oci_core_internet_gateway.nebus` | Internet gateway for outbound traffic |
| `oci_core_default_route_table.nebus` | The VCN's default route table: `0.0.0.0/0` and `::/0` to the internet gateway |
| `oci_core_default_security_list.nebus` | The VCN's default security list, emptied |
| `oci_core_subnet.nodes` | Regional public subnet `nodes`, `10.0.0.0/24` and the first IPv6 `/64` of the VCN's `/56`, with the default route table and security list |
| `oci_core_network_security_group.nodes` | NSG `nodes` for the instances |
| `oci_core_network_security_group_security_rule.nodes_ingress_vcn` | Ingress: all protocols from `10.0.0.0/16` |
| `oci_core_network_security_group_security_rule.nodes_ingress_vcn_ipv6` | Ingress: all protocols from the VCN's IPv6 `/56` |
| `oci_core_network_security_group_security_rule.nodes_ingress_icmpv6_too_big` | Ingress: ICMPv6 type 2 code 0 (Packet Too Big) from `::/0` |
| `oci_core_network_security_group_security_rule.nodes_egress_all` | Egress: all protocols to `0.0.0.0/0` |
| `oci_core_network_security_group_security_rule.nodes_egress_all_ipv6` | Egress: all protocols to `::/0` |

Nothing accepts connections from the internet. Nodes reach Omni over TCP 443 and
UDP 51820, and `cloudflared` reaches Cloudflare, all outbound. The NSG's rules
are stateful, so replies come back in. A new VCN's default security list allows
SSH from anywhere and some ICMP; the empty `oci_core_default_security_list`
removes those rules, and the NSG holds the rules that remain. There is no NAT
gateway: each node's ephemeral public IPv4 address is used for its outbound
traffic only.

The network becomes dual-stack (owner, 2026-12-12 02:17 UTC (11:17 JST): IPv6
regardless of the exit), in two changes, because a plan cannot know the VCN's
IPv6 prefix before it is added (`oci_core_vcn.ipv6cidr_blocks` stays `[]` in the
plan of the update that enables it):

1. The VCN gets an Oracle-allocated `/56` (`is_ipv6enabled`), in place
   ([PR 100](https://github.com/risu729/nebus/pull/100)). OCI cannot remove IPv6
   from a VCN again
   ([OCI IPv6 docs](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/ipv6.htm)).
   OCI allocated `2603:c023:1f:8900::/56` (the console showed it at 02:49 UTC
   (11:49 JST) on 2026-12-12), but the apply failed while waiting for the work
   request (`404-NotAuthorizedOrNotFound` on `GetWorkRequest`), so the state
   kept the old values. A rerun then failed with `400-InvalidParameter`
   (`already allocated`): the provider never reads
   `is_oracle_gua_allocation_enabled` back from OCI, so the value set in the
   configuration called `AddIpv6VcnCidr` again. The attribute is unset now; the
   provider allocates an Oracle prefix when it is unset.
2. Subnet `nodes` gets the first `/64` of it, the route table `::/0`, the NSG
   IPv6 rules, and each node one IPv6 address on its VNIC ([Nodes](#nodes),
   [PR 103](https://github.com/risu729/nebus/pull/103)). The first apply failed
   the same way on the subnet's work request, and one rerun finished it
   ([run 48923400415](https://github.com/risu729/nebus/actions/runs/48923400415)).
   The three nodes were rebooted from OCI (soft reset) at 03:15 UTC (12:15 JST)
   on 2026-12-12. By 03:17 UTC Omni's `MachineStatus` of each node listed its
   address (nebus-1 `2603:c023:1f:8900:0:20f0:3d2:2b9/128`, nebus-2
   `2603:c023:1f:8900:0:934b:7af7:5919/128`, nebus-3
   `2603:c023:1f:8900:0:c0d4:403f:7e7/128`) and an IPv6 default gateway, and
   each was back in Maintenance and connected.

Both `404-NotAuthorizedOrNotFound` errors came from the provider polling a
networking work request that had succeeded: the owner's Cloud Shell showed the
subnet's `SUBNET_IPV6_CIDRS_ADD` work request in compartment `nebus` as
`SUCCEEDED`. Oracle's policy reference says `GetWorkRequest` inherits the
permissions of the operation that spawned it, which
`manage virtual-network-family` already grants, and that `inspect work-requests`
adds only `ListWorkRequests`
([Details for the Core Services](https://docs.oracle.com/iaas/Content/Identity/Reference/corepolicyreference.htm)).
So no policy change is known to fix it, and none was made. If an apply fails
this way, check the resource in OCI and rerun the apply once.

Each node's IPv6 address is a global unicast address that OCI routes directly,
without NAT. The NSG lets nothing in from outside the VCN except ICMPv6 Packet
Too Big: routers on the path send it for path MTU discovery, so it is not a
reply that the stateful rules let in, and OCI's default security list for an
IPv6 VCN has the same rule.

DNS labels are left out. A DNS label can be set only when a VCN or subnet is
created, and nothing in the design resolves nodes by VCN hostname: Talos uses
OCI's resolver at `169.254.169.254` for outside names.

OCI deletes the default route table and security list only with the VCN.
Removing `oci_core_default_route_table.nebus` or
`oci_core_default_security_list.nebus` from the configuration does not delete
them: the provider empties them instead. For the route table that removes the
default route, and the nodes lose their way to Omni and Cloudflare.

## Image bucket

`oci_objectstorage_bucket.images` is bucket `nebus-images` in the tenancy's
Object Storage namespace (`data.oci_objectstorage_namespace.this`), with the
provider's defaults: private, Standard tier, no versioning. It holds one Talos
image of about 108 MB, inside the 10 GB of Standard storage that is free for
this Pay As You Go tenancy.

## Talos image

| | |
| --- | --- |
| Source | Image Factory `oracle-arm64.qcow2`, Talos `v1.14.8`, default schematic `376567988ad370138ad8b2698212367b8edcb69b5fd68c80be1f2ec7d603b4ba` (`customization: {}`, no extensions) |
| qcow2 SHA-256 | `d1bbb604e2f145bbfc96d564202e225bbfa255a36ed54cc9a79f32549b3b017c` (107,118,592 bytes) |
| Object | `nebus-images/talos-v1.14.8-oracle-arm64-uefi.oci`, 106,333,734 bytes, SHA-256 `6299bf828e4147bd3760e21709852a9740358224ec796bba03700aff3420c45f` (also in `opc-meta-sha256`): `tar zcf` of the same qcow2 (checksum above, downloaded again) and an `image_metadata.json` copied from Talos's [v1.12 Oracle guide](https://docs.siderolabs.com/talos/v1.12/platform-specific-installations/cloud-platforms/oracle) with `operatingSystemVersion` set to `v1.14.8` (firmware `UEFI_64`, paravirtualized launch options, shape `VM.Standard.A1.Flex`). Uploaded 2026-12-11 16:43 UTC (01:43 JST on 12-12) by an agent from the owner's Cloud Shell with `oci os object put` |

`oci_core_image.talos_uefi` imports the object, and
`oci_core_shape_management.talos_uefi_a1` adds `VM.Standard.A1.Flex` to its
shapes. Talos's
[v1.14 Oracle guide](https://docs.siderolabs.com/talos/v1.14/platform-specific-installations/cloud-platforms/oracle)
says the qcow2 does not boot on OCI and recommends a stream-optimized VMDK
imported with the default `BIOS` firmware. On A1 that did not hold: nodes
launched from such an image (`talos-v1.14.8-oracle-arm64.vmdk`, removed
2026-12-12) never booted, and the qcow2 in this archive with `UEFI_64` boots
(Verification below). OCI rejects a firmware override in an instance's launch
options, so a node gets `UEFI_64` only from an image whose firmware is
`UEFI_64`. Omni upgrades Talos in place, so a new image is needed only for a new
node of a much newer Talos: build and upload the archive the same way under a
new object name, and change the object name and version in
[`images.tf`](../oci/images.tf).

Changing an instance's `source_id` replaces its boot volume in place and keeps
its firmware, so `source_id` is ignored. A node moves to a new image or size by
the relaunch below.

## Nodes

| Instance | OCPU | Memory |
| --- | --- | --- |
| `oci_core_instance.talos["nebus-1"]` | 2 | 8 GB |
| `oci_core_instance.talos["nebus-2"]` | 1 | 8 GB |
| `oci_core_instance.talos["nebus-3"]` | 1 | 8 GB |

This is the design's 2/1/1 OCPU and 8 GB each
([ADR 0001](adr/0001-talos-on-oci-with-omni.md)). The first nodes started
smaller, because ap-osaka-1 answered every launch at that size with
`Out of host capacity` for hours (owner, 2026-12-10 14:47 UTC (23:47 JST): ask
for less and grow step by step).

A running node is not resized or changed in place. New nodes are launched next
to the old ones, and the old ones are terminated only after the new ones run, so
a launch that hits host capacity costs nothing (owner, 2026-12-12 01:33 UTC
(10:33 JST)):

1. Raise the A1 quota in policy `nebus-compute`
   ([bootstrap step 2](bootstrap.md#2-oci-compartment-and-quotas)) so both sets
   fit, for example to 8 OCPU and 48 GB.
2. A PR moves the current resource block to `oci/legacy-nodes.tf` under its old
   address and declares the new nodes in [`instances.tf`](../oci/instances.tf)
   under another address. Its plan creates only the new nodes. Before merging,
   [issue a short-lived token and update `OMNI_JOIN_CONFIG`](bootstrap.md#new-nodes-and-rebuilds).
   The merge triggers the launch. A later secret update cannot repair user
   data on a running instance.
3. Once the new nodes show in Omni, a PR deletes `legacy-nodes.tf`, which
   terminates the old nodes, and the old machines are removed from Omni.
4. Set the quota back to 4 OCPU and 24 GB.

The overlap runs past the free allowance of 4 OCPU and 24 GB and is billed for
as long as it lasts.

Talos's control-plane minimum is 2 cores
([system requirements](https://docs.siderolabs.com/talos/v1.14/getting-started/system-requirements)),
and an A1 OCPU is one core, so only `nebus-1` meets it. All three are control
planes all the same (owner, 2026-12-12 03:24 UTC (12:24 JST)); the load test of
[cluster](cluster.md#control-planes) checks that one core is enough.

All are `VM.Standard.A1.Flex` in the region's single availability domain, with a
50 GB boot volume (the OCI minimum), a VNIC in subnet `nodes` with NSG `nodes`
and an ephemeral public IPv4, and the legacy metadata endpoints off. At the
target that is 4 OCPU, 24 GB and 150 GB of block storage, inside the free
allowance and the compartment quota.

Each node's VNIC gets one IPv6 address through `oci_core_ipv6.talos`, a resource
of its own because `create_vnic_details.assign_ipv6ip` forces a new instance
(oracle/oci v9.16.0, `core_instance_resource.go`). Talos's Oracle platform reads
the VNIC's IPv6 subnet and router from the instance metadata at boot and runs
DHCPv6 on the interface (`platform/oracle/oracle.go` in Talos v1.14.8), so a
node that was running when its address was assigned uses it only after a reboot.

`metadata.user_data` is the base64 of the Omni join config. OCI cannot change
user data after launch, and a new image would replace the boot volume, so the
instances ignore changes to `metadata` and `source_details[0].source_id`: a new
join token or image reaches only new nodes. Omni decides each node's role in
phase 3.

No node sets a fault domain, so OCI places each where it has capacity, and two
nodes can share one. The nodes were first pinned to `FAULT-DOMAIN-1`, `-2` and
`-3`; every launch still failed for host capacity at 1 OCPU and 6 GB (244
dispatched runs from 2026-12-10 14:55 UTC to 2026-12-11 00:01 UTC (09:01 JST),
one of them a provider download timeout), and the owner chose then to drop the
pinning. Once all three run, check each instance's fault domain. The provider's
`fault_domain` is optional, computed and not force-new, and it sends a change in
`UpdateInstance` (oracle/oci v9.15.0, `core_instance_resource.go`), so spreading
the nodes later changes them in place instead of replacing them; that move may
also need host capacity.

If A1 reports "Out of host capacity", the apply stops with the nodes it could
place. Re-run the workflow on `main` later.

## Verification

The [network preview](https://github.com/risu729/nebus/actions/runs/48525613183)
and
[image and node preview](https://github.com/risu729/nebus/actions/runs/48535998144)
both passed. The
[retry after the quota change](https://github.com/risu729/nebus/actions/runs/48540921726)
and the
[run without fixed fault domains](https://github.com/risu729/nebus/actions/runs/48679297250)
both failed. A passing preview cannot reserve A1 capacity. The rollout below
records the successful placement and the separate boot problem.

- 2026-12-10 11:07 UTC (20:07 JST),
  [OCI run](https://github.com/risu729/nebus/actions/runs/48532109506) for
  [f50d5f6](https://github.com/risu729/nebus/commit/f50d5f6): created the VCN,
  the internet gateway, the default route table and security list, subnet
  `nodes`, NSG `nodes` with its two rules and bucket `nebus-images`. The state
  in R2 (`oci/terraform.tfstate`) holds only `encrypted_data`.
- 2026-12-10 11:33 UTC (20:33 JST),
  [OCI run](https://github.com/risu729/nebus/actions/runs/48536465615) for
  [274c65b](https://github.com/risu729/nebus/commit/274c65b): imported image
  `talos-v1.14.8-oracle-arm64` (state `AVAILABLE`, launch mode and network type
  `PARAVIRTUALIZED`, firmware `BIOS`, `size-in-mbs` 47,694) and made it
  compatible with `VM.Standard.A1.Flex`, next to the x86 shapes OCI lists for
  any imported image. The three instances failed with `400-QuotaExceeded` on
  `standard-a1-core-regional-count`
  ([bootstrap step 2](bootstrap.md#2-oci-compartment-and-quotas)). After the
  quota was fixed,
  [a run at 11:55 UTC (20:55 JST)](https://github.com/risu729/nebus/actions/runs/48540273390)
  failed with `500-InternalError, Out of host capacity` for all three.
- The PR plan of [PR 44](https://github.com/risu729/nebus/pull/44) read
  `oci_identity_availability_domains` for the tenancy with the read-only user,
  which has no tenancy-level grant, so listing availability domains needs none.
- 2026-12-11 12:28 UTC (21:28 JST), after 695 dispatched runs that hit host
  capacity, [a run](https://github.com/risu729/nebus/actions/runs/48782679759)
  created all three nodes (nebus-1 in `FAULT-DOMAIN-3`, nebus-2 and nebus-3 in
  `FAULT-DOMAIN-2`; nebus-1 at 07:32 UTC). None reached Omni: at 16:20 UTC the
  join token `nebus` had been used 0 times, nebus-1's captured serial console
  history was empty (0 bytes), its VNIC had sent 0 bytes since 08:00 UTC, and
  the Console called it unresponsive. They had launched with the image's `BIOS`
  firmware. The tenancy's global image capability schema allows `BIOS` and
  `UEFI_64` (default `UEFI_64`), and the image has no schema of its own, so
  nebus-3 is relaunched with `UEFI_64` (and 2 OCPU, owner 16:30 UTC) to test
  whether firmware is the cause. If it boots, nebus-1 and nebus-2 follow and the
  image's firmware is changed.
- 2026-12-11 16:37 UTC (01:37 JST on 12-12),
  [the run for PR 84](https://github.com/risu729/nebus/actions/runs/48827034762)
  terminated nebus-3 and then failed to launch it with
  `400-InvalidParameter, Overriding Firmware in LaunchOptions is not supported`.
  nebus-3 is launched again from `oci_core_image.talos_uefi`, whose firmware is
  `UEFI_64`.
- 2026-12-11 16:56 UTC (01:56 JST on 12-12),
  [a run](https://github.com/risu729/nebus/actions/runs/48829376835) launched
  nebus-3 from `oci_core_image.talos_uefi` with 2 OCPU (`FAULT-DOMAIN-3`). It
  booted: its serial console showed Talos's maintenance service and the
  SideroLink connection to Omni, and Omni's Machines page listed it as
  connected, in maintenance (Talos `v1.14.8`, `platform:oracle`, 2 cores, 6 GiB,
  `arch:arm64`). So on A1 the image needs `UEFI_64`, against Talos's v1.14
  guide. nebus-1 and nebus-2 are relaunched from the same image (owner, 17:27
  UTC). The plan of a first attempt showed that changing `source_id` updates an
  instance in place (a boot volume replacement, which keeps the firmware), so
  `terraform_data.boot` records each node's image, and a later change replaces
  the node through `replace_triggered_by`.
- 2026-12-11 17:33 UTC (02:33 JST on 12-12),
  [the run for PR 88](https://github.com/risu729/nebus/actions/runs/48837554045)
  created `terraform_data.boot` for the three nodes and changed no instance.
  Then nebus-1 and nebus-2 were set to `uefi`, which replaces them.
- 2026-12-11 17:37 UTC (02:37 JST on 12-12),
  [the run for PR 89](https://github.com/risu729/nebus/actions/runs/48838377379)
  relaunched nebus-1 and nebus-2 from `oci_core_image.talos_uefi` on the first
  try. By 17:42 UTC Omni's Machines page listed all three nodes as connected, in
  maintenance (Talos `v1.14.8`, `arch:arm64`; nebus-1 and nebus-2 with 1 core,
  nebus-3 with 2, 6 GiB each). None is in a cluster yet.
- 2026-12-12 01:35 UTC (10:35 JST), with the owner's approval (01:33 UTC), an
  agent raised the A1 quota in `nebus-compute` from 4 OCPU and 24 GB to 8 OCPU
  and 48 GB from the owner's Cloud Shell (`oci limits quota update`), for the
  relaunch at 2/1/1 OCPU and 8 GB. The tenancy's A1 limits are 250 cores and
  1,666 GB in `AP-OSAKA-1-AD-1`.
- 2026-12-12 01:40 UTC (10:40 JST),
  [the run for PR 92](https://github.com/risu729/nebus/actions/runs/48914311836)
  launched `oci_core_instance.talos` (nebus-1 2 OCPU, nebus-2 and nebus-3 1
  OCPU, 8 GB each) on the first try, next to the old nodes. By 01:45 UTC Omni
  listed six machines, all connected and in maintenance: the three new ones with
  8 GiB and the three old ones with 6 GiB. The next PR deleted
  `oci/legacy-nodes.tf`, terminating the old ones.
- 2026-12-12 01:49 UTC (10:49 JST),
  [the run for PR 93](https://github.com/risu729/nebus/actions/runs/48915066401)
  terminated the old nodes; only the three new ones were left running (nebus-1 2
  OCPU, nebus-2 and nebus-3 1 OCPU, 8 GB each). At 01:49 UTC the agent set the
  A1 quota in `nebus-compute` back to 4 OCPU and 24 GB, and at about 01:52 UTC
  deleted the three old machines (6 GiB) from Omni's Machines page, leaving the
  three new ones.
- 2026-12-12 (owner, 01:56 UTC (10:56 JST)): the unused BIOS image
  `oci_core_image.talos` and its shape entry were removed from the
  configuration, and the VMDK object `talos-v1.14.8-oracle-arm64.vmdk`
  (108,402,176 bytes, SHA-256
  `b3577bd17540835344f8bb8d7e405a0153ff8355491189fa3bc98a5029bc956a`, uploaded
  2026-12-10 through a write-only pre-authenticated request) was deleted from
  `nebus-images`.
- The initial verification left the default security list unchecked. See the
  [network readback](#network-readback) for the independent check and its
  evidence.

## Network readback

Run [OCI network check](../.github/workflows/network-check.yml) from `main`
after a network or machine change. It also runs when the check itself changes.
The [data-only root](../checks/network/main.tf) shares the provider, version
constraint and lock with `oci/` through relative symlinks. It uses the
`oci-plan` read-only identity and reads OCI directly without the R2 backend,
join config or apply credentials. Only the three boolean results are public.

It checks that the default security list has no ingress or egress rules,
that the nodes subnet uses just that list, and that exactly three distinct
instances in the compartment each have one attached primary VNIC in that
subnet and only the nodes NSG. The NSG must allow exactly the three stateful
ingress rules in [Network](#network). Investigate any mismatch in OCI before
changing the configuration. Record results in the
[bootstrap audit](https://github.com/risu729/nebus/issues/193).
