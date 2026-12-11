# Three A1 nodes in ap-osaka-1's single availability domain. No fault domain is set, so
# OCI places each where it has capacity (owner, 2026-12-11 00:01 UTC (09:01 JST)).
# They start at 1 OCPU and 6 GB each, because ap-osaka-1 had no A1 host capacity for
# 2/1/1 OCPU and 8 GB (owner, 2026-12-10 14:47 UTC (23:47 JST)). Once all three run, they are
# resized in place to 2/1/1 OCPU and 8 GB (ADR 0001): a shape_config change reboots an
# instance and does not replace it. Each boots Talos with the Omni join config as user
# data and connects out to Omni; nothing listens on the internet.
#
# The first three, launched with the image's BIOS firmware on 2026-12-11, never booted:
# their serial console history was empty and they sent no traffic. nebus-3 is relaunched
# with UEFI_64 and 2 OCPU to test the fix (owner, 2026-12-11 16:30 UTC (01:30 JST on
# 12-12)). OCI rejects a firmware override at launch, so nebus-3 boots from a second
# image whose firmware is UEFI_64 (images.tf). nebus-3 booted and reached Omni, so
# nebus-1 and nebus-2 are relaunched from the same image (owner, 2026-12-11 17:27 UTC
# (02:27 JST on 12-12)).
#
# Changing source_id does not relaunch a node: the provider replaces the boot volume in
# place, and the instance keeps its firmware. boot records which image each node was
# launched from, and terraform_data.boot replaces a node when it changes. It was added
# in an apply of its own before replace_triggered_by used it, because a new
# terraform_data also triggers.
data "oci_identity_availability_domains" "this" {
  compartment_id = var.tenancy_ocid
}

locals {
  nodes = {
    nebus-1 = { ocpus = 1, boot = "uefi" }
    nebus-2 = { ocpus = 1, boot = "uefi" }
    nebus-3 = { ocpus = 2, boot = "uefi" }
  }
}

resource "terraform_data" "boot" {
  for_each = local.nodes

  input = each.value.boot
}

resource "oci_core_instance" "nodes" {
  for_each = local.nodes

  compartment_id      = var.compartment_ocid
  availability_domain = data.oci_identity_availability_domains.this.availability_domains[0].name
  display_name        = each.key
  shape               = "VM.Standard.A1.Flex"

  shape_config {
    ocpus         = each.value.ocpus
    memory_in_gbs = 6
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
    ignore_changes       = [metadata, source_details[0].source_id]
    replace_triggered_by = [terraform_data.boot[each.key]]
  }

  depends_on = [oci_core_shape_management.talos_a1, oci_core_shape_management.talos_uefi_a1]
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
