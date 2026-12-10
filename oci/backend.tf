# State lives in R2 bucket nebus-tfstate of Cloudflare account risu, created by hand
# outside any Terraform root (bootstrap step 8). Credentials come from the GitHub
# environments' R2 tokens as AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY. The lock is
# an object next to the state (use_lockfile); PR plans run with a read-only token and
# -lock=false.
terraform {
  backend "s3" {
    bucket = "nebus-tfstate"
    key    = "oci/terraform.tfstate"
    region = "auto"
    endpoints = {
      s3 = "https://59ea63cc00914b30ca410b062ae2bb7f.r2.cloudflarestorage.com"
    }
    use_path_style              = true
    use_lockfile                = true
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_metadata_api_check     = true
    skip_s3_checksum            = true
  }
}
