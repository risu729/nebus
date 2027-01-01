# Vaultwarden

Design and evidence for
[the deployment](https://github.com/risu729/nebus/issues/155). The decision and
the options are in [ADR 0003](adr/0003-vaultwarden-on-replicated-storage.md).
**Vaultwarden holds no real data yet.** Only the owner can open its hostname,
through Access. The trials
ran in virtual machines and containers with synthetic data, not on this cluster.

## Design

```text
client -> vault.risunosu.com -> Cloudflare -> cloudflared (2) -> Vaultwarden (1 pod)

volume   Piraeus: the same data on two nodes, the third only votes
backup   Litestream: database changes to R2 about every second, 30 days
         rclone: attachments and file Sends to R2 every minute
nightly  Job: restore from R2, compare, check the copies
```

- Vaultwarden is a StatefulSet with one replica, a volume claim template and a
  Service. LINSTOR, the CSI driver and the storage pool are Piraeus resources
  (`LinstorCluster`, `LinstorSatelliteConfiguration`) and a StorageClass.
- The pod always uses the database on its volume. If the database is missing and
  R2 has a backup, or cannot be read, the pod does not start. An automatic
  restore could start with an empty database and overwrite the backup. Only with
  an empty backup does the pod create a new database.
- The signing key comes from a SOPS secret in Git, so it is the same after a
  restore and needs no copy in R2.
- Clients connect to the public hostname without WARP. Two-factor
  authentication and rate limits protect the login. Registration stays closed
  once the owner has an account, and the admin page always.
- When Access is removed, a Cloudflare custom rule challenges visitors of the
  web vault's pages. The owner opens them only by hand (owner, 2026-12-29 18:22
  UTC (2026-12-30 03:22 JST)). The rule leaves out the API, because apps cannot
  answer a challenge. Bot Fight Mode would cover all of risunosu.com and
  [allows no exception](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/).
