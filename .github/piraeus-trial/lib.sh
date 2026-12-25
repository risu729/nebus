cd "$WORK"
D=$GITHUB_WORKSPACE/.github/piraeus-trial
export TALOSCONFIG=$WORK/talosconfig
say() { echo; echo "### $(date -u +%T) $*"; }
vm() { # vm start|kill N
  local n=$2
  case $1 in
    start)
      # raw and writeback: a killed VM keeps what the guest flushed, and nothing else is promised
      [ -f "n$n.raw" ] || { cp --sparse=always base.raw "n$n.raw"; truncate -s 26G "n$n.raw"; }
      [ -f "v$n.fd" ] || cp /usr/share/OVMF/OVMF_VARS_4M.fd "v$n.fd"
      sudo qemu-system-x86_64 -name "n$n" -machine q35 -accel kvm -cpu host -smp 2 -m 4096 \
        -drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd \
        -drive "if=pflash,format=raw,file=v$n.fd" \
        -drive "file=n$n.raw,format=raw,if=virtio,cache=writeback" \
        -netdev "tap,id=n,ifname=tap$n,script=no,downscript=no" \
        -device "virtio-net-pci,netdev=n,mac=52:54:00:00:00:0$n" \
        -device virtio-rng-pci -display none -serial "file:n$n.log" -daemonize -pidfile "n$n.pid"
      sudo ip link set "tap$n" master br9 up ;;
    kill) sudo kill -9 "$(sudo cat "n$n.pid")" ;;
  esac
}
k() { # kubectl against the first API server that answers
  local i
  for i in 1 2 3; do
    if timeout 1 bash -c "</dev/tcp/10.9.0.1$i/6443" 2>/dev/null; then
      ./kubectl --kubeconfig kubeconfig --server "https://10.9.0.1$i:6443" --request-timeout=15s "$@"; return
    fi
  done; return 1
}
lin() { k -n piraeus-datastore exec deploy/linstor-controller -- linstor --no-color "$@"; }
node_of() { k get pod -A -l "$1" -o jsonpath='{.items[0].spec.nodeName}'; }
until_ok() { # until_ok SECONDS COMMAND...
  local end=$((SECONDS + $1)); shift
  until "$@" >/dev/null 2>&1; do [ $SECONDS -lt $end ] || { echo "TIMEOUT: $*"; return 1; }; sleep 2; done
}
nodes_ready() { [ "$(k get nodes --no-headers | grep -c ' Ready ')" = 3 ]; }
sats_ready() { [ "$(k get pods -n piraeus-datastore --no-headers | grep satellite | grep -c 2/2)" = 3 ]; }
synced() { local o c; o=$(lin resource list) && c=$(grep -c UpToDate <<<"$o") && [ "$c" -ge 2 ] && [ $((c % 2)) = 0 ] && ! grep -qE 'Outdated|Inconsistent|Connecting|SyncTarget|Unknown|DUnknown' <<<"$o"; }
vw_ready() { k -n vw get pod vw-0 --no-headers | grep -q '1/1 *Running'; }
healthy() { until_ok 240 nodes_ready; until_ok 240 sats_ready; until_ok 240 synced; until_ok 240 vw_ready; }
where() { k get pods -A -o wide --no-headers | grep -E ' vw-0 |linstor-controller|csi-controller|affinity-controller' | awk '{print "  "$2, $(NF-2)}'; }
events() { k -n vw get events --sort-by=.lastTimestamp -o custom-columns=T:.lastTimestamp,R:.reason,M:.message --no-headers | tail -"${1:-12}" | cut -c1-190 | sed 's/^/  /'; }
