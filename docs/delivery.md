# Delivery

This page covers the GitHub side: CI, repository settings and merging. What
merges deploy is in [infrastructure](infrastructure.md) (`oci/`),
[tamia](tamia.md) (`hosts/tamia/`) and [Flux](flux.md) (`kubernetes/`).

## Workflows

- The optional `Audit mise tools` job runs on PRs that change mise TOML
  files, `mise.lock` or the audit workflow, on every push to `main`, daily
  and on manual dispatch. It checks supported project tools against
  OSV. Review warnings and code scanning alerts when adding or updating
  tools. Findings do not block merging. An incomplete audit fails the job.
- [`ci.yml`](../.github/workflows/ci.yml) runs `mise run check` with the locked
  tools on every PR, every main push and on manual dispatch. In parallel a
  separate job runs `nix flake check` and builds [tamia](tamia.md). On a PR it
  does so only if `hosts/`, `.sops.yaml` or `ci.yml` changed, because the build
  takes about two minutes and nothing else affects it. The owner asked for
  faster CI on 2026-12-24 at 11:24 UTC (20:24 JST). Every main push builds.
  Require both jobs and `Preview OCI` directly. The separate
  `OCI preview policy` guard skips on an exact match between selection and
  outcome. It fails if a required preview skips or an excluded preview runs. A
  newer push to a PR cancels its older run; every main push finishes its own
  run. On PRs, configuration verification compares the merge commit with its
  base to select OCI changes, including the CI and OCI workflows, OCI scripts
  and mise inputs. Only same-repository branches can preview. A missing
  selection or required preview blocks the PR.
- [`codeql.yml`](../.github/workflows/codeql.yml) analyzes the GitHub Actions
  workflows, Python and JavaScript with the `security-extended` queries on every
  PR, every main push and weekly. It is risu729/pateat's workflow with another
  schedule and language list. It is an advanced setup, so CodeQL default setup
  stays off; the two cannot run together. Add a language to its matrix when code
  in that language lands.
- [`oci.yml`](../.github/workflows/oci.yml) runs on main. Only `oci/` changes on
  main trigger automatic apply. Destructive operations need a scoped dispatch
  ([infrastructure](infrastructure.md)).
