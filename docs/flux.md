# Flux delivery

The owner approved the platform and runner pilot on 2026-12-20 at 20:15 UTC
(2026-12-21 05:15 JST). The setup below is for the three Arm64 control planes.
Track applied revisions and live checks in the
[bootstrap issue](https://github.com/risu729/nebus/issues/190).

## Ownership and privileges

- [Omni](cluster.md#delivery) owns Talos, Kubernetes and Cilium. Keep Cilium
  out of Flux so that the cluster can fetch Git before any workloads run.
- The first install creates a Restricted namespace and uses Helm once with
  the [chart digest](../kubernetes/clusters/nebus/operator.yaml) and the
  [release values](../kubernetes/clusters/nebus/release.yaml). Once the CRD
  exists it creates the [FluxInstance](../kubernetes/clusters/nebus/flux.yaml).
  The operator owns the namespace settings, controllers, policies, GitRepository
  and root Kustomization. The root owns the FluxInstance and the operator
  OCIRepository and HelmRelease. Helm Controller takes over the same release
  in the same namespace. Do not run a second Helm upgrade loop. Disable pruning
  of the FluxInstance and operator release so a missing entry does not uninstall
  the reconciler.
- The [root](../kubernetes/clusters/nebus/kustomization.yaml) reads the public
  repository over HTTPS on protected `main`. Only resources explicitly linked
  from that file deploy. A sibling directory alone does nothing. Treat the
  entire graph, workflow changes and the source reference as cluster
  administration. On 2026-12-20 at 20:30 UTC (2026-12-21 05:30 JST) the
  [active rules](https://github.com/risu729/nebus/rules) included a PR, linear
  history, no force push or deletion, required checks and code scanning.
  [Independent review](delivery.md#merging) matters because zero approvals are
  required by the ruleset.
- The operator and the root Kustomize and Helm service accounts need cluster
  administration. Keep tenant Pods and writable credentials out of
  `flux-system`. Multitenancy disables remote Kustomize bases and
  cross-namespace source references and defaults impersonation to the
  namespace's default service account. Specify the reconciler explicitly on each
  trusted resource. No image automation, notification endpoint, ingress or web
  UI runs here. The controllers can reach each other. Disable cross-namespace
  metrics access.
- The
  [operator build](https://github.com/controlplaneio-fluxcd/flux-operator/blob/v0.66.0/internal/controller/fluxinstance_controller.go)
  uses the distribution embedded in the digest-pinned image. Review its
  [component digests](https://github.com/controlplaneio-fluxcd/flux-operator/blob/v0.66.0/config/data/flux-images/v2.10.2/upstream-alpine.yaml)
  on upgrade. The local CLI uses the corresponding
  [manifest artifact](../checks/flux.yaml) and renders controller tags. The live
  check separately requires deployed images to have digests. Four Pods reserve
  40m CPU, 384 MiB memory and 112 MiB ephemeral storage in total. The CPU part
  is small
  [to leave room for the runners](arc.md#room-for-a-runner).

## Installation and verification

Run `mise run check` first. The
[hk step](../.github/scripts/check-flux.js) renders the chart, Flux distribution
and Git root, rejects duplicate object owners across them and checks that CRDs
exist before their clients. Kubeconform validates the resources with the
matching CRDs, the pinned Kubernetes minor's strict schemas and the cluster
version's OpenAPI schema for CRDs. This needs public network reads and no
cluster credentials. Local rendering cannot verify admission or readiness.

Dispatch [Flux](../.github/workflows/flux.yml) on the current `main` as the
owner. The GitHub-hosted job uses the existing `omni` environment and a
temporary 18-minute kubeconfig. No kubeconfig is stored in GitHub. The workflow
rejects reruns and stale checkouts. Start a new check if another merge overtakes
it.

1. Use `bootstrap` only on a fresh cluster after
   [cluster checks](cluster.md#cluster-check). An existing namespace stops
   installation. Wait for operator handover before merging workload changes.
2. Use `check` for routine verification. It verifies all three controllers, the
   operator, the deployed Helm release, OCI digest, the source and the applied
   Git revision, that the pods of the [application tunnel](tunnel.md) and the
   [internet exit](exit.md) are healthy, that
   [Vaultwarden](vaultwarden.md#vaultwarden-on-the-cluster) and the
   [chat bridges](matrix.md) are ready, and that
   [Piraeus](vaultwarden.md#piraeus-on-the-cluster) has its storage pool on
   every node. Server dry runs confirm that the chat bridges' own
   [admission policy](matrix.md#way-out-through-tamia) is in force. It also
   checks that no temporary bootstrap privileges, public input volumes or
   disposable probes remain.
3. Use `recovery` to exercise a missing Git ref in a disposable source without
   consumers. Require a fetch error for that ref, repair it to `main`, verify
   the exact revision, delete the source and check the real sync again. After
   an interrupted run check for the corresponding `recovery-<run ID>` source.
   Inspect diagnostics privately. Do not publish controller logs.

## Recover without ARC

Keep Omni access independent of the cluster. Use the GitHub-hosted check or a
trusted workstation with an Omni kubeconfig. If Git has a bad manifest, revert
it through a reviewed PR. Wait for the new revision. For a broken source,
fix the FluxInstance sync in Git first, then restore that reviewed object via
Omni if the cluster cannot fetch the change. Inspect the resource that owns
the error before patching any generated object.

```sh
kubectl -n flux-system get fluxinstance,gitrepository,kustomization,ocirepository,helmrelease
kubectl -n flux-system annotate gitrepository/flux-system \
  reconcile.fluxcd.io/requestedAt="$(date -u +%s)" --overwrite
kubectl -n flux-system annotate kustomization/flux-system \
  reconcile.fluxcd.io/requestedAt="$(date -u +%s)" --overwrite
```

If the operator is unavailable, inspect `helm history flux-operator -n
flux-system` and the Deployment. For a failed first install, resume only the
missing [bootstrap steps](../.github/scripts/flux.sh) from the reviewed checkout
after checking the namespace and release. For an existing release restore the
known good revision under the [change approvals](../AGENTS.md#remote-changes)
and repair the Git declaration before resuming reconciliation. Deleting Flux
CRDs or the namespace can delete unrelated managed state and recovery keys.
After a fresh cluster bootstrap restore the
[dedicated SOPS identity](bootstrap.md#10-age-key-pair) separately.

## Verification on 2026-12-20

[Initial bootstrap](https://github.com/risu729/nebus/actions/runs/50677809099)
at 20:48 UTC (2026-12-21 05:48 JST) on Kubernetes 1.37.4 verified Flux
Operator 0.65.0 with Flux 2.10.2 on the three Arm64 control planes. All four
Deployments reported ready with digest-pinned images and bounded resources.
The operator HelmRelease, OCI chart, public Git source and root were Ready
at the expected revision. The disposable ConfigMap matched Git. The Service
and Ingress check found no external endpoint. Cluster health passed before
and after.

The [recovery test](https://github.com/risu729/nebus/actions/runs/50678133838)
at 20:52 UTC (2026-12-21 05:52 JST) observed a failed fetch on the disposable
source, a successful fetch of the exact main revision after repairing the
ref, and deletion. This tests Git source recovery on the running cluster.
A full control-plane rebuild is a
[separate rehearsal](https://github.com/risu729/nebus/issues/200).

[The probe update](https://github.com/risu729/nebus/pull/220) changed the
ConfigMap in Git.
[Readback](https://github.com/risu729/nebus/actions/runs/50678596517) at 20:54
UTC (2026-12-21 05:54 JST) confirmed the new value and matching Git and applied
revisions.

[The decryption check](https://github.com/risu729/nebus/actions/runs/50684900286)
at 21:53 UTC (2026-12-21 06:53 JST) confirmed pruning of the ConfigMap and the
exact payload and Flux ownership of a synthetic Secret decrypted with the
cluster-only age identity. The disposable Secret and its Kustomization were then
removed from Git. The
[follow-up check](https://github.com/risu729/nebus/actions/runs/50685369971)
verified that Flux pruned the Secret and its Kustomization. It also checked for
leftover bootstrap permissions and public inputs. Workloads that need SOPS must
reference
[the restored identity](bootstrap.md#restoring-the-cluster-identity).
