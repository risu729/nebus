#!/usr/bin/env bash
# Drain, reboot, power loss and network split, with a client writing throughout.
set -uo pipefail
. "$GITHUB_WORKSPACE/.github/piraeus-trial/lib.sh"
W="python3 $D/w.py"
usage() { say "resource use: $1"; for n in n1 n2 n3; do k get --raw /api/v1/nodes/$n/proxy/stats/summary | python3 "$D/usage.py" $n; done; }
drain() {
  say "drain $1"; local n; n=$(node_of app=vw); where
  $W write 60 out 0.2 & P=$!; sleep 8; echo "  drain $n $(date -u +%T)"
  k drain "$n" --ignore-daemonsets --delete-emptydir-data --timeout=90s 2>&1 | tail -1 | sed 's/^/  /'
  wait $P; until_ok 120 vw_ready; $W check out; echo "  now on $(node_of app=vw)"; k uncordon "$n" >/dev/null; healthy
}
reboot() {
  say 'reboot through Talos, as an OS update does'; local n; n=$(node_of app=vw); where
  $W write 150 out 0.2 & P=$!; sleep 8; echo "  reboot $n $(date -u +%T)"
  ./talosctl -n "10.9.0.1${n#n}" reboot --wait=false; wait $P; until_ok 180 vw_ready; $W check out; echo "  now on $(node_of app=vw)"; events 8; healthy
}
power() { # power LABEL SECONDS INTERVAL
  say "power loss: $1"; local n; n=$(node_of app=vw); where
  $W write "$2" out "$3" & P=$!; sleep 12; echo "  power off $n $(date -u +%T.%N | cut -c1-12)"; vm kill "${n#n}"
  wait $P; until_ok 300 vw_ready; $W check out; echo "  now on $(node_of app=vw)"; events 10
  vm start "${n#n}"; healthy; $W check out; lin resource list | cut -c1-150
}
gather() { # move the controllers next to vw-0
  local n o; n=$(node_of app=vw); for o in n1 n2 n3; do [ $o = "$n" ] || k cordon $o >/dev/null; done
  k -n piraeus-datastore delete pod -l 'app.kubernetes.io/component in (linstor-controller,linstor-csi-controller)' >/dev/null
  sleep 5; until_ok 120 k -n piraeus-datastore rollout status deploy/linstor-controller --timeout=5s
  until_ok 120 k -n piraeus-datastore rollout status deploy/linstor-csi-controller --timeout=5s; k uncordon n1 n2 n3 >/dev/null
}
split() {
  say 'network split: the node running Vaultwarden loses the other two, clients still reach it'
  local n i; n=$(node_of app=vw); i=${n#n}; where
  sudo modprobe nf_tables_bridge 2>/dev/null
  sudo nft -f - <<N || { echo '  SKIPPED: no bridge filter'; return; }
table bridge cut {
  chain f { type filter hook forward priority 0; iifname "tap$i" drop; oifname "tap$i" drop; }
}
N
  echo "  cut $n $(date -u +%T)"
  $W write 100 old 0.2 "http://10.9.0.1$i:30080" > old.txt 2>&1 & sleep 1
  local o=$((i % 3 + 1)); $W write 100 new 0.2 "http://10.9.0.1$o:30080" > new.txt 2>&1 &
  sleep 60; echo '  view from the majority:'; k get pods -n vw -o wide --no-headers | cut -c1-120; wait
  echo "  client on the cut-off node:"; cat old.txt; echo "  client on another node:"; cat new.txt
  sudo nft delete table bridge cut; echo "  reconnected $(date -u +%T)"; healthy
  for f in old new; do [ -s $f ] && { echo "  items acknowledged by $f:"; $W check $f; }; done; lin resource list | cut -c1-150; events 8
}
full() {
  k -n vw set env statefulset/vw 'DATABASE_CONN_INIT=PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;' >/dev/null
  sleep 3; k -n vw rollout status statefulset/vw --timeout=15s | tail -1; healthy
}
tune() {
  say 'apply the resources and tolerations proposed for nebus'
  k apply -f "$D/tuned.yaml"; sleep 30; healthy
  until_ok 240 k -n piraeus-datastore rollout status deploy/linstor-csi-controller --timeout=5s
  k -n piraeus-datastore get pods --no-headers | awk '{print "  "$1,$2,$3,$4}'
}
steady() { # steady LABEL: restart the storage pods one by one under a steady client
  say "no disturbance: $1"; where; $W write 45 out 0.2; $W check out
  say "restart each satellite pod in turn: $1"
  $W write 150 out 0.2 & P=$!; sleep 5
  for n in n1 n2 n3; do
    echo "  delete satellite on $n $(date -u +%T)"; k -n piraeus-datastore delete pod "$(k -n piraeus-datastore get pods -o wide --no-headers | grep "satellite.$n" | awk '{print $1}')" >/dev/null
    sleep 35
  done
  wait $P; $W check out; healthy
  say "restart the CSI node pods and controllers: $1"
  $W write 60 out 0.2 & P=$!; sleep 5
  k -n piraeus-datastore rollout restart ds/linstor-csi-node deploy/linstor-controller deploy/linstor-csi-controller >/dev/null; wait $P; $W check out; healthy
}
traced() { # traced LABEL [taint]: power loss with a trace of every step
  say "traced power loss: $1"; local n since; n=$(node_of app=vw); where
  for h in kube-controller-manager external-attacher-leader-linstor-csi-linbit-com; do k get lease -A --no-headers | grep "$h" | awk '{print "  lease",$2,$3}'; done
  python3 "$D/watch.py" "$GITHUB_WORKSPACE/.github/piraeus-trial" & T=$!
  $W write 470 out 0.2 & P=$!; sleep 12; since=$(date -u +%FT%TZ); echo "  power off $n $(date -u +%T)"; vm kill "${n#n}"
  if [ "${2:-}" = taint ]; then
    until_ok 200 bash -c '. "$0/lib.sh"; k get node "$1" --no-headers | grep -q NotReady' "$GITHUB_WORKSPACE/.github/piraeus-trial" "$n"
    k taint node "$n" node.kubernetes.io/out-of-service=nodeshutdown:NoExecute; echo "  out-of-service taint set $(date -u +%T)"
  fi
  wait $P; until_ok 120 vw_ready; kill $T; $W check out; echo "  now on $(node_of app=vw)"
  for p in $(k -n piraeus-datastore get pods -o wide --no-headers | grep ha-controller | grep -v " $n " | awk '{print $1}'); do echo "--- $p"; k -n piraeus-datastore logs "$p" --since-time="$since" | grep -vE 'check if|not promotable|connected$|no quorum' | cut -c1-260 | head -40; done
  for c in csi-attacher linstor-csi; do for p in $(k -n piraeus-datastore get pods -o wide --no-headers | grep csi-controller | grep -v " $n " | awk '{print $1}'); do echo "--- $p $c"; k -n piraeus-datastore logs "$p" -c $c --since-time="$since" | cut -c1-330 | head -50; done; done
  for p in $(k -n kube-system get pods -o wide --no-headers | grep kube-controller-manager | grep -v " $n " | awk '{print $1}'); do echo "--- $p"; k -n kube-system logs "$p" --since-time="$since" | grep -iE 'attach|detach|lease|volume' | cut -c1-330 | head -40; done
  [ "${2:-}" = taint ] && k taint node "$n" node.kubernetes.io/out-of-service-
  vm start "${n#n}"; healthy; $W check out
}
loss() { # loss LABEL: power loss with a short trace
  say "power loss: $1"; local n since; n=$(node_of app=vw)
  k get pods -A -o wide --no-headers | grep -E ' vw-0 |linstor-controller|csi-controller' | awk '{print "  "$2,$3,$4,$(NF-2)}'
  k get lease -A --no-headers | grep -E ' kube-controller-manager |attacher|linstor-controller' | awk '{print "  lease",$2,$3}'
  python3 "$D/watch.py" "$D" & T=$!
  $W write 210 out 0.2 & P=$!; sleep 12; since=$(date -u +%FT%TZ); echo "  power off $n $(date -u +%T)"; vm kill "${n#n}"
  wait $P; until_ok ${WAIT:-400} vw_ready; echo "  ready again or given up $(date -u +%T)"; sleep 5; kill $T; $W check out 2>&1 | tail -1; echo "  now on $(node_of app=vw)"; events 9; case $SCENARIO in rw*) kubelet "$(node_of app=vw)" ;; esac
  for p in $(k -n piraeus-datastore get pods -o wide --no-headers | grep -E 'ha-controller|csi-controller|linstor-controller' | grep -v " $n " | awk '{print $1}'); do
    for c in $(k -n piraeus-datastore get pod "$p" -o jsonpath='{.spec.containers[*].name}' | tr ' ' '\n' | grep -E 'ha-controller|linstor-controller|csi-attacher|linstor-csi$'); do
      echo "--- $p $c"; k -n piraeus-datastore logs "$p" -c "$c" --since-time="$since" > log 2>/dev/null || true
      grep -vE 'logging.go|clientconn|pickfirst|envvar|feature_gate|drbd.go|agent.go|not suspended|GRPC' log | cut -c1-300 | head -60
    done
  done
  for p in $(k -n kube-system get pods -o wide --no-headers | grep kube-controller-manager | grep -v " $n " | awk '{print $1}'); do echo "--- $p"; k -n kube-system logs "$p" --since-time="$since" > log || true; grep -iE 'attach|leader|lease' log | cut -c1-260 | head -14; done
  vm start "${n#n}"; healthy; until_ok 200 bash -c '. "$0/lib.sh"; [ "$(k -n piraeus-datastore get deploy --no-headers | grep -E "csi-controller|linstor-controller" | grep -cE "([12])/\1")" = 2 ]' "$D"; $W check out
}
best() { case $SCENARIO in durable-*) ;; *) full ;; esac; say "apply $1"; k apply -f "$D/$1"; k apply -f "$D/hostnet.yaml"; sleep 60; healthy; k -n piraeus-datastore get pods -o wide --no-headers | awk '{print "  "$1,$2,$3,$4,$(NF-2)}'; }
inspect() { k -n vw logs vw-0 --tail=60 | grep -iE 'error|panic|fail|corrupt|malformed|private key' | head -8; k -n vw exec vw-0 -- tar c -C /data . 2>/dev/null | python3 "$D/dbcheck.py" || echo '  could not read the data folder'; }
durable() { # durable SECONDS_BEFORE INTERVAL: power loss, then look inside the database
  say "power loss after $1 s of writes, one every $2 s"; local n; n=$(node_of app=vw)
  k get pods -A -o wide --no-headers | grep -E ' vw-0 |linstor-controller|csi-controller' | awk '{print "  "$2,$4,$(NF-2)}'
  $W write $(($1 + 110)) out "$2" & P=$!; sleep "$1"; echo "  power off $n $(date -u +%T.%N | cut -c1-12)"; vm kill "${n#n}"
  wait $P || true; until_ok 420 vw_ready || true; echo "  now on $(node_of app=vw)"; inspect
  $W check out 2>&1 | tail -1 | cut -c1-160 | tee result
  vm start "${n#n}"; healthy || true
  if ! grep -q CHECK result; then
    k -n vw get pod vw-0; k -n vw logs vw-0 --previous --tail=15 2>/dev/null | cut -c1-200 || true
    echo '  starting over with an empty volume'; k -n vw scale sts/vw --replicas=0; sleep 10; k -n vw delete pvc data-vw-0; k -n vw scale sts/vw --replicas=1; healthy; $W init; sleep "${AGE:-0}"
  fi
}
durables() { best twocsi.yaml; for r in '12 0.2' '12 0.2' '60 0.2' '12 0' '12 1'; do durable $r; done; }
beside() { # move the LINSTOR controller next to vw-0, the worst case
  local n o; n=$(node_of app=vw); for o in n1 n2 n3; do [ $o = "$n" ] || k cordon $o >/dev/null; done
  k -n piraeus-datastore delete pod -l app.kubernetes.io/component=linstor-controller >/dev/null; sleep 5
  until_ok 150 k -n piraeus-datastore rollout status deploy/linstor-controller --timeout=5s; k uncordon n1 n2 n3 >/dev/null; healthy
}
spread_dns() {
    k -n kube-system patch deploy coredns --type=strategic -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":0,"maxUnavailable":1}},"template":{"spec":{"topologySpreadConstraints":[{"maxSkew":1,"topologyKey":"kubernetes.io/hostname","whenUnsatisfiable":"DoNotSchedule","labelSelector":{"matchLabels":{"k8s-app":"kube-dns"}},"matchLabelKeys":["pod-template-hash"]}]}}}}'
    until_ok 180 k -n kube-system rollout status deploy/coredns --timeout=5s
}
mode() { # access mode comparison: which pod does the kubelet think still uses the volume
  local r=$1 i m; best retry.yaml; k -n vw get pvc data-vw-0 -o jsonpath='  access mode {.spec.accessModes}'; echo
  for i in 1 2 3 4; do beside; [ "$r" = together ] && gather_dns; dns; WAIT=900 loss "$SCENARIO, $i"; done
}
kubelet() { # kubelet NODE: why the volume was refused
  echo "--- kubelet on $1"; k -n vw get events --sort-by=.lastTimestamp -o json | python3 -c 'import json,sys
for e in json.load(sys.stdin)["items"]:
  if e["type"]=="Warning": print(" ",e["firstTimestamp"],e["lastTimestamp"],e.get("count"),e["reason"],e["message"][:600])' | tail -8
  k -n vw get pod vw-0 -o jsonpath='  pod uid {.metadata.uid} {.status.phase}'; echo
  ./talosctl -n "10.9.0.1${1#n}" ls /var/lib/kubelet/pods 2>/dev/null | awk '{print "  dir",$NF}' | tail -20
  ./talosctl -n "10.9.0.1${1#n}" logs kubelet 2>/dev/null | grep -iE 'ReadWriteOncePod|reconstruct|orphan|uncertain|vw-0' | cut -c1-420 | tail -45
}
dns() { k -n kube-system get pods -l k8s-app=kube-dns -o wide --no-headers | awk '{print "  "$1,$3,$(NF-2)}'; }
gather_dns() { # both CoreDNS pods next to vw-0
  local n o; n=$(node_of app=vw); for o in n1 n2 n3; do [ $o = "$n" ] || k cordon $o >/dev/null; done
  k -n kube-system delete pod -l k8s-app=kube-dns >/dev/null; sleep 5; until_ok 120 k -n kube-system rollout status deploy/coredns --timeout=5s; k uncordon n1 n2 n3 >/dev/null
}
case $1 in
  rw*-together) mode together ;;
  rw*-spread)
    spread_dns; mode spread ;;
  dns-together) best retry.yaml; for i in 1 2 3; do beside; gather_dns; dns; loss "both CoreDNS pods and the LINSTOR controller on the same node, $i"; dns; done ;;
  dns-spread) best retry.yaml
    spread_dns
    for i in 1 2 3; do beside; dns; loss "CoreDNS spread, LINSTOR controller on the same node, $i"; dns; done ;;
  retry) best retry.yaml; k -n piraeus-datastore get deploy linstor-csi-controller -o jsonpath='{.spec.template.spec.containers[?(@.name=="csi-attacher")].args}'; echo
    for i in 1 2 3 4; do beside; loss "LINSTOR controller on the same node, short retries, $i"; done ;;
  durable-*) k -n vw get sts vw -o jsonpath='{.spec.template.spec.containers[0].env}' | cut -c1-300; echo; durables ;;
  two) best two.yaml; for i in 1 2 3 4 5; do loss "two of each controller, $i"; done; usage 'two of each controller' ;;
  twocsi) best twocsi.yaml; for i in 1 2 3 4 5; do loss "two CSI controllers, one LINSTOR controller, $i"; done; usage 'two CSI controllers' ;;
  trace) full; tune; k apply -f "$D/haverbose.yaml"; sleep 25; healthy; traced 'as installed' ;;
  taint) full; tune; k apply -f "$D/haverbose.yaml"; sleep 25; healthy; traced 'with the out-of-service taint' taint ;;
  network)
    full; tune; steady 'pod network'
    say 'switch the satellites to the host network'; $W write 100 out 0.2 & P=$!; sleep 3; k apply -f "$D/hostnet.yaml"; wait $P; healthy
    lin node list | cut -c1-120; steady 'host network'
    drain 'host network'; reboot; power 'host network, FULL, 5 writes/s' 90 0.2; power 'host network, FULL, 1 write/s' 90 1 ;;
  planned) usage 'default settings, idle'; drain 1; drain 2; reboot; tune; drain 'with the proposed settings'; usage 'proposed settings, idle' ;;
  sqlite)
    power 'default SQLite setting, 5 writes/s' 90 0.2; power 'default SQLite setting, 1 write/s' 90 1
    full; power 'synchronous = FULL, 5 writes/s' 90 0.2; power 'synchronous = FULL, 1 write/s' 90 1 ;;
  controllers)
    full; gather; power 'FULL, LINSTOR and CSI controllers on the same node, default tolerations' 420 0.5
    tune; gather; power 'FULL, controllers on the same node, proposed tolerations' 200 0.5; usage 'proposed settings, after the test' ;;
  split) full; tune; split; power 'FULL, as fast as possible' 90 0; power 'FULL, as fast as possible, again' 90 0; usage 'proposed settings, after the tests' ;;
  migrate) full; tune; power 'after adding DRBD to running nodes' 90 0.2 ;;
esac
say 'restarts'; k get pods -A --no-headers | awk '$5!="0"{print "  "$2,$3,$4,$5,$6}'
