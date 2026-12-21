# Arm64 runner trials on 2026-12-21

The [pilot](https://github.com/risu729/nebus/issues/194) used a private
[infra](https://github.com/risu729/infra) workflow on protected main. See
[activation](arc.md#activation-on-2026-12-21) for the first PR,
[preflight](arc.md#preflight-on-2026-12-20) for component versions and
[measurement and cleanup](arc.md#measure-and-drain) for the acceptance
criteria. The cluster has three schedulable control planes with 2, 1 and 1
Arm cores and 8 GiB of memory each. The maximum was three fresh runners,
one per host. No application workloads or production operations were needed.

## Disk-backed workspace at 750m

[The first serial trial](https://github.com/risu729/infra/actions/runs/50711615505)
passed at 02:12 UTC (11:12 JST). Both jobs ran on distinct Linux Arm64 runners
at the [first stage revision](https://github.com/risu729/infra/commit/b9d0734).
Other PRs ran concurrently. Times below are seconds. Queue time is the
difference between GitHub job creation and start. It includes scheduling and
runner startup. Any delay from dispatch to job creation is separate. Cold
verification covers the
[composite step](https://github.com/risu729/infra/blob/b9d0734/.github/actions/cold-verify/action.yml)
with the runner guard, checkout, locked tools without a shared tool cache,
offline tests and `mise run check`. Mise time is from the start of the install
action to the start of the offline tests.

| Job | Queue | Runtime | Cold verification | Mise |
| --- | ---: | ---: | ---: | ---: |
| Writer | 77 | 166 | 146 | 35.5 |
| Reader | 127 | 165 | 146 | 37.5 |

Both ran all 55 offline tests. The writer saved a synthetic marker to the
GitHub cache in 2 seconds and uploaded it as a one-day artifact in 3 seconds.
The reader checked its fresh workspace, restored the exact cache key in
2 seconds and downloaded the artifact in 3 seconds. Both copies matched.
The [idle check](https://github.com/risu729/nebus/actions/runs/50712691799)
found no remaining runner pods and verified the listener and cluster.

In
[a separate dispatch](https://github.com/risu729/infra/actions/runs/50712950577)
at 02:15 UTC (11:15 JST), the writer was cancelled during cold verification. It
queued for 8 seconds and finished as cancelled after 27 seconds. The marker
steps skipped and the reader received no runner. A
[second postflight](https://github.com/risu729/nebus/actions/runs/50713059347)
found no remaining runners. The controller, listener, probe and cluster
checks passed again at 02:18 UTC (11:18 JST).

A [fresh dispatch](https://github.com/risu729/infra/actions/runs/50717285331)
after cancellation ran the updated
[toolchain](https://github.com/risu729/infra/commit/1b0f199) on two distinct
runners. The jobs queued for 8 and 59 seconds and ran for 168 and 163 seconds.
Mise took 35.0 and 35.4 seconds. Both transfers passed again. The control plane
criteria failed, so the burst was deferred.

On 2026-12-21 from 02:52:55 to 02:59:25 UTC (11:52:55 to 11:59:25 JST), a
[mixed load](https://github.com/risu729/nebus/actions/runs/50717189345)
overlapped a
[serial pilot](https://github.com/risu729/infra/actions/runs/50717285331) with
[one PR run](https://github.com/risu729/infra/actions/runs/50716847302)
and [another](https://github.com/risu729/infra/actions/runs/50716860891). With
the original 750m CPU limit and disk-backed workspace, the per-runner sample
maxima were 750m CPU, 548 MiB working set and 1,852 MiB ephemeral storage. Five
pods appeared, up to three Running at a time. The two pilot jobs passed. The
observation ended 14 seconds before the second job finished.

All three etcd members recorded a leader change. WAL fsync p99 reached
235 ms on the slowest member. The three reported 79, 62 and 14 slow applies.
WAL fsyncs above 512 ms numbered 10, 6 and 1 by member, 17 in total.
Mutating API p99 reached 5.47 s. The subsequent
[idle baseline](https://github.com/risu729/nebus/actions/runs/50718147755)
at 03:02 UTC (12:02 JST) saw no runners. WAL p99 was at most 4.78 ms,
API p99 was 24.8 ms and no slow applies or leader changes occurred.
Both checks removed their metrics clients and grants. These windows cannot
isolate the contribution of individual jobs, CPU or disk traffic.

## Memory-backed workspace at 500m

[The resource change](https://github.com/risu729/nebus/pull/245) merged at 03:10
UTC (12:10 JST).
[Main CI](https://github.com/risu729/nebus/actions/runs/50719256136) and
[Flux](https://github.com/risu729/nebus/actions/runs/50719266677) passed. The
root can report Ready before its child reconciliations. The
[first postflight](https://github.com/risu729/nebus/actions/runs/50719318535)
and [first baseline](https://github.com/risu729/nebus/actions/runs/50719386123)
stopped during the initial checks before starting a probe or metrics client.

[Postflight](https://github.com/risu729/nebus/actions/runs/50719440801)
passed at 03:13 UTC (12:13 JST). The installed set matched the new resources
and mounts. UID 1001 wrote and ran a test binary in each of the four paths,
all on the same 3 GiB tmpfs. The permission and isolation checks passed.
No runners were left. The probe Job and its pod were removed.

The
[new serial trial](https://github.com/risu729/infra/actions/runs/50720101795)
used the same infra revision as the mixed trial. Its sample window covered the
complete writer and the first 96 seconds of the reader. Only one runner was
Running at a time. Both jobs passed on distinct runners. Compared with the mixed
trial, mise fell from 35 seconds to 25–26 seconds. The interval from starting
the offline tests to starting `mise run check` rose from 47–50 seconds to 70
seconds. The workload mix also changed.
[Cleanup](https://github.com/risu729/nebus/actions/runs/50721065984) passed at
03:27 UTC (12:27 JST).

Timings in seconds use the same definitions as the first trial. Cache and
artifact columns show save and upload for writers, restore and download for
readers. These transfers used a synthetic marker. They do not measure
restoring a full toolchain.

| Job | Queue | Runtime | Cold verification | Mise | Cache | Artifact |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Serial writer](https://github.com/risu729/infra/actions/runs/50720101795/job/156510108981) | 10 | 203 | 183 | 26.1 | 2 | 3 |
| [Serial reader 1](https://github.com/risu729/infra/actions/runs/50720101795/job/156511447045) | 60 | 201 | 180 | 25.2 | 2 | 3 |
| [Burst writer](https://github.com/risu729/infra/actions/runs/50721314703/job/156514005991) | 10 | 198 | 179 | 24.1 | 3 | 3 |
| [Burst reader 1](https://github.com/risu729/infra/actions/runs/50721314703/job/156515279880) | 10 | 202 | 181 | 25.8 | 2 | 3 |
| [Burst reader 2](https://github.com/risu729/infra/actions/runs/50721314703/job/156515279927) | 10 | 201 | 179 | 24.8 | 2 | 3 |
| [Burst reader 3](https://github.com/risu729/infra/actions/runs/50721314703/job/156515279958) | 61 | 197 | 178 | 24.6 | 2 | 3 |

The [burst](https://github.com/risu729/infra/actions/runs/50721314703) used
four different runners. All three readers overlapped for 150 seconds, from
03:32:15 to 03:34:45 UTC (12:32:15 to 12:34:45 JST). Each verified a fresh
workspace and restored both copies of the marker. The cache entry occupied
240 bytes and the one-day artifact 163 bytes. No other infra run overlapped
either trial after the resource change.

The observer sampled every ten seconds. Per-runner and per-node maxima
can come from different pods, hosts and samples. Runner values are CPU (m),
working set (MiB) and ephemeral storage (MiB). Node values are CPU (m),
working set (MiB) and **minimum** free filesystem space (MiB). Node and
image free space matched. Memory includes tmpfs. Each WAL column entry
lists all three members in that run's order. Histograms bracket the
sample window. Times omit fractional seconds.

| Observation | Sample window | Pods seen / peak Running | Runner | Node | WAL p99 (ms) | Mutating API p99 (ms) |
| --- | --- | --- | --- | --- | --- | ---: |
| [Idle](https://github.com/risu729/nebus/actions/runs/50719541705) | 03:14:47–03:15:27 UTC (12:14:47–12:15:27 JST) | 0 / 0 | — / — / — | 254 / 2093 / 11796 | 2.80 / 6.08 / 4.80 | 24.8 |
| [Serial](https://github.com/risu729/nebus/actions/runs/50719942600) | 03:16:57–03:23:28 UTC (12:16:57–12:23:28 JST) | 2 / 1 | 500 / 2256 / 3.4 | 698 / 4421 / 11792 | 3.75 / 5.95 / 3.16 | 30.6 |
| [Burst, failed](https://github.com/risu729/nebus/actions/runs/50721554875) | 03:30:47–03:37:17 UTC (12:30:47–12:37:17 JST) | 4 / 3 | 501 / 2256 / 3.7 | 723 / 4345 / 11776 | 3.72 / 7.14 / 5.38 | 46.4 |

The burst window covered the end of the writer and every reader from start to
finish. All three windows covered all etcd members and API servers. Each check
removed its temporary client and grants. Neither load window saw a scheduling
failure, pod failure, restart or eviction. The burst failed on a single slow
apply. No member reported a leader change or WAL fsync over 512 ms. The
[idle probe](https://github.com/risu729/nebus/actions/runs/50722280985) verified
cleanup at 03:39 UTC (12:39 JST).

The
[counter includes slow reads](https://github.com/etcd-io/etcd/blob/v3.7.4/server/etcdserver/txn/util.go#L55-L103)
as well as writes. The
[default warning threshold](https://github.com/etcd-io/etcd/blob/v3.7.4/server/embed/config.go#L65)
is 100 ms. The counter does not identify the operation or the cause.

## Memory-backed workspace at 400m

[The second adjustment](https://github.com/risu729/nebus/pull/246) merged at
03:43 UTC (12:43 JST). The per-job CPU cap fell from 500m to 400m. The
three-runner quota changed to match. All other resource requests and limits
stayed the same.
[Main CI](https://github.com/risu729/nebus/actions/runs/50723155057) and
[Flux](https://github.com/risu729/nebus/actions/runs/50723167255) passed.
[Postflight](https://github.com/risu729/nebus/actions/runs/50723310040)
confirmed the set, resource quota, permissions, isolation and cleanup at 03:48
UTC (12:48 JST). The
[idle check](https://github.com/risu729/nebus/actions/runs/50723496404) saw no
runners. The slowest member's WAL p99 was 6.51 ms.

The [serial trial](https://github.com/risu729/infra/actions/runs/50724034743)
used the same infra revision. The observation covered the complete writer
and the first 51 seconds of the reader. The two jobs took 245 and 244
seconds on separate runners. All transfers matched.
[Postflight](https://github.com/risu729/nebus/actions/runs/50725069777)
confirmed cleanup at 04:03 UTC (13:03 JST).

In the [first burst](https://github.com/risu729/infra/actions/runs/50725340414)
the three readers ran together for **245 seconds** from 04:08:08 to
04:12:13 UTC (13:08:08 to 13:12:13 JST). The observer covered all three
readers from start to finish. Each one returned an exact cache hit
and matching artifact.
[Postflight](https://github.com/risu729/nebus/actions/runs/50726410097)
confirmed cleanup at 04:15 UTC (13:15 JST).

A [mixed observation](https://github.com/risu729/nebus/actions/runs/50727510314)
sampled eight pods across several runs. It caught the end of parallel checks on
[a routing revision](https://github.com/risu729/infra/actions/runs/50727215642),
[main](https://github.com/risu729/infra/actions/runs/50727364611)
and
[a dependency update](https://github.com/risu729/infra/actions/runs/50727406593).
The update changed the GitHub root. Selection skipped for the bot, so the
Terraform plan policy failed. Verification on the same runner pool succeeded. No
provider job started. The window also included checks on the
[updated routing PR](https://github.com/risu729/infra/actions/runs/50727913633)
and the beginning of the repeat trial. The cluster thresholds passed.

GitHub accepted the
[repeat](https://github.com/risu729/infra/actions/runs/50726865425) at 04:16:20
UTC (13:16:20 JST) on the
[same revision](https://github.com/risu729/infra/commit/1b0f199) as the first
burst. The writer job appeared at 04:26:21 UTC (13:26:21 JST), 601 seconds after
dispatch. It started nine seconds after job creation. Other jobs ran while the
dispatch was pending.

The repeat used four distinct runners. All three readers ran together
for **195 seconds** from 04:31:34 to 04:34:49 UTC (13:31:34 to 13:34:49 JST).
Each restored the marker from both GitHub services and verified the
contents. The repeat observation covered all three readers from start
to finish. The updated routing PR's policy ran during the last 11 seconds of the
writer. It finished ten seconds before the first reader started.
[Postflight](https://github.com/risu729/nebus/actions/runs/50729190864)
verified an idle scale set, permissions, network isolation and probe cleanup.

| Job | Queue | Runtime | Cold verification | Mise | Cache | Artifact |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Serial writer](https://github.com/risu729/infra/actions/runs/50724034743/job/156522620860) | 10 | 245 | 222 | 32.7 | 3 | 3 |
| [Serial reader 1](https://github.com/risu729/infra/actions/runs/50724034743/job/156524104279) | 60 | 244 | 223 | 32.3 | 3 | 3 |
| [First burst writer](https://github.com/risu729/infra/actions/runs/50725340414/job/156526765761) | 10 | 252 | 226 | 33.3 | 3 | 3 |
| [First burst reader 1](https://github.com/risu729/infra/actions/runs/50725340414/job/156528372117) | 10 | 248 | 224 | 33.3 | 3 | 3 |
| [First burst reader 2](https://github.com/risu729/infra/actions/runs/50725340414/job/156528372234) | 11 | 246 | 224 | 33.1 | 3 | 3 |
| [First burst reader 3](https://github.com/risu729/infra/actions/runs/50725340414/job/156528372170) | 11 | 245 | 223 | 30.7 | 2 | 4 |
| [Repeat writer](https://github.com/risu729/infra/actions/runs/50726865425/job/156535358824) | 9 | 243 | 221 | 31.5 | 3 | 3 |
| [Repeat reader 1](https://github.com/risu729/infra/actions/runs/50726865425/job/156536933566) | 61 | 247 | 225 | 33.6 | 2 | 4 |
| [Repeat reader 2](https://github.com/risu729/infra/actions/runs/50726865425/job/156536933621) | 10 | 246 | 223 | 32.3 | 2 | 4 |
| [Repeat reader 3](https://github.com/risu729/infra/actions/runs/50726865425/job/156536933552) | 61 | 244 | 222 | 30.7 | 3 | 3 |

| Observation | Sample window | Pods seen / peak Running | Runner | Node | WAL p99 (ms) | Mutating API p99 (ms) |
| --- | --- | --- | --- | --- | --- | ---: |
| [Idle](https://github.com/risu729/nebus/actions/runs/50723496404) | 03:49:04–03:49:46 UTC (12:49:04–12:49:46 JST) | 0 / 0 | — / — / — | 257 / 2237 / 11778 | 2.96 / 6.51 / 3.36 | 24.8 |
| [Serial](https://github.com/risu729/nebus/actions/runs/50723908558) | 03:51:20–03:57:50 UTC (12:51:20–12:57:50 JST) | 2 / 1 | 401 / 2146 / 3.3 | 593 / 4228 / 11775 | 3.36 / 5.04 / 2.97 | 24.9 |
| [First burst](https://github.com/risu729/nebus/actions/runs/50725637394) | 04:06:59–04:13:29 UTC (13:06:59–13:13:29 JST) | 4 / 3 | 401 / 2156 / 3.4 | 652 / 4401 / 11742 | 3.50 / 7.65 / 3.97 | 66.5 |
| [Mixed](https://github.com/risu729/nebus/actions/runs/50727510314) | 04:22:30–04:29:00 UTC (13:22:30–13:29:00 JST) | 8 / 3 | 401 / 2119 / 3.7 | 946 / 4200 / 11741 | 3.30 / 7.73 / 3.72 | 49.5 |
| [Repeat](https://github.com/risu729/nebus/actions/runs/50728118182) | 04:30:17–04:36:47 UTC (13:30:17–13:36:47 JST) | 5 / 3 | 401 / 2150 / 3.5 | 603 / 4588 / 11740 | 3.42 / 7.16 / 5.65 | 45.5 |

All five windows at 400m covered the three etcd members and three API
servers at both boundaries. No member reported a leader change, a slow apply
or a WAL fsync over 512 ms. No runner had an observed scheduling failure,
restart, eviction or pod failure. Each observer removed its temporary
namespace and grants.

Keep [one runner per node](arc.md#capacity). These checks covered cold
verification, small transfers and concurrent PRs. They cannot establish
how six jobs, a database workload or real provider operations would
affect control plane latency. Repeat the measurements before increasing
concurrency or introducing storage workloads.

## Final workflow checks

The [second PR](https://github.com/risu729/infra/pull/566) included the
[mise](https://github.com/risu729/infra/pull/574) and
[shared check](https://github.com/risu729/infra/pull/576) updates that landed
during testing. On the
[reviewed revision](https://github.com/risu729/infra/commit/188e2e7),
[selection, verification and plan policy](https://github.com/risu729/infra/actions/runs/50727913633)
waited for 9, 11 and 60 seconds and ran for 38, 244 and 11 seconds.
They passed on three distinct runners. All six jobs requested
`nebus-infra`. No infrastructure roots changed, so the three provider
jobs skipped. The required check names and GitHub Actions App ID 15368
matched the branch rules.

The [merge](https://github.com/risu729/infra/commit/a098b35) at
04:39:59 UTC (13:39:59 JST) kept the reviewed tree. Across four workflows,
all ten `runs-on` entries then requested the ARC scale set. The Terraform
verification job called the reusable CI workflow. A comparison with
the [previous main](https://github.com/risu729/infra/commit/136ffd8)
confirmed unchanged triggers, concurrency, permissions, environments and
job conditions. No bypass was used.

[Main verification](https://github.com/risu729/infra/actions/runs/50729684886)
queued for 12 seconds and ran for 242 seconds on `nebus-infra`.
The Arm64 guard, locked installation, offline tests and configuration
checks passed. The job finished at 04:44:16 UTC (13:44:16 JST).

## Production jobs

The following jobs ran during authorized work after migration. Queue and
run times cover the provider job alone, in seconds. Each selector used a
separate runner. Both follow-up plans reported zero planned operations.

| Job | Queued | Ran | Result |
| --- | ---: | ---: | --- |
| [Cloudflare apply](https://github.com/risu729/infra/actions/runs/50821948160/job/156846959305) | 11 | 1,044 | One create |
| [Cloudflare plan](https://github.com/risu729/infra/actions/runs/50825611592/job/156859847564) | 47 | 1,016 | Three refresh differences |
| [GitHub apply](https://github.com/risu729/infra/actions/runs/50831463181/job/156880887188) | 139 | 407 | Eleven updates |
| [GitHub plan](https://github.com/risu729/infra/actions/runs/50833806515/job/156888690174) | 78 | 315 | No drift |

The
[observation](https://github.com/risu729/nebus/actions/runs/50822192498/job/156847345697)
covered 14:28:14–14:34:44 UTC (23:28:14–23:34:44 JST), when part of the
Cloudflare apply overlapped with verification jobs. All 39 samples covered all
three nodes. Six runners appeared, at most three at once. The highest per-runner
memory sample was 2,115 MiB rounded up. The highest WAL fsync p99 was 7.47 ms
and the mutating API p99 was 43.31 ms, rounded up. No evictions, restarts, slow
applies or leader changes occurred during that window. These measurements cover
part of one production job. Keep one runner per node and repeat the measurement
before increasing load.

The
[scheduled Gateway run](https://github.com/risu729/infra/actions/runs/50785082937)
transferred the validated data between two runners. Proposal creation stopped
before token creation because the publishing App client ID was unavailable.
[Gateway App setup](https://github.com/risu729/infra/issues/90) is separate from
the ARC App.

At 15:34:45 UTC (2026-12-22 00:34:45 JST),
[one more job](https://github.com/risu729/infra/pull/601) brought the
[four workflows](https://github.com/risu729/infra/tree/4dd84de/.github/workflows)
to eleven `runs-on` entries, all selecting `nebus-infra`. The
[merge run](https://github.com/risu729/infra/actions/runs/50835508663)
ran only selection. An
[unrelated PR](https://github.com/risu729/infra/actions/runs/50835802144) used
three distinct runners for selection, verification and policy. The Worker job
skipped both events.
