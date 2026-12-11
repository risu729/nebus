# Holds the Talos boot image (a stream-optimized VMDK) that an agent converted and
# uploaded; docs/infrastructure.md records its source and checksum. Private by default.
data "oci_objectstorage_namespace" "this" {}

resource "oci_objectstorage_bucket" "images" {
  compartment_id = var.compartment_ocid
  namespace      = data.oci_objectstorage_namespace.this.namespace
  name           = "nebus-images"
}

# Talos v1.14.8, Image Factory's oracle-arm64 for the default schematic (no
# extensions), converted from qcow2 to a stream-optimized VMDK because the qcow2 does
# not boot on OCI. Firmware stays at the VMDK default, BIOS, as Talos's Oracle guide says,
# but the first A1 nodes did not boot with it (docs/infrastructure.md). Omni upgrades
# Talos in place, so this image only seeds new nodes.
resource "oci_core_image" "talos" {
  compartment_id = var.compartment_ocid
  display_name   = "talos-v1.14.8-oracle-arm64"
  launch_mode    = "PARAVIRTUALIZED"

  image_source_details {
    source_type              = "objectStorageTuple"
    namespace_name           = data.oci_objectstorage_namespace.this.namespace
    bucket_name              = oci_objectstorage_bucket.images.name
    object_name              = "talos-v1.14.8-oracle-arm64.vmdk"
    source_image_type        = "VMDK"
    operating_system         = "Talos"
    operating_system_version = "v1.14.8"
  }
}

# An imported image is not marked compatible with Arm shapes on its own.
resource "oci_core_shape_management" "talos_a1" {
  compartment_id = var.compartment_ocid
  image_id       = oci_core_image.talos.id
  shape_name     = "VM.Standard.A1.Flex"
}

# The same qcow2 with UEFI_64 firmware, to test whether BIOS is why the first nodes did
# not boot. OCI rejects a firmware override at launch, so the firmware has to come from
# the image: the object is an OCI-format archive of the qcow2 and an
# image_metadata.json with UEFI_64 and paravirtualized launch options, as in Talos's
# v1.12 Oracle guide (docs/infrastructure.md). nebus-3 booted from it and reached Omni,
# so every node is launched from it.
resource "oci_core_image" "talos_uefi" {
  compartment_id = var.compartment_ocid
  display_name   = "talos-v1.14.8-oracle-arm64-uefi"

  image_source_details {
    source_type              = "objectStorageTuple"
    namespace_name           = data.oci_objectstorage_namespace.this.namespace
    bucket_name              = oci_objectstorage_bucket.images.name
    object_name              = "talos-v1.14.8-oracle-arm64-uefi.oci"
    operating_system         = "Talos"
    operating_system_version = "v1.14.8"
  }
}

# The archive's metadata lists A1 already; adding the entry again is idempotent.
resource "oci_core_shape_management" "talos_uefi_a1" {
  compartment_id = var.compartment_ocid
  image_id       = oci_core_image.talos_uefi.id
  shape_name     = "VM.Standard.A1.Flex"
}
