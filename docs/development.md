# Development

## Toolchain

Use Linux or WSL with mise. The tool lock targets mise's default platforms
without Intel macOS and Windows (`linux-x64`, `linux-x64-musl`, `linux-arm64`,
`linux-arm64-musl`, `macos-arm64`; owner decision, 2026-12-18).

`mise.toml` pins every tool: hk and the shared checks, OpenTofu and TFLint, and
for the cluster Helm, `omnictl`, `kubectl`, `talosctl`, the [Flux](flux.md)
Operator CLI, kubeconform, SOPS and age
([cluster](cluster.md)). `mise.lock` locks tool artifacts. oxfmt uses the
standalone Aqua binary. Install mise from its
[official distribution](https://mise.jdx.dev/getting-started.html), then run:

```sh
mise trust
mise install --locked
mise run fix
mise run check
```

Outside CI, `mise install` also installs the pre-commit hook: the
`[hooks] postinstall` in `mise.toml` runs `hk install --mise`.

| Task | What it does |
| --- | --- |
| `mise run check` | `hk check --all --no-fail-fast`: every check on every file, no rewrites; on GitHub Actions also `--github-annotations` (findings as annotations and in the job summary) |
| `mise run fix` | `hk fix --all --no-fail-fast`: apply formatting and supported fixes |
| `mise run omni:render` | Render Cilium into `omni/cilium/cilium.yaml` with Helm ([cluster](cluster.md#cilium)) |
| `mise run omni:check` | Fail if `omni/cilium/cilium.yaml` is stale, and validate the cluster template offline with `omnictl`; `mise run check` runs it first |

The tasks live in [`mise.toml`](../mise.toml) under `[tasks]`. A file task goes
in `mise-tasks/`, which mise loads by default; there is no `tasks.toml` or
`[task_config] includes` (owner decision 2026-12-18 18:04 UTC (12-19 03:04
JST)).

## Checks

`hk.pkl` imports the shared preset
[risu729/repo-checks](https://github.com/risu729/repo-checks) at a release tag
and picks:

| Step or group | Checks |
| --- | --- |
| `github-actions` | arbitre (pedantic; online lookups only in CI's `ci` profile; workflows and `action.yml`), gh-actions-lock (`.github/workflows/actions.lock`) |
| `oxfmt` | JSON formatting |
| `tombi` | TOML lint and formatting |
| `rumdl` | Markdown lint and formatting |
| `ryl` | ryl (YAML lint and formatting) |
| `shell` | shellcheck and shfmt (`.github/scripts/*.sh`) |
| `ruff` | Python lint and formatting for the offline cluster tests |
| `hygiene` | Line endings, final newlines, whitespace, merge markers, symlinks, shebangs |
| `mise` | mise configuration formatting and task validation |
| `hk-validate`, `pkl` | hk configuration (`pkl` holds pkl and pkl-format) |
| `flux` | [Flux rendering](flux.md#installation-and-verification), resource ownership and the [metadata deny](isolation.md#verification) |
| `arc`, `arc-tests`, `arc-stats` | [ARC rendering and activation](arc.md#activate-the-pilot), [Flux and Omni input tests](../.github/scripts/check-inactive.test.js), synthetic App key handling, [preflight metrics](arc.md#reading-preflight-measurements) and [pilot observations](arc.md#measure-and-drain) |
| `arc-metrics` | [Offline API client tests](../.github/scripts/test_arc_metrics.py) under the CI profile |
| `sops-yaml` | Check generated [SOPS documents](#secrets) without formatting ciphertext |
| `betterleaks` | Secret scanning |
| `sops`, `sops-tests` | [SOPS envelope checks](#secrets) and synthetic regression tests |
| `cloudflared` | Offline checks of the [application tunnel](tunnel.md) and the [internet exit](exit.md) |
| `matrix` | Offline checks of the [chat bridges](matrix.md), and that every Secret they need exists encrypted |
| `piraeus` | Offline checks of [Piraeus](vaultwarden.md#piraeus-on-the-cluster) against the chart's own schemas, without the pod templates, and the Omni template |
| `renovate` | Shared preset policy and strict configuration validation |

The shared catalog has no OpenTofu group, so `hk.pkl` adds hk's own builtins
from the preset's hk release: `tofu fmt`, `tofu validate` and TFLint's bundled
`terraform` plugin with its `recommended` preset. They select `*.tf` files, so
they run in both [`oci/`](../oci/) and the [network check](../checks/network/).
The validate step sets `TF_CLI_ARGS_init=-lockfile=readonly`, so it never
rewrites a root's `.terraform.lock.hcl`. The shared `tflint` step in
[`hk.pkl`](../hk.pkl) uses `--config=/dev/null` to isolate TFLint from personal
settings. It disables only `terraform_required_version` ([OpenTofu](#opentofu)).
`mise run tofu:init:oci` installs the locked providers without connecting to the
state backend.

Checks need no cloud credentials. arbitre's online lookups run only in hk's `ci`
profile (`mise run check` passes `--profile ci` to hk in GitHub Actions) and
read upstream actions with the `GITHUB_TOKEN` that CI passes (the job's
read-only token). Local runs and the pre-commit hook skip them.

CI runs `python3 .github/scripts/test-cluster.py` with synthetic Kubernetes and
Omni responses. Run it under `mise exec --` with Python 3 on the host.
Run `python3 -I -B .github/scripts/test_arc_metrics.py` for the API client.
Neither test needs a cluster or credentials.

## Secrets

Follow the [identity policy](bootstrap.md#10-age-key-pair). Edit host secrets
with SOPS outside plaintext buffers in the repository. Keep private keys
outside the checkout even though Git ignores `*.agekey`.

The [hk check](../.github/scripts/check-sops.js) runs before commit and in CI.
Host files at `hosts/*/secrets.yaml` must have encrypted string values and the
single host recipient. Only the exact [legacy file](tamia.md#secrets) can keep
both original recipients. The check rejects the historical owner key in new
rules and requires a separate recipient for the cluster. For YAML and JSON
manifests under `kubernetes/`, it checks Secret `data` and `stringData`,
including lists and multiple documents. It rejects missing metadata and
malformed envelopes without printing values. Only ryl and betterleaks skip the
host ciphertext. No private keys are needed. Reserve `kubernetes/**/*.sops.yaml`
for a single encrypted v1 Secret per file. Preserve generated quoting, line
lengths and block chomping. Keep structural YAML lint including duplicate-key
detection, and scan the ciphertext with betterleaks. No formatter rewrites these
bytes. The SOPS checker requires a nonempty encrypted payload and the exact
creation rule. It rejects SecretList. The tests run real SOPS and age on
temporary fixtures to check separate backups, invalid recipients and rotation of
both the data key and a synthetic credential. Structural checks alone are
limited. On a trusted workstation, verify the file MAC and intended contents
with `sops decrypt`. A successful Flux reconcile alone does not prove this. The
[controller](https://github.com/fluxcd/kustomize-controller/blob/v1.10.3/internal/decryptor/decryptor.go#L138-L142)
leaves whole-document MAC verification off by default because Kustomize can
change field order. Never put secrets in comments, names or annotations.

## OpenTofu

The roots run on OpenTofu, not Terraform (owner decision 2026-12-10 10:02 UTC
(19:02 JST), [ADR 0001](adr/0001-talos-on-oci-with-omni.md)). The
[network check](infrastructure.md#network-readback) links to the
`.terraform.lock.hcl` in `oci/`. Both roots use the same provider from
`registry.opentofu.org`. The OpenTofu version is pinned in `mise.toml`, which CI
and the workflows install. Roots do not set `required_version` in `.tf` files:
OpenTofu 1.12+ ignores `terraform { required_version }` in `.tf` files, and the
shared TFLint step disables `terraform_required_version`.

When changing a provider version, regenerate the root's lock file on a machine
that reaches the OpenTofu registry:

```sh
mise exec -- tofu -chdir=oci init -backend=false -input=false -upgrade
mise exec -- tofu -chdir=oci providers lock -platform=linux_amd64
```

The lock file holds the `h1:` checksum for `linux_amd64` (CI, the workflows and
WSL) and the `zh:` checksums of every platform's package. Another platform needs
its own `-platform=` run before `-lockfile=readonly` accepts it.

## Updating dependencies

Renovate inherits the
[shared preset](https://github.com/risu729/renovate-config) through
[`.github/renovate.json`](../.github/renovate.json). The preset pins versions
and waits one day after a release where timestamps are available. Once the
required checks pass, it automerges digest updates, minor and patch updates of
versions 1.0 and later (`:automergeMinor`), and every update of mise itself.
Major updates and minor and patch updates of 0.x tools (for example TFLint,
oxfmt and rumdl) stay open for review. The preset also updates the mise version
in workflows and the hk and repo-checks imports in `hk.pkl`.

The repository adds repository-specific rules on top of the preset, alongside
the Nix rules of [tamia](tamia.md#dependency-updates):

- Nothing under `oci/` automerges, because the OCI workflow applies a merge
  automatically (owner decisions of 2026-12-09 13:27 and 13:53 UTC (22:27 and
  22:53 JST), [ADR 0001](adr/0001-talos-on-oci-with-omni.md)). An agent reviews
  the PR and its speculative plan and merges it when it is sound and the plan
  shows only the update; it does not wait for the owner (owner, 2026-12-12 02:00
  UTC (11:00 JST)). `omni/` and the workflow holding the Omni key follow the
  same rule, because the Omni workflow syncs a merge to the cluster
  ([cluster](cluster.md#updates)). Review `kubernetes/`, the isolation probes,
  the Flux and ARC workflows and operator pins manually. Renovate uses Flux for
  OCI charts and HelmRelease images, Helm values for the CLI manifests,
  Kubernetes for Pod images and JSONata for the FluxInstance distribution.
  Keep the chart, CLI, image and validation artifact at matching versions.
  Confirm the chosen release embeds the pinned Flux distribution.
  Update both [ARC charts and their controller image](arc.md#activate-the-pilot)
  together. The Flux manager already reads the runner image in the
  HelmRelease, so the Kubernetes manager skips that file.
- The commit of the [LINE bridge](matrix.md#images) automerges. The new image
  then arrives as a PR under `kubernetes/`, which is reviewed like the others
  there.
- The mise version in workflows (`with.version` of mise-action) automerges
  even in the Omni, Flux, isolation and ARC workflows: it changes only the tool
  manager that installs the locked tools (owner, 2026-12-23 21:36 UTC
  (2026-12-24 06:36 JST)). Its merge changes `omni.yml`, so it starts an Omni
  sync of the unchanged template ([cluster](cluster.md#delivery)).
- Talos and Kubernetes in the cluster template, and talosctl and kubectl in
  `mise.toml` (packages `siderolabs/talos` and `kubernetes/kubernetes`), get
  patch updates only; a minor or major version is a planned upgrade
  ([cluster](cluster.md#updates)).

After changing a pinned tool version by hand, run `mise install`, review
`mise.lock` and `.mise/locks/`, and run the full checks.

## Reference configuration

The tooling follows these repositories, read on 2026-12-08:

- [risu729/infra](https://github.com/risu729/infra/tree/03b6294): Terraform
  checks through hk builtins, the `CI` workflow, task names and documentation
  layout.
- [risu729/pateat](https://github.com/risu729/pateat/tree/1a17360): repository
  settings and the CodeQL workflow.
