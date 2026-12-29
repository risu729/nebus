# tamia

tamia is the owner's home server, a GMKtec NucBox G3 Plus on home Wi-Fi. It runs
NixOS from [`hosts/tamia/`](../hosts/tamia/), deployed by comin
([ADR 0002](adr/0002-tamia-on-nixos.md)).

Installed on 2026-12-11 06:33 UTC (15:33 JST), replacing the Ubuntu installed by
hand ([record](#record-of-2026-12-11)). tamia's age identity is also in the
owner's Bitwarden secure note `tamia age key (SOPS)`.

## What runs

| File | What it sets |
| --- | --- |
| [`flake.nix`](../hosts/tamia/flake.nix) | Inputs: nixpkgs `nixos-unstable`, disko, sops-nix, comin; output `nixosConfigurations.tamia` |
| [`configuration.nix`](../hosts/tamia/configuration.nix) | systemd-boot, sops-nix's file, comin |
| [`hardware.nix`](../hosts/tamia/hardware.nix) | Kernel modules and CPU, from `nixos-generate-config` on tamia |
| [`disko.nix`](../hosts/tamia/disko.nix) | `/dev/nvme0n1`: 1 GiB ESP on `/boot`, 4 GiB swap, ext4 root |
| [`network.nix`](../hosts/tamia/network.nix) | Hostname, systemd-networkd with DHCP, resolved without LLMNR or mDNS, wpa_supplicant, no deep power saving in the Wi-Fi driver, 10.1.0.10/32 on `lo` |
| [`ssh.nix`](../hosts/tamia/ssh.nix) | sshd for Cloudflare's short-lived certificates only; user `risu` |
| [`cloudflared.nix`](../hosts/tamia/cloudflared.nix) | Connector of tunnel `tamia`: Cloudflare's image in Podman, host network, `--token-file` |
| [`cloudflared-egress.nix`](../hosts/tamia/cloudflared-egress.nix) | Keeps `cloudflared` from the home network ([firewall](#the-connectors-firewall)) |
| [`chrome.nix`](../hosts/tamia/chrome.nix) | `linuxserver/chrome` in Podman, in container `warp`'s network namespace, its extension folder and managed policy |
| [`chrome-warp.nix`](../hosts/tamia/chrome-warp.nix) | Container `warp`: Cloudflare WARP for Chrome only, Selkies' publish on 127.0.0.1:3000, `chrome-warp` |
| [`matrix-relay.nix`](../hosts/tamia/matrix-relay.nix) | Not imported yet: the way out of the [chat bridges](matrix.md#way-out-through-tamia) |
| [`maintenance.nix`](../hosts/tamia/maintenance.nix) | Time zone, reboot at 16:55 UTC (01:55 JST), reboot on a [Wi-Fi hang](#wi-fi-hangs), hardware watchdog, Nix garbage collection |

- SSH: only over WARP, through Access for Infrastructure target `tamia`
  (10.1.0.10). Policy `Owner SSH` allows the username `risu` (read from the
  Access API on 2026-12-10). sshd trusts only the account's CA
  (`GET /accounts/{account_id}/access/gateway_ca`). No browser-rendered SSH: the
  SSH application `tamia.risunosu.com`, its CA and its tunnel route were deleted
  ([risu729/infra#285](https://github.com/risu729/infra/issues/285); owner,
  2026-12-11 16:39 UTC (2026-12-12 01:39 JST)). No `authorized_keys` (not even
  in a home directory), no passwords; port 22 is closed on the LAN.
- Local services listen on 127.0.0.1 where they can: comin's metrics,
  `cloudflared`'s metrics (Cloudflare's image would bind 0.0.0.0) and Chrome.
  Still on every address: sshd. 10.1.0.10 on `lo` is reachable over WARP.
  resolved's LLMNR and mDNS are off (`services.resolved.settings.Resolve.LLMNR`
  and `.MulticastDNS`; owner, 2026-12-11 16:27 UTC (2026-12-12 01:27 JST) and
  2026-12-12 02:02 UTC (11:02 JST)): both default to on in systemd, and mDNS
  listened on UDP 5353 on every address.
- Chrome: published only on 127.0.0.1 (by container `warp`, whose network
  namespace Chrome shares; see [Chrome's WARP](#chromes-warp)). Podman's bridge
  turns on IP forwarding and its forward chain accepts by default, so the
  firewall drops new forwarded connections into `podman+` that do not come from
  it; otherwise a LAN host routing 10.88.0.0/16 through tamia would reach
  Selkies. IPv4 traffic of virtual network `tamia-exit` leaves from
  `cloudflared` itself, not through FORWARD. The Gateway rule `Block private
  addresses` in
  [infra](https://github.com/risu729/infra/blob/main/cloudflare/network-routing.tf)
  and [the connector's firewall](#the-connectors-firewall) keep it out of
  10.88.0.0/16. Chrome is
  at `https://desk.risunosu.com` (owner asked for the hostname on 2026-12-11
  15:08 UTC (2026-12-12 00:08 JST) and chose the name at 15:09 UTC (00:09 JST)).
  Tunnel `tamia` serves it from `http://localhost:3000` behind Access
  application `desk` (policy `Owner access`, email one-time PIN only, 24-hour
  session). The ingress rule has "Protect with Access", so cloudflared itself
  rejects requests without `desk`'s Access token: an agent chose it as the
  stricter option at no cost, since Access is Selkies' only login. The manual
  setup on 2026-12-11 15:09-15:10 UTC (2026-12-12 00:09-00:10 JST) is now
  [managed in infra](https://github.com/risu729/infra/pull/314). See the
  [Access application](https://github.com/risu729/infra/blob/main/cloudflare/access-desk.tf)
  and
  [tunnel ingress](https://github.com/risu729/infra/blob/main/cloudflare/network-tunnel.tf).
  The owner used it end to end on 2026-12-11 by 15:55 UTC (00:55 JST): Access
  login, the stream, loading Pateat from `/extensions` and Claude in Chrome. The
  image runs Chrome with `--no-sandbox` and `--password-store=basic`.
  `HARDEN_DESKTOP` removes the desktop's terminals, the passwordless sudo and
  `xdg-open` inside the container, and Selkies' file transfers: files reach
  Chrome only from tamia: `/var/lib/chrome` (its `/config`) and
  `/var/lib/chrome-extensions` (read-only `/extensions`, see below), and the
  policy file from the Nix store. `SELKIES_ALLOWED_ORIGINS = ""` restores
  Selkies' same-origin check, which the image sets to `*`: a browser opens the
  stream's WebSocket only from a page whose Origin matches the request's Host.
  Selkies has no login of its own: Access is its gate (owner, 2026-12-11 14:40
  UTC (23:40 JST): Access is trusted, so no basic auth and no sharing switches).
  An SSH forward does not reach it: Access for Infrastructure does not support
  local or remote port forwarding
  ([known limitations](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/use-cases/ssh/ssh-infrastructure-access/#known-limitations)),
  and `ssh -L 13000:127.0.0.1:3000 risu@10.1.0.10` was refused with
  "administratively prohibited" on 2026-12-12 02:45 UTC (11:45 JST).
- The owner turned off Chrome's own password saving and address and card
  autofill (2026-12-11 16:07 UTC (2026-12-12 01:07 JST)) with the managed
  policies `PasswordManagerEnabled`, `AutofillAddressEnabled` and
  `AutofillCreditCardEnabled`; logins come from Pateat and Bitwarden. Chrome
  stops saving new entries, but entries saved before stay until deleted in its
  settings.
- Chrome's extensions (owner, 2026-12-11 14:40 UTC (23:40 JST)):
  - Claude in Chrome comes from the Chrome Web Store through the managed policy
    `ExtensionSettings` (`normal_installed`): Chrome installs and updates it,
    and the owner can still turn it off. Chrome shows that it is managed.
  - Pateat is not on the Chrome Web Store. risu copies a build of
    `apps/extension/.output/chrome-mv3/` from risu729/pateat into
    `/var/lib/chrome-extensions/pateat/` over SSH, then loads
    `/extensions/pateat` with "Load unpacked" in `chrome://extensions`
    (developer mode). Its manifest key fixes the extension ID. To update,
    replace the folder with files the container user can read, e.g.
    `rsync -r --delete --chmod=D755,F644 .output/chrome-mv3/ tamia:/var/lib/chrome-extensions/pateat/`,
    and press the reload button there. The mount is read-only, which suits
    Pateat's current permissions (no declarativeNetRequest rulesets, which
    Chrome would index into the folder).
  - Accepted: a session as `risu` can change Pateat's code without sudo, and
    Chrome runs it at the next reload or the daily reboot. Only the owner logs
    in as `risu`.
- The daily reboot is the owner's choice (2026-12-10 02:21 UTC (11:21 JST)):
  whatever goes wrong clears by itself.

### Chrome's WARP

Chrome leaves through Cloudflare WARP like the owner's PC, and tamia itself does
not (owner asked 2026-12-11 16:38 UTC (2026-12-12 01:38 JST); design approved
and enrollment as the owner chosen 17:07 UTC (02:07 JST)). WARP on the host
would also carry `cloudflared`, so tunnel `tamia` and the IPv4 egress of virtual
network `tamia-exit` would leave through WARP.

- Container `warp` runs `warp-svc` from nixpkgs' `cloudflare-warp` (headless),
  with the version overridden to the latest Linux GA while nixpkgs is behind.
  The image is built by Nix (`dockerTools.streamLayeredImage`) and loaded at
  each start; no registry. Chrome joins its network namespace
  (`--network=container:warp`), so `warp` publishes Selkies on 127.0.0.1:3000
  and the tunnel's ingress `http://localhost:3000` is unchanged. Chrome has no
  `NET_ADMIN`; `warp` has `NET_ADMIN` and `NET_RAW` and `/dev/net/tun`. When
  `warp` stops, Chrome does too (`BindsTo=`), and `warp` starts it again when it
  is back (`Upholds=`), so a new WARP version or a crash of `warp-svc` cuts the
  stream once.

- Chrome's DNS: Chrome reads `/run/chrome-dns/resolv.conf` (its
  `/etc/resolv.conf`): WARP's resolver (127.0.2.2, 127.0.2.3) while `warp-svc`
  reports `Connected`, else 1.1.1.1 and 1.0.0.1. tmpfiles creates it direct at
  boot; each start of `warp` waits up to 20 seconds for `Connected` and sets it
  before Chrome starts, because Chrome misses a change made while it is still
  starting (after the reboot at 2026-12-12 16:55 UTC (2026-12-13 01:55 JST) it
  kept asking 1.1.1.1). Service `chrome-dns-follow` asks `warp-svc` every 5
  seconds through its socket (`/run/chrome-warp-svc`) and, on a change, writes
  the file through `podman exec chrome`, since Chrome sees a change only through
  inotify on its own `/etc`. A late first connection, a drop or
  `chrome-warp on|off` reaches Chrome within 5 seconds, and is written 3 times,
  5 seconds apart, for a Chrome that is still starting. Before enrollment, or
  when WARP cannot connect, each start of `warp` holds Chrome back about 20
  seconds. Any state but `Connected`, a brief reconnect included, sends Chrome's
  queries direct, outside Gateway's DNS policies, until WARP is back.
  `warp-cli connect` alone proves nothing: it reports success even without a
  registration. Two simpler setups failed on testing-tamia on 2026-12-12:
  sharing `warp`'s resolv.conf, which `warp-svc` rewrites (Chrome kept asking
  Podman's upstreams, 8.8.8.8, at 02:45 UTC (11:45 JST)), and a fixed file
  listing 1.1.1.1 after WARP's resolver (Chrome also sent queries to 1.1.1.1
  while connected, at 02:5x UTC (11:5x JST)); in both, Gateway's AdAway policy
  blocked nothing. Rewriting the file from the host alone left Chrome on
  127.0.2.2 after `chrome-warp off`, without DNS (03:05 UTC (12:05 JST)). The
  policy `DnsOverHttpsMode = "off"` keeps Chrome's own secure DNS off, even from
  its settings.

- Selkies stays reachable because the Default device profile excludes
  `10.64.0.0/10` (with 10.88.0.0/16, Podman's bridge) from the tunnel: the
  publish reaches the namespace from the bridge's gateway. Removing that
  exclude, or switching the profile to include mode, cuts `desk.risunosu.com`
  off until `chrome-warp off`.

- Each WARP device gets a virtual IP (100.96.0.0/12) that other WARP devices can
  reach, and Selkies listens on every address of the namespace without a login.
  The entrypoint drops new connections that arrive on `CloudflareWARP` (nftables
  table `inet chrome-guard`), so Access application `desk` stays the only way
  in. On 2026-12-12 02:46 UTC (11:46 JST) port 3000 of 100.96.0.7 timed out from
  the owner's PC over WARP (ping too, so this does not show whether the rule or
  Cloudflare stopped it).

- Enrolled as the owner, so Gateway logs show the owner, and Access applications
  let Chrome in without a login through WARP authentication
  (`allow_authenticate_via_warp`), as on the owner's PC. Agents that drive this
  Chrome reach what the owner's PC reaches. A service token was the alternative
  (`non_identity@`, Access logins as before).

- Switching, over SSH as `risu`:

  ```sh
  sudo chrome-warp off     # Chrome leaves from home directly
  sudo chrome-warp on
  sudo chrome-warp status  # warp-cli, Chrome's DNS, cdn-cgi/trace, an AdAway probe
  ```

  These three need no password (`security.sudo.extraRules`); `chrome-warp cli`
  does. `off` lasts until `warp` starts again: each start, the daily reboot
  included, runs `warp-cli connect` (owner, 2026-12-11 17:09 UTC (2026-12-12
  02:09 JST)). The device profile connects nothing by itself
  (`auto_connect: 0`). While off or without a registration, Chrome leaves from
  home. `warp-svc` is the container's main process, so when it crashes Chrome
  stops with it rather than leaving from home.

- Sites that reject WARP follow risu729/infra `docs/network-adoption.md`, "Sites
  that reject WARP": the Default profile's excludes and hostname routes apply to
  this Chrome as to the owner's PC.

- Enrollment, once (registration lives in `/var/lib/chrome-warp`): run
  `sudo chrome-warp cli registration new risu729`, open the URL it prints in a
  browser and log in, then copy the
  `com.cloudflare.warp://risu729.cloudflareaccess.com/auth?token=…` link from
  the success page's source and run
  `sudo chrome-warp cli registration token '<that link>'`, then
  `sudo chrome-warp on`. The owner pastes the token. A 401 means the token
  expired: reload the page for a new one. The device is `tamia-chrome` in
  Cloudflare's device list.

### The connector's firewall

`cloudflared` runs on the host network as user 65532. nftables table
`inet cloudflared-egress` rejects its new and open connections to private,
shared (100.64.0.0/10), link-local and multicast addresses, and to the router's
public address. Loopback stays open, so SSH on 10.1.0.10, `desk` and resolved
keep working, and so does the internet. Other users of tamia are not affected.
The owner approved it on 2026-12-29 at 04:28 UTC (13:28 JST), together with
[one Gateway rule](https://github.com/risu729/infra/pull/923) that blocks
private addresses on every virtual network.

- The router answers on its public address from inside. The provider can change
  that address, so `cloudflared-egress-router` asks
  `https://www.cloudflare.com/cdn-cgi/trace` for it every 5 minutes and replaces
  the entry in the table. The address stays in memory: never write it to this
  repository, a log or an issue. After a reboot, a reload of the table or a
  change of address, the current address is open until the next successful run.
- The chain runs before Podman's DNAT, so it sees `desk`'s 127.0.0.1:3000 and
  not the container's address.
- tamia has no global IPv6 address. If the home network gets IPv6, its devices'
  global addresses need a rule too.
- The build checks the table in a kernel library, so a table that nft refuses is
  not deployed. If it still cannot be loaded, `cloudflared` starts without it,
  because the tunnel is the only remote way in to repair tamia, and the load is
  retried every 30 seconds. Nothing sends an alert, so look after a change of
  the kernel or of nftables. While the table is missing, `systemctl --failed`
  lists `cloudflared-egress-router` within about 5 minutes, and
  `systemctl status cloudflared-egress` shows nft's error. For the counters, use
  `sudo nft list table inet cloudflared-egress`, which prints the address.

## Changes and deployment

comin on tamia fetches `https://github.com/risu729/nebus.git` every 60 seconds
(its default), builds `hosts/tamia` and:

- on a new commit of `main`, runs `switch-to-configuration switch`: the change
  is live and becomes the boot default;
- on a new commit of branch `testing-tamia`, runs
  `switch-to-configuration test`: live until the next reboot, which returns to
  the last `main` deployment.

To change tamia, open a PR. CI builds the system (`Check and build tamia`). For
a change that could cut tamia off (network, SSH, `cloudflared`, boot), rebase
the PR on the current `main` and push its head to `testing-tamia` first. comin
deploys a testing commit only when it is on top of the newest `main` commit it
has fetched, and otherwise only records an error, so check with `comin status`
that the commit was deployed. Then check that SSH through the tunnel works and
the tunnel is healthy before merging. A deployment from `testing-tamia` ends at
the next commit of `main` of any kind (Renovate merges tool updates often) or at
the next reboot, 16:55 UTC (01:55 JST), whichever comes first. After the PR is
merged, the old `testing-tamia` is no longer on top of `main`, and comin records
an error on every poll until the branch is moved.

If a commit of `main` fails to evaluate or build on tamia, comin records the
error and keeps the running system. It does not evaluate a failed commit again
until the next commit or until comin restarts, at the daily reboot at the
latest. A failed build is retried every 30 seconds with no limit (comin's
defaults since v0.15.0: `services.comin.buildRetryTimer = 30`,
`services.comin.buildAttemptsLimit = 0`) until it succeeds, a newer commit
replaces it, or comin restarts.

Pushing to `testing-tamia` runs code as root on tamia without a PR or CI, so the
`testing-tamia` ruleset lets only the repository admin create, update or delete
it
([delivery](delivery.md#repository-configuration)).

To roll back, revert the PR. If tamia is unreachable, choose an older generation
in the systemd-boot menu at the console. comin keeps boot entries for its last 3
deployments (`retention.deployment_boot_entry_capacity`), plus the install's.

On tamia, `comin status` shows the deployed commit, and `journalctl -u comin`
the builds.

## Dependency updates

Renovate ([development](development.md#updating-dependencies)):

- tamia follows the latest releases ([ADR 0002](adr/0002-tamia-on-nixos.md)).
  The `nix` manager (enabled in `.github/renovate.json`) relocks all inputs,
  `nixpkgs` on `nixos-unstable` and sops-nix's default branch, in the lock file
  maintenance, which runs daily between 00:00 and 04:00 UTC (09:00 and 13:00
  JST) instead of the preset's weekly.
- disko and comin follow release tags. The `nix` manager only relocks a tag, so
  a custom manager updates the tag in `flake.nix`. Its PR fails CI until someone
  runs `nix flake lock ./hosts/tamia` and pushes `flake.lock`.
- A custom manager updates the tags and digests of the images: Chrome, and
  `cloudflared`, which runs Cloudflare's image because nixpkgs packages its
  releases late.
- A custom manager reads Cloudflare's APT repository (`deb` datasource) for
  `cloudflare-warp` and updates the version in `chrome-warp.nix`. Renovate
  cannot update the Nix hash, so the PR fails CI; an agent takes the hash from
  the failed build and pushes it to Renovate's branch.
- Nothing under `hosts/` automerges: a merge deploys to tamia. An agent reviews
  these PRs (changelog, CI's build) and merges them (owner, 2026-12-11 03:47 UTC
  (12:47 JST)): lock file maintenance and image PRs directly, a disko or comin
  tag PR after pushing the relocked `flake.lock` to Renovate's branch. A broken
  image is reverted like any PR: comin polls GitHub directly, and the old image
  stays in local storage.
- A scheduled agent run does this review every day at 23:31 UTC (08:31 JST), so
  a lock file maintenance PR, opened in the window above, waits about 20 hours
  for it (owner, 2026-12-11 07:56 UTC (16:56 JST)). The same run reviews the
  Renovate PRs of risu729/infra and risu729/skills, grouped by dependency, since
  the owner merged the two morning tasks on 2026-12-18 at 18:11 UTC (2026-12-19
  03:11 JST). Updates of the shared development workflow and shared
  configuration go to the Repos project instead
  ([infra procedure](https://github.com/risu729/infra/blob/main/docs/development.md#daily-renovate-review)).
- The lock file maintenance PR covers every lock file, `mise.lock` and
  `oci/.terraform.lock.hcl` included, so merging it can run the OCI apply; read
  its plan first.

## Secrets

Use only tamia's own age identity to edit and recover
`hosts/tamia/secrets.yaml`. The current file also accepts the old owner key.
It already works with tamia alone. The [creation rule](../.sops.yaml) now
names just tamia. The hk and Nix checks accept both recipients only for the
exact original ciphertext, identified by SHA-256.

At the [next edit](https://github.com/risu729/nebus/issues/213), set
`SOPS_AGE_KEY_FILE` to a private copy of tamia's identity outside the checkout.
Before entering new values, run these commands from the repository root:

```sh
sops updatekeys hosts/tamia/secrets.yaml
sops rotate -i hosts/tamia/secrets.yaml
sops edit hosts/tamia/secrets.yaml
```

Confirm the recipient change removes only the old owner. The first command
rewraps the same data key. Git history still provides it to holders of the old
identity. The second command replaces the data key before the edit. Verify
decryption with tamia, remove the legacy exceptions in the
[hk check](../.github/scripts/check-sops.js) and
[flake](../hosts/tamia/flake.nix) and commit only the final encrypted file and
check changes. Old revisions remain readable with the old key. Rotate exposed
credentials separately.

On 2026-12-20 19:15 UTC (2026-12-21 04:15 JST) an agent tested this
transition on Linux with SOPS 3.13.3, age 1.4.0 and three disposable
post-quantum identities. Both original identities opened the synthetic
host file. After `updatekeys` and `rotate`, only the host identity opened
it. Only the cluster identity opened a separate encrypted Kubernetes
Secret. Both files passed the structural check. This exercise did not
use real secrets, sops-nix or Flux.

| Key | Content |
| --- | --- |
| `cloudflared-token` | The token of tunnel `tamia` (the one the current connector uses) |
| `wireless-conf` | wpa_supplicant network block, below |
| `risu-password` | Login and sudo password hash of `risu` from `mkpasswd -m yescrypt` |

`wireless-conf` holds the whole block, so the network name is not in the public
file tree. For WPA2, use the hexadecimal `psk` that `wpa_passphrase` prints
rather than the passphrase. A WPA3-only network needs the passphrase in quotes
with `key_mgmt=SAE` and `ieee80211w=2` instead.

```text
network={
  ssid="<network name>"
  psk=<64 hexadecimal characters>
}
```

tamia decrypts with its own post-quantum age identity (`age-keygen -pq`,
recipient `age1pq1…`) at `/var/lib/sops-nix/key.txt`, made before the install
and given to it with `--extra-files`, so it can decrypt on its first boot. Every
recipient in `.sops.yaml` must be `age1pq1…`: the file is public, and a
classical recipient (such as one derived from an SSH host key with `ssh-to-age`)
would let a future quantum computer decrypt it (owner, 2026-12-10 14:01 UTC
(23:01 JST)). The SSH host keys are not used for secrets. NixOS makes them at
the first boot: RSA, Ed25519 and the hybrid post-quantum ML-DSA-44/Ed25519
(`services.openssh.hostKeys`), and sshd's first key exchange is the hybrid
`mlkem768x25519-sha256`.

## Install

The install erases tamia's disk. The owner approves the date and does it at home
with a LAN cable; tunnel `tamia` (SSH, `desk.risunosu.com`, `tamia-exit`,
kogane's `TAMIA` binding) is down from the erase until NixOS starts
`cloudflared`.

### Before the day

On a Linux machine with Nix (on the thinkpad, Nix in WSL), in a checkout of this
repository. Keep the identity outside the checkout in a private temporary
directory on the Linux filesystem.

1. Make tamia's age identity and keep it, because a reinstall must reuse it:

   ```sh
   tamia_dir=$(mktemp -d)
   mkdir -p "$tamia_dir"/var/lib/sops-nix
   nix shell nixpkgs#age -c age-keygen -pq -o "$tamia_dir"/var/lib/sops-nix/key.txt
   ```

   Save the whole file in the Bitwarden secure note `tamia age key (SOPS)`. On
   reinstall, restore it to the same path with mode 600. Do not generate a
   replacement if the backup works.

2. For a fresh installation, add only tamia's public recipient
   (`age-keygen -y` of the file) to its creation rule. For a reinstall
   with the saved key and unchanged secrets, skip to the installation.

3. For a new file, encrypt the three values from a private file on tmpfs outside
   the checkout using
   `sops encrypt --filename-override hosts/tamia/secrets.yaml --output hosts/tamia/secrets.yaml`
   with the input path as its final argument. Delete the temporary input. For an
   existing file, follow [Secrets](#secrets). If the identity and its backup are
   lost, rebuild the Wi-Fi block, set a new login password hash and obtain a
   replacement tunnel token with approval.

4. Open a PR with `.sops.yaml` and `secrets.yaml`, and merge it once CI passes.

### On the day

Have a monitor, a keyboard and a NixOS USB stick at hand: if tamia cannot
decrypt its secrets, it has no Wi-Fi, no tunnel and no password for `risu`, and
root has none.

1. Connect tamia's wired port to the router and note its address
   (`ip -br addr`). tamia is still on Ubuntu and reachable through the tunnel.

2. On Ubuntu, let the Nix machine log in as root over the LAN: append its SSH
   public key to `/root/.ssh/authorized_keys`. Check that sshd allows it:

   ```sh
   sudo sshd -T | grep -iE 'permitrootlogin|authorizedkeysfile|pubkeyauthentication'
   sudo sshd -T | grep -iE 'authenticationmethods|listenaddress|allowusers'
   ```

   Then run `ssh root@<wired address> true` from the Nix machine. Check that
   `stat -c %a "$tamia_dir"/var/lib/sops-nix/key.txt` prints `600`: keep the key
   on WSL's own file system, since a Windows drive (`/mnt/c`) loses the mode.

3. From the Nix machine, in the repository:

   ```sh
   nix run github:nix-community/nixos-anywhere/1.14.0 -- \
     --flake ./hosts/tamia#tamia \
     --generate-hardware-config nixos-generate-config ./hosts/tamia/hardware.nix \
     --extra-files "$tamia_dir" \
     --target-host root@<wired address>
   ```

   `--extra-files` copies everything under `$tamia_dir` to `/`, so it must hold
   only `var/lib/sops-nix/key.txt` (mode 600). nixos-anywhere kexecs into its
   installer (wired network only), partitions with `disko.nix`, installs and
   reboots. If tamia stops answering at the kexec, nothing is erased yet and a
   power cycle starts the old system; then start the installer from the boot
   loader instead, as in the [record](#record-of-2026-12-11).

   If it fails after the disk is erased while the installer is still up, fix the
   cause and run the same command with `--phases disko,install,reboot`.

4. With the cable still in, on the console (port 22 is closed on the LAN), check
   `networkctl` (the Wi-Fi interface is `routable`), `ls -l /run/secrets/`,
   `stat -c %a /var/lib/sops-nix/key.txt` (`600`),
   `systemctl status podman-cloudflared`, `bootctl status`, `wdctl`, and SSH
   through the tunnel as `risu`.

5. Unplug the cable, reboot, and check SSH through the tunnel again.

6. If the generated `hardware.nix` differs from `main`'s in substance, open a PR
   with the difference, formatted with nixfmt (the flake's `format` check).
   Leave out what only the old system needed, such as `dm-snapshot` for its LVM.
   Then delete `$tamia_dir` on the Nix machine: the key is in Bitwarden.

7. Check the Cloudflare dashboard: tunnel `tamia` healthy, and the IPv4 exit
   address through `tamia-exit`. IPv6 leaves through [nebus](exit.md).

### Wi-Fi hangs

On 2026-12-27 from 05:40 to 06:56 UTC (14:40 to 15:56 JST) tamia was offline:
the firmware of its RTL8852BE stopped answering the driver.

- 05:40:28 UTC: the first error,
  `rtw89_8852be 0000:01:00.0: firmware failed to ack for entering ps mode`,
  then about every 2 seconds.
- 05:40:50 UTC: `no tx fwcmd resource` and `failed to send h2c` began, and the
  tunnel's connections timed out. The driver's own recovery
  (`SER catches error: 0x1` at 05:41:06 UTC) did not help. wpa_supplicant saw no
  disconnect, so to the system the Wi-Fi looked connected.
- 06:55:51 UTC: the owner pressed the power button. tamia shut down cleanly and
  then [started by itself](#firmware), and the Wi-Fi worked again.

Linux was 6.18.71 and the Wi-Fi firmware 0.29.29.15. It was the first boot on
6.18.71, but no commit from 6.18.68 to it names `rtw89`. Of the other 21 boots
in the journal, one has a related error: on 2026-12-20 at 05:00:04 UTC (14:00
JST), on 6.18.67, `firmware failed to ack for leaving ps mode` came once. That
time the driver's own recovery ran to its end (`SER catches error: 0x1002`) and
tamia stayed online. Why the firmware stopped is not known.

The owner chose two measures on 2026-12-27 at 07:10 UTC (16:10 JST):

- `disable_ps_mode=y` for `rtw89_core` in
  [`network.nix`](../hosts/tamia/network.nix): the driver no longer asks the
  firmware for the deep power saving that it failed to enter. Ordinary Wi-Fi
  power saving stays on. It may not prevent the hang: in
  [kernel bug 217978](https://bugzilla.kernel.org/show_bug.cgi?id=217978) it
  helped on Linux 6.5 together with two PCIe options, but with the same options
  the problem was back on 6.18.12.
- `wifi-hang-reboot` in [`maintenance.nix`](../hosts/tamia/maintenance.nix):
  from 15 minutes after boot it checks about every minute whether the kernel log
  of the last 20 minutes has an error of a hung RTL8852BE, from this hang or
  from that bug. If it does and neither the gateway nor 1.1.1.1 answers for 1 to
  2 minutes, it reboots. A router outage alone does not reboot tamia; one within
  20 minutes of such an error does, once. That a reboot, rather than a
  power-off, revives the firmware has not been seen yet. If the driver cannot
  start the chip at all after it, tamia stays offline until the next daily
  reboot.

Not chosen:

- A LAN cable: the surest, and it needs no change here, because systemd-networkd
  prefers the wired port when both are up.
- A newer kernel. Linux 6.19 and later
  [restart the Wi-Fi chip on this error](https://git.kernel.org/torvalds/c/e139b1c1f01a),
  which 6.18 does not, but
  [the same errors are reported on 7.4.0](https://github.com/CachyOS/linux-cachyos/issues/1278).
  Linux 7.1 and later also load another firmware file, `rtw8852b_fw-2.bin`,
  whose version in linux-firmware 20261124
  [breaks some connections](https://github.com/CachyOS/CachyOS-PKGBUILDS/issues/2293);
  20261224 reverts the cause.

### Firmware

Deployments must not write EFI boot entries on tamia, so
`boot.loader.efi.canTouchEfiVariables` is left at its default, `false`.
`bootctl` still updates systemd-boot, and the generations are on `/boot`.

On 2026-12-11 it was `true`, together with `systemd-boot.graceful`. Each of 3
deployments then added two entries, and tamia was reset without a shutdown about
8 seconds later: comin's at 06:35 and 06:55 UTC (15:35 and 15:55 JST), and
`switch-to-configuration switch` by hand at 07:09 UTC (16:09 JST). In the same
test, `systemctl daemon-reload` and `switch-to-configuration test`, which leave
the boot loader alone, did not reset it.

The added entries are malformed: they point at partition 0 with an all-zero
GUID, as in
[nixpkgs issue 598294](https://github.com/NixOS/nixpkgs/issues/598294), because
NixOS updates the loader through `bootctl`'s Varlink interface without naming
the ESP. The install names it, its entries (`Boot0001` and `Boot0002`) are
valid, and it did not reset the machine. That the malformed entries cause the
reset is likely, not proven; the way the firmware (AMI, version 5.27 of
2024-11-06) does it is not known.

The malformed entries, from `Boot0005` on, are left in place: tamia starts from
`Boot0001`, and removing them is a write of the same kind.

A reinstall makes no entry for the new disk layout. The firmware should then
start `\EFI\BOOT\BOOTX64.EFI`, for which it already lists an entry of its own,
`UEFI OS`; this has not been tried.

tamia does not stay off: both times it was shut down with the power button
(2026-12-11 06:41 UTC (15:41 JST) and 2026-12-27 06:55 UTC (15:55 JST)), Linux
powered off cleanly and the machine started again within seconds. A firmware
setting is the likely reason; which one is not known. To cut the power, unplug
it.

### Record of 2026-12-11

- nixos-anywhere's kexec from Ubuntu 24.04 (Linux 7.0.0-44) left tamia
  unreachable on the cable and the tunnel for 50 minutes; nobody saw the screen,
  so the cause is not known. A power cycle brought Ubuntu back, with the disk
  untouched.
- What worked: the same installer (`bzImage` and `initrd` of nixos-images'
  `nixos-kexec-installer-noninteractive`, release `nixos-26.11`) started by a
  normal reboot. Its `initrd` got the login key, the SSH host keys, the
  addresses and the routes appended, as its `run` script does, and Ubuntu's GRUB
  started it once (`grub-reboot` with an entry in `/boot/grub/custom.cfg`).
  nixos-anywhere then ran with `--phases disko,install`, followed by a reboot.
- The thinkpad (on Wi-Fi) and tamia's Wi-Fi address could not reach each other,
  for a reason not known. While Ubuntu had both networks up, it answered the
  thinkpad over Wi-Fi, so it needed a route to the thinkpad's address over the
  cable.
- The cable's first address came from the router's leases and was then kept as a
  fixed one. While tamia was down, the router gave it to another device, so the
  install used a fixed one that nothing answered on.
- On NixOS, checked at 06:38 UTC (15:38 JST) and again after a power cycle
  without the cable at 06:42 UTC (15:42 JST): Wi-Fi with RTL8852BE, the secrets,
  4 tunnel connections, SSH as `risu` through 10.1.0.10, the exit IP through
  `tamia-exit`, comin's first deployment, Chrome on 127.0.0.1:3000, the watchdog
  (`intel_oc_wdt`, 1 minute), and no failed units.

## Pending

- Disk encryption: tamia's disk is not encrypted. Unlocking at each daily reboot
  needs a TPM2; tamia has one (`/dev/tpmrm0`), not tried for this.
