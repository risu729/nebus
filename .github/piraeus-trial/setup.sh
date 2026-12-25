#!/usr/bin/env bash
# Three Talos control planes in KVM, like nebus, with DRBD and a raw volume.
set -euo pipefail
. "$GITHUB_WORKSPACE/.github/piraeus-trial/lib.sh"
case ${SCENARIO:-} in rwo-*) sed -i "s/ReadWriteOncePod/ReadWriteOnce/" "$D/vw.yaml" ;; esac
ls -l /dev/kvm; nproc; df -h / /mnt | cut -c1-80; free -m | sed -n 2p
sudo apt-get update -qq; sudo apt-get install -y -qq qemu-system-x86 qemu-utils ovmf dnsmasq-base zstd >/dev/null
curl -sfLo talosctl https://github.com/siderolabs/talos/releases/download/v1.14.9/talosctl-linux-amd64
curl -sfLo kubectl https://dl.k8s.io/release/v1.37.4/bin/linux/amd64/kubectl
curl -sfLo piraeus.yaml https://github.com/piraeusdatastore/piraeus-operator/releases/download/v2.12.1/manifest.yaml
sha256sum -c <<'S'
08a909d44f01b9e808734cef4d06c8968b98c4518af2a26f98bcbd21c7e112f8  talosctl
dbb78632a3ce9f64c5dbe98bf4200d3063ef67f806745cdf95caf0e1497f4ca8  kubectl
b3b9ca9069d32ef8b696e803e3a3988e00c7ae61c65a6f1c02d3a1271051f256  piraeus.yaml
S
chmod +x talosctl kubectl
# siderolabs/drbd, dashboard off
SCH=813a1289fdea1f3409fc0c5ab1c3a69c572d40e4d319b41052388b590c7002d2
[ "${SCENARIO:-}" != migrate ] || SCH=6d423353cba6ef7d56d5a818fff27caf23f32b90cf271eada90f706141a84ec0
curl -sfL https://factory.talos.dev/image/$SCH/v1.14.9/metal-amd64.raw.zst | zstd -qdo base.raw
sudo ip link add br9 type bridge; sudo ip addr add 10.9.0.1/24 dev br9; sudo ip link set br9 up
sudo sysctl -qw net.ipv4.ip_forward=1
sudo iptables -t nat -A POSTROUTING -s 10.9.0.0/24 ! -o br9 -j MASQUERADE
sudo iptables -I FORWARD -i br9 -j ACCEPT; sudo iptables -I FORWARD -o br9 -j ACCEPT
sudo dnsmasq --interface=br9 --bind-interfaces --dhcp-range=10.9.0.50,10.9.0.60,12h \
  --dhcp-host=52:54:00:00:00:01,10.9.0.11,n1 --dhcp-host=52:54:00:00:00:02,10.9.0.12,n2 \
  --dhcp-host=52:54:00:00:00:03,10.9.0.13,n3 --dhcp-option=3,10.9.0.1 --dhcp-option=6,10.9.0.1
./talosctl gen config lab https://10.9.0.11:6443 --kubernetes-version 1.37.4 --with-docs=false --with-examples=false -o cfg 2>/dev/null
P0=$D/patch.yaml; [ "${SCENARIO:-}" != migrate ] || P0=$D/before.yaml
./talosctl machineconfig patch cfg/controlplane.yaml --patch @"$P0" -o cp.yaml
cp cfg/talosconfig talosconfig; ./talosctl config endpoint 10.9.0.11 10.9.0.12 10.9.0.13
for n in 1 2 3; do vm start $n; done
for n in 1 2 3; do until_ok 120 timeout 1 bash -c "</dev/tcp/10.9.0.1$n/50000"; done; sleep 3
for n in 1 2 3; do ./talosctl apply-config --insecure -n 10.9.0.1$n -f cp.yaml; done
until_ok 240 ./talosctl -n 10.9.0.11 bootstrap
until_ok 120 ./talosctl -n 10.9.0.11 kubeconfig kubeconfig --force
until_ok 420 nodes_ready; k get nodes -o wide | cut -c1-140
[ "${SCENARIO:-}" != migrate ] || . "$D/migrate.sh"
say 'module and raw volume on each node'
for n in 1 2 3; do ./talosctl -n 10.9.0.1$n read /sys/module/drbd/parameters/usermode_helper; ./talosctl -n 10.9.0.1$n get discoveredvolumes | grep -E 'linstor|EPHEMERAL'; done
P=$(./talosctl -n 10.9.0.11 get discoveredvolumes -o json | python3 -c 'import sys,re;print(re.findall(r"vda\d+",[x for x in sys.stdin.read().split("\n}\n") if "r-linstor" in x][0])[0])'); echo "partition $P"
k apply -f piraeus.yaml | tail -1
until_ok 240 k -n piraeus-datastore rollout status deploy/piraeus-operator-controller-manager --timeout=10s
sed -i "s#/dev/vda5#/dev/$P#" "$D/linstor.yaml"
until_ok 120 k apply -f "$D/linstor.yaml"
until_ok 420 sats_ready; k get pods -n piraeus-datastore -o wide | cut -c1-130
until_ok 180 bash -c ". $D/lib.sh; [ \$(lin storage-pool list | grep -c LVM_THIN) = 3 ]"
lin storage-pool list | cut -c1-140
[ "${SCENARIO:-}" != durable-full ] || sed -i "s/^          env:/&\n            - {name: DATABASE_CONN_INIT, value: 'PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;'}/" "$D/vw.yaml"
k apply -f "$D/vw.yaml"; until_ok 300 vw_ready; until_ok 120 synced
lin resource list | cut -c1-150; where
python3 "$D/w.py" init
