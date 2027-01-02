# Arm64 Actions runners for infra

[Actions Runner Controller (ARC)](https://docs.github.com/en/actions/concepts/runners/actions-runner-controller)
serves [infra](https://github.com/risu729/infra) only.
[Two scale sets](#capacity) run up to three jobs in parallel. See the
[pilot results](arc-trials.md) and the
[remaining verification](https://github.com/risu729/nebus/issues/195).

## Workflow migration

On 2026-12-21 at 01:13 UTC (10:13 JST), the owner chose to move all infra jobs
to ARC. After the GitHub-hosted allowance reset, the owner chose on 2027-01-01
at 09:48 UTC (18:48 JST) to
[run only verification on hosted runners](https://github.com/risu729/infra/blob/main/docs/delivery.md#verification-on-github-hosted-runners).
It returns to ARC through a PR when the allowance runs out. All other jobs stay
on ARC. A reset or an ARC outage never changes the routing by itself. Keep
public nebus workflows on GitHub-hosted runners for
[independent recovery](flux.md#recover-without-arc).

At 01:49 UTC (10:49 JST) the owner confirmed that other infra PRs must
continue during testing. The migration preserved permissions, environments,
required checks and approval rules.

1. The [first PR](https://github.com/risu729/infra/pull/591) moved verification,
   root selection, Terraform plan policy and both manual pilot jobs.
2. After [two measured bursts](arc-trials.md#memory-backed-workspace-at-400m),
   the [second PR](https://github.com/risu729/infra/pull/566) moved the
   three provider jobs and both Gateway blocklist jobs.

Since [infra PR 667](https://github.com/risu729/infra/pull/667) the Worker,
Cloudflare, GitHub and Google jobs select the [Terraform set](#capacity). All
other jobs on ARC select `nebus-infra`. When reviewing a change, count the
`runs-on` entries in the
[workflow files](https://github.com/risu729/infra/tree/main/.github/workflows)
and follow reusable calls to the workflow that starts the runner.
[Terraform verification](https://github.com/risu729/infra/blob/4dd84de/.github/workflows/terraform.yml#L54-L59)
calls the reusable CI workflow. The
[private Worker job](https://github.com/risu729/infra/blob/4dd84de/.github/workflows/terraform.yml#L119-L155)
shares the Cloudflare production queue. It requires a dedicated request
and the first attempt of an owner push to protected main. It skips PRs and
manual plans.
See [production measurements](arc-trials.md#production-jobs) for the
updated count and actual queue times.

A
[pull request event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)
can pick up a new workflow from the merge result even when the PR changes no
workflow files. [An unrelated PR](https://github.com/risu729/infra/pull/576)
changed only `hk.pkl` and `tombi.toml` on
[the checked revision](https://github.com/risu729/infra/commit/d819b44).
[Both active checks](https://github.com/risu729/infra/actions/runs/50716847302)
used ARC. Older runs can retain their original labels on retry. Check the
revision and requested label when diagnosing a queue.

## Boundaries

- [Flux](../kubernetes/clusters/nebus/arc.yaml) waits for isolation and installs
  [the controller](../kubernetes/arc/controller.yaml), including its CRDs.
  The controller watches only `arc-runners`. It runs with the listener in
  `arc-systems`. Both namespaces enforce restricted Pod Security.
- The [second reconciliation](../kubernetes/clusters/nebus/arc-runners.yaml)
  installs [both sets](#capacity) with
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
  each Terraform, Worker and Gateway job trusts before it uses credentials.
- Any workflow in infra can request either set. Keep the repository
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
2026-12-20 at 20:15 UTC (2026-12-21 05:15 JST). On 2026-12-24 at 03:17 UTC
(12:17 JST) the owner asked for fewer parallel jobs with more CPU each, if that
makes them faster. Every infra job is limited by its CPU most of the time.

| Set | Host | CPU limit | Running / waiting | Intended jobs |
| --- | --- | --- | --- | --- |
| [`nebus-infra-terraform`](../kubernetes/arc/runners/terraform-set.yaml) | `nebus-1` (2 cores) | 1 core | 1 / 1 | Plans and applies |
| [`nebus-infra`](../kubernetes/arc/runners/set.yaml) | `nebus-2`, `nebus-3` (1 core) | 400m | 2 / 2 | Everything else |

Plans and applies of one root already run one at a time. With one runner,
different roots also wait for each other. An apply can wait behind the plan of
another root's pull request. Required pod anti-affinity allows one runner per
host. A node drain can leave jobs pending. While `nebus-1` is down, plans and
applies wait, and no new runner starts on the other hosts. The
[quota](../kubernetes/arc/jobs-quota.yaml) admits all six runners. Waiting ones
use no CPU or memory of a host.

Each set keeps one runner ready on top of the ones that GitHub asks for, up to
its cap (`minRunners: 1`). It closes a gap after each job. When a runner
finishes, ARC 0.15.1 deletes it and often
[creates no replacement until the listener publishes a new count](https://github.com/actions/actions-runner-controller/blob/gha-runner-scale-set-0.15.1/controllers/actions.github.com/ephemeralrunnerset_controller.go#L315-L358).
The listener publishes one after a message from GitHub or an empty long poll.
On 2026-12-24 from 02:45 to 04:05 UTC (11:45 to 13:05 JST), with the cap at
three and jobs queued, a freed host most often stayed empty for about 60
seconds. All three hosts ran jobs for only 21 of those 80 minutes.

With caps of four and two but no ready runner, jobs still waited. From 06:42 to
07:16 UTC (15:42 to 16:16 JST) five of six `Terraform plan policy` jobs started
61 or 62 seconds after the verification job before them. Four Cloudflare plans
each started 59 to 61 seconds after the previous job on `nebus-1` ended. On an
idle host the ready runner is registered with GitHub and takes the next job
itself. It holds its CPU and memory requests there and should use almost no CPU,
which is not measured yet. While a job runs on `nebus-1`, the ready runner waits
for the host and starts when the job ends. Control plane latency with the hosts
busy most of the time is not measured yet.

The controller and both listeners run on `nebus-1`, to leave the other hosts to
the runners.

| Per pod | CPU request / limit | Memory request / limit | Ephemeral storage request / limit |
| --- | --- | --- | --- |
| Controller | 100m / 500m | 128 MiB / 256 MiB | 64 MiB / 256 MiB |
| Listener (one per set) | 50m / 250m | 64 MiB / 128 MiB | 64 MiB / 256 MiB |
| Runner | 250m / 400m | 3 GiB / 4 GiB | 4 GiB / 7 GiB |
| Terraform runner | 500m / 1 | 3 GiB / 4 GiB | 4 GiB / 7 GiB |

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
CPU budget. A single 250m runner, the controller and both listeners would
request 450m if they shared that node. Check actual usage and control plane
latency before allowing more than one runner on a host.

### Room for a runner

Kubernetes does not move running pods back after a restart, so the pods without
a fixed host can gather on `nebus-2` or `nebus-3`. `nebus-infra` then runs one
job at a time, because the second runner does not fit. This happened twice:

- After the
  [restart for Talos 1.14.9](https://github.com/risu729/nebus/actions/runs/51612718144)
  on 2026-12-24, the
  [check at 15:44 UTC](https://github.com/risu729/nebus/actions/runs/51617067042)
  (2026-12-25 00:44 JST) showed 910m of 950m CPU requested on `nebus-2`. The
  totals match the ARC controller, both listeners, the four Flux pods and one
  CoreDNS pod. Since then the ARC pods stay on `nebus-1`.
- After the
  [restart for DRBD](https://github.com/risu729/nebus/actions/runs/52054516003)
  on 2026-12-27, the
  [check at 04:14 UTC](https://github.com/risu729/nebus/actions/runs/52055398025)
  (13:14 JST) showed 780m of 950m CPU requested on `nebus-3`, which leaves
  170m for a 250m runner. The totals match the four Flux pods at
  50m each, both CoreDNS pods and two `cloudflared` pods. Two jobs
  [created together at 04:18 UTC](https://github.com/risu729/infra/actions/runs/52055800118)
  (13:18 JST) ran one after the other.

The four Flux pods now request 10m each, so a runner fits even when all of these
pods share its host:

| Pods on a one-core host | CPU request |
| --- | ---: |
| Fixed to the host: static control plane pods and Cilium | 360m |
| Four Flux pods, 10m each | 40m |
| Both CoreDNS pods, 100m each | 200m |
| One application tunnel pod and the internet exit, 10m each | 20m |
| Runner | 250m |
| **Total of 950m** | **870m** |

The first row is what the checks above leave after subtracting the other pods.
80m remain without Piraeus. [Piraeus](vaultwarden.md#headroom) takes 55m on
every node, and one CSI controller takes 24m on two of them. That leaves 1m.
Three more of its pods, 65m together, prefer `nebus-1`. After a restart of that
host they can stay on another one. A runner then does not fit if both CoreDNS
pods are there too. Piraeus pods have a system priority, so they can evict a
runner that takes their place. Vaultwarden takes 65m and also prefers `nebus-1`.
After a restart of that host it can stay on another one and evict the runner
there. Delete its pod once `nebus-1` is back, and it returns there. The two pods
of the [chat bridges](matrix.md) take 45m, prefer `nebus-1` too and have no
priority, so on another host they can block a runner until they are deleted.
Count new pods against this before adding them, including where they move when
`nebus-1` is down. At 07:26 UTC (16:26 JST) on 2026-12-27, 25m were
[free on `nebus-3`](https://github.com/risu729/nebus/actions/runs/52074858928)
beside a runner. A
runner then started 44 seconds after its job, once that check's probes were
gone. They request 20m each, as does the pod of a running observation, and two
of these on one host are enough to block a runner. CoreDNS only prefers separate
hosts, and
[Talos sets its request](https://github.com/siderolabs/talos/blob/v1.14.9/internal/app/machined/pkg/controllers/k8s/internal/k8stemplates/coredns.go#L254-L303).

A request only decides placement and the share of a busy CPU. The limit stays at
500m. In the [trials at 400m](arc-trials.md#memory-backed-workspace-at-400m) no
node used more than 257m in total when idle, or 652m in three of the four
windows with jobs. The fourth reached 946m. The use of the Flux pods alone is
not measured, nor is how fast they apply a change next to a busy runner.

Two other ways were not taken. With the Flux pods fixed to `nebus-1`, no change
from Git would reach the cluster while that host is down. If they only preferred
it, they would leave it for its restart and could stay away afterwards.

### Protecting the control planes

A [mixed load](arc-trials.md#disk-backed-workspace-at-750m) coincided with an
etcd leader change and 5.47 s mutating API p99. A
[second trial](arc-trials.md#memory-backed-workspace-at-500m) still saw one slow
apply. [Limit jobs to 400m CPU](https://github.com/risu729/nebus/pull/246) to
leave more time for system services on the one-core hosts. The Terraform set
leaves one of the two cores of `nebus-1`.

[Idle, serial, two bursts and concurrent PRs](arc-trials.md#memory-backed-workspace-at-400m)
passed at 400m. The three readers ran together for 245 and 195 seconds.
The highest per-member WAL fsync p99 across the five windows was 7.73 ms
and the highest mutating API p99 was 66.5 ms. Keep one job per host and
reassess before adding storage workloads.

Move cold downloads and extraction off the disk shared with
etcd. Each job gets one
[memory-backed emptyDir](https://kubernetes.io/docs/concepts/storage/volumes/#emptydir)
capped at 3 GiB across four separate directories. These cover the
[runner workspace](https://github.com/actions/actions-runner-controller/blob/23159a8/charts/gha-runner-scale-set/values.yaml#L393),
[mise installs](https://github.com/jdx/mise-action/blob/v5.6.2/src/index.ts#L1985-L1998),
the user cache and temporary files. No data survives pod deletion.
The [probe](../.github/scripts/arc-image.cjs) checks capacity, filesystem
type and execution in all four directories as the runner user.

Writes to tmpfs count against container memory. At the volume cap, 1 GiB remains
under the runner memory limit for other allocations. Keep disk limits for logs
and the rest of the writable layer. Compare node and runner memory alongside
ephemeral storage in every new test. Stop increasing load if the
[control plane criteria](#measure-and-drain) fail.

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

Three probes used the pinned runner 2.339.1 image, the original 750m CPU limit
and 1 GiB / 3 GiB memory request / limit. Each ran as UID 1001 with no
capabilities, privilege escalation, Docker socket or mounted API token. Node.js,
Runner.Listener, Git, tar, jq and gzip started. GitHub and CoreDNS were
reachable. Connections to metadata, node and service API ports and CoreDNS
metrics timed out. The workflow observed all three Ready on separate nodes
**52 seconds** after submitting the Job. It then collected two samples and
removed the Job and all its pods. The cluster check passed again.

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

## Activation on 2026-12-21

At 01:33 UTC (10:33 JST) the owner confirmed installing the private App with
the [permissions below](#activate-the-pilot) on infra alone. Only the
SOPS-encrypted Secret was handed off. The
[resource list](../kubernetes/arc/runners/kustomization.yaml) includes it
before the HelmRelease. Flux decrypts it with the cluster identity.

At 01:42 UTC (10:42 JST) the owner verified the
[independent cluster backup](bootstrap.md#10-age-key-pair), confirmed fork PR
workflows were disabled and found no other runner matching `nebus-infra`.
Before activation the queue was empty. The
[final preflight](https://github.com/risu729/nebus/actions/runs/50709386891)
observed three unregistered probes Ready 12.5 seconds after Job submission.

The [activation PR](https://github.com/risu729/nebus/pull/239) merged at
01:47 UTC (10:47 JST), adding the
[scale set reconciliation](../kubernetes/clusters/nebus/arc-runners.yaml) to
the [cluster root](../kubernetes/clusters/nebus/kustomization.yaml).
[Flux](https://github.com/risu729/nebus/actions/runs/50710303338),
[isolation](https://github.com/risu729/nebus/actions/runs/50709842256)
and [idle postflight](https://github.com/risu729/nebus/actions/runs/50710201687)
passed. The listener was Ready. The runner account could neither read Secrets
nor create pods. The probe pod was removed.

GitHub assigned the
[first infra jobs](https://github.com/risu729/infra/actions/runs/50710680132) to
ARC. All three required active checks passed on different runners. The
[read-only PR](https://github.com/risu729/infra/pull/591) merged and
[main verification](https://github.com/risu729/infra/actions/runs/50711196688)
passed. Selection, verification and policy queued for 9, 9 and 59 seconds,
then ran for 26, 172 and 8 seconds. No infrastructure roots were selected.
On main, the verification job queued for 8 seconds and ran for 164 seconds.

The [manual trials](arc-trials.md) cover cancellation, cleanup, data transfers
and load on all three control planes.

## Before registering the scale set

Confirm the independent [cluster identity backup](bootstrap.md#10-age-key-pair).
Check the following in GitHub before activating a new set. Confirm the
effective fork policy in the UI if the API cannot return it.

- In
  [infra Actions settings](https://github.com/risu729/infra/settings/actions),
  verify that workflows from fork pull requests are disabled. Confirm the
  repository is private and review its owner, writers, Apps and bots that can
  submit or rerun jobs.
- In
  [runner settings](https://github.com/risu729/infra/settings/actions/runners),
  check for a competing runner or scale set matching either label. Inspect
  [workflow runs](https://github.com/risu729/infra/actions) for queued or
  in-progress jobs targeting the same label. An older job could start as
  soon as the listener connects.

Stop if any check is uncertain, untrusted code can run, another runner can
claim the label or jobs targeting the label are pending. Do not change
access or bypass protections to proceed.

## Activate the pilot

Steps 1–4 cover the first installation. For an active set, start at step 5.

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

   Preflight handles one set after the other. It requests one pod per host of
   the set at the configured runner requests and limits. Each carries the ARC
   label matched by required anti-affinity. After the checks pass each pod stays
   idle. The hosted workflow requires all of them Ready in one snapshot on
   distinct nodes, then deletes the Job and checks that its pods are gone. This
   tests placement before the listener exists. It cannot predict concurrent
   build performance or disk latency.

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

4. Complete the [registration checks](#before-registering-the-scale-set).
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

5. Run `ARC check` with `phase=postflight` while no job runs. It verifies the
   sets, listeners and effective runner permissions, repeats the probe on one
   pod of each set with its chart account and checks for runners beyond the
   ready ones. The ready runner can hold the only host of its set, so the probe
   pod ignores anti-affinity and requests little CPU, memory and storage. Its
   limits stay the same. The probe Job has a three-minute deadline and a
   one-minute cleanup TTL in case the hosted workflow itself is cancelled.

6. Use an owner-authored [pilot PR](https://github.com/risu729/infra/pull/591)
   and have the owner submit its final revision after registration. Keep the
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
   cleanup and repeat postflight when idle after both success and cancellation.
   Start a fresh dispatch after cancellation. If a cancelled run leaves
   its pod behind,
   drain the set and check the runner and listener conditions privately. Restore
   controller reconciliation before trying again.

8. After the serial run, burst, cancellation, cleanup and
   [load checks](#measure-and-drain) pass, repeat the PR and `main` checks for
   the
   [provider and Gateway migration](https://github.com/risu729/infra/pull/566).
   Allow time for the Monday Gateway update at 03:23 UTC (12:23 JST). Verify
   plans, applies and Gateway updates during authorized operations. Never
   trigger a production write just to test a runner.

## Measure and drain

The [preflight samples](#reading-preflight-measurements) do not measure
control plane histograms or runner resource use during a build. Confirm
coverage on all three nodes at both boundaries. Other PRs can run throughout.
Compare GitHub job start and completion times for each attempt with pod
lifetimes. Record overlap with other jobs. Exclude pods serving other PRs
when counting concurrent pilot jobs or checking for leftover pods.
If attribution or coverage is uncertain, repeat the trial before accepting
a capacity change. Check whether GitHub has created a job before diagnosing
a queue. An empty job list can mean the dispatch is still pending. A second
dispatch could run later as additional load.

Dispatch [ARC check](../.github/workflows/arc-check.yml) from protected `main`
with `phase=baseline` for about 40 seconds while no job runs. Baselines before
2026-12-24 had no ready runner. Use `phase=observe` for up to 390 seconds while
the pilot runs. The check stops sampling at most 435 seconds into the job to
reserve time for final measurements and cleanup. Start
the [observer](../.github/scripts/arc-observe.js) before the job or jobs being
measured. For the serial test include a complete cold writer. For the burst, use
the measured writer runtime and queue delay to start the observer while the
writer is running, before the readers are assigned. Allow time for the hosted
runner to start. Check that the printed sample times (Unix milliseconds) cover
the jobs being compared. Use separate windows for the writer and readers if
necessary. A passing observation alone does not establish which jobs ran.

- The hosted job uses its existing short-lived administrator kubeconfig.
  No observer credential goes to ARC. At each boundary verify the Flux
  revision and listener. Check the
  [static API server pods](https://github.com/siderolabs/talos/blob/v1.14.8/internal/app/machined/pkg/controllers/k8s/internal/k8stemplates/apiserver.go)
  against their
  [Node owners](https://github.com/kubernetes/kubernetes/blob/v1.37.4/pkg/kubelet/pod/mirror_client.go).
  Use temporary IPv4 loopback forwards to port 2381 on their host network
  to read only etcd metrics. Allow 18 seconds per HTTP read.
- Check for leftover metrics namespaces, roles and bindings first. Stop
  if any remain. For each window, create a separate
  [Restricted client](../.github/scripts/arc-client.js) in a new
  `arc-metrics-<run ID>` namespace. Its account has only the additional
  [non-resource permission](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#role-examples)
  to get `/metrics`. The read-only projection contains a 600-second pod-bound
  token and cluster CA. Use fixed Kubernetes create endpoints with
  [strict server-side validation](https://kubernetes.io/docs/reference/using-api/api-concepts/#field-validation)
  to avoid downloading OpenAPI documents on fresh hosted runners. No
  controller or runner account receives this
  binding. The client has no host access, no inbound listener and can
  reach only the API servers on TCP 6443. Its active deadline is 540 seconds.
- Check that the IPv4 EndpointSlices of `default/kubernetes` match the
  three Ready nodes on the controller subnet. Run the
  [metrics client](../.github/scripts/arc-metrics.py) through Kubernetes
  exec with those exact addresses. Verify each node certificate against the
  cluster CA and its IP. Only the selected histogram series and process
  start times cross the exec stream. Keep them in memory. Require three
  distinct process starts for each service at both boundaries and compare
  the same members. Keep the same observer overhead in the idle sample.
- Verify the namespace, its ClusterRoleBinding and its ClusterRole are gone
  after the window. Both cluster-scoped objects have the created namespace
  as owner. If interrupted, use the protected admin context to check
  all three objects by the run-specific name. Verify their UIDs and ownership
  before removing leftovers. Do not reuse an existing namespace or proceed
  with unresolved grants.
- The [histogram check](../.github/scripts/arc-histograms.js) subtracts
  cumulative buckets before aggregating mutating API requests. It rejects
  missing series, resets and empty intervals. Require no slow applies. The
  [WAL buckets](https://github.com/etcd-io/etcd/blob/v3.7.4/server/storage/wal/metrics.go)
  straddle the
  [one-second warning threshold](https://github.com/etcd-io/etcd/blob/v3.7.4/server/storage/wal/wal.go).
  Conservatively flag any observation above 512 ms.
- Every ten seconds, [sample](../.github/scripts/arc-usage.js) the three
  kubelet summaries and match runner pods by UID. Report sampled maxima
  per node and per runner, minima for available space, counts and health
  flags only. No pod names or raw metrics are printed. Samples can miss
  brief peaks and pods. Cross-check missing samples and scheduling delays
  with the job timeline. Repeat an incomplete or mixed baseline.

The [first baseline](https://github.com/risu729/nebus/actions/runs/50713226047)
failed before sampling at 02:18 UTC (11:18 JST) on 2026-12-21. All three
nodes were Ready. Neither service had usable initial coverage. One API
error could discard an entire batch. The original figures cannot distinguish
a transport failure from a parsing failure. After the
[coverage fix](https://github.com/risu729/nebus/pull/242), both
[the next baseline](https://github.com/risu729/nebus/actions/runs/50714330028)
and [a repeat](https://github.com/risu729/nebus/actions/runs/50714573445)
reached all three etcd members. Nine API responses parsed in each window,
but represented only two and one API processes respectively. This is why
the observer samples each API endpoint individually. Neither retry counts
as a baseline.

After the [client change](https://github.com/risu729/nebus/pull/243), a
[check during reconciliation](https://github.com/risu729/nebus/actions/runs/50716121701)
stopped before setup. The
[next run](https://github.com/risu729/nebus/actions/runs/50716248311) passed the
initial control plane checks but stopped during namespace creation on 2026-12-21
at 02:44 UTC (11:44 JST). The elapsed time matched the client process timeout.
The original log did not isolate the failing request. Check each creation
separately and verify the absence of earlier grants.

Record idle, single-job and `nebus-burst` runs in the pilot issue. Include
queue-to-start time, peak CPU, memory and ephemeral storage, cold extraction
and cache restore times, free disk and scheduling failures. Compare the
[cluster histograms](cluster.md#load-test) across the same intervals. Require
WAL fsync p99 below 10 ms on each node, mutating API p99 at most 1 s and no
leader changes, slow writes, restarts or evictions. Stop at a regression.
The burst runs on `nebus-infra`, so at most two of its readers run at once and
`nebus-1` stays idle. Observe `nebus-1` during an infra plan instead.
Collect a baseline before the burst. Reassess the quotas and placement before
adding storage workloads or increasing concurrency.

If ARC fails, expect checks targeting either set to queue. Use the
[hosted nebus checks](delivery.md) and
[Omni recovery](flux.md#recover-without-arc) to restore the set independently of
infra. Recheck pending jobs and retry failed checks on the current head. To
return any infra job to hosted runners, review the available allowance and
budget first and use an owner-approved infra PR. Keep branch protection and
checks in force even if that PR itself needs ARC to recover first.

For a drain, stop submitting work and set `minRunners` and `maxRunners` to zero
in both [scale sets](#capacity) through a nebus PR. Wait for running jobs to
finish and verify no runner pods remain. Recheck queued work before restoring
capacity.

Before removing one set, move every infra workflow off its label, or those jobs
queue with no runner.

To uninstall the scale sets, remove only `set.yaml` and `terraform-set.yaml`
from the runner resources first. Keep the controller, installer RBAC, chart
source and App Secret until Helm has uninstalled the sets and ARC has removed
their GitHub registration and finalizers. Then remove `arc-runners.yaml` from
the cluster root together with the encrypted Secret and its entry in the
resource list. Confirm cleanup before revoking the App key. Never force
finalizers off as a routine part of rollback.
