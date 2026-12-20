# Storage rehearsal

These are offline proposals. Nothing here is referenced from Omni or a
Flux root. The [storage issue](https://github.com/risu729/nebus/issues/198)
remains open. Apply only in separately reviewed stages after
[workload isolation](https://github.com/risu729/nebus/issues/192), owner
approval for live changes and a tested recovery path. No application data
belongs in this test.

## Offline checks

From the repository root, with the [toolchain](../../docs/development.md)
installed, run `mise exec -- bun .github/scripts/check-storage.js`. The hk
step validates the Talos document, builds the Kustomize bases, checks the
class, helper identity and claim, and runs the setup and teardown scripts
against a temporary directory and synthetic mount table. It also rejects
rehearsal resources in the rendered cluster root, its local Flux sync
targets and Omni manifests. Omni patches are checked for the proposed
`local-path` volume, both inline and in referenced files. Review the
corresponding check with each activation stage.

On 2026-12-20 20:37 UTC (2026-12-21 05:37 JST), talosctl 1.14.8 accepted the
[volume](volume.yaml) in strict cloud mode. Kubectl 1.37.4 rendered
[local](local/) and [scratch](scratch/). A separate local check against the
[Kubernetes 1.37 schemas](https://github.com/yannh/kubernetes-json-schema/tree/master/v1.37.0-standalone-strict)
and
[Cilium 1.20.6 CRDs](https://github.com/cilium/cilium/tree/v1.20.6/pkg/k8s/apis/cilium.io/client/crds)
accepted 16 objects. This checks syntax and wiring. Real partition space,
admission, mount layout, scheduling and disk performance remain unverified.

## Check each boot volume before provisioning

The [existing cap](../../docs/cluster.md#template) leaves an estimated
29 GB of each 50 GB boot volume. Propose one 20 GiB
[Talos user volume](https://github.com/siderolabs/talos/blob/v1.14.8/pkg/machinery/config/types/block/user_volume_config.go)
on the system disk, with default XFS and secure mount options. The minimum
equals the maximum to reject a smaller allocation. There is no change to
EPHEMERAL. A free filesystem block is different from an unallocated disk
extent.

1. Verify each node's system disk, partition offsets, unallocated extent,
   existing filesystem labels and mounts. Record the sizes privately. Stop
   if a partition overlaps, the label already exists, or the extent lacks
   room for the volume and alignment. Verify independent recovery access,
   a current etcd snapshot and restore procedure. Leave the existing layout
   alone if any check fails.

   ```sh
   talosctl -n "$node" get disks
   talosctl -n "$node" get discoveredvolumes
   talosctl -n "$node" get volumestatus
   talosctl -n "$node" get mountstatus
   ```

2. In an approved Omni change, test one node first. Require `u-local-path`
   mounted at `/var/mnt/local-path` and visible to the kubelet. Compare
   partition IDs and sizes with the inventory, verify EPHEMERAL and etcd
   health and test a reboot before proceeding. Never reformat to resolve a
   mismatch. Reverting a configuration patch cannot undo partitioning.

3. After confirming NodeRestriction, label **only** verified nodes with
   `nebus.node-restriction.kubernetes.io/local-path=verified`. Remove that
   label before a rebuild and verify the disk again before reusing the
   hostname. Local PV affinity identifies a node by hostname, not disk ID.

## Local Path Provisioner

Review [the controller](local/controller.yaml) and the pinned upstream
[defaults](https://github.com/rancher/local-path-provisioner/blob/v0.0.39/main.go#L27).
Use one controller with Recreate because it disables leader election. The
service account can create PVs, update claims and create pods in a privileged
namespace. Treat that identity and its ConfigMap as node administration. Do not
permit tenants or CI jobs to write there. The [helper](local/helperPod.yaml)
needs a hostPath mount to create a directory. It uses the namespace's unbound
default account, no token, no capabilities and no network. It runs as the
image's root user to write the mount root. Neither container requests privileged
mode. The controller accepts the kubelet readiness probe from the host on TCP
8080. The
[readiness handler](https://github.com/rancher/local-path-provisioner/blob/v0.0.39/main.go#L402-L422)
lists pods, ConfigMaps, claims, PVs and StorageClasses. Keep pod and ConfigMap
access in the controller's [namespaced Role](local/role.yaml). The quotas allow
one controller, four concurrent helpers and one scratch pod in its separate
namespace.

Cilium can assign the
[API server identity](https://github.com/cilium/cilium/blob/v1.20.6/pkg/identity/numericidentity.go#L125-L127)
to a remote control plane node. Limit the controller's
[API egress](local/network.yaml) to TCP 443 for the Service and TCP 6443
for the backend. Keep TLS verification enabled. During the rehearsal,
verify API access and check in Hubble that other node ports are blocked.

The
[provisioner](https://github.com/rancher/local-path-provisioner/blob/v0.0.39/provisioner.go#L716)
uses DirectoryOrCreate. The [setup script](local/setup.sh) therefore checks that
it sees an XFS root, rejecting a subdirectory of EPHEMERAL. Verify the actual
helper mount table and directory owner. A retained, non-default
[StorageClass](local/storage-class.yaml) uses local PVs and delayed binding.
Restrict claims to reviewed namespaces and reject PVC `volumeType` overrides
before admitting other writers. Requests do **not** impose disk quotas.

### Scratch test and rollback

1. After the disk checks, reconcile the local base via Flux. Verify the
   controller can reach only the Kubernetes API, the default account has
   no grants and the helper cannot reach metadata or the API. Verify PSA
   rejects hostPath outside its restricted exception. Inspect the actual
   helper and PV for the expected path, filesystem and hostname affinity.

2. Reconcile scratch separately. Record the pod's node and PV name. Expect
   `written`. Recreate just the completed pod on the same claim and expect
   `restored`. Keep the claim while the node is cordoned. On an isolated
   node-loss test the new pod must stay Pending until that node and disk return.
   A drain cannot move the data.

   ```sh
   kubectl -n storage-probe get pods,pvc -o wide
   kubectl -n storage-probe logs marker
   pv=$(kubectl -n storage-probe get pvc marker -o jsonpath='{.spec.volumeName}')
   kubectl get pv "$pv" -o yaml
   ```

3. Measure free bytes, inodes and growth on the mount and EPHEMERAL. Alert
   before 80% use and reserve room for retained directories, WAL growth
   and a restore. Compare idle, bounded writes, backup and concurrent CI
   with the [load test](../../docs/cluster.md#verification). Pause on etcd
   warnings, WAL fsync p99 above 10 ms, API degradation or pressure. Reduce
   CI concurrency before admitting stateful services if needed.

4. With approval, remove the disposable pod and claim. Expect a Released PV
   with its marker still present. On failure stop new claims and suspend
   the rehearsal. Preserve the PV and disk, fence a lost node and restore
   into fresh storage. Review retained directory cleanup separately. Never
   wipe the disk or remove the volume patch as automatic rollback.

## PostgreSQL and recovery

The [database rehearsal](recovery.md) depends on this storage test and an
independent backup account. The three separate bases are a
[synthetic source](postgres/), a [single backup](backup/) and an
[isolated restore](restore/). The [common manifests](common/) are included
in each database namespace. No operator, credential or application is
installed here. The endpoint is intentionally invalid.

On 2026-12-20 20:40 UTC (2026-12-21 05:40 JST), the same Kustomize and
schema checks with the pinned CloudNativePG and Barman CRDs accepted the
16 database resources. Helm 4.3.3 rendered all three candidate operator
charts for Kubernetes 1.37.4. The hk step checks namespace isolation,
backup references, image major, credentials by name, plugin direction and
the recovery target. Renovate 45.43.9's Kubernetes manager extracted the
tags and digests from the controller, helper, marker and PostgreSQL images.
The namespaced [ImageCatalog](common/images.yaml) keeps a single digest for
both database bases. Major updates require a PostgreSQL migration so
[Renovate](../../.github/renovate.json) leaves them to a planned change.
These results exclude admission, credentials, any R2 operations and
database or file recovery.
