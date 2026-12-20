# Bootstrap the nebus age identity

This one-time procedure implements the
[separate cluster identity](bootstrap.md#10-age-key-pair) for
[Flux setup](https://github.com/risu729/nebus/issues/191). Generation,
installation and recovery each need live verification.

## Prerequisites

- Confirm the owner or authorized operator can recover the identity for the
  [pinned transfer recipient](../.github/scripts/transfer.pub) independently
  of nebus. Use it only for this handoff. Never add it to SOPS.
- Deploy Flux in `flux-system` with `allow-egress` excluding pods with
  `nebus.risu729.io/bootstrap`. The
  [script](../.github/scripts/key_bootstrap.py) checks live policies before
  creating anything. Run before adding other egress allowances, namespaced
  Cilium policies in `flux-system` or cluster-wide Cilium policies.
- Run `python3 -B .github/scripts/test-bootstrap.py` for the offline tests.
  Only the repository owner can dispatch the
  [workflow](../.github/workflows/bootstrap-age.yml) from current `main`.
  It takes no inputs and uses the existing `omni` environment.

## Provisioning and recovery

The runner creates the Secret with a single harmless `bootstrap.pending`
marker if absent. A restricted ARM64 Job denies ingress and allows egress
to the API server. Its service account can only patch `sops-age` in
`flux-system`. The [pod script](../.github/scripts/age-in-pod.sh) first
checks API connectivity and the complete marker map with a server-side
dry run. It generates a fresh hybrid identity with the verified
[age 1.4.0 release](https://github.com/FiloSottile/age/releases/tag/v1.4.0)
on a memory volume. Only the encrypted backup and its checksum leave the
pod for Actions. Treat the artifact as public.

Only after upload succeeds does the pod recheck both files and atomically
replace the unchanged marker map with `nebus-flux.agekey`. It never exports an
existing key. Cleanup deletes the Job and its dependents. If the runner
disappears, the Job has a nine-minute deadline and a 30-second TTL after
completion. Verify cleanup before retrying. A failed exec reports only a known
stage and numeric exit code. A transport failure needs a connectivity or CA
check. A marker mismatch must stop installation. Never print the HTTP response
or exec stderr. The
[first run](https://github.com/risu729/nebus/actions/runs/50678623471)
on 2026-12-20 at 20:55 UTC (2026-12-21 05:55 JST) failed during preparation.
Cleanup passed and upload and installation were skipped.

On 2026-12-20 at 21:02 UTC (2026-12-21 06:02 JST), the
[second run](https://github.com/risu729/nebus/actions/runs/50679419864)
found that the archive streamed over exec did not match its SHA-256.
It stopped before generation. Project the verified tools in 384 KiB chunks,
the public transfer recipient and the script from immutable ConfigMaps
owned by the Job. Verify each input before use. These volumes are read-only.
The private working directory stays in memory. No ConfigMap holds a private key
or a backup.

Recover `nebus-flux-backup` from the run that installed the identity within one
day. Verify the SHA-256 of `nebus-flux.age` against the run log, then decrypt on
a trusted machine in a private directory outside the checkout. Back up the
recovered identity independently. Derive the public recipient with
`age-keygen -y` and verify decryption of synthetic data both from the backup and
through Flux before using any real secrets.

If installation was interrupted, keep that run's artifact until the state
is known. A new dispatch can proceed only if the Secret is absent or contains
only the original marker. Never delete a populated Secret to retry. Remove
the workflow, scripts, transfer recipient and temporary policy exclusion
after verification, regenerate the Actions lock and record the outcome in
the [bootstrap log](bootstrap.md).

## Transfer time

[The first projection](https://github.com/risu729/nebus/actions/runs/50680463925)
on 2026-12-20 at 21:20 UTC (2026-12-21 06:20 JST) verified the archive and
the in-pod backup. Recovery from the encrypted artifact succeeded outside
the cluster. A newer commit on main correctly stopped installation. The
Job was removed. Never retain that uninstalled identity as the cluster key.

That attempt took over seven minutes to project the 17,791,351-byte distribution
and start the Pod under the nine-minute deadline. Verify the complete release
against the pinned digest first, then copy only the `age` and `age-keygen`
regular files into a smaller archive. Verify its SHA-256 in the Pod before
unpacking it. Create the service account only after every input has succeeded.
Never retry with an older checkout or omit the final main revision check.

[The concurrent attempt](https://github.com/risu729/nebus/actions/runs/50682838374)
on 2026-12-20 at 21:36 UTC (2026-12-21 06:36 JST) failed while projecting
the public inputs, before creating the service account. Cleanup succeeded.
The generic error did not identify a cause. Keep the smaller transfer and
use the proven sequential path through Omni. Stop at the first failed input
and report timeouts without command arguments or payloads.
