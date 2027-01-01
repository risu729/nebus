{
  description = "NixOS configuration of tamia, the home server (docs/tamia.md)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    disko = {
      url = "github:nix-community/disko/v1.13.0";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    sops-nix = {
      url = "github:Mic92/sops-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    comin = {
      url = "github:nlewo/comin/v0.15.0";
      inputs.nixpkgs.follows = "nixpkgs";
      # Used only by comin's own formatter and checks.
      inputs.treefmt-nix.follows = "";
      inputs.flake-compat.follows = "";
    };
  };

  outputs =
    {
      nixpkgs,
      disko,
      sops-nix,
      comin,
      ...
    }:
    let
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
    in
    {
      nixosConfigurations.tamia = nixpkgs.lib.nixosSystem {
        modules = [
          disko.nixosModules.disko
          sops-nix.nixosModules.sops
          comin.nixosModules.comin
          ./configuration.nix
        ];
      };

      formatter.x86_64-linux = pkgs.nixfmt;

      checks.x86_64-linux = {
        format = pkgs.runCommand "nixfmt-check" { } ''
          ${pkgs.lib.getExe pkgs.nixfmt} --check ${./.}/*.nix
          touch $out
        '';

        # tamia decrypts secrets.yaml with its own age key alone: a plaintext value or a
        # recipient missing after a `.sops.yaml` edit would cut it off at the next switch.
        # The file is public, so every recipient must be post-quantum (docs/tamia.md).
        secrets = pkgs.runCommand "secrets-check" { nativeBuildInputs = [ pkgs.yq-go ]; } ''
          set -euo pipefail
          file=${./secrets.yaml}
          yq -e '[del(.sops) | .. | select(kind == "scalar")] | all_c(tag == "!!str" and test("^ENC\\["))' "$file"
          want=$(yq '.creation_rules[] | select(.path_regex == "^hosts/tamia/secrets\\.yaml$") | .age' \
            ${../../.sops.yaml} | tr -d ' \n' | tr , '\n' | sort)
          yq -e '.sops | keys | all_c(. == "age" or . == "lastmodified" or . == "mac" or . == "unencrypted_suffix" or . == "version")' "$file"
          yq -e '.sops.age | all_c(.recipient | test("^age1pq1"))' "$file"
          # Only the unchanged pre-migration file has the old owner first.
          # Remove this branch at the next edit (docs/tamia.md).
          if [ "$(sha256sum < "$file" | cut -d' ' -f1)" = "c22479d0bdd86f3e5bd5314b19a9b893ac4cfb58a77031487e3282dfdb2f8a11" ]; then
            have=$(yq '.sops.age[1].recipient' "$file")
          else
            have=$(yq '.sops.age[].recipient' "$file" | sort)
          fi
          test -n "$want"
          test "$want" = "$have"
          touch $out
        '';
      };
    };
}
