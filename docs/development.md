# Development

## Toolchain

Use Linux or WSL with mise. The tool lock targets `linux-x64`, matching hosted CI.

`mise.toml` pins every tool: hk and the shared checks, Terraform and TFLint. `mise.lock`
and `.mise/locks/` lock tool artifacts and the dependencies of the npm and PyPI tools.
Node and aube exist only to install oxfmt, and Python and uv only to install yamllint.
Python stays on 3.14 because yamllint's locked PyYAML 6.0.3 has no Python 3.15 wheel,
as risu729/infra notes for its own yamllint pin. Install mise from its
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
files, so they run in every Terraform root: today only [`oci/`](../oci/). The validate
step sets `TF_CLI_ARGS_init=-lockfile=readonly`, so it never rewrites a root's
`.terraform.lock.hcl`. `.tflint.hcl` sets nothing; `TFLINT_CONFIG_FILE` points at it so
TFLint does not read a personal `~/.tflint.hcl`. `mise run terraform:init:oci` installs
the locked providers without connecting to HCP Terraform, as risu729/infra's tasks do.

## Terraform

Each root commits its own `.terraform.lock.hcl`. The Terraform version is pinned as in
risu729/infra: exactly in `mise.toml`, as a patch range (`~> 1.17.3`) in each root's
`required_version`, and exactly in the HCP workspace, which the owner sets in the HCP
UI ([bootstrap](bootstrap.md#8-hcp-workspace)). An exact `required_version` would fail
every HCP plan after a Terraform release until the workspace is changed.

When changing a provider version, regenerate the root's lock file on a machine that
reaches the Terraform registry:

```sh
mise exec -- terraform -chdir=oci init -backend=false -input=false -upgrade
mise exec -- terraform -chdir=oci providers lock -platform=linux_amd64
```

The first lock file of `oci/` was written without registry access and holds only the
registry's `zh:` checksum of the `linux_amd64` package. Until the commands above add the
`h1:` checksum:

- on `linux_amd64` (CI, HCP, WSL), `terraform init` checks the downloaded package
  against that checksum, downloads it again on every run, and `-lockfile=readonly`
  warns that the lock file was not updated;
- on any other platform `terraform init` fails, because no checksum matches.

Checks need no cloud credentials. pinact and zizmor's online audits read upstream
action tags with the `GITHUB_TOKEN` that CI passes (the job's read-only token).

## Updating dependencies

Renovate inherits the [shared preset](https://github.com/risu729/renovate-config)
through [`.github/renovate.json`](../.github/renovate.json). The preset pins versions
and waits one day after a release where timestamps are available. Once the required
checks pass, it automerges digest updates, minor and patch updates of versions 1.0 and
later (`:automergeMinor`), and every update of mise itself. Major updates and minor and
patch updates of 0.x tools (for example TFLint, oxfmt, rumdl and uv) stay open for
review. The preset also updates the mise version in workflows and the hk and hk-config
imports in `hk.pkl`.

The repository adds two rules, as risu729/infra does:

- Each root's `required_version` keeps its range (`rangeStrategy: "replace"`); without
  it the preset's `:pinVersions` would pin it to the exact version that mise already
  pins.
- Nothing under `oci/` automerges, because HCP applies a merge to OCI automatically
  (owner decisions of 2026-12-09 13:27 and 13:53 UTC (22:27 and 22:53 JST),
  [ADR 0001](adr/0001-talos-on-oci-with-omni.md)). Review the PR's speculative plan
  and merge it when it shows only the update. `omni/`, `kubernetes/` and the workflow
  holding the Omni key join this rule when they land.

After changing a pinned tool version by hand, run `mise install`, review `mise.lock` and
`.mise/locks/`, and run the full checks.

## Reference configuration

The tooling follows these repositories, read on 2026-12-08:

- [risu729/infra](https://github.com/risu729/infra/tree/03b6294): Terraform checks
  through hk builtins, the `CI Check` workflow, task names and documentation layout.
- [risu729/pateat](https://github.com/risu729/pateat/tree/1a17360): repository
  settings, the CodeQL workflow, and the yamllint lock.
