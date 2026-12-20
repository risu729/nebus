# Agent instructions

Start with the [engineering handbook](https://github.com/risu729/handbook). Read
[where engineering knowledge belongs](https://github.com/risu729/handbook/blob/main/scope.md),
the
[link policy](https://github.com/risu729/handbook/blob/main/development/links.md)
and
[repository ownership](https://github.com/risu729/handbook/blob/main/agents/repository-ownership.md).
Follow the relevant development guidance there and the project rules below.

## Language and references

- Follow the
  [handbook language policy](https://github.com/risu729/handbook/blob/main/development/language.md).
  Write everything in this repository in English, including configuration
  comments, documentation, commit messages, PR and issue text, and review
  comments. Agents talk with the owner in Japanese outside the repository (chat
  and threads).
- Rules, docs and issues say "an agent" and never name the agent product that
  does a piece of work, because the tools in use change.
- Show the concrete thing (a resource address, an API field, a file or a code
  excerpt) instead of coining a term for it. Secret values and private inputs
  are never shown.
- Write every PR, issue, commit, workflow run and URL as a Markdown link, never
  a bare `#123`, SHA or URL. Use short SHAs.
- Give times in UTC with Japan time in parentheses, for example
  `09:20 UTC (18:20 JST)`.

## Decisions live in the repository

- Check the [project issues](https://github.com/risu729/nebus/issues) and
  [documentation index](docs/README.md) for the current state. Track remaining
  work in the relevant issue and link to the implementation and verification
  when reporting progress.
- Record project-specific findings here. Keep the date, environment,
  versions, sources, method, results and limitations
  needed to interpret them. Bring relevant tests and scripts with them. Leave
  private details out. Verify coverage and update references before removing
  any source material. Keep shared comparisons with their other users.
- Read [docs/README.md](docs/README.md) and the owning document before changing
  configuration.
- Record every design decision the owner makes in the repository: larger ones in
  an ADR under `docs/adr/` (status, date, context, options considered, decision,
  consequences, verification), others in the owning `docs/` page with the date
  and time. Land the record with the implementation or as its own docs PR. A
  decision that exists only in a chat, thread or agent memory is not recorded.
- Earlier decisions and owner instructions are not authoritative by themselves.
  Judge them on merit against the configuration and current evidence, and
  propose a better design to the owner when one exists.
- While a design is under discussion with the owner, write no ADR, code or PR
  for it until the owner approves.
- Keep only the current design in the file tree. Remove superseded designs and
  their files instead of archiving them in place; Git history keeps them (owner,
  2026-12-08 16:18 UTC (2026-12-09 01:18 JST)).
- Keep current behavior, proposed work and dated evidence distinct. Passing
  local checks, a Git push, a remote plan and an applied remote change are
  distinct outcomes.

## Remote changes

- A request to prepare or review a change does not authorize applying it. Obtain
  the owner's approval before new spending, deletion or replacement, and any
  credential or permission expansion, in OCI, Omni, Cloudflare or GitHub.
- Never commit credentials, Terraform state, saved plans, real variable files,
  `talosconfig`, `kubeconfig`, `omniconfig` or unencrypted secrets. Do not print
  secret values. The owner completes passwords, passkeys and MFA.

## Configuration defaults

- Do not set a configuration option to the value its tool already uses. Leave it
  unset unless the repository needs a different value. Check the default in the
  tool's source at the version in use, not in its documentation.
- Keep a value equal to the default when it overrides a different value from an
  extended preset, and say in a comment what it overrides.

## Checks and review

- Use mise tasks and the shared hk checks ([development](docs/development.md)).
  Run `mise run fix`, then `mise run check` before pushing. Run linters and
  formatters through hk rather than invoking them directly, because step-scoped
  settings such as TFLint flags and `TF_CLI_ARGS_init` come from the shared
  steps. State in the PR body which commands ran and their result, and say what
  was not run.
- Outside CI, `mise install` also installs the pre-commit hook: the
  `[hooks] postinstall` in `mise.toml` runs `hk install --mise`. Commit through
  the pre-commit hook, which runs the hk checks on the staged files before CI
  does; do not bypass it with `git commit --no-verify` or `HK=0`.
- Never skip, disable or loosen a check or test to get a passing result. Fix the
  cause.
- One PR per scope: each PR does one independently reviewable thing, with its
  owning docs.
- Every PR an agent writes that changes configuration, scripts or workflows gets
  an independent subagent review before merge; the reviewer did not author the
  change. Resolve actionable findings, and review again after material changes.
- A review finding is a claim to check, not an instruction. Verify each against
  the configuration and a primary source before changing anything, keep what
  does not hold up, and say why (owner, 2026-12-09 13:53 UTC (22:53 JST)).

## Merging

Follow [merging](docs/delivery.md#merging). Squash is the only merge method.
