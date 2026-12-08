# Development

## Toolchain

Use Linux or WSL with mise. The tool lock targets `linux-x64`, matching hosted CI.

`mise.toml` pins every tool: hk and the shared checks, Terraform and TFLint. `mise.lock`
and `.mise/locks/` lock tool artifacts and the dependencies of the npm and PyPI tools.
Node and aube exist only to install oxfmt, and Python and uv only to install yamllint.
Python stays on 3.14 because yamllint's locked PyYAML 6.0.3 has no Python 3.15 wheel; a
Renovate update to 3.15 fails `mise install --locked` until it has one. Install mise
from its [official distribution](https://mise.jdx.dev/getting-started.html), then run:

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
| `github-actions` | jactionlint (pedantic), pinact, ghalint (workflows and `action.yml`), zizmor (pedantic) |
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

Checks need no cloud credentials. pinact and zizmor's online audits read upstream
action tags with the `GITHUB_TOKEN` that CI passes (the job's read-only token).

## Updating dependencies

Renovate inherits the
[shared preset](https://github.com/risu729/renovate-config) through
[`.github/renovate.json`](../.github/renovate.json), with no repository overrides. The
preset pins versions and waits one day after a release where timestamps are available.
Once the required checks pass, it automerges digest updates, minor and patch updates of
versions 1.0 and later (`:automergeMinor`), and every update of mise itself. Major
updates and minor updates of 0.x tools (for example TFLint, oxfmt, rumdl and uv) stay
open for review. The preset also updates the mise version in workflows and the hk and
hk-config imports in `hk.pkl`.

After changing a pinned tool version by hand, run `mise install`, review `mise.lock` and
`.mise/locks/`, and run the full checks.

## Reference configuration

The tooling follows these repositories, read on 2026-12-08:

- [risu729/infra](https://github.com/risu729/infra/tree/03b6294): Terraform checks
  through hk builtins, the `CI Check` workflow, task names and documentation layout.
- [risu729/pateat](https://github.com/risu729/pateat/tree/1a17360): repository
  settings, the CodeQL workflow, and the yamllint lock without a separate Python.