- Browser and desktop clients keep a WebSocket open. Mobile clients get changes
  through Bitwarden's push service, which needs an installation ID and key from
  [bitwarden.com/host](https://bitwarden.com/host).
- Only `cloudflared` may connect to the pod. The
  [network policy](../kubernetes/vaultwarden/policy.yaml) allows egress to R2's
  hostname only, and the push service will be added. The pod cannot reach the
  nodes, where the Piraeus ports listen. Clients fetch site icons from
  Bitwarden instead of the server.
- The pod has a [priority](../kubernetes/vaultwarden/priority.yaml) above the
  CI runners, so that it can take the place of one after a node failure. The job
  on that runner then has to run again.
- Objects in R2 are not encrypted by this setup. Vault contents are encrypted by
  the clients, but email addresses and device names are readable. The bucket is
  private.
- Cloudflare terminates TLS. Someone who takes over the Cloudflare account could
  serve a false web vault.

### Settings that differ from the defaults

| Setting | Reason |
| --- | --- |
| SQLite `synchronous = FULL`, in `DATABASE_CONN_INIT` | With Vaultwarden's default, all five power losses lost the last 3 to 12 seconds |
| Satellites on the host network | On the pod network, writes stopped for 6 to 17 seconds or more when a Piraeus pod was replaced. They did not in the one trial on the host network |
| `ReadWriteOnce`, not `ReadWriteOncePod` | With `ReadWriteOncePod`, two moves to a node that had itself just failed took 11 minutes or more. The [kubelet check](https://github.com/kubernetes/kubernetes/blob/v1.37.4/pkg/volume/util/operationexecutor/operation_generator.go#L477) that refused them applies only to that mode. DRBD still prevents two nodes from using the volume |
| Two CSI controllers | With one, moves took 1 to 7 minutes while the LINSTOR controller was on another node. With two they took 1 to 2.5. Few runs, and the cause was not isolated |
| The two CoreDNS pods on different nodes | Losing both with the node took about 7 minutes. How to ensure it here is open |
| CPU and memory requests and limits | Required by [ADR 0001](adr/0001-talos-on-oci-with-omni.md). Most containers have none by default |
| Litestream `retention.enabled: false` | The bucket lock refuses deletions. [Expiry](#backup-expiry) is a separate setting |

## Piraeus on the cluster

Flux installs two parts:

- [`piraeus`](../kubernetes/piraeus/): the namespace, quota, network policy and
  operator, from the official chart.
- [`piraeus-cluster`](../kubernetes/piraeus/cluster/): the LINSTOR cluster, the
  storage pool on the `r-linstor` partition and the StorageClass `replicated`.
  It is ready when LINSTOR answers and all three satellites have their pool.

Every later application can use `replicated`. The usable total is one and a half
times one node's pool, because each volume has two copies.
`MaxOversubscriptionRatio` is 1, so LINSTOR refuses a volume that the pool could
not hold when full.

LINSTOR's API and the satellites have no authentication or encryption. The
[network policy](../kubernetes/piraeus/network.yaml) admits only Piraeus's own
pods, the nodes and, for two lists, the [nightly check](#nightly-check) to the
API. The satellites listen on the nodes, port 3366,
where no policy applies to them. Every application namespace must therefore deny
egress to the nodes. The runners, both tunnel connectors and ARC do. Only system
pods in `flux-system` and `kube-system` can connect. The
[network rules](infrastructure.md#network) admit nothing from outside the VCN.

The quota also refuses satellites that still lack this repository's settings.
The operator creates such pods for a moment when the cluster is first applied,
and logs a few refusals.

The operator's image is pinned by digest. The other images come from version
tags in the chart, which is pinned by digest. Update them only with the chart.

Flux never deletes the namespace, the operator's release or the LINSTOR
resources, because that would delete the storage under Vaultwarden. Removing a
Flux Kustomization leaves everything it applied. To remove Piraeus, first delete
the `prune: disabled` annotations and `deletionPolicy: Orphan`, and wait until
Flux has applied that. Then remove `piraeus-cluster` from the
[cluster root](../kubernetes/clusters/nebus/kustomization.yaml). When
`kubectl get linstorsatellites` lists nothing, remove `piraeus`. The LVM volume
group and LINSTOR's own `internal.linstor.linbit.com` resources stay.

LINSTOR reports a new pool as empty for its first minutes. On 2026-12-27 the
satellites were ready by 07:03 UTC (16:03 JST), still showed `0/0GiB` at
[07:04 UTC](https://github.com/risu729/nebus/actions/runs/52072591274) (16:04
JST) and the right size at
[07:09 UTC](https://github.com/risu729/nebus/actions/runs/52073132649) (16:09
JST).

### Storage check

Run [Storage check](../.github/workflows/storage-check.yml) on `main` after
changing Piraeus, Talos, the DRBD extension or Cilium. It fails if a node has no
working pool, or if an existing volume lacks one of its two current copies or
the vote. It then writes and syncs 64 MiB on a new 1 GiB volume, times 500
synced 4 KiB writes, confirms two copies and the vote on the third node, and
compares the data on the node with the other copy. At the end it deletes the
volume and confirms that LINSTOR did too. Last, it runs the
[restore check](#vaultwarden-on-the-cluster) once. Only the result is printed,
because the log is public. The Job keeps its own log until the next one with the
same result, by hand or nightly.

If a run is interrupted, delete its `storage-check-<run ID>-<run attempt>`
namespace. The StorageClass keeps volumes, so also set the reclaim policy of the
released PersistentVolume to `Delete`.

### Local test

On 2026-12-27 these manifests ran on a disposable local cluster of three x86
nodes with Kubernetes 1.37.0 and Cilium 1.20.6. All pods started within the
quota, the three satellites came online, a pod in another namespace could not
reach the API, and removal finished within a minute. After the node with all
single pods was frozen, the LINSTOR and CSI controllers had replacements within
102 seconds, and the quota admitted them. That cluster had no DRBD
or LVM, so it used a file pool and no replicated volume. LVM accepted a
partition label as the device path in a separate test.

## Vaultwarden on the cluster

The [manifests](../kubernetes/vaultwarden/) hold the server, two sidecars and a
nightly job:

- `first-start` refuses to start an empty server while R2 has a backup.
- `litestream` sends database changes, and `files` copies attachments and file
  Sends every minute. It skips files younger than a minute.
- `restore-check` runs at 18:17 UTC (03:17 JST), beside the server. It saves the
  running database, waits a minute and restores the backup from R2 with the
  read-only token. It then runs [four checks](#nightly-check).

### Nightly check

The [script](../kubernetes/vaultwarden/backup/restore-check.py) fails if:

- the restored database is damaged or holds no item;
- R2 lacks a file that the database names, or has one of another size;
- a row that was in the running database before and after the restore is not in
  the restored one. This shows a backup that stopped;
- a node has no working LINSTOR pool, or a volume lacks one of its two current
  copies or the vote on the third node. Vaultwarden keeps running then, but the
  next failure stops it.

An upload that a client broke off can leave a row without a file. The check then
fails until the item is deleted.

The volume is attached to one node, so the Job runs there and mounts it
read-only. LINSTOR's API has no authentication. Its
[network policy](../kubernetes/piraeus/network.yaml) lets the Job read the lists
of pools and volumes and nothing else. The list of volumes includes the shared
secret with which the nodes replicate. The script does not print it.

### Alert

Only after every check passed, the last container asks R2 for the object
`nightly-check-passed`. It does not exist. The request itself is the sign,
because Cloudflare records the operations on the bucket with their object names.
A [monitor](https://developers.cloudflare.com/notifications/monitors/) in
[infra](https://github.com/risu729/infra) counts them and sends mail to the
owner when there was none for 26 hours. So a failed check, a check that never
ran and a lost cluster all reach the owner, and the Job needs no key that can
write. A check started by hand sends the same sign, so it can delay the mail
about a missed nightly one by up to a day.

The owner approved this on 2026-12-31 at 12:42 UTC (21:42 JST): the check stays
a CronJob, and the alert adds no other service and no Worker of our own.
GitHub's mails stay off.

The monitor started on 2026-12-31, before the cluster had sent a sign. Its first
mail reached the owner's mailbox at 13:48 UTC (22:48 JST), 30 minutes after it
was created. The
[first check](https://github.com/risu729/nebus/actions/runs/52981431455) on the
cluster passed at 14:31 UTC (23:31 JST) in 260 seconds. Two minutes later
Cloudflare had recorded all three requests. In a local cluster, a
stopped backup and a volume copy that was not current each failed the check, and
no sign was sent.

The sidecars read their R2 key when they start. After
[replacing a key](https://github.com/risu729/infra/blob/main/docs/token-management.md#replace-a-nebus-r2-token),
merge the new Secret and restart the pod.

The signing key was generated and encrypted in one step. No copy exists outside
the cluster's Secret and the encrypted file in Git.

### Local test of the manifests

On 2026-12-27 the manifests ran on a local cluster of one x86 node with
Kubernetes 1.37.0 and Cilium 1.20.6. An S3 server with a test certificate
answered under R2's name. Images, network policy, quota and scripts were the
ones in Git, with a local volume instead of Piraeus.

| Check | Result |
| --- | --- |
| First start with an empty volume and an empty bucket | Ready, first backup in the bucket at once |
| Restore check with an attachment and a file Send | Passed after 2 minutes 40 seconds |
| Restore check with a missing file and a wrong size | Failed and named both files |
| Database removed while the bucket has a backup | The pod did not start, and the log said why |
| Database removed while the S3 server is down | The pod did not start |
| Restart while the S3 server is down, database present | Ready within 8 seconds |
| Connection from another namespace | Timeout |
| Connection to the Kubernetes API, to a public address, to another hostname | Timeout, timeout, name refused |
| A third pod in the namespace | Refused by the quota |
| An image that cannot be pulled, then a corrected manifest | The pod was replaced without help |

The attachment and the Send were rows and files written by hand.

Not covered: Arm64, Piraeus, the real R2 with its locks, and a real client.

## Trial results

The trials of 2026-12-25 and 2026-12-26 ran three Talos v1.14.9 virtual machines
with Kubernetes v1.37.4 and Piraeus v2.12.1 on GitHub's x86 runners. Each had
two cores and 4 GB. A client kept writing while a fault was injected. Every
write that the server had acknowledged was then looked up. The
[scripts and manifests](https://github.com/risu729/nebus/tree/a058867/.github/piraeus-trial)
are kept at the commit that ran last.

| Fault | Runs | Time without service | Acknowledged writes lost |
| --- | --- | --- | --- |
| Drain | 4 | 19 to 41 s | 0 of 598 |
| Talos restart | 2 | 13 s and 69 s, then one or two stops of 5 to 15 s | 0 of 865 |
| Power loss, `synchronous = FULL` | 50 | 1 to 7.5 minutes in 48 runs. One took 13, one had not recovered after at least 11 | 0 of 5,479 |
| Network split | 1 | About 70 s | 0 of 479. The cut-off side could not sign in |

One power loss used a manual out-of-service taint for comparison. In the run
that had not recovered, the trial stopped waiting. The others recovered without
manual work. Both long runs used `ReadWriteOncePod`. None of the eight runs with
`ReadWriteOnce` took that long.

Only 31 of the 50 power losses, with 2,470 of the 5,479 writes, used a disk
setting that honours flushes. The others show failover, not durability.

The time after a power loss depends on what else the failed node ran. These runs
had two CSI controllers and a recorded placement.

| On the failed node beside Vaultwarden | Runs | Until Vaultwarden started |
| --- | --- | --- |
| No LINSTOR controller | 4 | 1 to 2.5 minutes |
| LINSTOR controller, CoreDNS on different nodes | 11 | 2.5 to 4 minutes |
| LINSTOR controller and both CoreDNS pods | 11 | 6 to 7 minutes, without the two long runs |

Kubernetes needs the first 40 to 70 seconds to mark the node as failed. Shorter
detach retries and a second LINSTOR controller did not help.

Adding DRBD and the raw volume to running nodes one at a time
[worked](https://github.com/risu729/nebus/actions/runs/51799267656) without
recreating them.

Runs:
[drain, restart, split and controllers](https://github.com/risu729/nebus/actions/runs/51798815091),
[host network](https://github.com/risu729/nebus/actions/runs/51800620240),
[tracing](https://github.com/risu729/nebus/actions/runs/51802138041),
[two CSI controllers](https://github.com/risu729/nebus/actions/runs/51804519637),
[durability](https://github.com/risu729/nebus/actions/runs/51806305181),
[retries](https://github.com/risu729/nebus/actions/runs/51809741871),
[DNS placement](https://github.com/risu729/nebus/actions/runs/51814309668) and
[access modes](https://github.com/risu729/nebus/actions/runs/51819294192).

### Limits of the trials

- Power loss was a killed virtual machine. A disk that loses its own cache was
  not tried.
- Early runs used a disk setting that ignored flushes. On one such volume the
  test account disappeared after a power loss with the default SQLite setting,
  and Vaultwarden later kept restarting. The cause is unknown. Two more power
  losses with `synchronous = FULL` on that damaged volume gave no result and are
  not in the table. Neither problem appeared in the 36 power losses after the
  setting was fixed, 31 with `FULL` and five with the default.
- The network plugin was Flannel. Cilium was tried only
  [without DRBD](#piraeus-on-the-cluster). Arm64 speed, TLS between the
  LINSTOR parts and Litestream together with Piraeus were not tried. The clients
  wrote notes, not attachments.

### Backup and restore

On 2026-12-24 a synthetic vault of about 2,000 items, with passkeys, TOTP,
archived items and attachments, was backed up from a local cluster to a local S3
server. The database was 3.3 MB.

- A restored copy opened on a computer without this cluster. A new device signed
  in and read every item, attachment and TOTP code.
- The database could be restored to a chosen time.
- Writes continued while the S3 server was down. The backup caught up two
  seconds after it returned.
- Restore and integrity check took about 0.7 s.

### Backup expiry

R2 lifecycle rules act on the age of an object, whether or not a newer backup
exists. Litestream takes no new snapshot of a database that receives no writes
and
[warns about this combination](https://github.com/benbjohnson/litestream/blob/v0.5.22/cmd/litestream/replicate.go#L417-L420).
If writes or Litestream stop for longer than the rule's age, the rule deletes
the last good backup. Attachments are uploaded once and would expire while they
are still in use.

- Start without a lifecycle rule. Measure how fast the bucket grows.
- R2 allows
  [one million listing and writing requests](https://developers.cloudflare.com/r2/pricing/)
  a month for free. Litestream lists its newest level, `db/0000/`, after writes
  and once an hour. Nothing is deleted there, so each listing needs one more
  request per 1,000 files. Count them during the trial.
- A rule may later cover only the database prefix, with an age well above the
  30-day lock. It never covers attachments or file Sends.
- Before enabling it, the [nightly check](#nightly-check) must also report a
  newest snapshot that is too old.
- A lock based on age stops protecting an attachment 30 days after its upload.
  Give attachments a longer or indefinite lock when the bucket is created.
- With that lock, a cut-off copy could never be replaced. Vaultwarden
  [writes an attachment in place](https://github.com/dani-garcia/vaultwarden/blob/d9c15a57f626348db121e48341e2a4c6b56b5547/src/storage.rs#L69),
  so a crash during an upload can leave a partial file. rclone must skip files
  that changed recently (`--min-age`), and the nightly check must compare the
  sizes in R2 with those in the database.

## Headroom

**With a node down, requests fit by calculation only.** The
[effect on etcd](#order-of-work) stayed within the limits. CPU in
cores, from the
[resource observation of 2026-12-25](https://github.com/risu729/nebus/actions/runs/51745855888),
after the pods fixed to each node and Piraeus's own 0.055 per node. It assumed
the older, higher requests of Flux and Piraeus:

| State | Free on running nodes | Needed without CI | CI runners |
| --- | --- | --- | --- |
| All nodes running | 2.4 | 0.64 | All run |
| `nebus-1` down | 0.97 | 0.64, about 0.84 with moved system pods | At most one, Terraform waits |
| `nebus-2` or `nebus-3` down | 1.9 to 2.0 | 0.64, about 0.84 with moved system pods | Terraform and one more |

Runners have no priority class, so they give way to Vaultwarden. An evicted job
has to run again.

- Piraeus used 220 to 770 MiB per node, and 600 MiB to 1 GiB on the node with
  the LINSTOR controller. Requests leave 2.9 to 3.2 GiB free on each node.
- Piraeus used little CPU when idle. While a returned node caught up, one pod
  used about half a core.
- Vaultwarden used 10 to 75 MiB, and about 410 MiB while five devices synced
  everything. Its limit will be 1 GiB. With 0.25 cores, a login took 0.3 s and a
  full sync 0.19 s.
- etcd WAL fsync p99 on the slowest member was
  [4.78 to 6.51 ms in idle windows](arc-trials.md) and up to 7.73 ms with 400m
  runners. The target is 10 ms, which the [load test](cluster.md#load-test)
  missed at 10.3 ms. Piraeus writes to the same disks.

## When something is lost

| Event | Result |
| --- | --- |
| A node restarts or fails | The pod moves. A returned node catches up by itself |
| Two nodes fail | Kubernetes stops. Service continues when a node returns |
| The cluster or OCI is unreachable | Signed-in clients read their own copy |
| The cluster is lost | Restore from R2 on a computer. The web vault needs HTTPS |
| A wrong deletion or a corrupt database | Restore the database to a chosen time within 30 days, and attachments from R2 |
| No access to Cloudflare | Data stays in the cluster. Clients read their own copy until there is another way in |
| The cluster and R2 are lost together | Only the copies on signed-in devices remain |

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

Keep these outside this Vaultwarden, because recovery needs them first:

- the [cluster's recovery secrets](bootstrap.md) and the state passphrases
- sign-ins and recovery codes for Omni, OCI, GitHub, Cloudflare and Google
- the Vaultwarden recovery code. A passkey is bound to the hostname and does not
  work with a copy opened elsewhere

The proposal keeps them in a free Bitwarden account. The owner decides on that
contract separately.

## Order of work

Every step that changes something live needs the owner's approval on its own PR.
Steps 1 to 4 come before Vaultwarden, except stopping a node. That is tested
with Vaultwarden and synthetic data in step 8.

1. Read the free space on each node's boot volume. Done on 2026-12-26 21:22 UTC
   (12-27 06:22 JST): the
   [check](https://github.com/risu729/nebus/actions/runs/52010502747) found the
   same layout on all three nodes. Of 51,200 MiB, 29,923 MiB (31.4 GB) are free
   in one piece after `EPHEMERAL`.

2. Add the DRBD extension, its kernel module settings and a 20 GB raw volume
   for Piraeus through the [cluster template](cluster.md#template). Done on
   2026-12-27: the
   [sync](https://github.com/risu729/nebus/actions/runs/52054516003) ran from
   04:06 to 04:13 UTC (13:06 to 13:13 JST) and rebooted the nodes in turn. The
   [cluster check](https://github.com/risu729/nebus/actions/runs/52055295918)
   then showed the `r-linstor` partition on every node and 10,849 MiB (11.4 GB)
   free after it. That run did not read the kernel modules. The check does so
   since then.

   Omni did not wait for one node to be ready before rebooting the next. At
   04:12 UTC (13:12 JST) it rebooted `nebus-2` while `nebus-1` was still
   starting, and only one node was healthy for a few seconds. With Piraeus,
   writes stop while two nodes are down together. See
   [how to restart one node at a time](cluster.md#restarting-nodes-one-at-a-time).

3. Install [Piraeus](#piraeus-on-the-cluster) with Flux. Done on 2026-12-27:
   the [merge](https://github.com/risu729/nebus/pull/329) at 06:56 UTC (15:56
   JST) needed no restart. The
   [storage check](https://github.com/risu729/nebus/actions/runs/52074617873)
   wrote on `nebus-2` and read the same data on `nebus-1`. A synced 4 KiB write
   took 10.6 ms at the median and 32.6 ms at p99, while infra's CI ran.

4. Compare etcd latency before and after with CI running. Done on 2026-12-27:
   it did not get worse, so Piraeus stays. Each run passed the
   [limits](arc.md#measure-and-drain) without a leader change.

   | Window | WAL fsync p99 by member (ms) | Mutating API p99 (ms) |
   | --- | --- | ---: |
   | [Idle, before](https://github.com/risu729/nebus/actions/runs/52071639048) | 2.37 / 5.10 / 3.76 | 24.8 |
   | [Idle, after](https://github.com/risu729/nebus/actions/runs/52076281645) | 2.74 / 4.51 / 3.17 | 24.8 |
   | [Idle, with Vaultwarden](https://github.com/risu729/nebus/actions/runs/52098759905) | 3.45 / 3.92 / 3.81 | 24.7 |
   | [Up to three runners, before](arc-trials.md#memory-backed-workspace-at-400m) (2026-12-21) | at most 7.73 | at most 66.5 |
   | [Up to three runners, after](https://github.com/risu729/nebus/actions/runs/52076537321) | 3.36 / 6.59 / 4.39 | 61.9 |
   | [Up to three runners, with Vaultwarden](https://github.com/risu729/nebus/actions/runs/52099457634) | 3.44 / 7.67 / 4.88 | 56.9 |

   Only the rows that name Vaultwarden had an application with a volume.

   Still to do: stop one node. Both CoreDNS pods run on `nebus-3`, going by the
   [CPU requests](https://github.com/risu729/nebus/actions/runs/52074858928)
   there (675m without the runner). Losing that node would take
   [longer](#trial-results) than losing another one.

5. **Done** on 2026-12-27, approved at 10:02 UTC (19:02 JST):
   [infra](https://github.com/risu729/infra/pull/894) created the private R2
   bucket `nebus-vaultwarden-backup` in APAC with its [locks](#backup-expiry):
   30 days for everything and no end under `attachments/`. Two tokens are for
   this bucket only: `nebus-vaultwarden-backup-write` for the pod and
   `nebus-vaultwarden-backup-read` for the nightly Job. An infra workflow
   encrypted their keys for this cluster. The two Secrets join this repository
   with the deployment. Both keys work from a pod. The locks are not
   tested yet.

6. Get the push installation ID and key.

7. Deploy [Vaultwarden](../kubernetes/vaultwarden/) without a public hostname.
   Its backup goes under `trial/` in the bucket, because bucket locks would keep
   test files under `attachments/` forever. Done on 2026-12-27, approved at
   10:55 UTC (19:55 JST): the [merge](https://github.com/risu729/nebus/pull/345)
   at 10:58 UTC (19:58 JST) started the server, and the first backup reached R2
   at 11:00 UTC (20:00 JST). The
   [Flux check](https://github.com/risu729/nebus/actions/runs/52098336079) and
   the
   [storage check](https://github.com/risu729/nebus/actions/runs/52098514961)
   passed. The server's volume has two current copies and a vote. A synced 4 KiB
   write took 6.8 ms at the median and 22.2 ms at p99, without infra's CI.

   The
   [restore check](https://github.com/risu729/nebus/actions/runs/52100833141)
   with the real R2 passed at 11:25 UTC (20:25 JST) in 163 seconds. The database
   was still empty, so this shows that the way back works, not that data
   survives.

8. Publish `vault.risunosu.com` behind Access for the owner and open
   registration for one synthetic account. Published on 2026-12-27, approved at
   11:46 UTC (20:46 JST): the
   [connector's access](https://github.com/risu729/nebus/pull/350) at 11:50 UTC
   (20:50 JST) and the [hostname](https://github.com/risu729/infra/pull/902) at
   11:56 UTC (20:56 JST). Without an Access sign-in, every tried path led to the
   sign-in page, also the registration API. With it, the web vault opened and a
   WebSocket connected. Passkeys are bound to the hostname, so it is hard to
   change later.

   A synthetic account exists since 2026-12-29 18:24 UTC (2026-12-30 03:24 JST).
   Its item and a 21 KB attachment were saved in the web vault. The attachment
   reached R2 with its full size, 88 seconds after the database change. The
   [restore check](https://github.com/risu729/nebus/actions/runs/52589364468)
   passed. It fails on a database without an item, so the item came back too.

   Still to do: the checks below. Native clients cannot sign in through Access,
   so checks with desktop and mobile apps wait for step 9.

9. Switch to the real backup path without copying test data into it, because the
   locks would keep it there and `first-start` would then refuse an empty
   server. In this order: suspend the Flux Kustomization `vaultwarden`, scale
   the server to zero, delete its claim, remove `trial/` from the
   [backup settings](../kubernetes/vaultwarden/backup/) in Git, and resume. The
   StorageClass keeps the test volume, so delete that too. The owner registers
   through Access. The restore check, and so the storage check, fails until the
   owner's first item is in the backup. Then set `SIGNUPS_ALLOWED` to `false`,
   make the [static check](../.github/scripts/check-vaultwarden.js) require
   that. Add the login rate limit and the challenge in infra, and only then
   remove Access, so that the apps can connect.

Before the owner's data goes in, verify on this cluster:

- speed on Arm64 with real R2
- a move after a node failure with Cilium
- opening a backup with two-factor authentication on another computer
- that mobile apps keep their copy while the server is down
- that Litestream continues correctly after a power loss and a network failure
- that attachments survive a power loss
- that the [nightly check](#nightly-check) also fails on this cluster after a
  stopped backup and a lost copy. The mail itself has [arrived](#alert)
- that a change reaches browser, desktop and mobile clients at once
- the bucket locks together with Litestream and rclone, with an attachment
  upload that is cut off
- the [recovery rehearsal](https://github.com/risu729/nebus/issues/200)

## Server

[Vaultwarden 1.38.0](https://github.com/dani-garcia/vaultwarden/discussions/8114)
was the latest release, published on 2026-12-20 with two medium severity fixes.
[1.37.5](https://github.com/dani-garcia/vaultwarden/discussions/7922) had two
more on 2026-11-01. Plan for prompt updates. An official Arm64 image exists.
Source links below use the 1.38.0 commit. Collected on 2026-12-24 from source
code and official documentation.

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
