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

        # The relay opens connections to the services alone, and to no private address.
        matrix-relay = pkgs.testers.runNixOSTest {
          name = "matrix-relay";
          nodes.tamia = {
            imports = [ ./matrix-relay.nix ];
            environment.systemPackages = [ pkgs.curl ];
            # Both are addresses of this machine: a documentation address, which stands for the
            # internet, and the one in the test's network.
            networking.interfaces.lo.ipv4.addresses = [
              {
                address = "203.0.113.1";
                prefixLength = 32;
              }
            ];
            networking.hosts = {
              "203.0.113.1" = [
                "slack.com"
                "app.slack.com"
                "notslack.com"
                "slack.com.example.com"
              ];
              "192.168.1.1" = [ "home.slack.com" ];
            };
            systemd.services = pkgs.lib.genAttrs' [ "443" "8443" ] (
              port:
              pkgs.lib.nameValuePair "server-${port}" {
                wantedBy = [ "multi-user.target" ];
                script = "exec ${pkgs.lib.getExe pkgs.python3} -m http.server -d /etc/ssl ${port}";
              }
            );
          };
          testScript = ''
            tamia.wait_for_unit("tinyproxy.service")
            for port in (443, 8443, 8888):
                tamia.wait_for_open_port(port)

            def fetch(target, options=""):
                return f"curl --silent --max-time 5 {options} http://{target}/"

            # The relay's answer to `CONNECT`. 000 is none.
            def relayed(target):
                tamia.succeed(fetch(target, "--fail"))
                options = "--proxytunnel --proxy http://127.0.0.1:8888 -o /dev/null -w '%{http_connect}'"
                return tamia.execute(fetch(target, options))[1]

            for target in ("slack.com:443", "app.slack.com:443"):
                t.assertEqual(relayed(target), "200", target)
            for target in (
                "slack.com:8443",
                "notslack.com:443",
                "slack.com.example.com:443",
                "127.0.0.1:443",
                "192.168.1.1:443",
            ):
                t.assertEqual(relayed(target), "403", target)
            # The name is allowed, but not its address.
            t.assertEqual(relayed("home.slack.com:443"), "000")
            t.assertEqual(relayed("slack.com:443"), "200")

            journal = tamia.succeed("journalctl --unit tinyproxy")
            t.assertIn("notslack.com", journal)
            t.assertNotIn("app.slack.com", journal)

            # A reload ends tinyproxy, and systemd has to start it again.
            tamia.systemctl("reload tinyproxy.service")
            tamia.wait_until_succeeds("systemctl show -P NRestarts tinyproxy | grep -x 1")
            tamia.wait_for_open_port(8888)
          '';
        };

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
