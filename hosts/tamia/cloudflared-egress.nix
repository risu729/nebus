# cloudflared runs on the host network, so without this it could reach whatever tamia
# reaches. This keeps it from the home network and from the router's public address, which
# the router answers from inside too (docs/tamia.md, "The connector's firewall"). It is a
# table of its own, because networking.nftables.enable refuses the
# networking.firewall.extraCommands of chrome.nix.
{ lib, pkgs, ... }:
let
  nft = lib.getExe pkgs.nftables;

  rules = pkgs.writeTextFile {
    name = "cloudflared-egress.nft";
    text = ''
      table inet cloudflared-egress
      delete table inet cloudflared-egress
      table inet cloudflared-egress {
        # The router's public address, kept in memory only: this repository is public.
        set router {
          type ipv4_addr
        }
        chain deny {
          # 10.1.0.10, `desk` and resolved.
          oifname "lo" return
          ip daddr { 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4, 255.255.255.255 } counter reject
          ip6 daddr { fc00::/7, fe80::/10, ff00::/8 } counter reject
          ip daddr @router counter reject
        }
        chain output {
          # Before Podman's DNAT of the 127.0.0.1:3000 publish (priority dstnat), which
          # sends the packets to podman0.
          type filter hook output priority mangle
          # The user of cloudflared's image (cloudflared.nix). Packets without a socket, such
          # as the kernel's ping replies, have no user, so `!= 65532 return` would not spare
          # them.
          meta skuid 65532 jump deny
        }
      }
    '';
    # As networking.nftables.checkRuleset: loads the rules in a kernel library during the
    # build, so a table that nft refuses is not deployed.
    checkPhase = ''
      LD_PRELOAD=${pkgs.buildPackages.lklWithFirewall.lib}/lib/liblkl-hijack.so \
        ${lib.getExe pkgs.buildPackages.nftables} --check --file "$target"
    '';
  };
in
{
  # Only `wants`: cloudflared starts even if the table fails to load, because the tunnel is
  # the only way in to repair it.
  systemd.services.podman-cloudflared = {
    wants = [ "cloudflared-egress.service" ];
    after = [ "cloudflared-egress.service" ];
  };

  systemd.services.cloudflared-egress = {
    description = "Keep cloudflared from the home network";
    wantedBy = [ "multi-user.target" ];
    # Restart in one go on a change, instead of leaving cloudflared without the table while
    # the rest of the system switches.
    stopIfChanged = false;
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = "${nft} -f ${rules}";
      # A new table has an empty set. `-`: the table counts, not this start.
      ExecStartPost = "-${pkgs.systemd}/bin/systemctl start --no-block cloudflared-egress-router.service";
      ExecStop = "${nft} delete table inet cloudflared-egress";
      # A oneshot has no limit by default, and cloudflared waits for this start.
      TimeoutStartSec = 30;
      Restart = "on-failure";
      RestartSec = 30;
    };
  };

  systemd.services.cloudflared-egress-router = {
    description = "Keep cloudflared from the router's public address";
    after = [ "cloudflared-egress.service" ];
    path = [
      pkgs.curl
      pkgs.gnused
      pkgs.nftables
    ];
    serviceConfig.Type = "oneshot";
    # The address must not reach the journal, not even in an error of nft. A failure keeps
    # what the set holds.
    script = ''
      address=$(curl -4 --silent --max-time 10 --retry 12 --retry-delay 5 --retry-all-errors \
        https://www.cloudflare.com/cdn-cgi/trace | sed -n 's/^ip=\([0-9.]*\)$/\1/p')
      if [ -z "$address" ]; then
        echo 'Could not read the public address.'
        exit 1
      fi
      if ! nft -f - 2> /dev/null <<EOF
      flush set inet cloudflared-egress router
      add element inet cloudflared-egress router { $address }
      EOF
      then
        echo 'Could not set the public address.'
        exit 1
      fi
    '';
  };
  systemd.timers.cloudflared-egress-router = {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnBootSec = "1min";
      OnUnitInactiveSec = "5min";
      AccuracySec = "10s";
    };
  };
}
