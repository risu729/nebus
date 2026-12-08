# Delivery

Nothing is deployed from this repository yet. This page covers the GitHub side: CI,
repository settings and merging.

## Workflows

- [`ci.yml`](../.github/workflows/ci.yml) runs `mise run check` with the locked tools
  on every PR, every main push and on manual dispatch. Its single job, `CI Check`, is
  the status check the `main` ruleset requires. A newer push to a PR cancels its older
  run; every main push finishes its own run.
- [`codeql.yml`](../.github/workflows/codeql.yml) analyzes the GitHub Actions workflows
  (`actions`) with the `security-extended` queries on every PR, every main push and
  weekly. It is the same workflow as in the owner's other active repositories, which use
  advanced setup instead of CodeQL default setup; the two cannot run together. Add a
  language to its matrix when code in that language lands.

Every workflow starts with `permissions: {}` and grants each job only what it needs;
actions are pinned to full commit SHAs and checked by pinact, ghalint and zizmor.

## Repository configuration

The settings follow risu729/pateat, the reference for the owner's active repositories
(see its `docs/delivery.md`, "Repository configuration"):

- Public repository, default branch `main`.
- Squash merges only, with the commit title from the commit or PR title and the commit
  messages as body; auto-merge and "update branch" available; head branches deleted
  after merge; web commit signoff required.
- Issues enabled; wiki, projects and discussions disabled.
- `main` ruleset: no deletion, force push or creation; linear history and signed commits
  required; PRs required with zero approvals, earlier approvals dismissed on push and
  review threads resolved; `CI Check` from GitHub Actions required; the CodeQL rule
  blocks every new alert a PR introduces, of any severity. The administrator can bypass
  only through a PR, never with a direct push.
- CodeQL default setup off (advanced setup above).
- Actions: read-only default workflow permissions, Actions may not create or approve
  PRs, every action must be pinned to a full commit SHA (`sha_pinning_required`), and
  workflows from all external fork contributors need approval.
- Secret scanning with push protection, Dependabot security updates, private
  vulnerability reporting and immutable releases enabled.

The settings are not managed as code yet; risu729/infra manages only its own repository
settings.

## Merging

An agent merges its own PR with a squash merge once an independent review is done, its
findings and review threads are resolved, and `CI Check` and CodeQL pass on the final
head commit. Before merging, read the PR's description and comments: an open question
to the owner blocks the merge. Never change the ruleset to get a merge through, and do
not use the administrator bypass.

Renovate PRs merge through the shared preset's automerge. An agent merges another bot's
PR only when the owner asks, and never pushes to, closes or reopens a PR it did not
open, except to close a PR that its own merged PR superseded, with a comment linking it.

Delete branches whose contents are no longer needed, such as an agent branch whose PR
was merged or closed. Never delete a bot's branch or the branch of an open PR.
