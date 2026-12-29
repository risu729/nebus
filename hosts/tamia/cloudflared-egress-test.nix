# On branch testing-tamia only: shows in the journal what cloudflared's user reaches.
# It prints no address.
{ pkgs, ... }:
{
  systemd.services.cloudflared-egress-test = {
    wantedBy = [ "multi-user.target" ];
    after = [
      "cloudflared-egress.service"
      "cloudflared-egress-router.service"
    ];
    path = [
      pkgs.bash
      pkgs.curl
      pkgs.gnused
      pkgs.iputils
      pkgs.jq
      pkgs.nftables
      pkgs.util-linux
      pkgs.coreutils
    ];
    serviceConfig.Type = "oneshot";
    script = ''
      set +e
      sleep 20
      as() { setpriv --reuid "$1" --regid "$1" --clear-groups "''${@:2}"; }
      router=$(curl -4 -s -m 10 https://www.cloudflare.com/cdn-cgi/trace | sed -n 's/^ip=//p')
      declare -A target=([gateway]=_gateway [router-public]="$router" [internet]=1.1.1.1 [own-ssh]=10.1.0.10)
      for name in gateway router-public internet own-ssh; do
        for uid in 0 65532; do
          if as "$uid" ping -4 -c 2 -W 2 "''${target[$name]}" >/dev/null 2>&1; then r=answers; else r=blocked-or-silent; fi
          echo "ping $name as $uid: $r"
        done
      done
      for t in own-ssh:10.1.0.10:22 desk:127.0.0.1:3000 internet:1.1.1.1:443; do
        IFS=: read -r name host port <<<"$t"
        if as 65532 timeout 5 bash -c "</dev/tcp/$host/$port" 2>/dev/null; then r=opens; else r=fails; fi
        echo "tcp $name as 65532: $r"
      done
      code=$(as 65532 curl -s -m 5 -o /dev/null -w '%{http_code}' http://localhost:3000/)
      echo "http desk as 65532: $code"
      as 65532 timeout 5 bash -c '</dev/udp/_gateway/9 && echo x >/dev/udp/_gateway/9' 2>/dev/null && echo "udp gateway as 65532: sent" || echo "udp gateway as 65532: refused"
      nft -j list table inet cloudflared-egress | jq -r '
        ([.nftables[].set | select(.) | .elem // [] | length] | "router addresses in the set: \(add)"),
        ([.nftables[].rule | select(.) | .expr[] | .counter? | select(.) | .packets] | "rejected packets per rule: \(.)")'
    '';
  };
}
