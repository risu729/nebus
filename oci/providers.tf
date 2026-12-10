# API signing key of an IAM user whose group may act only inside compartment nebus
# (docs/bootstrap.md): nebus-terraform-read for PR plans, nebus-terraform for applies.
# All values come from the GitHub environment of the workflow job (oci-plan or
# oci-apply) as TF_VAR_ variables; see ADR 0001.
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
  description = "OCID of the IAM user whose API key signs requests."
  type        = string
  nullable    = false
}

variable "fingerprint" {
  description = "Fingerprint of that user's API signing key."
  type        = string
  nullable    = false
}

# Not nullable: without a key the provider falls back to TF_VAR_private_key,
# OCI_PRIVATE_KEY or ~/.oci/config.
variable "private_key" {
  description = "PEM private key of that API signing key, from a GitHub environment secret."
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
