# API signing key of IAM user nebus-terraform, whose group may act only inside
# compartment nebus (docs/bootstrap.md). HCP dynamic credentials do not support OCI;
# see ADR 0001. All values come from HCP variables of workspace nebus.
provider "oci" {
  region       = "ap-osaka-1"
  tenancy_ocid = var.tenancy_ocid
  user_ocid    = var.user_ocid
  fingerprint  = var.fingerprint
  private_key  = var.private_key
}

variable "tenancy_ocid" {
  description = "OCID of the tenancy."
  type        = string
  nullable    = false
}

variable "user_ocid" {
  description = "OCID of IAM user nebus-terraform."
  type        = string
  nullable    = false
}

variable "fingerprint" {
  description = "Fingerprint of the API signing key of nebus-terraform."
  type        = string
  nullable    = false
}

# Not nullable: without a key the provider falls back to TF_VAR_private_key,
# OCI_private_key or ~/.oci/config.
variable "private_key" {
  description = "PEM private key of the API signing key of nebus-terraform; a sensitive HCP variable."
  type        = string
  sensitive   = true
  ephemeral   = true
  nullable    = false
}

variable "compartment_ocid" {
  description = "OCID of compartment nebus, created by hand in phase 1."
  type        = string
  nullable    = false
}
