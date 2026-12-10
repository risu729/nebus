# OpenTofu encrypts the state and saved plans with a key derived from a passphrase
# kept in Bitwarden and in both GitHub environments (bootstrap step 8). enforced
# refuses to write either unencrypted.
terraform {
  encryption {
    key_provider "pbkdf2" "passphrase" {
      passphrase = var.state_passphrase
    }

    method "aes_gcm" "passphrase" {
      keys = key_provider.pbkdf2.passphrase
    }

    state {
      method   = method.aes_gcm.passphrase
      enforced = true
    }

    plan {
      method   = method.aes_gcm.passphrase
      enforced = true
    }
  }
}

variable "state_passphrase" {
  description = "Passphrase for state and plan encryption, at least 16 characters."
  type        = string
  sensitive   = true
  nullable    = false
}
