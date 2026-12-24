# Vaultwarden research

Findings for [the deployment](https://github.com/risu729/nebus/issues/155),
collected on 2026-12-24 from source code, official documentation and records in
this repository. **No design is chosen here.** Nothing was deployed or tested.
Verify each finding on this cluster before relying on it.

## What the owner asked for

On 2026-12-24 between 07:47 and 08:05 UTC (16:47 to 17:05 JST) the owner set
these conditions.

- [Infisical](https://github.com/risu729/nebus/issues/156) comes later.
- Plan for losing access to nebus. Clients must not depend on WARP. An OCI
  outage is acceptable.
- Keep a second backup copy in Google Drive.
- Establish that the hardware has enough headroom.
- A design that ties the data to one node defeats the purpose of Kubernetes.

Spending, new permissions, live changes and the move of personal data each need
the owner's approval. The order relative to
[the network exit](https://github.com/risu729/nebus/issues/158) is open.

## Server

[Vaultwarden 1.38.0](https://github.com/dani-garcia/vaultwarden/discussions/8114)
was the latest release, published on 2026-12-20 with two medium severity fixes.
[1.37.5](https://github.com/dani-garcia/vaultwarden/discussions/7922) had two
more on 2026-11-01. Plan for prompt updates. An official Arm64 image exists.
Source links below use the 1.38.0 commit.

- New accounts on 1.38.0 use V2 encryption. Clients
  [older than 2026.10.1](https://github.com/dani-garcia/vaultwarden/blob/d9c15a57f626348db121e48341e2a4c6b56b5547/src/api/identity.rs#L646-L647),
  or 2026.10.2 on desktop, cannot sign in to them.
- The
  [official image](https://github.com/dani-garcia/vaultwarden/blob/d9c15a57f626348db121e48341e2a4c6b56b5547/docker/Dockerfile.debian#L96)
  is built with SQLite, MySQL and PostgreSQL. It leaves out the optional S3
  storage. Attachments, file Sends and `rsa_key` are files with every database.
- Vaultwarden
  [creates a new signing key](https://github.com/dani-garcia/vaultwarden/blob/d9c15a57f626348db121e48341e2a4c6b56b5547/src/auth.rs#L76-L99)
  if the file is missing. That invalidates every session. Restore the key with
  the data.
- `vaultwarden backup`
  [copies a live SQLite database](https://github.com/dani-garcia/vaultwarden/blob/d9c15a57f626348db121e48341e2a4c6b56b5547/src/db/mod.rs#L483)
  with `VACUUM INTO`. It does not support PostgreSQL. The
  [backup guide](https://github.com/dani-garcia/vaultwarden/wiki/Backing-up-your-vault)
  lists the files to keep beside the database.
- The admin page stays off while `ADMIN_TOKEN` is unset, unless
  `DISABLE_ADMIN_TOKEN` is on. Registration is
  [open by default](https://github.com/dani-garcia/vaultwarden/blob/d9c15a57f626348db121e48341e2a4c6b56b5547/THREAT_MODEL.md#trust).

### Client address and login boundary

`IP_HEADER_TRUSTED_PROXIES` defaults to
[`local`](https://github.com/dani-garcia/vaultwarden/blob/d9c15a57f626348db121e48341e2a4c6b56b5547/src/config.rs#L738-L743),
which accepts the header from any private address. Every pod qualifies. The
connector's pod addresses change, so rely on the
[network policy](tunnel.md#publish-an-application) to admit only the connector.

Native clients cannot complete an interactive Access login. Protect the general
route with the application's own controls. A passkey used to sign in is bound to
the hostname, so choose the name before enrolling one.

## Where to keep the data

The [shared PostgreSQL decision](adr/0001-talos-on-oci-with-omni.md) assumed two
applications. Deferring Infisical leaves Vaultwarden as its only user.

| Option | When a node changes | Open points |
| --- | --- | --- |
| SQLite on a [node-local volume](https://github.com/risu729/nebus/issues/198) | The pod waits for that node. If it is lost, restore a backup elsewhere | The owner objected to the node dependency |
| SQLite on an OCI block volume | The volume can [move to another instance](https://docs.oracle.com/en-us/iaas/Content/Block/Concepts/overview.htm) in the same availability domain | CSI driver, OCI permissions and Talos support |
| [Three PostgreSQL instances](https://github.com/risu729/nebus/issues/199) | The database fails over | Files still need storage. Disk latency is unmeasured |

All three nodes are in one availability domain. The
[OCI CSI driver](https://github.com/oracle/oci-cloud-controller-manager) builds
for Arm64 and supports paravirtualized attachments. Its stock manifests use host
networking, which the [metadata deny](isolation.md) does not cover. The node
driver is also privileged and runs host binaries through `chroot`. Check that on
Talos, and choose between instance principals and a separate API key.

Block volumes start at
[50 GB](https://www.oracle.com/cloud/storage/block-volumes/faq/). With the three
boot volumes that uses all of the
[200 GB free allowance](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm),
and any overlap during a [node replacement](infrastructure.md#nodes) is billed.
The time to move a volume after an abrupt node failure is not measured.

## Headroom

**Enough headroom is not established yet.** Vaultwarden itself looks small. The
database, a backup and CI on the same disks are the open part. These figures
come from [ARC capacity](arc.md#capacity) and
[the runner trials](arc-trials.md). No new measurement was made.

- On 2026-12-20, before ARC, 1240m, 490m and 590m of CPU were left after
  requests. One 250m runner leaves 240m and 340m on the smaller two. The ARC
  controller and two listeners request another 200m. If they share the smallest
  node, 40m is left.
- Each node has about 7.1 GiB of allocatable memory. A runner requests 3 GiB and
  can use 4 GiB.
- The [PostgreSQL draft](https://github.com/risu729/nebus/pull/236) requests
  100m and 512 MiB per instance, plus sidecars and controllers.
- The remaining capacity with one node down or draining is not worked out.
- A hosting provider measured Vaultwarden at
  [about 20 MB idle and 26 MB peak](https://zap-hosting.com/en/advice/vaultwarden-small-vps)
  without users. That does not size a login or a backup.
- etcd WAL fsync p99 on the slowest member was 4.78 to 6.51 ms in idle windows
  and up to 7.73 ms with 400m runners. The target is 10 ms. The
  [load test](cluster.md#load-test) reached 10.3 ms and missed it. The earlier
  disk-backed runner load reached 235 ms and changed the leader. Three
  PostgreSQL instances on the boot volumes would add WAL writes to every etcd
  disk.
- Runners now replace each other faster, so hosts stay busy for longer. Latency
  in that state is not measured yet. Measure a backup and CI together.

## Losing access to the cluster

Clients that remain signed in keep an encrypted copy. It is
[read-only while offline](https://bitwarden.com/blog/configuring-bitwarden-clients-for-offline-access/)
and Bitwarden documents a limit of 30 days, or 60 on mobile. A new device cannot
sign in. Signing out deletes the copy.

The browser, desktop, web and command line clients sign out when an
authenticated request returns
[401 or 403](https://github.com/bitwarden/clients/blob/ea437a3f39b3677fc1cf3f5fec6b974b867cb09e/libs/common/src/services/api.service.ts#L1632-L1642)
or a refresh returns `invalid_grant`. A connection failure or a 5xx response
does not trigger this. The mobile apps were not checked. The owner does not want
extra work to prevent such responses. The backups cover that case.

- The tunnel, DNS and R2 are all at Cloudflare. A copy in Google Drive survives
  losing that account. Encrypt it before upload. The upload method and its
  Google permission are undecided.
- Keep the backup key and the credentials needed to fetch the copy outside this
  Vaultwarden. The [cluster's own recovery secrets](bootstrap.md) must not
  depend on it either.
- Rehearse opening a backup on another computer without nebus or Cloudflare. Use
  a synthetic vault with attachments, passkeys, archived items and TOTP.

## Moving a Bitwarden vault

The owner moves the personal data separately after recovery is verified.

| Data | Result |
| --- | --- |
| Logins, cards, identities, passkeys and SSH keys | Included in a [JSON export](https://bitwarden.com/help/export-your-data.md). Bitwarden advises against relying on it for long-term passkey backup |
| Archived state and password history | Expected to survive, from reading the client and [server import](https://github.com/dani-garcia/vaultwarden/blob/d9c15a57f626348db121e48341e2a4c6b56b5547/src/api/core/ciphers.rs#L922-L954). The importer keeps five old passwords per item. Test it |
| Attachments | Exported in a `.zip` for individual vaults. The [importer](https://github.com/bitwarden/clients/blob/ea437a3f39b3677fc1cf3f5fec6b974b867cb09e/libs/importer/src/services/read-import-file-contents.ts) does not read Bitwarden's. Attach them again by hand |
| Trash and Sends | Not exported |
| Item IDs | Replaced. Anything that stores an ID needs a mapping |

[Pateat](https://github.com/risu729/pateat/blob/main/docs/adr/0059-latest-vaultwarden-server.md)
supports the latest Vaultwarden release and tests sign-in against 1.37.5 in CI.
Those tests do not cover V2 accounts. The
[Recludat enrollment page](https://github.com/risu729/recludat/blob/main/docs/management.md#connecting-an-account)
accepts only Bitwarden's cloud. Check both before moving any data.
