# tamia

tamia is the owner's home server, a GMKtec NucBox G3 Plus on home Wi-Fi. It runs
NixOS from [`hosts/tamia/`](../hosts/tamia/), deployed by comin
([ADR 0002](adr/0002-tamia-on-nixos.md)).

Status on 2026-12-10: the configuration builds (locally; CI builds it on every PR);
tamia still runs the Ubuntu installed by hand, and `hosts/tamia/secrets.yaml` holds the
real values, encrypted to the owner and tamia
([PR 49](https://github.com/risu729/nebus/pull/49)). The steps in
[Before the day](#before-the-day) are done; tamia's age identity is in the owner's
Bitwarden secure note `tamia age key (SOPS)` and in `work/tamia` of the thinkpad's
checkout. Nothing here has been applied.

## What runs

| File | What it sets |
| --- | --- |
| [`flake.nix`](../hosts/tamia/flake.nix) | Inputs: nixpkgs `nixos-unstable`, disko, sops-nix, comin; output `nixosConfigurations.tamia` |
| [`configuration.nix`](../hosts/tamia/configuration.nix) | systemd-boot, sops-nix's file, comin |
| [`hardware.nix`](../hosts/tamia/hardware.nix) | Kernel modules and CPU; replaced by the generated file at the install |
| [`disko.nix`](../hosts/tamia/disko.nix) | `/dev/nvme0n1`: 1 GiB ESP on `/boot`, 4 GiB swap, ext4 root |
| [`network.nix`](../hosts/tamia/network.nix) | Hostname, systemd-networkd with DHCP, wpa_supplicant, 10.1.0.10/32 on `lo` |
| [`ssh.nix`](../hosts/tamia/ssh.nix) | sshd for Cloudflare's short-lived certificates only; user `risu` |
| [`cloudflared.nix`](../hosts/tamia/cloudflared.nix) | Connector of tunnel `tamia`: Cloudflare's image in Podman, host network, `--token-file` |
| [`chrome.nix`](../hosts/tamia/chrome.nix) | `linuxserver/chrome` in Podman on 127.0.0.1:3000 |
| [`maintenance.nix`](../hosts/tamia/maintenance.nix) | Time zone, reboot at 16:55 UTC (01:55 JST), hardware watchdog, Nix garbage collection |

- SSH: tunnel `tamia` serves `ssh://localhost:22`, and Access for Infrastructure target
  `tamia` reaches 10.1.0.10. Policy `Owner SSH` allows the username `risu` (read from
  the Access API on 2026-12-10). sshd trusts two CAs: the account's
  (`GET /accounts/{account_id}/access/gateway_ca`), used by Access for Infrastructure,
  and that of the SSH application `tamia` for `tamia.risunosu.com`
  (`GET /accounts/{account_id}/access/apps/{app_id}/ca`). No `authorized_keys`, no
  passwords; port 22 is closed on the LAN.
- Chrome: reachable only on the host. A hostname on tunnel `tamia` behind an Access
  application for the owner is pending in risu729/infra. The image runs Chrome with
  `--no-sandbox` and gives its terminal passwordless sudo inside the container, so the
  Access application is its only protection.
- The daily reboot is the owner's choice (2026-12-10 02:21 UTC (11:21 JST)): whatever
  goes wrong clears by itself.

## Changes and deployment

comin on tamia fetches `https://github.com/risu729/nebus.git` every 60 seconds (its
default), builds `hosts/tamia` and:

- on a new commit of `main`, runs `switch-to-configuration switch`: the change is live
  and becomes the boot default;
- on a new commit of branch `testing-tamia`, runs `switch-to-configuration test`: live
  until the next reboot, which returns to the last `main` deployment.

To change tamia, open a PR. CI builds the system (`CI Check`). For a change that could
cut tamia off (network, SSH, `cloudflared`, boot), rebase the PR on the current `main`
and push its head to `testing-tamia` first. comin deploys a testing commit only when it
is on top of the newest `main` commit it has fetched, and otherwise only records an
error, so check with `comin status` that the commit was deployed. Then check that SSH
through the tunnel works and the tunnel is healthy before merging. A deployment from
`testing-tamia` ends at the next reboot, 16:55 UTC (01:55 JST) at the latest.

Pushing to `testing-tamia` runs code as root on tamia without a PR or CI, so the
`testing-tamia` ruleset lets only the repository admin create, update or delete it
([delivery](delivery.md#repository-configuration)).

To roll back, revert the PR. If tamia is unreachable, choose an older generation in
the systemd-boot menu at the console.

On tamia, `comin status` shows the deployed commit, and `journalctl -u comin` the
builds.

## Dependency updates

Renovate ([development](development.md#updating-dependencies)):

- tamia follows the latest releases ([ADR 0002](adr/0002-tamia-on-nixos.md)). The
  `nix` manager (enabled in `.github/renovate.json`) relocks all inputs, `nixpkgs` on
  `nixos-unstable` and sops-nix's default branch, in the lock file maintenance, which
  runs daily between 00:00 and 04:00 UTC (09:00 and 13:00 JST) instead of the preset's
  weekly.
- disko and comin follow release tags. The `nix` manager only relocks a tag, so a
  custom manager updates the tag in `flake.nix`. Its PR fails CI until someone runs
  `nix flake lock ./hosts/tamia` and pushes `flake.lock`.
- A custom manager updates the tags and digests of the images: Chrome, and
  `cloudflared`, which runs Cloudflare's image because nixpkgs packages its releases
  late.
- Nothing under `hosts/` automerges: a merge deploys to tamia.

## Secrets

`hosts/tamia/secrets.yaml` is encrypted with sops to the owner's and tamia's age
recipients. Edit it only with `sops` and never commit it decrypted.

| Key | Content |
| --- | --- |
| `cloudflared-token` | The token of tunnel `tamia` (the one the current connector uses) |
| `wireless-conf` | wpa_supplicant network block, below |
| `risu-password` | Login and sudo password hash of `risu` from `mkpasswd -m yescrypt` |

`wireless-conf` holds the whole block, so the network name is not in the public file
tree. For WPA2, use the hexadecimal `psk` that `wpa_passphrase` prints rather than the
passphrase. A WPA3-only network needs the passphrase in quotes with `key_mgmt=SAE` and
`ieee80211w=2` instead.

```text
network={
  ssid="<network name>"
  psk=<64 hexadecimal characters>
}
```

tamia decrypts with its own post-quantum age identity (`age-keygen -pq`, recipient
`age1pq1…`) at `/var/lib/sops-nix/key.txt`, made before the install and given to it with
`--extra-files`, so it can decrypt on its first boot. Every recipient in `.sops.yaml`
must be `age1pq1…`: the file is public, and a classical recipient (such as one derived
from an SSH host key with `ssh-to-age`) would let a future quantum computer decrypt it
(owner, 2026-12-10 14:01 UTC (23:01 JST)). The SSH host keys are not used for secrets.
NixOS makes them at the first boot: RSA, Ed25519 and the hybrid post-quantum
ML-DSA-44/Ed25519 (`services.openssh.hostKeys`), and sshd's first key exchange is the
hybrid `mlkem768x25519-sha256`.

## Install

The install erases tamia's disk. The owner approves the date and does it at home with
a LAN cable; tunnel `tamia` (SSH, `tamia-exit`, kogane's `TAMIA` binding) is down from
the erase until NixOS starts `cloudflared`.

### Before the day

On a Linux machine with Nix (on the thinkpad, Nix in WSL), in a checkout of this
repository. `work/` is ignored by Git.

1. Make tamia's age identity and keep it, because a reinstall must reuse it:

   ```sh
   mkdir -p work/tamia/var/lib/sops-nix
   nix shell nixpkgs#age -c age-keygen -pq -o work/tamia/var/lib/sops-nix/key.txt
   ```

   Save the whole file in a Bitwarden secure note, as the owner's `nebus age key
   (SOPS)` is. tamia's is the note `tamia age key (SOPS)`; to reinstall, put its
   content back at that path instead of making a new identity.

2. Add its recipient (`age-keygen -y` of the file) to `.sops.yaml` after the owner's,
   separated by a comma.

3. Encrypt the three values to the recipients of `.sops.yaml`, the owner typing them:
   either `nix shell nixpkgs#sops -c sops edit hosts/tamia/secrets.yaml` after
   `sops updatekeys` (both need the owner's identity from Bitwarden in
   `SOPS_AGE_KEY_FILE`), or
   `sops encrypt --filename-override hosts/tamia/secrets.yaml --output hosts/tamia/secrets.yaml`
   of a plaintext kept in `/dev/shm` and shredded afterwards. The flake's `secrets`
   check (CI) fails if a value is not encrypted or the file's recipients differ from
   `.sops.yaml`.

4. Open a PR with `.sops.yaml` and `secrets.yaml`, and merge it once CI passes.

### On the day

1. Connect tamia's wired port to the router and note its address. tamia is still on
   Ubuntu and reachable through the tunnel.

2. On Ubuntu, let the Nix machine log in as root over the LAN: append its SSH public
   key to `/root/.ssh/authorized_keys`, and check that `sudo sshd -T | grep -i
   permitrootlogin` does not say `no`.

3. From the Nix machine, in the repository:

   ```sh
   nix run github:nix-community/nixos-anywhere/1.14.0 -- \
     --flake ./hosts/tamia#tamia \
     --generate-hardware-config nixos-generate-config ./hosts/tamia/hardware.nix \
     --extra-files work/tamia \
     --target-host root@<wired address>
   ```

   `--extra-files` copies everything under `work/tamia` to `/`, so it must hold only
   `var/lib/sops-nix/key.txt` (mode 600). nixos-anywhere kexecs into its installer
   (wired network only), partitions with `disko.nix`, installs and reboots.

4. With the cable still in, on the console (port 22 is closed on the LAN), check
   `networkctl` (the Wi-Fi interface is `routable`),
   `systemctl status podman-cloudflared`, and SSH through the tunnel as `risu`.

5. Unplug the cable, reboot, and check SSH through the tunnel again.

6. Open a PR with the generated `hardware.nix` and merge it. Until then comin deploys
   the hand-written one from `main`.

7. Check the Cloudflare dashboard: tunnel `tamia` healthy, and the exit IP through
   `tamia-exit`.

## Pending

- Chrome's hostname and Access application, in risu729/infra.
- Disk encryption: tamia's disk is not encrypted. Unlocking at each daily reboot needs a
  TPM2, not yet checked on this model.
- Verify at the install: SSH through `tamia.risunosu.com` (its certificates carry the
  login email's local part as principal, which must be `risu`), RTL8852BE on NixOS, a
  `network` block read through wpa_supplicant's `-I` file, the hardware watchdog driver,
  and that Nix runs in the thinkpad's WSL.
