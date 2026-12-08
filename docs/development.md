# Development

## Toolchain

Use Linux or WSL with mise. The tool lock targets `linux-x64`, matching hosted CI.

`mise.toml` pins every tool: hk and the shared checks, Terraform and TFLint.
`mise.lock` and `.mise/locks/` lock tool artifacts and the dependencies of the npm and
PyPI tools (oxfmt, yamllint). Install mise from its
[official distribution](https://mise.jdx.dev/getting-started.html), then run:

```sh
mise trust
mise install --locked
mise run hooks:install
mise run fix
mise run check
```

| Task | What it does |
| --- | --- |
| `mise run check` | `hk check --all --no-fail-fast`: every check on every file, no rewrites |
| `mise run fix` | `hk fix --all --no-fail-fast`: apply formatting and supported fixes |
| `mise run hooks:install` | Install the pre-commit hook (`hk install --mise`) |

## Checks

`hk.pkl` imports the shared preset
[risu729/hk-config](https://github.com/risu729/hk-config) at a release tag and picks:

| Step or group | Checks |
| --- | --- |
| `github-actions` | jactionlint (pedantic), pinact, ghalint, zizmor (pedantic) |
| `oxfmt` | JSON formatting |
| `tombi` | TOML lint and formatting |
| `rumdl` | Markdown lint and formatting |
| `yaml` | yamllint and yamlfmt |
| `typos` | Spelling |
| `hygiene` | Line endings, final newlines, whitespace, merge markers, symlinks, shebangs |
| `mise` | mise configuration formatting and task validation |
| `hk-validate`, `pkl-format` | hk configuration |
| `betterleaks` | Secrets |

The shared catalog has no Terraform group, so `hk.pkl` adds hk's own builtins from the
preset's hk release, as risu729/infra does: `terraform fmt`, `terraform validate` and
TFLint's bundled `terraform` plugin with its `recommended` preset. They select `*.tf`
files, so they run once the first Terraform root exists. The validate step sets
`TF_CLI_ARGS_init=-lockfile=readonly`, so it never rewrites a root's
`.terraform.lock.hcl`. `.tflint.hcl` sets nothing; `TFLINT_CONFIG_FILE` points at it so
TFLint does not read a personal `~/.tflint.hcl`. When the first root lands, commit its
`.terraform.lock.hcl` and add a `terraform:init:<root>` task like risu729/infra's.

Checks need no cloud credentials. pinact reads upstream action tags with the
`GITHUB_TOKEN` that CI passes (the job's read-only token).

## Updating dependencies

Renovate inherits the
[shared preset](https://github.com/risu729/renovate-config) through
[`.github/renovate.json`](../.github/renovate.json), with no repository overrides. The
preset pins versions, waits one day after a release where timestamps are available, and
automerges minor, patch, pin and digest updates once the required checks pass. Major
updates are not automerged. It also updates the mise version in workflows and the hk and
hk-config imports in `hk.pkl`.

After changing a pinned tool version by hand, run `mise install`, review `mise.lock` and
`.mise/locks/`, and run the full checks.

## Reference configuration

The tooling follows these repositories, read on 2026-12-08:

- [risu729/infra](https://github.com/risu729/infra/tree/03b6294): Terraform checks
  through hk builtins, the `CI Check` workflow, task names and documentation layout.
- [risu729/pateat](https://github.com/risu729/pateat/tree/1a17360): repository
  settings, the CodeQL workflow, and the yamllint lock without a separate Python.

The earlier tooling (a `Lint` job running mise tasks for each linter, Kubeseal and
cf-terraforming) was replaced; Cloudflare configuration lives in risu729/infra.
