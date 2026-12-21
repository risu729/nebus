# Arm64 Actions runners for infra

[The pilot](https://github.com/risu729/nebus/issues/194) uses
[Actions Runner Controller (ARC)](https://docs.github.com/en/actions/concepts/runners/actions-runner-controller)
for [infra](https://github.com/risu729/infra) only. The controller and network
policies are live. The
[cluster root](../kubernetes/clusters/nebus/kustomization.yaml) now includes the
[scale set reconciliation](../kubernetes/clusters/nebus/arc-runners.yaml).
Verify registration and the first GitHub jobs in the pilot issue. The
[preflight](#preflight-on-2026-12-20) tested unregistered pods.

At 01:33 UTC (10:33 JST) on 2026-12-21 the owner confirmed installing the
private App with the [permissions below](#activate-the-pilot) on infra alone.
Only the SOPS-encrypted Secret was handed off. The
[resource list](../kubernetes/arc/runners/kustomization.yaml) includes it
before the HelmRelease. Flux decrypts it with the cluster identity.
A valid SOPS envelope alone does not prove that GitHub accepts the key.

## Planned workflow migration

On 2026-12-21 at 01:13 UTC (10:13 JST), the owner chose to move all infra jobs
to ARC. At the next GitHub-hosted allowance reset, review queue times,
reliability and usage with the owner before deciding which jobs to return to
hosted runners. Neither a reset nor an ARC outage
switches jobs automatically. Keep the public nebus workflows on GitHub-hosted
runners for [independent recovery](flux.md#recover-without-arc).

The [migration](https://github.com/risu729/nebus/issues/195) uses
[one infra PR](https://github.com/risu729/infra/pull/566). Route all eight
regular jobs and both manual pilot jobs directly to `nebus-infra` without
an opt-in variable or hosted fallback. Keep existing
permissions, environments, required checks and approval rules throughout.

The merge puts Terraform and Gateway jobs on ARC immediately. Reserve a
window clear of the Monday Gateway update at 03:23 UTC (12:23 JST).
Arrange [load measurement](#measure-and-drain) in advance. Coordinate a pause
on other infra PR updates, merges, retries and dispatches from registration
through the [pilot](#activate-the-pilot). Operators must enforce this pause.
A failed pilot does not prevent jobs with infrastructure access from starting.

## Boundaries

- [Flux](../kubernetes/clusters/nebus/arc.yaml) waits for isolation and installs
  [the controller](../kubernetes/arc/controller.yaml), including its CRDs.
  The controller watches only `arc-runners`. It runs with the listener in
  `arc-systems`. Both namespaces enforce restricted Pod Security.
- The [second reconciliation](../kubernetes/clusters/nebus/arc-runners.yaml)
  installs [the set](../kubernetes/arc/runners/set.yaml) with
  [a namespaced Role](../kubernetes/arc/runners/installer-role.yaml). Helm
  keeps its release records in `arc-runners`. The controller needs the App
  Secret there. The listener gets credentials in its own namespace. Treat
  access to Secrets and the ability to create pods in either namespace as
  privileged. Never put unrelated workloads there.
- Jobs get a fresh Linux Arm64 pod, the chart's account with no RoleBinding,
  no API token, no persistent storage, no host mounts and no Docker daemon.
  Leaving `containerMode` unset runs steps in the same container as the runner.
  The [image](https://github.com/actions/runner/blob/v2.339.1/images/Dockerfile)
  includes sudo. No privilege escalation, dropped capabilities and the runtime
  seccomp profile apply to every step. The writable layer goes away with the
  pod. GitHub manages caches and artifacts.
- The ARC App key stays out of the job. ARC passes one-time registration
  data to the runner. A fresh pod prevents workspace reuse across jobs.
  Steps in one job can still affect later steps and read credentials
  available to that job. Review the code, dependencies, caches and artifacts
  each Terraform and Gateway job trusts before it uses credentials.
- Any workflow in infra can request `nebus-infra`. Keep the repository
  private. Run only trusted code and accept PRs only from trusted branches
  in the same repository. A condition in a workflow a contributor can edit
  cannot enforce this boundary.
- [Job egress](../kubernetes/arc/jobs-network.yaml) allows CoreDNS and external
  TCP 443. It denies the Kubernetes API, nodes, private and link-local targets
  and the [VCN IPv6 range](infrastructure.md#network). Review the prefix when
  replacing the VCN. HTTPS and DNS can still carry data to arbitrary sites.
  [Control pods](../kubernetes/arc/systems-network.yaml) also need API access.
  The listener connects out to GitHub. No inbound route, public runner IP,
  tunnel, Gateway or storage service is needed.

## Capacity

The owner requested multiple concurrent jobs and a measured rollout on
2026-12-20 at 20:15 UTC (2026-12-21 05:15 JST). Start with `maxRunners: 3` and
[zero idle runners](https://github.com/actions/actions-runner-controller/blob/23159a8/controllers/actions.github.com/resourcebuilder.go#L144-L151).
Required pod anti-affinity allows one runner per host. A node drain can leave
jobs pending. Increasing the cap alone cannot run six jobs on three nodes.

| Per pod | CPU request / limit | Memory request / limit | Ephemeral storage request / limit |
| --- | --- | --- | --- |
| Controller | 100m / 500m | 128 MiB / 256 MiB | 64 MiB / 256 MiB |
| Listener | 50m / 250m | 64 MiB / 128 MiB | 64 MiB / 256 MiB |
| Runner | 250m / 750m | 1 GiB / 3 GiB | 4 GiB / 7 GiB |

The
[isolation baseline](https://github.com/risu729/nebus/actions/runs/50675775690)
on 2026-12-20 showed 1490m, 490m and 590m CPU left after requests, about 7.1 GiB
allocatable memory and 16.45 GiB allocatable ephemeral storage on each node.
This predates Flux and ARC. Requests do not measure idle CPU or disk throughput.
All three nodes host etcd. The
[previous load test](platform.md#what-the-load-test-covers) narrowly missed the
WAL target.

The [post-Flux check](https://github.com/risu729/nebus/actions/runs/50685368840)
on 2026-12-20 at 21:58 UTC (2026-12-21 06:58 JST) left 1240m, 490m and 590m
before installing ARC. Two 250m requests would not fit on the smallest remaining
CPU budget. A single runner, controller and listener would request 400m if all
three shared that node. At a 750m per-job CPU limit, the control planes can
still experience contention. Check actual usage and control plane latency before
raising the cap.

### Reading preflight measurements

The hosted check times Job submission to the first observation of all pods
Ready. Each numbered pod also reports seconds from creation to scheduling,
container start and readiness. Polling, image pulls and clock precision
affect those times. Node reservation means capacity minus allocatable, which
excludes requests from running workloads.

After placement, the hosted check reads each node's
[kubelet summary](https://github.com/kubernetes/kubernetes/blob/v1.37.4/pkg/kubelet/server/stats/handler.go#L136-L162)
up to twice with a 12-second pause between rounds. The existing short-lived
Omni kubeconfig stays on the hosted runner. The
[report](../.github/scripts/arc-stats.js) selects only the matching node and
probe pod UID and prints numbers without names, identifiers or raw responses.
It reports CPU in millicores, working set memory, pod ephemeral usage and
available node and image filesystem space in MiB. Both filesystems can share
the same disk. Do not add their free space.

Kubelet statistics are cached and the probes are idle after their checks.
These readings cannot establish build peaks, I/O latency or safe concurrency.
The check marks missing fields as `n/a` and skips unavailable or late samples
to preserve cleanup time. Neither case fails the placement test. Keep the
[load measurements](#measure-and-drain) as a separate requirement.

## Preflight on 2026-12-20

[Controller rollout](https://github.com/risu729/nebus/pull/230) installed one
ARC 0.15.1 controller replica on the three-node cluster running Talos 1.14.8,
Kubernetes 1.37.4 and Cilium 1.20.6.
[Flux](https://github.com/risu729/nebus/actions/runs/50686220137) and
[isolation](https://github.com/risu729/nebus/actions/runs/50686219186) passed.
Before adding the listener or probes, CPU left after scheduled requests was
1140m, 490m and 590m. Two jobs on every node would exceed the second node's
budget even without the listener.

By 22:12 UTC (2026-12-21 07:12 JST),
[the hosted check](https://github.com/risu729/nebus/actions/runs/50686395408)
verified the reconciled revision, controller image and rollout, runner
namespace, policy, quota and access reviews. Strict server-side admission
accepted the scale set in a dry run. There was no installed set or listener.

Three probes used the pinned runner 2.339.1 image and the resource settings
above. Each ran as UID 1001 with no capabilities, privilege escalation,
Docker socket or mounted API token. Node.js, Runner.Listener, Git, tar,
jq and gzip started. GitHub and CoreDNS were reachable. Connections to
metadata, node and service API ports and CoreDNS metrics timed out.
The workflow observed all three Ready on separate nodes **52 seconds**
after submitting the Job. It then collected two samples and removed the
Job and all its pods. The cluster check passed again.

| Probe | Allocatable CPU | Start / Ready from creation | Node CPU, first / second | Probe working set, first / second | Free filesystem, second |
| --- | --- | --- | --- | --- | --- |
| 1 | 950m | 37 / 43 s | 225.0 / 121.4m | 11.6 / 10.6 MiB | 12,715.9 MiB |
| 2 | 950m | 36 / 43 s | 376.4 / 154.5m | 11.3 / 10.6 MiB | 12,824.1 MiB |
| 3 | 1950m | 32 / 39 s | 177.9 / 174.2m | 10.6 / 10.6 MiB | 11,804.3 MiB |

Probe numbers are independent of the node order in the isolation check.
All three pods were scheduled within the creation timestamp's second.
At idle they reported 12.9–32.5m CPU and 0.0 MiB of ephemeral usage at
the reported precision. The node and image filesystems reported the same
free space. Two simultaneous jobs could use up to 14 GiB of ephemeral
storage on one host, more than the observed free space on any node.
Scheduling takes requests into account, so required anti-affinity
matters. These samples exclude GitHub jobs and cold tool installs.
Retain the cap of three until the
[load checks](#measure-and-drain) pass.

At 22:28 UTC (2026-12-21 07:28 JST), a
[second preflight](https://github.com/risu729/nebus/actions/runs/50688432036)
on [the documented revision](https://github.com/risu729/nebus/commit/6b91955)
observed all three Ready in **12.2 seconds** from Job submission. Each started
in 1 second and reached Ready in 7–8 seconds from creation. The second sample
showed 10.8–11.0 MiB working set per probe. Cleanup and cluster checks passed.
Neither run measured GitHub queueing, runner registration or build time.

## Before registering the scale set

Confirm the independent [cluster identity backup](bootstrap.md#10-age-key-pair).
Check the following in GitHub before activating the set. The available API
access could not establish the effective fork policy.

- In
  [infra Actions settings](https://github.com/risu729/infra/settings/actions),
  verify that workflows from fork pull requests are disabled. Confirm the
  repository is private and review its owner, writers, Apps and bots that can
  submit or rerun jobs.
- In
  [runner settings](https://github.com/risu729/infra/settings/actions/runners),
  check for a competing runner or scale set matching `nebus-infra`. Inspect
  [workflow runs](https://github.com/risu729/infra/actions) for queued or
  in-progress work. An older job targeting this label could start as soon as the
  listener connects.

Stop if any check is uncertain, untrusted code can run, another runner can
claim the label or jobs are still pending. Do not change access or bypass
protections to proceed.

## Activate the pilot

1. Confirm Flux and isolation are healthy and `arc` is Ready. Run
   [ARC check](../.github/workflows/arc-check.yml) from protected `main` with
   `phase=preflight`. Use a fresh run once the relevant Flux Kustomizations have
   applied the current commit. The check verifies the applied revision and the
   controller image, rollout and readiness. If another merge overtakes the run,
   dispatch again from the new revision. It requires the owner and the `omni`
   environment. This hosted workflow checks readiness and access with
   SubjectAccessReview. It renders the pinned scale set and submits only the
   AutoscalingRunnerSet for strict server-side dry run. It checks the admitted
   template and confirms that no set exists. This exercises the installed CRD
   without starting a listener, registering a runner or authenticating to
   GitHub. It then creates a short-lived Job from the runner template in
   `arc-runners`, using the default account with token mounting disabled before
   the chart creates the runner account. The
   [probe](../.github/scripts/arc-image.cjs) starts the image's bundled Node and
   runner version command, checks tools and restrictions, reaches GitHub and
   both CoreDNS address families, and requires TCP timeouts to the API, node API
   ports, CoreDNS metrics and OCI metadata. It sends no metadata request. A
   timeout alone cannot identify the policy responsible.

   Preflight requests three pods in parallel at the configured runner requests
   and limits. Each carries the ARC label matched by required anti-affinity.
   After the checks pass each pod stays idle. The hosted workflow requires all
   three Ready in one snapshot on distinct nodes, then deletes the Job and
   checks that its pods are gone. This tests placement before the listener
   exists. It cannot predict concurrent build performance or disk latency.

2. The owner [registers a private App](https://github.com/settings/apps/new)
   named `risu729-nebus-arc` with the infra repository as its homepage. Disable
   webhooks and limit installation to the owner's account. Grant repository
   **Administration: read and write** and the automatic **Metadata: read**
   permission. Install on **only** infra. No organization runner permission or
   client secret is needed for this repository scope. See the
   [repository registration permissions](https://docs.github.com/en/rest/actions/self-hosted-runners#create-a-registration-token-for-a-repository)
   and
   [ARC authentication](https://docs.github.com/en/actions/how-tos/manage-runners/use-actions-runner-controller/authenticate-to-the-api).

3. Use the numeric App ID, numeric installation ID from the installation URL and
   generated RSA private key PEM outside the checkout. From the root, with
   [locked tools](development.md) and the cluster public recipient configured,
   run the [helper](../.github/scripts/encrypt-arc.js) locally. It pipes the
   Secret to SOPS in memory, uses base64 `data` for server-side apply, checks
   the envelope and refuses to overwrite existing ciphertext. Restrict PEM
   access to the owner. Only the encrypted file passes to the activation PR. The
   helper needs no cluster private key.

   ```sh
   mise exec -- bun .github/scripts/encrypt-arc.js "$APP_ID" "$INSTALLATION_ID" "$PEM_PATH"
   mise exec -- bun .github/scripts/check-sops.js kubernetes/arc/runners/github-app.sops.yaml
   ```

4. Complete the [registration checks](#before-registering-the-scale-set)
   during the [migration window](#planned-workflow-migration).
   In a separate nebus PR, add the
   encrypted `github-app.sops.yaml` to the
   [runner resources](../kubernetes/arc/runners/kustomization.yaml) and add
   `arc-runners.yaml` to `kubernetes/clusters/nebus/kustomization.yaml`. Include
   the ciphertext file itself. Run `mise run fix` and `mise run check`. The
   [ARC check in hk](../.github/scripts/check-arc.js) renders the two upstream
   OCI charts by digest without cluster access. Keep the controller image and
   both chart versions together on upgrades. The
   [activation check](../.github/scripts/check-inactive.js) follows local Flux
   syncs, reads Kustomize inputs before name or namespace changes, and inspects
   inline and file-based Omni manifests. Keep resource transforms in local
   Kustomize files. The check rejects extra Flux patches, components, namespace
   and name changes and post-build substitutions because the local render cannot
   reproduce them. Only the reviewed link at the cluster root can install the
   set. Check the runner image independently. The native Flux manager reads both
   OCI sources and the HelmRelease images. Wait for Flux, the Helm release and
   listener to become ready. Pod readiness alone cannot verify the listener's
   connection to GitHub. Confirm registration with the first infra jobs.

5. Run `ARC check` with `phase=postflight` while idle. It verifies the set,
   listener and effective runner permissions, repeats the probe on one pod with
   the chart account and checks for leftover runners. The probe Job has a
   three-minute deadline and a one-minute cleanup TTL in case the hosted
   workflow itself is cancelled.

6. As the owner, push the reviewed final commit to the owner-authored
   [infra PR](https://github.com/risu729/infra/pull/566) after registration to
   trigger a fresh `pull_request` event with action `synchronize`. Keep the
   entire PR clear of Terraform root changes. Verify configuration,
   `Select changed roots` and the Terraform plan policy all ran successfully
   on ARC for that head. A different sender may skip selection without
   failing the policy. Expect zero selected roots and no jobs with
   infrastructure credentials. Require all
   normal reviews and checks before merging. Verify CI on the merged `main`
   revision.

7. Dispatch the pilot from protected `main` with `nebus` before
   `nebus-burst`. Confirm checkout,
   cold tool installation, read-only checks and synthetic cache and artifact
   round trips on distinct pods. Cancel another dispatch while running. Wait for
   cleanup and repeat postflight after both success and cancellation. Start a
   fresh dispatch after cancellation. If a cancelled run leaves a pod behind,
   drain the set and check the runner and listener conditions privately. Restore
   controller reconciliation before trying again.

8. Resume other infra work only after the serial run, burst, cancellation,
   cleanup and [load checks](#measure-and-drain) pass. If the next scheduled
   run could overtake an incomplete pilot, [drain the set](#measure-and-drain).
   Verify plans, applies and Gateway updates during authorized operations.
   Never trigger a production write just to test a runner.

## Measure and drain

The [preflight samples](#reading-preflight-measurements) do not measure
control plane histograms or runner resource use during a build. Confirm
coverage on all three nodes before starting. If evidence is missing, keep
normal work on hold.

Record idle, single-job and `nebus-burst` runs in the pilot issue. Include
queue-to-start time, peak CPU, memory and ephemeral storage, cold extraction
and cache restore times, free disk and scheduling failures. Compare the
[cluster histograms](cluster.md#load-test) across the same intervals. Require
WAL fsync p99 below 10 ms on each node, mutating API p99 at most 1 s and no
leader changes, slow writes, restarts or evictions. Stop at a regression.
Collect a baseline before the burst. Reassess the quotas and placement before
adding storage workloads or increasing concurrency.

If ARC fails, expect infra checks to queue. Use the
[hosted nebus checks](delivery.md) and
[Omni recovery](flux.md#recover-without-arc) to restore the set independently of
infra. Recheck pending jobs and retry failed checks on the current head. To
return any infra job to hosted runners, review the available allowance and
budget first and use an owner-approved infra PR. Keep branch protection and
checks in force even if that PR itself needs ARC to recover first.

For a drain, stop submitting work to `nebus-infra` and set `maxRunners`
to zero in the [scale set](../kubernetes/arc/runners/set.yaml) through a
nebus PR. Wait for running jobs to finish and verify no runner pods remain.
Recheck queued work before restoring capacity.

To uninstall the scale set, remove only `set.yaml` from the runner
resources first. Keep the controller, installer RBAC, chart source and App
Secret until Helm has uninstalled the set and ARC has removed its GitHub
registration and finalizers. Then remove `arc-runners.yaml` from the cluster
root together with the encrypted Secret and its entry in the resource list.
Confirm cleanup before revoking the App key. Never force finalizers off as a
routine part of rollback.
