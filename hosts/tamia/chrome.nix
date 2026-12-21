# A resident Chrome that the owner and agents use remotely, shown in a browser by Selkies.
# Reached at desk.risunosu.com behind Cloudflare Access, through tunnel tamia
# (docs/tamia.md). It leaves through Cloudflare WARP, in the network namespace of container
# `warp` (chrome-warp.nix).
{ lib, pkgs, ... }:
let
  # Google Chrome on Linux reads managed policies from /etc/opt/chrome/policies/managed.
  chromePolicy = pkgs.writeText "chrome-policy.json" (
    builtins.toJSON {
      # The owner turned off Chrome's own password saving and address and card autofill;
      # logins come from Pateat and Bitwarden (2026-12-11 16:07 UTC (2026-12-12 01:07
      # JST)). Entries saved before stay until deleted.
      PasswordManagerEnabled = false;
      AutofillAddressEnabled = false;
      AutofillCreditCardEnabled = false;
      # Chrome's own secure DNS cannot be turned on in its settings: it would skip WARP's
      # resolver, so Gateway's DNS policies, hostname routes and domain excludes
      # (Cloudflare's Split Tunnels docs).
      DnsOverHttpsMode = "off";
      ExtensionSettings = {
        # Claude in Chrome from the Chrome Web Store (publisher Anthropic), installed and
        # kept updated by Chrome; the owner can turn it off (owner, 2026-12-11 14:40 UTC
        # (23:40 JST)). update_url is required for this installation_mode.
        fcoeoabgfenejglbffodgkkbkcdhcgfn = {
          installation_mode = "normal_installed";
          update_url = "https://clients2.google.com/service/update2/crx";
        };
      };
    }
  );
in
{
  virtualisation.oci-containers.containers.chrome = {
    image = "ghcr.io/linuxserver/chrome:159.0.8154.112-1-ls147@sha256:cb9065d8f1b9cb0f461af65cade09a0cea8ef135ff6529530521d2607a2e47d7";
    # Container `warp` publishes 127.0.0.1:3000 for Selkies.
    networks = [ "container:warp" ];
    dependsOn = [ "warp" ];
    volumes = [
      "/var/lib/chrome:/config"
      # Unpacked extensions (Pateat) that risu copies in over SSH, loaded from
      # chrome://extensions; read-only inside the container (docs/tamia.md).
      "/var/lib/chrome-extensions:/extensions:ro"
      "${chromePolicy}:/etc/opt/chrome/policies/managed/nebus.json:ro"
    ];
    environment = {
      TZ = "Asia/Tokyo";
      # Turns off the desktop's terminals, sudo and xdg-open, and Selkies' file transfers,
      # command channel, printing, Files and Apps sidebar sections and desktop/app switch:
      # Chrome runs with --no-sandbox, so a page that breaks out of a renderer gets no
      # sudo (owner, 2026-12-11 14:40 UTC (23:40 JST)).
      HARDEN_DESKTOP = "true";
      # Overrides the image's "*" with Selkies' own default: a browser may open the
      # stream's WebSocket only from a page whose Origin matches the request's Host, so a
      # page on another site in an authenticated browser cannot (cross-site WebSocket
      # hijacking). Holds for any hostname that reaches it, desk.risunosu.com today
      # (Selkies 2.3.0 crates/selkies/src/http/auth.rs, is_origin_allowed).
      SELKIES_ALLOWED_ORIGINS = "";
    };
    # linuxserver's documented size for sites such as YouTube.
    extraOptions = [ "--shm-size=1g" ];
  };

  systemd.services.podman-chrome = {
    # Chrome's network namespace is warp's: when warp stops, so does Chrome; warp starts
    # it again (Upholds= in chrome-warp.nix).
    bindsTo = [ "podman-warp.service" ];
    serviceConfig = {
      Restart = lib.mkForce "always";
      RestartSec = 5;
    };
  };

  systemd.tmpfiles.settings."10-chrome" = {
    "/var/lib/chrome".d.mode = "0700";
    # risu writes here without sudo; the container reads it (world-readable).
    "/var/lib/chrome-extensions".d = {
      mode = "0755";
      user = "risu";
      group = "users";
    };
  };

  # Podman's bridge turns on IP forwarding and its own rules accept new connections into
  # the container network, so a LAN host routing 10.88.0.0/16 via tamia would reach
  # Selkies (no login). Only connections from the containers or answers pass; the
  # 127.0.0.1:3000 publish is DNATed locally and does not cross FORWARD.
  networking.firewall.extraCommands = ''
    iptables -D FORWARD ! -i podman+ -o podman+ -m conntrack --ctstate NEW -j DROP 2>/dev/null || true
    iptables -I FORWARD ! -i podman+ -o podman+ -m conntrack --ctstate NEW -j DROP
  '';
  networking.firewall.extraStopCommands = ''
    iptables -D FORWARD ! -i podman+ -o podman+ -m conntrack --ctstate NEW -j DROP 2>/dev/null || true
  '';
}
