# Database and recovery rehearsal

Proposed checks for
[PostgreSQL backups](https://github.com/risu729/nebus/issues/199) and
[disaster recovery](https://github.com/risu729/nebus/issues/200). Use
disposable infrastructure, synthetic data and test-only credentials.
Never import the live cluster, its state, secrets or routes into a rehearsal.

## Prerequisites

1. Finish the [volume test](README.md) and verify independent recovery of
   a synthetic SOPS file. Use fresh test identities for the rehearsal.
   Check storage, network and scheduler headroom after CI load. Stop on
   pressure or an etcd regression. The source uses three 4 GiB claims on
   different hosts. Recovery uses a fourth claim for a single instance.
   The [quotas](common/quota.yaml) limit requests, not bytes written.

2. Stage controllers separately through Flux. Review CRDs, image digests, Arm64
   support, resource limits, RBAC and upgrade order before deployment. Require
   each API and admission webhook to be ready before continuing.

   | Component | Offline candidate and evidence |
   | --- | --- |
   | [cert-manager](https://cert-manager.io/docs/releases/) | Chart v1.22.0. The release series tests Kubernetes through 1.37. |
   | [CloudNativePG](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.31.0/docs/src/release_notes/v1.31.md) | Chart 0.30.0, operator 1.31.0. Supports Kubernetes 1.37 and PostgreSQL 18. The 18.6 system image index includes Linux Arm64. |
   | [Barman Cloud plugin](https://github.com/cloudnative-pg/plugin-barman-cloud/blob/v0.16.0/web/docs/installation.mdx) | Chart 0.9.0, plugin 0.16.0. Requires CloudNativePG 1.30 or later. This proposal uses cert-manager for plugin TLS. Install alongside the operator in `cnpg-system`. The [sidecar](https://github.com/cloudnative-pg/plugin-barman-cloud/blob/v0.16.0/containers/sidecar-requirements.txt) includes Barman 3.20.1 for path-style S3. |

3. Verify that each operator watches the test namespaces. Review the
   [network rules](common/network.yaml) against the rendered operator labels and
   [required ports](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.31.0/docs/src/networking.md).
   Check Restricted admission, init container budgets, scoped projected API
   tokens and plugin mounts on the actual instance pods. Require replication,
   controller access, DNS, API and archive access to work while other namespaces
   and direct source-to-restore traffic are denied. Check both database
   namespaces for the
   [same API port restriction](README.md#local-path-provisioner) as the storage
   controller. Confirm TCP 443 and 6443 are the only permitted ports for the API
   server identity.

4. With [infra](https://github.com/risu729/infra), inspect current grants
   and [R2 costs](https://developers.cloudflare.com/r2/pricing/). Include
   full backups, WAL, failed runs, retention and Class A/B operations in
   the account total. Obtain approval before creating resources or grants.
   Use a dedicated private Standard bucket and an empty prefix per test.
   Keep Terraform state, file backups and etcd in separate buckets.

5. Use a bucket-scoped read/write credential for `r2-writer` and an
   independent read-only credential for `r2-reader`. Verify reader writes
   fail, and neither identity reaches other buckets. Deliver only the
   corresponding Secret to each namespace through SOPS. Use keys
   `ACCESS_KEY_ID`, `ACCESS_SECRET_KEY` and `REGION` (value `auto`).
   In a reviewed change replace both ObjectStore endpoints and prefixes,
   the allowed DNS name and the matching test fixture. Check the S3
   checksum behavior with the pinned sidecar before changing SDK settings.
   Use a fresh principal for rotation, prove backup and restore with it,
   then retire the old one with approval.

## Prove point-in-time recovery

1. Reconcile only [postgres](postgres/). Require three Ready instances
   on distinct nodes and continuous WAL archiving. Watch archive failures,
   free bytes and replication lag. Pause test writes on archive failure.
   PostgreSQL may retain WAL until the disk is full.

2. Check both database owners and the `Database` status. `queue_probe` is
   a NOLOGIN owner. CloudNativePG 1.31 revokes PUBLIC CONNECT on newly
   created databases. Run this on the primary as the local administrator
   with `psql -X -v ON_ERROR_STOP=1 -d vault_probe`. Expect two false
   values. Recheck after recovery because restored privileges come from
   the backup. Before application use, test separate login roles, least
   privileges and actual denial in both directions.

   ```sql
   SELECT has_database_privilege('vault_probe', 'queue_probe', 'CONNECT'),
          has_database_privilege('queue_probe', 'vault_probe', 'CONNECT');
   CREATE TABLE marker (id integer PRIMARY KEY);
   INSERT INTO marker VALUES (1);
   ```

3. Reconcile [backup](backup/) once. Require phase `completed`, a base
   backup ID and archived WAL through the end of the backup. Record the
   ID and start the following commands on the same database with psql
   autocommit enabled. Verify the switched WAL segment reached R2.

   ```sql
   INSERT INTO marker VALUES (2);
   SELECT pg_create_restore_point('nebus_probe');
   INSERT INTO marker VALUES (3);
   SELECT pg_switch_wal();
   SELECT last_archived_wal, last_archived_time, failed_count
   FROM pg_stat_archiver;
   ```

4. Replace the placeholder `backupID` in [restore](restore/cluster.yaml)
   with the ID from `Backup.status.backupId`. A
   [named restore point](https://github.com/cloudnative-pg/cloudnative-pg/blob/v1.31.0/docs/src/recovery.md#recovery-targets)
   requires this ID. Start the clock and reconcile restore in the separate
   namespace. It reads the source archive through
   [externalClusters](https://github.com/cloudnative-pg/plugin-barman-cloud/blob/v0.16.0/web/docs/usage.md#restoring-a-cluster)
   and has no archive writer. Confirm `SELECT id FROM marker ORDER BY id`
   returns exactly 1 and 2 there and 1, 2 and 3 at the source. Record
   elapsed time and the last recovered transaction. Confirm the archive
   did not change through the reader.

5. Separately test a controlled switchover, then an approved primary
   failure with fencing. Record connection interruption, surviving rows
   and lag. Asynchronous replication can lose recent commits. A replacement
   instance needs a fresh local volume. Never bring back an unfenced old
   primary. On failure stop writes, keep the source authoritative and
   preserve the archive and claims for inspection.

6. This one-shot test has no deletion policy. Before real use set an approved
   base backup schedule and
   [recovery window](https://github.com/cloudnative-pg/plugin-barman-cloud/blob/v0.16.0/web/docs/retention.md).
   Prove the oldest required restore still works before enabling pruning. Never
   expire WAL independently. Clean up synthetic data and revoke test access only
   after recording the result and obtaining approval.

## Rebuild when a node or the cluster is lost

- Fence the lost node. Check quorum before replacing one machine. Follow
  [new nodes and rebuilds](../../docs/bootstrap.md#new-nodes-and-rebuilds)
  with a fresh short-lived join token. The previous shared token is revoked.
  Test access to Git, OCI, the state backend, keys, backup reader and Omni
  outside the cluster. No secret service on nebus can be its own only
  recovery path.
- Rehearse from a clean isolated environment in order. Provision nodes,
  verify Omni, Talos and Cilium, bootstrap Flux, load the test age identity,
  verify decryption and isolation, then recover volumes, operators,
  PostgreSQL and files. Keep consumers stopped until consistency checks
  pass. Measure time to first usable data and the newest common recovery
  point. Record manual steps and any rollback in the recovery issue.
- Treat etcd snapshots as a separate, sensitive recovery path. Verify the
  [S3 backend](https://docs.siderolabs.com/omni/cluster-management/etcd-backups)
  with a dedicated credential before relying on it. The
  [template restore](https://docs.siderolabs.com/omni/cluster-management/restore-etcd-of-a-cluster-managed-by-cluster-templates)
  requires the original Omni cluster resource and removal of its control
  plane. Test only on a disposable cluster. An etcd snapshot does not
  contain PV data.
- If Omni is unavailable, preserve healthy workloads. SaaS
  [break glass](https://docs.siderolabs.com/omni/security-and-authentication/break-glass-emergency-access)
  requires support and a reachable node. The operator role cannot apply a
  replacement configuration. Keep public ingress closed. After use rotate
  both Talos and Kubernetes CAs with approval. Without that access, recover
  independently in isolation and defer cutover until the old site is fenced.
- For
  [Vaultwarden](https://github.com/dani-garcia/vaultwarden/wiki/Backing-up-your-vault),
  coordinate database backups with attachments, Sends, configuration and signing
  keys. Verify a synthetic vault and file after restoring both. For
  [Infisical](https://infisical.com/docs/self-hosting/configuration/envars),
  preserve the original encryption key independently. Reissuing it cannot
  decrypt existing data. Test durable queue recovery, AOF or snapshots, no
  eviction, worker idempotence and Valkey compatibility before adopting a queue.
  Neither application is deployed in this rehearsal.
