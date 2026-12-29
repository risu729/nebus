# On branch testing-tamia only: shows in the journal whether cloudflared's user can
# resolve names with the container's own resolver. It prints no address of the network.
{ pkgs, ... }:
{
  systemd.services.cloudflared-dns-test = {
    wantedBy = [ "multi-user.target" ];
    after = [ "podman-cloudflared.service" ];
    path = [
      pkgs.bash
      pkgs.coreutils
      pkgs.curl
      pkgs.dnsutils
      pkgs.gnugrep
      pkgs.gnused
      pkgs.podman
      pkgs.util-linux
    ];
    serviceConfig.Type = "oneshot";
    script = ''
      set +e
      sleep 20
      as() { setpriv --reuid 65532 --regid 65532 --clear-groups "$@"; }
      pid=$(podman inspect -f '{{.State.Pid}}' cloudflared)
      echo "cloudflared runs as uid $(stat -c %u "/proc/$pid")"
      if [ "$(readlink "/proc/$pid/ns/net")" = "$(readlink /proc/1/ns/net)" ]; then echo "network namespace: the host's"; else echo "network namespace: its own"; fi
      n=0
      for s in $(sed -n 's/^nameserver *//p' "/proc/$pid/root/etc/resolv.conf"); do
        n=$((n + 1))
        case "$s" in
          127.0.0.53) label="127.0.0.53 (resolved)" ;;
          127.*) label="another loopback address" ;;
          *) label="not loopback" ;;
        esac
        echo "nameserver $n in the container: $label"
        for proto in +notcp +tcp; do
          for name in example.com www.cloudflare.com one.one.one.one; do
            a=$(as dig "$proto" +short +time=3 +tries=1 A "$name" "@$s" 2>/dev/null | grep -c '^[0-9.]*$')
            echo "nameserver $n $proto $name as 65532: $a addresses"
          done
        done
      done
      [ "$n" -gt 0 ] || echo "no nameserver line in the container"
      echo "https by name as 65532: $(as curl -4 -s -m 8 -o /dev/null -w '%{http_code}' https://example.com/)"
    '';
  };
}
