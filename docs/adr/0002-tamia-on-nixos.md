# ADR 0002: tamia on NixOS, deployed by comin

- Status: accepted (owner decision of 2026-12-10 12:09 UTC (21:09 JST))
- Date: 2026-12-10 (UTC)

## Context

tamia is the owner's home server, a GMKtec NucBox G3 Plus (Intel N150, 7.5 GiB
RAM, 256 GB NVMe, UEFI). A read-only check on 2026-12-10 found Ubuntu 24.04 set
up by hand: `cloudflared` as a hand-written systemd unit with the token on its
command line, a unit that puts 10.1.0.10/32 on `lo`, SSH that accepts only
certificates from the account's Cloudflare Access SSH CA, and a root cron job
that reboots it at 16:55 UTC (01:55 JST) every day. It holds no data to keep and
runs no containers.

tamia connects only by Wi-Fi (Realtek RTL8852BE, driver `rtw89_8852be`); its
wired Intel I226-V port is unplugged. The owner can plug in a cable for an
install but not keep it there (2026-12-10 02:13 UTC (11:13 JST)). It must keep
running unattended after the owner leaves the house, so a change must not need
hands on the machine.

It carries the remotely managed tunnel `tamia` of risu729/infra: SSH through
Access for Infrastructure (target `tamia`, 10.1.0.10), the WARP route
10.1.0.10/32, the virtual network `tamia-exit` and kogane's Workers VPC binding
`TAMIA`. It is also to run a resident Chrome (linuxserver/chrome) that the owner
and agents use remotely.

The daily reboot is deliberate: whatever goes wrong clears by itself (owner,
2026-12-10 02:21 UTC (11:21 JST)).

## Options considered

- Talos Linux with Omni, as on OCI ([ADR 0001](0001-talos-on-oci-with-omni.md)),
  the first plan. Rejected: Talos has no Wi-Fi. Its kernel configuration
  (siderolabs/pkgs `kernel/build/config-amd64`) has `CONFIG_CFG80211` and
  `CONFIG_WLAN` off, its machine configuration has no wireless settings, and
  Talos boots with `lockdown=confidentiality` (talos v1.14.8
  `pkg/machinery/kernel/kernel.go`), so a module must be signed with the
  kernel's build key. Wi-Fi would need a self-built kernel on every Talos
  release.
- Keep Ubuntu and manage it with Ansible: no reinstall, but only the parts
  written down are managed, changes are pushed over SSH, and a change that
  breaks Wi-Fi needs hands on the machine.
- Fedora bootc with greenboot: image-based with automatic rollback after a
  failed boot check, but the image is built in public CI, so the Wi-Fi
  passphrase and tunnel token could not be in it and would be placed by hand.
- NixOS, deployed by comin. The whole system (packages, services, Wi-Fi,
  encrypted secrets, the containers and the reboot timer) is one flake in this
  repository. comin on tamia polls the repository and switches to `main`; a
  branch `testing-tamia` is deployed with `switch-to-configuration test`, which
  does not change the boot entry, so the next daily reboot returns to the last
  `main` deployment. Chosen.
- NixOS with `system.autoUpgrade` (`flake`, `operation`, `allowReboot`): the
  fallback if comin stops being maintained. It has no testing branch.

comin (github.com/nlewo/comin, MIT) is written mostly by one person, Antoine
Eiche; it has been developed since 2022-06-08, had five releases in 2026
(v0.10.0 to v0.14.0 on 2026-07-19) and is not in nixpkgs. That concentration is
the accepted risk; the fallback above replaces it without reinstalling.

## Decision

- 2026-12-10 12:09 UTC (21:09 JST): tamia runs NixOS, deployed by comin from
  this repository. Talos, Ubuntu with Ansible and Fedora bootc are not used.
