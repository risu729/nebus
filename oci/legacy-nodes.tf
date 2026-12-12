# The nodes launched on 2026-12-11 at 1/1/2 OCPU and 6 GB, kept running while the nodes
# in instances.tf (oci_core_instance.talos) are launched at 2/1/1 OCPU and 8 GB (owner,
# 2026-12-12 01:33 UTC (10:33 JST)). Once the new nodes show in Omni, a PR deletes this
# file, which terminates these three, and the A1 quota goes back to 4 OCPU and 24 GB.
locals {
  legacy_nodes = {
    nebus-1 = { ocpus = 1 }
    nebus-2 = { ocpus = 1 }
    nebus-3 = { ocpus = 2 }
  }
}

resource "oci_core_instance" "nodes" {
  for_each = local.legacy_nodes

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
    ignore_changes = [metadata, source_details[0].source_id]
  }

  depends_on = [oci_core_shape_management.talos_a1, oci_core_shape_management.talos_uefi_a1]
}
