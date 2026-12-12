# Three A1 nodes in ap-osaka-1's single availability domain, at 2/1/1 OCPU and 8 GB each
# (ADR 0001). No fault domain is set, so OCI places each where it has capacity (owner,
# 2026-12-11 00:01 UTC (09:01 JST)). Each boots Talos from the UEFI_64 image
# (images.tf) with the Omni join config as user data and connects out to Omni; nothing
# listens on the internet.
#
# A running node is not changed in place: new nodes are launched first and the old ones
# are terminated only after the new ones run (owner, 2026-12-12 01:33 UTC (10:33 JST)).
# The previous nodes stay in a file of their own under their old address for that
# overlap, and a second change deletes the file (docs/infrastructure.md). The overlap needs quota for both sets, so the compartment's A1 quota is raised for
# it and lowered to 4 OCPU and 24 GB afterwards (docs/infrastructure.md). Changing
# source_id alone would not relaunch a node: the provider replaces the boot volume in
# place, and the instance keeps its firmware.
data "oci_identity_availability_domains" "this" {
  compartment_id = var.tenancy_ocid
}

locals {
  nodes = {
    nebus-1 = { ocpus = 2 }
    nebus-2 = { ocpus = 1 }
    nebus-3 = { ocpus = 1 }
  }
}

resource "oci_core_instance" "talos" {
  for_each = local.nodes

  compartment_id      = var.compartment_ocid
  availability_domain = data.oci_identity_availability_domains.this.availability_domains[0].name
  display_name        = each.key
  shape               = "VM.Standard.A1.Flex"

  shape_config {
    ocpus         = each.value.ocpus
    memory_in_gbs = 8
  }

  # 50 GB, the smallest boot volume OCI allows (issue 11). OCI's API reference does not
  # say what size an image of about 100 MB gets when none is given.
  source_details {
    source_type             = "image"
    source_id               = oci_core_image.talos_uefi.id
    boot_volume_size_in_gbs = 50
  }

  # The subnet is public, and the provider assigns an ephemeral public IPv4 by
  # default: it carries only the node's outbound traffic.
  create_vnic_details {
    subnet_id = oci_core_subnet.nodes.id
    nsg_ids   = [oci_core_network_security_group.nodes.id]
  }

  metadata = {
    user_data = base64encode(var.omni_join_config)
  }

  instance_options {
    are_legacy_imds_endpoints_disabled = true
  }

  # OCI cannot change user data after launch and a new image replaces the boot
  # volume, so a new join token or image reaches only new nodes.
  lifecycle {
    ignore_changes = [metadata, source_details[0].source_id]
  }

  depends_on = [oci_core_shape_management.talos_uefi_a1]
}

# One IPv6 address from subnet nodes on each node's VNIC. A separate resource, because
# create_vnic_details.assign_ipv6ip forces a new instance. Talos's Oracle platform reads
# the VNIC's IPv6 subnet from the instance metadata at boot and then runs DHCPv6 on it,
# so a running node picks the address up at its next reboot. Each node has exactly one
# VNIC, its primary one.
data "oci_core_vnic_attachments" "talos" {
  for_each = oci_core_instance.talos

  compartment_id = var.compartment_ocid
  instance_id    = each.value.id
}

resource "oci_core_ipv6" "talos" {
  for_each = oci_core_instance.talos

  vnic_id      = one(data.oci_core_vnic_attachments.talos[each.key].vnic_attachments).vnic_id
  display_name = each.key

  depends_on = [oci_core_subnet.nodes]
}

# Only the apply job on main has the real value (environment oci-apply). PR plans pass
# a placeholder: the instances ignore metadata changes, so the plan's actions are the
# same.
variable "omni_join_config" {
  description = "Omni join config (omnictl jointoken machine-config) for the nodes' user data."
  type        = string
  sensitive   = true
  nullable    = false

  # A missing GitHub secret expands to an empty string. A node launched without the
  # config waits in maintenance mode, and its user data cannot be changed afterwards.
  validation {
    condition     = trimspace(var.omni_join_config) != ""
    error_message = "omni_join_config is empty: set secret OMNI_JOIN_CONFIG of environment oci-apply."
  }
}
