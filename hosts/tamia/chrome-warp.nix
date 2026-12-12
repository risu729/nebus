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
    # `desk` (through cloudflared and the 127.0.0.1:3000 publish).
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
  # A stuck warp-svc must not hold podman-warp in "activating" (TimeoutStartSec=0).
  timeout = "${pkgs.coreutils}/bin/timeout 10";

  # Chrome's resolv.conf, rewritten in place (the bind mount keeps the inode) by
  # chrome-dns-follow to match WARP: its resolver only while warp-svc reports Connected,
  # else 1.1.1.1 directly. A fallback server in one fixed file does not work: on
  # testing-tamia on 2026-12-12 02:5x UTC (11:5x JST) Chrome also sent queries to
  # 1.1.1.1 while WARP was on, and Gateway's AdAway policy did not apply. warp-svc's
  # rewrite of warp's own resolv.conf did not reach Chrome either (02:45 UTC (11:45 JST)).
  chromeResolvConf = "/run/chrome-dns/resolv.conf";
  warpDns = "nameserver 127.0.2.2\nnameserver 127.0.2.3\n";
  directDns = "nameserver 1.1.1.1\nnameserver 1.0.0.1\n";

  # warp-svc needs a few seconds before warp-cli can reach it. `warp-cli connect`
  # reports Success even without a registration, so the script then waits up to 20
  # seconds for Connected and writes Chrome's resolv.conf to match before Chrome starts
  # (podman-chrome starts once this ends). A change that arrives while Chrome is still
  # starting is lost: after the reboot on 2026-12-12 16:55 UTC (2026-12-13 01:55 JST),
  # Chrome started at 16:55:44 with the direct file, chrome-dns-follow wrote WARP's
  # resolver into its /etc at 16:55:48, and Chrome kept asking 1.1.1.1.
  connectOnStart = pkgs.writeShellScript "warp-connect-on-start" ''
    warpCli() {
      ${timeout} ${podman} exec warp warp-cli --accept-tos "$@"
    }
    for _ in {1..30}; do
      if warpCli status >/dev/null 2>&1; then
        warpCli connect || true
        deadline=$((SECONDS + 20))
        while [ "$SECONDS" -lt "$deadline" ]; do
          if warpCli status | ${lib.getExe pkgs.gnugrep} -q 'Status update: Connected'; then
            printf '%s' "${warpDns}" >${chromeResolvConf}
            exit 0
          fi
          ${pkgs.coreutils}/bin/sleep 1
        done
        printf '%s' "${directDns}" >${chromeResolvConf}
        exit 1
      fi
      ${pkgs.coreutils}/bin/sleep 2
    done
    printf '%s' "${directDns}" >${chromeResolvConf}
    exit 1
  '';

  chrome-warp = pkgs.writeShellApplication {
    name = "chrome-warp";
    runtimeInputs = [
      config.virtualisation.podman.package
      pkgs.coreutils
      pkgs.curl
      pkgs.dig
      pkgs.gnugrep
      pkgs.util-linux
    ];
    text = ''
      cli() { podman exec warp warp-cli --accept-tos "$@"; }
      case "''${1:-}" in
        # chrome-dns-follow moves Chrome's DNS within 5 seconds.
        on) cli connect ;;
        off) cli disconnect ;;
        status)
          cli status
          echo "Chrome's DNS: $(grep -o '[0-9.]*$' ${chromeResolvConf} | tr '\n' ' ')"
          # What Chrome's traffic does now, whatever warp-svc reports. The name is resolved
          # by the host; the connection leaves from warp's namespace.
          pid=$(podman inspect --format '{{.State.Pid}}' warp)
          nsenter --target "$pid" --net curl --silent --max-time 10 \
            https://www.cloudflare.com/cdn-cgi/trace | grep -E '^(ip|colo|warp|gateway)=' || true
          # Gateway's AdAway policy blocks this name (0.0.0.0 or its block page's address).
          nameserver=$(grep -o '[0-9.]*$' ${chromeResolvConf} | head -n 1)
          echo "googleads.g.doubleclick.net via $nameserver:" \
            "$(nsenter --target "$pid" --net dig +short +time=3 +tries=1 \
              @"$nameserver" googleads.g.doubleclick.net A | tr '\n' ' ')"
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
    volumes = [
      "/var/lib/chrome-warp:/var/lib/cloudflare-warp"
      # warp-svc's socket, for chrome-dns-follow on the host.
      "/run/chrome-warp-svc:/run/cloudflare-warp"
    ];
    capabilities = {
      NET_ADMIN = true;
      NET_RAW = true;
    };
    devices = [ "/dev/net/tun" ];
    # /proc/sys is read-only in the container; WARP's routing marks need this.
    extraOptions = [ "--sysctl=net.ipv4.conf.all.src_valid_mark=1" ];
  };

  systemd.tmpfiles.settings."10-chrome-warp" = {
    "/var/lib/chrome-warp".d.mode = "0700";
    # Direct until WARP is connected; podman-chrome needs the file to exist.
    "/run/chrome-dns".d = { };
    # warp-svc's socket is mode 0777: only root may reach it, as through chrome-warp.
    "/run/chrome-warp-svc".d.mode = "0700";
    "${chromeResolvConf}".f = {
      mode = "0644";
      argument = directDns;
    };
  };

  # The only writer of Chrome's resolv.conf: follows warp-svc's state every 5 seconds,
  # including a late first connection and drops (captive portal, network loss), and
  # writes only after a change.
  systemd.services.chrome-dns-follow = {
    description = "Point Chrome's DNS at WARP's resolver while WARP is connected";
    bindsTo = [ "podman-warp.service" ];
    after = [ "podman-warp.service" ];
    wantedBy = [ "podman-warp.service" ];
    # Chrome notices a change of resolv.conf only through inotify on its own /etc, so the
    # new content is written there (podman exec), not only to the host's file: with a
    # host-side rewrite alone, Chrome kept asking 127.0.2.2 after `chrome-warp off` and
    # lost DNS (testing-tamia, 2026-12-12 03:05 UTC (12:05 JST)). warp-cli on the host
    # asks warp-svc through its socket, so polling adds no podman exec.
    script = ''
      # Each change is written 3 times, 5 seconds apart: Chrome misses a change made
      # while it is still starting (see connectOnStart), as after a late first connection.
      current=""
      writes=0
      while true; do
        # A failure is logged: Chrome then goes direct, outside Gateway's DNS policies.
        status=$(${timeout} ${warp}/bin/warp-cli --accept-tos status 2>&1) ||
          echo "warp-cli status failed, Chrome's DNS goes direct: $status" >&2
        if ${lib.getExe pkgs.gnugrep} -q 'Status update: Connected' <<<"$status"; then
          want="${warpDns}"
        else
          want="${directDns}"
        fi
        if [ "$want" != "$current" ]; then
          writes=3
        fi
        if [ "$writes" -gt 0 ]; then
          if printf '%s' "$want" | ${timeout} ${podman} exec -i chrome sh -c 'cat >/etc/resolv.conf'; then
            current=$want
            writes=$((writes - 1))
          else
            # Chrome is not running; it reads the file when it starts.
            printf '%s' "$want" >${chromeResolvConf}
            current=""
          fi
        fi
        ${pkgs.coreutils}/bin/sleep 5
      done
    '';
    serviceConfig = {
      BindReadOnlyPaths = [ "/run/chrome-warp-svc:/run/cloudflare-warp" ];
      Restart = "always";
      RestartSec = 5;
    };
  };

  virtualisation.oci-containers.containers.chrome.volumes = [
    # Writable only by root in the container (the file is root's, mode 0644), so that
    # chrome-dns-follow can write it through the container's own /etc.
    "${chromeResolvConf}:/etc/resolv.conf"
  ];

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
      # warp-svc logs these two lines for each poll of chrome-dns-follow (every 5
      # seconds): it cannot name a client from outside its PID namespace.
      LogFilterPatterns = [
        "~Failed to get path for client"
        "~IPC: new connection"
      ];
      # As cloudflared: the module's Restart=on-failure after 100 ms can hit the start limit.
      Restart = lib.mkForce "always";
      RestartSec = 5;
    };
  };
}
