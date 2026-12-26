# ADR 0003: Vaultwarden with SQLite on Piraeus, backed up to R2

- Status: accepted (owner decision of 2026-12-26 21:14 UTC (12-27 06:14 JST))
- Date: 2026-12-26 (UTC)

## Context

[Vaultwarden](https://github.com/risu729/nebus/issues/155) must be running, with
recovery tested and the owner's data moved, before Bitwarden Premium ends on
2027-05-10. [ADR 0001](0001-talos-on-oci-with-omni.md) planned a PostgreSQL
cluster shared with [Infisical](https://github.com/risu729/nebus/issues/156).
Infisical is on hold, which leaves Vaultwarden as the only user. Its
attachments, file Sends and signing key are files with every database, so
PostgreSQL alone does not remove the need for storage.

The owner's conditions, from 2026-12-24 to 2026-12-26:

- Tying the data to one node defeats the purpose of Kubernetes.
- A change on one device must reach the others at once.
- Clients do not depend on WARP. An OCI outage is acceptable.
- The hardware must have enough headroom.

## Options considered

| Option | Why not |
| --- | --- |
| Cloudflare Containers, started per request | While the container sleeps, a change does not reach other devices until their next sync |
| SQLite on the pod's temporary disk, restored from R2 | Loses about the last second of writes, and a node failure needs manual work |
| SQLite on a [node-local volume](https://github.com/risu729/nebus/pull/234) | Tied to one node |
| [Three PostgreSQL instances](https://github.com/risu729/nebus/pull/236) | Requests 1.5 GiB of memory, adds WAL writes to every etcd disk and still needs storage for files |
| SQLite on an OCI block volume | Uses the whole free 200 GB, is billed during a node replacement and needs more OCI permissions |
| Longhorn V1 | Requests [12% of each node's CPU](https://longhorn.io/docs/1.13.0/references/settings/) by default, two to four times Piraeus. Not tried |
| Longhorn V2 | Needs two dedicated cores and 2 GiB per node. Two nodes have one core |

## Decision

- **Storage.** [Piraeus](https://piraeus.io/) (LINSTOR and DRBD) writes the
  volume to two nodes at the same time. The third node holds no data and only
  votes. The owner chose Piraeus on 2026-12-25 11:54 UTC (20:54 JST).
- **Application.** One Vaultwarden pod in a StatefulSet with SQLite on that
  volume. It moves to another node without manual work.
- **Backup.** [Litestream](https://litestream.io/) sends database changes to
  Cloudflare R2 about every second, and rclone copies attachments and file Sends
  every minute. A nightly Job restores the backup and checks it. A
  [bucket lock](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
  prevents deleting or overwriting objects for 30 days. Old objects do not
  expire automatically until the
  [conditions for that](../vaultwarden.md#backup-expiry) are met.
- **R2 is the only backup outside the cluster.** The owner dropped the second
  copy in Google Drive on 2026-12-26 15:06 UTC (12-27 00:06 JST). It would help
  only if the cluster and R2 were lost together, and it needs another OAuth
  client and key.
- **DRBD is a Talos system extension.** It is a kernel module, so Flux cannot
  install it. Omni adds it through the cluster template. Flux installs the rest
  of Piraeus.

[Vaultwarden](../vaultwarden.md) holds the settings, the trial results and the
order of work. Accepting this design approves none of the live changes. Each one
is approved on its own PR.

## Consequences

- This replaces the shared PostgreSQL cluster of ADR 0001 and its statement that
  the boot image needs no extensions. The space reserved for Local Path
  Provisioner goes to Piraeus. Valkey's volume is decided again if Infisical is
  taken up.
- Replication is not a backup. A wrong deletion or a corrupt database reaches
  both copies. Recovery from that uses R2.
- Losing the cluster and R2 together loses the vault, except for the encrypted
  copies on signed-in devices.
- Piraeus adds privileged pods that reach the disks and the kernel. They get a
  namespace of their own. Pods on the host network are outside
  CiliumNetworkPolicy and the [metadata deny](../isolation.md).
- Replication between nodes is not encrypted. It stays inside the VCN.
- With `nebus-1` down, CI runners must give way to the remaining workloads.
- Removing the extension takes one restart per node. Removing the new partition
  is a separate step that was not tried.

## Verification

[Trials in virtual machines](../vaultwarden.md#trial-results) covered planned
moves, restarts, power loss and a network split. Nothing has run on this cluster
yet. If etcd's latency gets clearly worse with Piraeus installed, Piraeus is
removed and the design is reviewed again before Vaultwarden is deployed.
