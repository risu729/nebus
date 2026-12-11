# Cloudflare WARP for Chrome only: container `warp` owns the network namespace that
# Chrome joins, so Chrome leaves through WARP while tamia itself (cloudflared, tunnel
# `tamia`, virtual network `tamia-exit`) does not. Enrolled once as the owner; switched
# with `sudo chrome-warp on|off|status` over SSH, and on again whenever the container
# starts, the daily reboot included (docs/tamia.md).
{
  config,
  lib,
  pkgs,
  ...
}:
let
  # The latest Linux GA of the Cloudflare One Client. nixpkgs packages releases late;
  # once its own version is not older, this override does nothing. Renovate updates the
  # version from Cloudflare's APT repository; the hash is fixed by hand (docs/tamia.md).
  version = "2026.9.3927.0"; # renovate: deb cloudflare-warp
  warp = (pkgs.cloudflare-warp.override { headless = true; }).overrideAttrs (
    old:
    lib.optionalAttrs (lib.versionOlder old.version version) {
      inherit version;
      src = pkgs.fetchurl {
        name = "cloudflare-warp_${version}_amd64.deb";
        url = "https://downloads.cloudflareclient.com/v1/download/noble-intel/version/${version}";
        hash = "sha256-G9Hb0wtbWboX3VEjQO5KJJ1Oo3BJHvsbIl2rQ7Ew/2M=";
      };
    }
  );

  # warp-svc talks to D-Bus like on a desktop; only root runs in the container.
  busConfig = pkgs.writeText "system-bus.conf" ''
    <!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
     "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
    <busconfig>
      <type>system</type>
      <listen>unix:path=/run/dbus/system_bus_socket</listen>
      <auth>EXTERNAL</auth>
      <policy context="default">
        <allow user="*"/>
        <allow own="*"/>
        <allow send_destination="*"/>
        <allow receive_sender="*"/>
      </policy>
    </busconfig>
  '';

  entrypoint = pkgs.writeShellScript "warp-entrypoint" ''
    set -eu
    # Every WARP device gets a virtual IP in 100.96.0.0/12 that other WARP devices can
    # reach. Selkies has no login and listens on every address of this namespace, so
    # nothing may open a connection to it through the tunnel: only Access application
    # `desk` (through cloudflared and the 127.0.0.1:3000 publish) or an SSH forward.
    ${lib.getExe pkgs.nftables} -f - <<'EOF'
    table inet chrome-guard {
      chain input {
        type filter hook input priority filter - 10;
        iifname "CloudflareWARP" ct state new drop
      }
    }
    EOF
    # --fork returns once the bus listens, so warp-svc finds it at its start.
    ${pkgs.dbus}/bin/dbus-daemon --config-file=${busConfig} --fork
    exec ${warp}/bin/warp-svc --accept-tos
  '';

  image = pkgs.dockerTools.streamLayeredImage {
    name = "localhost/chrome-warp";
    tag = warp.version;
    contents = [
      warp
      pkgs.lsof
      pkgs.dockerTools.caCertificates
      pkgs.dockerTools.fakeNss
    ];
    extraCommands = ''
      # warp-svc runs nft from this path, not from PATH (as nixpkgs' services.cloudflare-warp).
      mkdir -p usr/sbin tmp run/dbus var/lib/cloudflare-warp var/log/cloudflare-warp
      ln -s ${lib.getExe pkgs.nftables} usr/sbin/nft
      chmod 1777 tmp
    '';
    config = {
      Entrypoint = [ entrypoint ];
      Env = [ "PATH=/bin" ];
    };
  };

  podman = lib.getExe config.virtualisation.podman.package;

  # warp-svc needs a few seconds before warp-cli can reach it. Before enrollment,
  # connect fails at once.
  connectOnStart = pkgs.writeShellScript "warp-connect-on-start" ''
    for _ in {1..30}; do
      if ${podman} exec warp warp-cli --accept-tos status >/dev/null 2>&1; then
        exec ${podman} exec warp warp-cli --accept-tos connect
      fi
      sleep 2
    done
    exit 1
  '';

  chrome-warp = pkgs.writeShellApplication {
    name = "chrome-warp";
    runtimeInputs = [
      config.virtualisation.podman.package
      pkgs.curl
      pkgs.gnugrep
      pkgs.util-linux
    ];
    text = ''
      cli() { podman exec warp warp-cli --accept-tos "$@"; }
      case "''${1:-}" in
        on) cli connect ;;
        off) cli disconnect ;;
        status)
          cli status
          # What Chrome's traffic does now, whatever warp-svc reports. The name is resolved
          # by the host; the connection leaves from warp's namespace.
          pid=$(podman inspect --format '{{.State.Pid}}' warp)
          nsenter --target "$pid" --net curl --silent --max-time 10 \
            https://www.cloudflare.com/cdn-cgi/trace | grep -E '^(ip|colo|warp|gateway)='
          ;;
        cli)
          shift
          cli "$@"
          ;;
        *)
          echo "usage: chrome-warp on|off|status|cli <warp-cli arguments>" >&2
          exit 2
          ;;
      esac
    '';
  };
in
{
  nixpkgs.config.allowUnfreePredicate = pkg: lib.getName pkg == "cloudflare-warp-headless";

  environment.systemPackages = [ chrome-warp ];

  # Switching needs no password over SSH; `chrome-warp cli` (enrollment) still asks.
  security.sudo.extraRules = [
    {
      users = [ "risu" ];
      commands =
        map
          (action: {
            command = "/run/current-system/sw/bin/chrome-warp ${action}";
            options = [ "NOPASSWD" ];
          })
          [
            "on"
            "off"
            "status"
          ];
    }
  ];

  virtualisation.oci-containers.containers.warp = {
    image = "${image.imageName}:${image.imageTag}";
    imageStream = image;
    # The device's name in Cloudflare's device list.
    hostname = "tamia-chrome";
    # Chrome's Selkies, which shares this container's network namespace.
    ports = [ "127.0.0.1:3000:3000" ];
    volumes = [ "/var/lib/chrome-warp:/var/lib/cloudflare-warp" ];
    capabilities = {
      NET_ADMIN = true;
      NET_RAW = true;
    };
    devices = [ "/dev/net/tun" ];
    # /proc/sys is read-only in the container; WARP's routing marks need this.
    extraOptions = [ "--sysctl=net.ipv4.conf.all.src_valid_mark=1" ];
  };

  systemd.tmpfiles.settings."10-chrome-warp"."/var/lib/chrome-warp".d.mode = "0700";

  systemd.services.podman-warp = {
    # Chrome stops with warp (BindsTo= in chrome.nix), and a stop that systemd queues
    # for it does not trigger its Restart=; this starts it again once warp is back.
    upholds = [ "podman-chrome.service" ];
    serviceConfig = {
      # A `chrome` container left behind by a power loss or a watchdog reset joins this
      # one's namespace, and Podman refuses to remove a container that others depend on.
      ExecStartPre = lib.mkBefore [ "${podman} rm --force --ignore chrome" ];
      # `chrome-warp off` lasts until the next start: WARP is on after every reboot (owner,
      # 2026-12-11 17:09 UTC (2026-12-12 02:09 JST)). The device profile does not connect
      # by itself (auto_connect 0). Before enrollment, connecting fails; that is ignored.
      ExecStartPost = [ "-${connectOnStart}" ];
      # As cloudflared: the module's Restart=on-failure after 100 ms can hit the start limit.
      Restart = lib.mkForce "always";
      RestartSec = 5;
    };
  };
}
