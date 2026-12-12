# Holds the Talos boot image (an OCI-format archive) that an agent built and uploaded;
# docs/infrastructure.md records its source and checksum. Private by default.
data "oci_objectstorage_namespace" "this" {}

resource "oci_objectstorage_bucket" "images" {
  compartment_id = var.compartment_ocid
  namespace      = data.oci_objectstorage_namespace.this.namespace
  name           = "nebus-images"
}

# Talos v1.14.8, Image Factory's oracle-arm64 qcow2 for the default schematic (no
# extensions), in an OCI-format archive with an image_metadata.json that sets UEFI_64
# and paravirtualized launch options, as in Talos's v1.12 Oracle guide. A1 nodes did not
# boot from the same disk imported as a VMDK with BIOS, as Talos's v1.14 guide says, and
# OCI rejects a firmware override at launch, so the firmware has to come from the image
# (docs/infrastructure.md). Omni upgrades Talos in place, so this image only seeds new
# nodes.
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