- The configuration lives in [`hosts/tamia/`](../../hosts/tamia/), a flake of
  its own (comin's `repositorySubdir`). This repository is public, so comin
  reads it without a credential.
- 2026-12-11 02:12 UTC (11:12 JST), owner: tamia follows the latest releases.
  nixpkgs is on `nixos-unstable` instead of `nixos-26.11`, and Renovate relocks
  it daily. `cloudflared` runs Cloudflare's own image, because nixpkgs had not
  packaged 2026.12.0 on any branch eight days after its release; Renovate moves
  the image to each release.
- Secrets (Wi-Fi network block, tunnel token, the login password hash) are in
  `hosts/tamia/secrets.yaml`, originally encrypted to the owner and tamia. On
  2026-12-20 19:08 UTC (2026-12-21 04:08 JST) the owner chose
  [one identity per environment](../bootstrap.md#10-age-key-pair). Only tamia's
  post-quantum recipient (`age1pq1…`) remains for new encryption. The
  [existing ciphertext](../tamia.md#secrets) stays until the next edit. sops-nix
  decrypts on tamia. The file is public, so no classical recipient is added:
  sops-nix's default of deriving tamia's keys from its Ed25519 and RSA SSH host
  keys is turned off (owner, 2026-12-10 14:01 UTC (23:01 JST)).
- `cloudflared` keeps the existing tunnel and token, so the infra resources and
  kogane do not change.
- 2026-12-29 14:09 UTC (23:09 JST), owner: tamia does not become a Kubernetes
  cluster. Its services and network rules stay in NixOS
  ([comparison](#a-cluster-on-tamia)).

## A cluster on tamia

On 2026-12-29 the owner asked about managing tamia like the OCI cluster, with
network rules in Cilium, and then chose to keep NixOS alone. An agent compared
these forms from documentation, a read-only look at tamia and a lab in a cloud
container. Nothing was tried on tamia.

| Form | Finding |
| --- | --- |
| A Talos virtual machine on NixOS, as a cluster of its own in Omni | The agent's suggestion. The same Talos, Omni, Cilium and Flux as on OCI, for a fixed 3 GiB of memory |
| k3s on NixOS | Only Cilium and Flux are shared. Cilium would change the network of the host that carries SSH, Podman and WARP |
| Proxmox VE with LXC | Erases the disk. Proxmox [advises against Wi-Fi](https://pve.proxmox.com/wiki/WLAN), and NixOS can run virtual machines too |
| Joining the OCI cluster | The nodes talk over [private VCN addresses](../cluster.md#dual-stack), so every node's network would have to change. tamia restarts daily |

- tamia had 6.0 of 7.5 GiB of memory available at 04:57 UTC (13:57 JST), and
  `/dev/kvm`. Memory did not rule out a cluster.
- The lab ran Kubernetes 1.37.4 and Cilium 1.20.6, without Omni and over IPv4
  only. The Talos 1.14.9 virtual machine used about 1.2 GiB with both. It had
  no KVM and was too slow to start ordinary pods, Flux included, so the
  policies below were tested on k3s against local servers.
- The policy of the [internet exit](../exit.md), with a deny rule added for the
  router's public address, kept a pod from stand-ins for the home network and
  that address. It did not cover a pod on the host network, so `cloudflared`
  would have to leave that network for the policy to apply.

## Consequences

- The reinstall erases tamia's disk and needs a cable for its duration:
  nixos-anywhere cannot bring up Wi-Fi. The owner approves the date and does it
  at home ([runbook](../tamia.md#install)).
- Every merge that changes `hosts/tamia/` reaches tamia within about a minute.
  CI builds the system on every PR, and Renovate does not automerge under
  `hosts/`.
- A change that breaks the network after it is merged needs the console. Risky
  changes go to `testing-tamia` first.
- Disk encryption is not decided; tamia's disk is not encrypted today.
- `nixos-unstable` brings new major versions without a release cycle. CI builds
  every update, but a regression that only shows on the machine (Wi-Fi, the
  kernel) needs the console or a rollback from the boot menu, so read the lock
  file PRs before merging.

## Verification

- 2026-12-10: `nix flake check` and a build of
  `nixosConfigurations.tamia.config.system.build.toplevel` succeeded locally;
  the system contains the `rtw89` RTL8852B firmware, and wpa_supplicant starts
  with `-I /run/secrets/wireless-conf`.
- 2026-12-11: the same build on `nixos-unstable` (f13cc22) with `cloudflared`
  from Cloudflare's image succeeded locally
  ([PR 60](https://github.com/risu729/nebus/pull/60)).
- 2026-12-11 06:33 UTC (15:33 JST): installed. Wi-Fi, the hardware watchdog and
  the tunnel with the existing token from the container work, also after a power
  cycle without the cable at 06:42 UTC (15:42 JST)
  ([record](../tamia.md#record-of-2026-12-11)).