- [OCI network check](../.github/workflows/network-check.yml) reads
  [effective ingress](infrastructure.md#network-readback) on manual dispatch
  and on changes to the check on `main`. It uses the preview identity.
- [`omni.yml`](../.github/workflows/omni.yml) syncs the cluster template to Omni
  after a merge ([cluster](cluster.md#delivery)).
- [Cluster check](../.github/workflows/cluster-check.yml) reads
  [readiness, enrollment and disk layout](cluster.md#cluster-check) on manual
  dispatch and on changes to the check on `main`.
- [ARC check](../.github/workflows/arc-check.yml) runs the
  [placement and isolation checks](arc.md#activate-the-pilot) or a bounded
  [resource observation](arc.md#measure-and-drain) on manual
  dispatch by the owner. It stays on a GitHub-hosted runner so recovery
  works even if the scale set is unavailable.
- [Flux](../.github/workflows/flux.yml) can seed a fresh cluster, check
  [Git reconciliation](flux.md) and test recovery on manual dispatch.
- [Isolation check](../.github/workflows/isolation-check.yml) runs
  [disposable network probes](isolation.md#verification) from `main`
  on manual dispatch and when the check, policy or cluster manifests change.
- [Storage check](../.github/workflows/storage-check.yml) writes to a
  [disposable replicated volume](vaultwarden.md#storage-check) on one node and
  reads it on another, then restores the Vaultwarden backup, on manual dispatch
  from `main`.
- [LINE bridge image](../.github/workflows/matrix-line.yml) builds the image of
  the [LINE bridge](matrix.md#images) for arm64 when its commit changes. On a PR
  it only builds. On `main` it also pushes to GHCR, and only that job may write
  packages.

Every workflow starts with `permissions: {}` and grants each job only what it
needs; actions are referenced by release tag, `.github/workflows/actions.lock`
records the commit of each tag, and arbitre and gh-actions-lock check them.

## Repository configuration

Change the
[repository, environments and branch rules in infra](https://github.com/risu729/infra/blob/main/github/repository-nebus.tf).
Update required check names there when changing CI here. Check the
[active rules](https://github.com/risu729/nebus/rules) after the apply.

- Only collaborators can open PRs. The public repository accepts squash
  merges into `main`. The `main` ruleset blocks creation, deletion and force
  pushes, requires linear history and resolved review threads, and dismisses
  stale approvals. It requires a PR with zero approvals. Independent review
  still applies under [merging](#merging). The ruleset does not require signed
  commits. Administrators can bypass only through a PR.
- The branch must be current with `main`. Required checks are
  `Check configuration and documentation`, `Check and build tamia`,
  `Preview OCI` and `OCI preview policy`. CodeQL blocks every new alert.
- Only administrators can change `testing-tamia`, because
  [comin deploys it as root](tamia.md#changes-and-deployment).
- The `omni` and `oci-apply` environments only accept `main` and disallow
  administrator bypass. The separate `oci-plan` environment supplies
  [read-only preview credentials](infrastructure.md#how-it-runs).

## Merging

An agent merges its own PR with a squash merge once an independent review is
done, its findings and review threads are resolved, and required checks and
CodeQL pass on the final head commit. For OCI, keep the branch up to date with
main and inspect the final preview before merging. Before merging, read the PR's
description and comments: an open question to the owner blocks the merge. Never
change the ruleset to get a merge through, and do not use the administrator
bypass.

Renovate PRs merge through the shared preset's automerge, except under `oci/`,
`hosts/` and `omni/` and for the [Omni workflow](../.github/workflows/omni.yml),
`kubernetes/` and the
[Flux, isolation and ARC inputs](development.md#updating-dependencies), where
only the mise version in workflows still automerges. See
[cluster updates](cluster.md#updates) for the manual review policy. An agent
reviews Renovate's `oci/` PRs and merges them when they are sound and the plan
shows only the update ([development](development.md#updating-dependencies);
owner, 2026-12-12 02:00 UTC (11:00 JST)). An agent reviews Renovate's `hosts/`
PRs and merges them, and may push the relocked `flake.lock` to such a PR's
branch ([tamia](tamia.md#dependency-updates); owner, 2026-12-11 03:47 UTC (12:47
JST)). Who reviews a Renovate PR follows the
[infra daily Renovate review](https://github.com/risu729/infra/blob/main/docs/development.md#daily-renovate-review):
by what the updated dependency does here, the Repos project takes updates that
provide or enforce a shared development workflow and the rollout of shared
configuration, and the infra project's daily review takes the rest (owner,
2026-12-20 05:11 UTC (14:11 JST)). Either merges under the rules above. The
pushes to Renovate's `hosts/` branches stay allowed as an exception to keeping
Renovate in control of its own branch, because Renovate cannot update
`flake.lock` for a tag bump or a Nix hash (owner, 2026-12-20 06:23 UTC (15:23
JST)). Otherwise an agent merges another bot's PR only when the owner asks, and
never pushes to, closes or reopens a PR it did not open, except to close a PR
that its own merged PR superseded, with a comment linking it.

Delete branches whose contents are no longer needed, such as an agent branch
whose PR was merged or closed. Never delete a bot's branch or the branch of an
open PR.

## Verification of the OCI and CI workflows

The [OCI apply](https://github.com/risu729/nebus/actions/runs/49582421258)
on 2026-12-15 at 15:55 UTC (2026-12-16 00:55 JST) succeeded. It exercised
the main-branch path with encrypted R2 state. Check the
[current apply policy](infrastructure.md#apply-policy) before repeating it.

On 2026-12-17, [PR 128](https://github.com/risu729/nebus/pull/128) tested
all 25 pairs of success, skipped, failure, cancellation and missing results
for the configuration and tamia jobs. The
[PR run](https://github.com/risu729/nebus/actions/runs/49963082582),
[main run](https://github.com/risu729/nebus/actions/runs/49963500246) and
[CodeQL run](https://github.com/risu729/nebus/actions/runs/49963500202)
passed. The two-job test predates the
[OCI preview policy](https://github.com/risu729/nebus/pull/173).
It does not cover the later preview selection logic.
