# Holds the Talos boot image (a stream-optimized VMDK) that the owner uploads before
# the image and the instances are added. Private by default.
data "oci_objectstorage_namespace" "this" {}

resource "oci_objectstorage_bucket" "images" {
  compartment_id = var.compartment_ocid
  namespace      = data.oci_objectstorage_namespace.this.namespace
  name           = "nebus-images"
}
