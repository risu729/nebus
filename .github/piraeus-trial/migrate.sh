# nebus's path: nodes already run without DRBD; add the volume, the extension and the modules later.
say 'running nodes without the extension or the volume'
for n in 1 2 3; do ./talosctl -n 10.9.0.1$n get discoveredvolumes | awk 'NR>1{print "  "$1,$4,$7,$8,$9,$10,$11}'; done
for n in 1 2 3; do
  say "node $n: add the raw volume"
  U=$(./talosctl -n 10.9.0.1$n read /proc/uptime | cut -d. -f1)
  ./talosctl -n 10.9.0.1$n patch mc --patch @"$D/volume.yaml" --mode=no-reboot 2>&1 | tail -2
  until_ok 60 bash -c "./talosctl -n 10.9.0.1$n get discoveredvolumes | grep -q r-linstor"
  echo "  uptime before $U after $(./talosctl -n 10.9.0.1$n read /proc/uptime | cut -d. -f1)"
  ./talosctl -n 10.9.0.1$n get discoveredvolumes | grep -E 'linstor|EPHEMERAL'
  say "node $n: upgrade to the image with DRBD"
  T0=$SECONDS
  ./talosctl -n 10.9.0.1$n upgrade --image factory.talos.dev/metal-installer/813a1289fdea1f3409fc0c5ab1c3a69c572d40e4d319b41052388b590c7002d2:v1.14.9 --timeout 10m 2>&1 | tail -3
  until_ok 300 ./talosctl -n 10.9.0.1$n version; until_ok 300 nodes_ready
  echo "  took $((SECONDS - T0)) s"; ./talosctl -n 10.9.0.1$n get extensions | tail -3
  ./talosctl -n 10.9.0.1$n patch mc --patch @"$D/modules.yaml" --mode=no-reboot 2>&1 | tail -2
  until_ok 60 bash -c "./talosctl -n 10.9.0.1$n read /proc/modules | grep -q drbd_transport_tcp"
  ./talosctl -n 10.9.0.1$n get discoveredvolumes | grep -E 'linstor|EPHEMERAL'
  k get nodes --no-headers | awk '{print "  "$1,$2,$5}'
done
