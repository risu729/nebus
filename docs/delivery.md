# Delivery

This page covers the GitHub side: CI, repository settings and merging. What
merges deploy is in [infrastructure](infrastructure.md) (`oci/`) and
[tamia](tamia.md) (`hosts/tamia/`).

## Workflows

- The optional `Audit mise tools` job runs on PRs that change mise TOML
  files, `mise.lock` or the audit workflow, on every push to `main`, daily
  and on manual dispatch. It checks supported project tools against
  OSV. Review warnings and code scanning alerts when adding or updating
  tools. Findings do not block merging. An incomplete audit fails the job.
- [`ci.yml`](../.github/workflows/ci.yml) runs `mise run check` with the locked
  tools on every PR, every main push and on manual dispatch. In parallel a
  separate job runs `nix flake check` and builds [tamia](tamia.md). Require both
  jobs and `Preview OCI` directly. The separate `OCI preview policy` guard skips
  on an exact match between selection and outcome. It fails if a required
  preview skips or an excluded preview runs. A newer push to a PR cancels its
  older run; every main push finishes its own run. On PRs, configuration
  verification compares the merge commit with its base to select OCI changes,
  including the CI and OCI workflows, OCI scripts and mise inputs. Only
  same-repository branches can preview. A missing selection or required preview
  blocks the PR.
- [`codeql.yml`](../.github/workflows/codeql.yml) analyzes the GitHub Actions
  workflows (`actions`) with the `security-extended` queries on every PR, every
  main push and weekly. It is risu729/pateat's workflow with another schedule
  and language list. It is an advanced setup, so CodeQL default setup stays off;
  the two cannot run together. Add a language to its matrix when code in that
  language lands.
- [`oci.yml`](../.github/workflows/oci.yml) runs on main. Only `oci/` changes on
  main trigger automatic apply. Destructive operations need a scoped dispatch
  ([infrastructure](infrastructure.md)).
- [`omni.yml`](../.github/workflows/omni.yml) syncs the cluster template to Omni
  after a merge ([cluster](cluster.md#delivery)).
- [`cluster-check.yml`](../.github/workflows/cluster-check.yml) checks the
  running cluster on manual dispatch ([cluster](cluster.md#cluster-check)).
- [`load-test.yml`](../.github/workflows/load-test.yml) runs the load test on
  manual dispatch ([cluster](cluster.md#load-test)).

Every workflow starts with `permissions: {}` and grants each job only what it
needs; actions are referenced by release tag, `.github/workflows/actions.lock`
records the commit of each tag, and arbitre and gh-actions-lock check them.

## Repository configuration

The settings follow risu729/pateat's "Repository configuration" (its
`docs/delivery.md`), the reference for the owner's active public repositories:

- Public repository, default branch `main`.
- Squash merges only, with the commit title from the commit or PR title and the
  commit messages as body; auto-merge and "update branch" available; head
  branches deleted after merge; web commit signoff required.
- Issues enabled; wiki, projects, discussions and downloads disabled.
- `main` ruleset: no deletion, force push or creation; linear history and signed
  commits required; PRs required with zero approvals and earlier approvals
  dismissed on push; the verification jobs and OCI preview policy required; the
  CodeQL rule blocks every new alert a PR introduces, of any severity. The
  administrator can bypass only through a PR, never with a direct push.
- `testing-tamia` ruleset: only the repository admin role (bypass "always") may
  create, update, delete or force-push branch `testing-tamia`, because comin
  deploys it to tamia as root ([tamia](tamia.md#changes-and-deployment)).
  Created on 2026-12-10 13:22 UTC (22:22 JST) after the owner agreed at 13:16
  UTC (22:16 JST).
- Actions: read-only default workflow permissions, Actions may not create or
  approve PRs, every action must be pinned to a full commit SHA
  (`sha_pinning_required`; the lockfile satisfies it for the workflows it
  lists), workflows from all external fork contributors need approval, and
  artifacts and logs are kept for 90 days.
- Secret scanning with push protection, Dependabot security updates and
  immutable releases enabled.

Differences from pateat, kept from nebus's earlier settings (compared on
2026-12-08):

- The ruleset also requires review threads to be resolved before merging, as
  risu729/infra's does.
- Private vulnerability reporting, automatic dependency submission and grouped
  security updates are enabled.
- A push may update only a limited number of branches and tags.
- Code scanning check runs fail from medium security alerts and from warnings,
  where pateat fails only from high alerts and errors. The ruleset's CodeQL rule
  blocks every new alert in both.

Only collaborators can open PRs
(`pull_request_creation_policy: collaborators_only`), as the owner asked on
2026-12-09 14:42 UTC (23:42 JST); everyone can still read them.

The settings are not managed as code yet; risu729/infra manages only its own
repository settings.

## Merging

An agent merges its own PR with a squash merge once an independent review is
done, its findings and review threads are resolved, and required checks and
CodeQL pass on the final head commit. For OCI, keep the branch up to date with
main and inspect the final preview before merging. Before merging, read the PR's
description and comments: an open question to the owner blocks the merge. Never
change the ruleset to get a merge through, and do not use the administrator
bypass.

Renovate PRs merge through the shared preset's automerge, except under `oci/`
and `hosts/`. An agent reviews Renovate's `oci/` PRs and merges them when they
are sound and the plan shows only the update
([development](development.md#updating-dependencies); owner, 2026-12-12 02:00
UTC (11:00 JST)). An agent reviews Renovate's `hosts/` PRs and merges them, and
may push the relocked `flake.lock` to such a PR's branch
([tamia](tamia.md#dependency-updates); owner, 2026-12-11 03:47 UTC (12:47 JST)).
Who reviews a Renovate PR follows the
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
