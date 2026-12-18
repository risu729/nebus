# TFLint enables its bundled terraform plugin with the recommended preset when
# no plugin block declares it. TFLINT_CONFIG_FILE in mise.toml points here, so
# TFLint reads this file instead of ~/.tflint.hcl.

# OpenTofu 1.12+ ignores required_version in .tf files, and Renovate's terraform
# manager treats required_version as HashiCorp Terraform. mise.toml pins the
# OpenTofu CLI version instead.
rule "terraform_required_version" {
  enabled = false
}
