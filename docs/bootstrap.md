# Bootstrap (phase 1)

Status: done; the [record](#record) says when each step was done. Steps 6 and 8
were redone for
[GitHub Actions instead of HCP Terraform](#move-off-hcp-terraform-2026-12-10).

Phase 1 of [issue 11](https://github.com/risu729/nebus/issues/11) prepares the
accounts, guards and credentials that OpenTofu, Omni and Flux need, before
anything runs. It happens once, by hand, outside OpenTofu: OpenTofu never
manages its own permissions or the place that keeps its state
([ADR 0001](adr/0001-talos-on-oci-with-omni.md)).

Every step creates an account, a credential, a permission or a spending guard,
so the owner does each one. An agent prepared this page; it may do a step in the
owner's browser session only after the owner approved that step, and the owner
completes passwords, passkeys and MFA. Paste secrets straight into the place
that keeps them; do not save them in files, chats or this repository.

## Move off HCP Terraform (2026-12-10)

On 2026-12-09 (UTC) HashiCorp reported unauthorized access within the HCP
Terraform environment and suspended HCP Terraform
([HCSEC-2026-64](https://discuss.hashicorp.com/t/hcsec-2026-64-security-update-regarding-hashicorp-ci-systems/78844)).
Steps 6 and 8 were on hold for it. On 2026-12-10 10:02 UTC (19:02 JST) the owner
decided not to use HCP at all: OpenTofu runs in GitHub Actions with its state in
Cloudflare R2, encrypted by OpenTofu
([ADR 0001](adr/0001-talos-on-oci-with-omni.md)). No OCI credential ever went
into HCP.

The variables of workspace `nebus`'s old configuration may have been exposed.
Revoke any Cloudflare API token they held (`cloudflare_api_token`,
`bastion_cloudflare_token`) in the Cloudflare dashboard if it is still live;
this needs no HCP.

The R2 bucket, its tokens and the passphrase are made by hand here, never by an
OpenTofu root that GitHub Actions runs: a root that managed the place keeping
its own state, or the token it runs with, could lock itself out. If GitHub
Actions is down, the owner applies from their own device with a new write token
and the passphrase from Bitwarden
([emergency apply](infrastructure.md#emergency-apply)).

## Order

The guards come before the credentials they guard, so that the first API key
upload already proves that the alert works.

1. [Omni account and join token](#1-omni-account-and-join-token)
2. [OCI compartment and quotas](#2-oci-compartment-and-quotas)
3. [Budget alert](#3-budget-alert)
4. [Credential alerts](#4-credential-alerts)
5. [IAM user, group and policy](#5-iam-user-group-and-policy)
6. [API keys](#6-api-keys)
7. [Audit retention](#7-audit-retention)
8. [State bucket and GitHub environments](#8-state-bucket-and-github-environments)
9. [GitHub environment and Omni service account](#9-github-environment-and-omni-service-account)
10. [age key pair](#10-age-key-pair)

Steps 1 and 10 do not depend on the others. Step 8 needs the values from steps
2, 5 and 6.

## Where the results live

| Result | Kept in | Read by |
| --- | --- | --- |
| Omni account recovery codes | Bitwarden | The owner |
| Join config (bootstrap token `nebus` revoked) | GitHub environment `oci-apply` secret `OMNI_JOIN_CONFIG` | OCI instance user data. [Refresh before any new launch](#new-nodes-and-rebuilds) |
| OCI API private key of `nebus-terraform` | GitHub environment `oci-apply` secret `OCI_PRIVATE_KEY` | The OCI workflow's apply |
| OCI API private key of `nebus-terraform-read` | GitHub environment `oci-plan` secret `OCI_PRIVATE_KEY` | The OCI workflow's PR plans |
| Tenancy, user and compartment OCIDs, key fingerprints | Variables of both environments | The OCI workflow |
| R2 tokens `nebus-tfstate-read` and `nebus-tfstate-write` | Secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` of `oci-plan` and `oci-apply` | The OCI workflow |
| State passphrase | Bitwarden; secret `STATE_PASSPHRASE` of both environments | OpenTofu, to encrypt state and plans |
| Omni service account key `nebus-ci` | GitHub environment `omni` secret `OMNI_SERVICE_ACCOUNT_KEY` | The template sync workflow (phase 3) |
| tamia age identity | tamia and its Bitwarden backup | Host secrets only |
| nebus age identity | `flux-system/sops-age` and an independent backup | Cluster secrets only |
| Public age recipients | [SOPS rules](../.sops.yaml) | `sops` |

The age identity is not kept only in the Vaultwarden that this cluster will run:
a rebuild needs it before Vaultwarden exists.

## 1. Omni account and join token

1. Sign up at [Omni sign-up](https://siderolabs.com/omni-signup) with plan
   **Hobby** (free, up to 10 nodes and 2 users; owner decision 2026-12-09 13:27
   UTC (22:27 JST)). The form asks for a name, an email address, a hosting
   region (US or EU) and an Omni subdomain. There is no region in Asia; the
   region only carries management traffic (SideroLink, `omnictl`), not the
   applications'.

2. Protect the login with a passkey or MFA and keep the recovery codes in
   Bitwarden.

3. Check and write in the [record](#record): whether a service account counts
   against the two users, and whether Hobby offers etcd backups
   (`features.backupConfiguration` in the cluster template).

4. Download `omnictl` and `omniconfig` from the Omni home page, and run
   `omnictl get machines` once to log in.

5. Follow [new nodes and rebuilds](#new-nodes-and-rebuilds) for enrollment.

The original join config contained the 30-day token `nebus`. The owner chose
to keep it in `oci-apply` only and pass a placeholder to PR plans on
2026-12-10 11:21 UTC (20:21 JST). It was stored at 11:21:58 UTC (20:21 JST)
from the owner's PC with `omnictl` v1.14.2. The config was 352 bytes with
documents `SideroLinkConfig`, `EventSinkConfig` and `KmsgLogConfig`.

### Enrollment review

Run [Cluster check](cluster.md#cluster-check) weekly and after a replacement.
Investigate any unexpected registration, missing persistent identity or
active shared token. Stop further enrollment and compare the inventory with
the approved change before modifying anything. Never copy a token to logs.

Review Omni's audit log on the same cadence with an authorized account.
Compare enrollment, machine acceptance, token changes and administrative
activity against approved operations. Check the full interval since the
previous review and record coverage gaps. Inventory alone cannot reveal
short-lived registrations. The
[Operator role](https://github.com/siderolabs/omni/blob/v1.14.2/internal/pkg/authz/roles.go)
of `nebus-ci` lacks audit log access. Keep audit records private and record only
findings and the interval in the
[audit issue](https://github.com/risu729/nebus/issues/193).

### New nodes and rebuilds

The stored bootstrap config can no longer enroll a machine. Before merging
an approved [node change](infrastructure.md#nodes) that launches an instance,
obtain approval for the temporary credential and secret update. Check the
Omni context and use a unique name and a TTL covering only the launch
window. For example, in a private Bash session with tracing off:

```bash
set -euo pipefail
name="nebus-$(date -u +%Y%m%d%H%M%S)"
omnictl jointoken create "$name" --ttl 1h >/dev/null
config=$(omnictl jointoken machine-config --token-name "$name")
test -n "$config"
printf '%s\n' "$config" | gh secret set OMNI_JOIN_CONFIG --env oci-apply --repo risu729/nebus
unset config
```

The token ID is secret. Never print it or the config. Leave the default
token alone. Check the secret update succeeded and the token is still active
before launch, including retries after capacity delays. Existing instances
ignore metadata changes. If the token expires, repeat with a new name.

Compare the new IDs with the approved inventory. Check each machine is
connected and its `NodeUniqueTokenStatus` is `PERSISTENT`. In **Machines >
Join Tokens**, open **Revoke** for the temporary name. Stop for any dependency
or warning. With approval and the safe indication, revoke it and verify
**Revoked** there. The [script](../.github/scripts/check-enrollment.sh)
reports only the original `nebus` token and expects exactly three template
IDs. Update the checks with any approved change in node count. Run the
final [Cluster check](cluster.md#cluster-check) on `main` once the template
contains the new IDs and the old machines have left Omni.

### Bootstrap audit

An Admin reviewed
[Omni audit logs](https://nebus.na-west-2.omni.siderolabs.io/settings/audit-logs)
from account creation on 2026-12-09 18:40 UTC (2026-12-10 03:40 JST) through
2026-12-20 19:49 UTC (2026-12-21 04:49 JST). The export reached account
creation. A final UI review covered the interval through revocation. No
retention gap was apparent. Days without events do not prove inactivity.

- The six registrations matched the
  [UEFI launches](infrastructure.md#verification) in
  [PR 85](https://github.com/risu729/nebus/pull/85) and
  [PR 89](https://github.com/risu729/nebus/pull/89) on December 11 and the
  [three replacements](https://github.com/risu729/nebus/pull/92) on December 12.
  Only the three old IDs were removed, consistent with
  [PR 93](https://github.com/risu729/nebus/pull/93). The survivors matched the
  [template](../omni/cluster-template.yaml). No separate acceptance events
  appeared, so individual approvals could not be reconstructed.
- The two token creations and immediate updates aligned with account setup
  and the dedicated token in the [record](#record). The latter appears at
  19:40 UTC (04:40 JST the next day), one minute after the recorded time.
  No other token changes appeared before retirement. The only users created
  were the initial Admin and the CI Operator. No unexpected identity, key
  or role changes appeared.
- Cluster and manifest writes matched the
  [first sync](https://github.com/risu729/nebus/pull/105) and
  [Cilium update](https://github.com/risu729/nebus/pull/131). Kubernetes and
  Talos activity, including three earlier reboots, matched the
  [diagnostics and load tests](cluster.md#verification). No unexplained
  administrative activity was found.

On 2026-12-20 19:48 UTC (2026-12-21 04:48 JST), with owner approval, an
agent revoked only `nebus` after Omni indicated it was safe. The entry was
retained. The default token and GitHub secret were unchanged. Omni showed
all three machines running and connected before and after.
[Before](https://github.com/risu729/nebus/actions/runs/50671473657) and
[after](https://github.com/risu729/nebus/actions/runs/50671723873) manual
checks on [main](https://github.com/risu729/nebus/commit/7acfb13) passed.
Both confirmed three Ready dual-stack nodes, matching registrations,
persistent individual credentials and ready Cilium, Envoy, operator and
CoreDNS rollouts. The shared token changed from `ACTIVE` to `REVOKED`.
No reboot, load test or fresh enrollment was performed.

## 2. OCI compartment and quotas

In the OCI Console, home region `ap-osaka-1`:

1. **Identity & Security > Compartments > Create compartment**: name `nebus`,
   parent the root compartment. Copy its OCID for step 8.

2. **Governance & Administration > Quota policies > Create quota policy** in the
   root compartment, name `nebus-compute`, with these statements in this order:

   ```text
   zero compute-core quotas in compartment nebus
   set compute-core quota standard-a1-core-count to 4 in compartment nebus
   set compute-core quota standard-a1-core-regional-count to 4 in compartment nebus
   set compute-memory quota standard-a1-memory-count to 24 in compartment nebus
   set compute-memory quota standard-a1-memory-regional-count to 24 in compartment nebus
   ```

   Within one quota policy a later statement overrides an earlier one, so every
   compute shape gets zero cores except A1, which gets 4 OCPU and 24 GB: the
   free allowance of this tenancy. A1 has a regional quota next to the per-AD
   one, which OCI's compute quota page does not list
   (`oci limits definition list --service-name compute` does); `LaunchInstance`
   checks both, and the `zero` line also zeroes the regional one, so both need a
   `set` line. The later E2.1.Micro exit VM adds its own `set` line (quota
   `standard-e2-micro-core-count`).

3. Check **Governance & Administration > Limits, Quotas and Usage** for
   compartment `nebus`: `standard-a1-core-count` and
   `standard-a1-core-regional-count` show quota 4, and another core count, such
   as `standard-e4-core-count`, shows 0. A changed quota policy took about ten
   minutes to reach `LaunchInstance`, although the limits page showed it at
   once.

## 3. Budget alert

**Billing & Cost Management > Budgets > Create budget**:

- Scope **Compartment**, target the root compartment, so spending anywhere in
  the tenancy counts. A compartment can have only one budget; if the root
  already has one, keep it and add the alert rules it lacks (the
  [record](#record) says what this tenancy has).
- Schedule **Monthly**, amount 100 in the tenancy's currency.
- Alert rule 1: **Actual Spend**, **Percentage of Budget** 1, so any real
  spending sends a mail. The design expects none.
- Alert rule 2: **Forecast Spend**, **Percentage of Budget** 100.
- Recipients: the owner's OCI alert address.

Custom image storage may be billed; this alert is how that would show.

## 4. Credential alerts

Create these in the home region, in the root compartment, before step 6:

1. **Developer Services > Notifications > Topics > Create topic**
   `nebus-alerts`, then a subscription with protocol **Email** to the owner's
   OCI alert address. Confirm the subscription from the mail OCI sends.
2. **Observability & Management > Events Service > Rules > Create rule**
   `nebus-credential-added`:
   - condition **Event Type**, service **Identity**, event types
     **Upload API Key**, **Create Customer Secret Key** and
     **Create Auth Token** (`com.oraclecloud.identityControlPlane.UploadApiKey`,
     `CreateCustomerSecretKey`, `CreateAuthToken`);
   - action **Notifications**, topic `nebus-alerts`.

The rule covers every user of the tenancy, not only the `nebus-terraform` users:
such events are rare, and a key added to any user deserves a look. Step 6 tests
it.

## 5. IAM user, group and policy

**Identity & Security > Domains > Default**:

1. Create group `nebus-terraform`.
2. Create user `nebus-terraform` with an address of the owner that can receive
   the activation mail, and add it to the group. It is not an administrator and
   gets no other group.
3. **Edit user capabilities**: keep only **API keys**. Clear **Local password**,
   **Auth token**, **SMTP credentials**, **Customer secret keys**,
   **OAuth 2.0 client credentials** and **Database passwords**.
4. Copy the user's OCID for step 8.

**Identity & Security > Policies > Create policy** `nebus-terraform` in the root
compartment, with the statements of
[issue 11](https://github.com/risu729/nebus/issues/11):

```text
Allow group nebus-terraform to manage virtual-network-family in compartment nebus
Allow group nebus-terraform to manage instance-family in compartment nebus
Allow group nebus-terraform to use volume-family in compartment nebus
Allow group nebus-terraform to manage buckets in compartment nebus where target.bucket.name='nebus-images'
Allow group nebus-terraform to read objects in compartment nebus where target.bucket.name='nebus-images'
```

Pull request plans use a second user that can only read, so a branch, which any
workflow change can run, never holds a key that can change OCI. Create group
`nebus-terraform-read` and user `nebus-terraform-read` the same way (an address
of the owner, capabilities API keys only, no other group), and policy
`nebus-terraform-read` in the root compartment:

```text
Allow group nebus-terraform-read to read all-resources in compartment nebus
```

Nothing is granted at tenancy level. Phase 2 confirms the exact set: whether
listing availability domains needs a grant, and whether `use volume-family`
covers deleting a boot volume with its instance (otherwise
`manage boot-volumes`). Changes to this policy are made here and recorded in
this page.

## 6. API keys

One key for each user of step 5. On the owner's device, for each of `apply`
(`nebus-terraform`) and `plan` (`nebus-terraform-read`), in a new temporary
folder:

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out apply.pem
openssl rsa -pubout -in apply.pem -out apply_pub.pem
openssl rsa -pubin -in apply_pub.pem -outform DER | openssl md5 -c
gh secret set OCI_PRIVATE_KEY --env oci-apply --repo risu729/nebus < apply.pem
```

The third command prints the fingerprint. The plan key goes to `--env oci-plan`.
The keys have no passphrase: GitHub would keep it next to the key, so it would
protect nothing.

1. Upload each public key to its user:
   **API keys > Add API key > Paste a public key**, or in Cloud Shell
   `oci iam user api-key upload --user-id <user OCID> --key-file apply_pub.pem`.
   The fingerprint OCI shows must match.
2. The `nebus-alerts` mail for **Upload API Key** must arrive. If it does not,
   fix step 4 before going on.
3. Delete the temporary folder with the private keys. GitHub cannot show a
   secret again, so a lost key is replaced, not recovered.
4. Put each fingerprint and user OCID into its environment's variables (step 8).
5. Write the rotation date in the [record](#record): six months after the upload
   is proposed. A user holds at most three API keys, so a rotation adds the new
   key, replaces the secret and fingerprint, and then deletes the old key.

## 7. Audit retention

Open **Tenancy details** and read **Audit retention period**. OCI's
documentation disagrees with itself: its summary says the period defaults to 90
days and can be raised to 365, and its body says logs are kept 365 days and the
period cannot be changed. If the Console offers to edit it and it is below 365
days, set 365. Record the value.

## 8. State bucket and GitHub environments

The OCI workflow keeps its state in
R2 and reads its credentials from two GitHub environments.

1. **Cloudflare > R2 > Create bucket** `nebus-tfstate` in the owner's account,
   Standard storage, automatic location. Leave its public development URL off
   and give it no custom domain.

2. **R2 > Manage API tokens > Create Account API token**, both for bucket
   `nebus-tfstate` only and with no expiry and no IP filter:

   | Token | Permission | Used by |
   | --- | --- | --- |
   | `nebus-tfstate-read` | Object Read only | PR plans (`-lock=false`, because it cannot write the lock object) |
   | `nebus-tfstate-write` | Object Read & Write | Applies on `main` |

   Create the two environments of item 4 first, then paste each token's Access
   Key ID and Secret Access Key from Cloudflare's token page, which shows them
   only once, straight into its environment's secrets (item 4 below). They are
   kept nowhere else, so a lost value means a new token. The owner decided on
   2026-12-11 at 11:15 UTC (20:15 JST) not to keep the tokens in Bitwarden: the
   workflow reads them from GitHub, and an emergency apply makes its own token.

3. In Bitwarden, generate a 64-character passphrase (letters and digits) in item
   `nebus tfstate passphrase`. It encrypts the state and plans
   (`oci/encryption.tf`); a lost passphrase makes the state unreadable, so it
   lives only in Bitwarden and the two environments.

4. **Settings > Environments** in risu729/nebus:

   | Environment | Deployment branches | Secrets | Variables |
   | --- | --- | --- | --- |
   | `oci-plan` | Any | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (read token), `STATE_PASSPHRASE`, `OCI_PRIVATE_KEY` (plan key) | `OCI_TENANCY_OCID`, `OCI_COMPARTMENT_OCID`, `OCI_USER_OCID` and `OCI_FINGERPRINT` of `nebus-terraform-read` |
   | `oci-apply` | Selected, `main` only; administrators cannot bypass; no reviewers | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (write token), `STATE_PASSPHRASE`, `OCI_PRIVATE_KEY` (apply key) | The same with `nebus-terraform`'s user OCID and fingerprint |

   The owner pastes the R2 secrets from Cloudflare's token page (item 2) and the
   passphrase from Bitwarden; nobody else sees them.

A merge to `main` that touches `oci/` changes OCI without a further approval
(owner decision 2026-12-09 13:27 UTC (22:27 JST)). An agent merges such a PR
only when the owner approved its scope and its plan shows exactly that change.

## 9. GitHub environment and Omni service account

The template sync workflow of phase 3 uses these. They can wait until that
workflow's PR, but the key's one-year lifetime starts when it is created.

1. **Settings > Environments > New environment** `omni` in risu729/nebus:
   - **Required reviewers**: off. A run on `main` syncs without waiting for an
     approval; the review is the PR's (owner, 2026-12-12 02:01 UTC (11:01 JST):
     the approval on every run is in the way, and an agent may approve).
   - **Deployment branches and tags**: selected branches, `main` only;
   - **Allow administrators to bypass configured protection rules**: off.

2. Create the service account with role `Operator` and the default one-year key,
   and pipe the key into the environment without printing it:

   ```sh
   omnictl serviceaccount create nebus-ci --use-user-role=false --role=Operator \
     | sed -n 's/^OMNI_SERVICE_ACCOUNT_KEY=//p' \
     | gh secret set OMNI_SERVICE_ACCOUNT_KEY --env omni --repo risu729/nebus
   gh variable set OMNI_ENDPOINT --env omni --repo risu729/nebus --body "<Omni URL>"
   ```

   `omnictl` prints `OMNI_ENDPOINT` and `OMNI_SERVICE_ACCOUNT_KEY` on standard
   output and its notes on standard error; the key is shown only once. If the
   pipe fails, run `omnictl serviceaccount destroy nebus-ci` and start again.

3. Write the key's renewal date in the [record](#record). Before then, renew it
   the same way, which adds a new key and keeps the old one valid until it
   expires:

   ```sh
   omnictl serviceaccount renew nebus-ci \
     | sed -n 's/^OMNI_SERVICE_ACCOUNT_KEY=//p' \
     | gh secret set OMNI_SERVICE_ACCOUNT_KEY --env omni --repo risu729/nebus
   ```

   After a sync ran with the new key, revoke the old one with
   `omnictl serviceaccount revoke-key nebus-ci <public-key-id>` (the IDs are in
   `omnictl serviceaccount list`).

`Operator` reaches Omni, Talos and Kubernetes as `system:masters`, which the
sync needs. The `Reader` service account for the audit check is created later,
if Hobby's user limit allows it (section 7 of
[issue 11](https://github.com/risu729/nebus/issues/11)).

## 10. age key pair

Use age 1.4.0 or later on the owner's machine. Generate identities in a
private directory outside the checkout with restrictive permissions.

Since 1.4.0 `age-keygen` makes a post-quantum hybrid key (ML-KEM-768 with
X25519) by default: the identity starts with `AGE-SECRET-KEY-PQ-1` and the
recipient, printed as `Public key:`, with `age1pq1` (owner decision 2026-12-09
15:41 UTC (2026-12-10 00:41 JST)). Use one identity per environment (owner
decision, 2026-12-20 19:08 UTC (2026-12-21 04:08 JST)). This supersedes the
earlier plan for a shared recovery recipient. Use a backup of the environment's
identity for editing and recovery. A separate owner key adds another way to open
every file without providing an independent backup if kept in the same vault.

The identity recorded below as `nebus age key (SOPS)` is the **old owner key**.
It still opens [historical tamia files](tamia.md#secrets). Never install it in
Flux or use it for new encryption. The existing tamia file needs no immediate
change. See the [next edit](https://github.com/risu729/nebus/issues/213).

The owner authorized an agent to provision and return a fresh cluster key on
2026-12-20 at 20:15 UTC (2026-12-21 05:15 JST). For
[Flux decryption](https://github.com/risu729/nebus/issues/191):

- The dedicated cluster identity is the only key in `flux-system/sops-age`,
  under `nebus-flux.agekey`. Keep the entire file in a separate Bitwarden secure
  note, for example `nebus Flux SOPS (cluster)`. Leave the historical owner
  record intact. On a trusted workstation, run `age-keygen -y "$KEY_PATH"` on
  the recovered file and compare its public recipient with the `^kubernetes/`
  rule in [the SOPS configuration](../.sops.yaml). This check needs no cluster
  access. See [the envelope checks](development.md#secrets).
- Use the public recipient on a trusted workstation to create new
  ciphertext. Keep the identity outside all checkouts and Actions.
  Never copy a credential to a shell argument or put it in a PR.
- The one-time installer used an API-only Pod, verified age binaries and a
  memory-backed volume. It sent only an encrypted backup for handoff.
  The workflow, transfer recipient and temporary NetworkPolicy exception
  were removed after provisioning. Do not reuse a previous transfer key.

[The installation](https://github.com/risu729/nebus/actions/runs/50683852108)
on 2026-12-20 at 21:46 UTC (2026-12-21 06:46 JST) used the
[one-time procedure](https://github.com/risu729/nebus/blob/6bda8e6/docs/age-bootstrap.md).
The encrypted backup matched the SHA-256 calculated in the Pod. An agent
recovered the age 1.4.0 identity outside the checkout and checked a
synthetic SOPS Secret before and after Kustomize. The temporary transfer
identity could not open that Secret. The owner confirmed independent storage
on 2026-12-21 at 01:24 UTC (10:24 JST). At 01:42 UTC (10:42 JST) the owner
confirmed retrieving the independent copy from Bitwarden and matching its
full public recipient to the `^kubernetes/` rule. This completed the
[backup task](https://github.com/risu729/nebus/issues/191) without changing
the live Secret. A full rebuild remains part of the
[recovery rehearsal](https://github.com/risu729/nebus/issues/200).

### Restoring the cluster identity

Recover the file from an independent backup. In a trusted shell outside
GitHub Actions with an Omni kubeconfig for nebus, confirm the derived
recipient matches the cluster rule before creating anything. For a new
cluster, restore the file after [Flux bootstrap](flux.md) has created its
namespace. Creation fails on an existing Secret. Never replace a working
identity to clear an error.

```sh
(
  set -eu
  umask 077
  actual=$(age-keygen -y "$KEY_PATH")
  expected=$(bun -e '
    const rules = Bun.YAML.parse(await Bun.stdin.text()).creation_rules
    console.log(rules.find(r => r.path_regex === "^kubernetes/").age)
  ' <.sops.yaml)
  test -n "$actual"
  test "$actual" = "$expected"
  kubectl -n flux-system create secret generic sops-age \
    --from-file="nebus-flux.agekey=$KEY_PATH"
)
```

Only Kustomizations consuming encrypted resources use
`spec.decryption.provider: sops` and `secretRef.name: sops-age` in
`flux-system`. Check the source and applied revision and verify a
synthetic payload first. A missing key stops those decryptions.
Keep public Git reconciliation and recovery through Omni independent of
the applications.

For a planned rotation, recover the old key, generate and back up the new
one, and provision both identities temporarily under distinct `.agekey`
names in this Secret. Verify both public recipients. In a single PR,
change the cluster creation rule and use `sops rotate --add-age` and
`--rm-age` with the public recipients on every affected current file.
Verify the new identity independently, check the old key no longer opens
the new revisions and wait for all decryptions before retiring the old
identity from the cluster. Preserve old keys needed for backups. After
suspected exposure also revoke and replace the actual application
credentials. Changing encryption cannot revoke a leaked token.

Replacement credentials can restore access to a service. A replacement
encryption key cannot recover old backups. Keep any keys needed to read
stored data accessible outside the cluster and test recovery before relying
on them.

## Record

Times are UTC with Japan time in parentheses. An agent did the parts marked done
in the owner's browser session, at the owner's request of 2026-12-09 18:19 UTC
(2026-12-10 03:19 JST).

| Step | Done | Notes |
| --- | --- | --- |
| 1 Omni account and join token | Account created 2026-12-09 18:40 UTC (2026-12-10 03:40 JST), Hobby, region US, instance `nebus.na-west-2.omni.siderolabs.io`. First user `omni@takuk.me` (Admin) registered and e-mail verified 2026-12-09 19:38 UTC (2026-12-10 04:38 JST), password in Bitwarden item `Omni (nebus)`. Join token `nebus`, 30 days, created in the web UI 2026-12-09 19:39 UTC (2026-12-10 04:39 JST); its value was not displayed or copied | MFA: the Auth0 sign-up and the Omni user menu offer no MFA or passkey enrolment, so the login is a password only. Service accounts count against users: no, Omni v1.14 checks them against a separate `maxServiceAccounts` limit (`internal/backend/runtime/omni/validations/auth.go`); Hobby's value for it is unknown. etcd backups on Hobby: **Settings > Backups** offers only an S3 store the owner supplies, no Sidero-hosted store |
| 2 Compartment and quotas | 2026-12-09 18:25 UTC (2026-12-10 03:25 JST) | Quota policy `nebus-compute` as above. Limits page for `nebus`: `standard-a1-core-count` 4 and `standard-a1-memory-count` 24 available, `standard-a4-core-count` 0. The first apply of the instances failed on `standard-a1-core-regional-count` (`400-QuotaExceeded`), which the `zero` line had set to 0; the two regional lines were added 2026-12-10 11:45 UTC (20:45 JST) with the owner's approval, and launches still failed with the same error until about 11:55 UTC (20:55 JST) |
| 3 Budget alert | Existing budget kept, checked 2026-12-09 18:22 UTC (2026-12-10 03:22 JST) | The root already had budget `risu` (2023-07-25): monthly JPY 100, one rule **Forecast Spend** absolute JPY 1 to the owner's OCI alert address. Real spending raises the forecast, so this rule fires no later than the two rules above; none added |
| 4 Credential alerts | 2026-12-09 18:33 UTC (2026-12-10 03:33 JST) | Topic `nebus-alerts`, e-mail subscription confirmed; rule `nebus-credential-added` matches `uploadapikey`, `createcustomersecretkey`, `createauthtoken`. Tested by step 6: the two uploads at 10:24 UTC brought four `uploadapikey` mails within 15 seconds |
| 5 IAM user, group and policy | 2026-12-09 18:38 UTC (2026-12-10 03:38 JST) | Group, user (capabilities: API keys only) and policy `nebus-terraform` with the five statements above. Group, user and policy `nebus-terraform-read` 2026-12-10 10:20 UTC (19:20 JST) in Cloud Shell: capabilities API keys only (database and OAuth 2.0 credentials cleared too), the one read statement above |
| 6 API keys | 2026-12-10 10:24 UTC (19:24 JST). Keys made on the owner's PC with `openssl`; private keys piped into `OCI_PRIVATE_KEY` of `oci-apply` and `oci-plan` (10:23 UTC) and the folder deleted; public keys uploaded in Cloud Shell | Fingerprints: apply `9b:b2:cc:cc:32:16:06:c9:4d:ac:43:c9:35:cf:be:7f`, plan `ab:5e:38:d1:d0:93:65:24:83:a6:ac:cd:e2:ba:8d:fb`. Rotation date: propose 2027-06-10 |
| 7 Audit retention | 2026-12-09 18:39 UTC (2026-12-10 03:39 JST) | Value: 365 days already; nothing changed |
| 8 State bucket and GitHub environments | Bucket `nebus-tfstate` 2026-12-10 10:04:39 UTC (19:04 JST), location ENAM, public URL off. Tokens made by the owner in the dashboard and pasted into Bitwarden; the owner moved those two Bitwarden items to the trash on 2026-12-11 11:20 UTC (20:20 JST), so the tokens are now only in the environments. Passphrase generated in Bitwarden. Environment `oci-apply` and the variables of both environments set by an agent | The R2 and passphrase secrets are pasted by the owner. The first plan of the OCI root shows whether everything authenticates |
| 9 GitHub environment and Omni service account | Environment `omni` 2026-12-09 18:42 UTC (2026-12-10 03:42 JST). Service account `nebus-ci` (role Operator, public key ID `77df7a30e0f474abc797138aff5cb7b8ba457c6b`) 2026-12-09 20:28 UTC (2026-12-10 05:28 JST) on the owner's PC with `omnictl` v1.14.2; its key went straight into secret `OMNI_SERVICE_ACCOUNT_KEY` (20:28:35 UTC), and variable `OMNI_ENDPOINT` is `https://nebus.na-west-2.omni.siderolabs.io` | Created with required reviewer risu729; the reviewer was removed 2026-12-12 02:08 UTC (11:08 JST) by an agent in the owner's browser, at the owner's request. `main` only, administrators cannot bypass. Key expires 2027-12-09 20:28 UTC; renew by 2027-11-09. Whether the stored key authenticates is first shown by phase 3's sync run |
| 10 age key pair | 2026-12-09 20:28 UTC (2026-12-10 05:28 JST), `age-keygen` v1.4.0 on the owner's PC | Identity in Bitwarden secure note `nebus age key (SOPS)` (2089 characters, the whole file); the local file and folder were deleted after the copy was checked. Recipient below |

Historical owner recipient of step 10 (public, retired for new files):

```text
age1pq1erygeghzjkeeguyrvxe4a3sk2yj4aswnwm7ajelxutzuzf5nqmj4ekfyrkzyrpjczdgmc567d8fkdhszq3ss39szqgf6mxzns6dp07cvr5pecmsrwacjsqvu22vhleczf785smd7ssu2tqn5u8dtzpyy3tkzkfw62cmyn5ew943g9mwvxc77ev4mh8ymts9wjpqq8ta6hkykez37ggy5u4qgdvtjhycmzkj9d9p34g9t7kgp8mqh8ypnesqjs4qjnj039z6kvfzj2hr5hyhyvkkpks8ww9d8wppzkdss3vgw90hpkdekuck2ncnj7my4kd6rxdzgn2p3p6xtvpzmxrzfv9c9ew3gkg5zsf2ezsr5ts82rkczdj6qzuwld6u384exr268kz5znp5tpv5685zkse9smvvq588d5zrqgu73x2gsamt5tj6frks3enz6ygpw8j7w3fgc636832pzvpgrs7uzffd59n3g7hcqjtnu2n9ecfs9vaqqxjeqsjdfyr492lzc4f3752srmkmxyd8pe4d78dlf2xxjt2tktm62rxhp3vkzgju9ye632pqwwjay6cand2cfq6y7wq8xjdekncetk3ncx7l3kugf7wsa9p9d7xfn8wvksu4k3wqra9qgr6k2vg35kss9jz9scgg9dseqxs7v6vehth3esg4d0f8msghl98zjwmap2jftgcvd280qrx6u97ng8uecqctvyyp9r3p8kdp3kq9uq262n8ggwc5hw87kry3pfjvhx996ynzs48rnk78u53ffga4v4qty8u9s3xnqd0x80gf5nw34sxrp0e7sn7p9yp0ck4sdzem7856vskas4uy22d8pwkp89wfx6wjnzyhp3smxyxh0wgqxhqus5regr2r5wa64c45fef7qkk48ggqr98j4xhzg2aja9q40w6sdpvaycrvjh2cwwldh6q6p8j6wav4jgretwjg25q89c95fmaj6qsn9u2zreez9g0qu5g4kvv54l92y24rtcssf9x2syq3q9y9leg9kum3x0esmq90py4mntpnzxkyrelssf86xpgadmf83zcwrdggrc5s3zft4qkg4jrpzem9ml4r8elvsdnvghfhgxschl2yqy9t9z8fnfr6nwm4ecplzl5rats65jn7s4en4fqanvszwn76qalct4s24schl48wekauhrj57g7v6pf2ur35v0gw8g48m02qq5lk27nc53jux2ct9m3r6fpsfl2fy0cw4xpwc3ys9a0rvheuculc3de043w86w64kd9qekfu33zunylp5wecmpw8224nxy3cax9jvx02y5mjcsms38jfu7l9ut62z3h56ps2gn0fxaqsj6vrfx7mtkc89xs6r8zts2vlhdzw2dmdndzcvvwrk5fpu5y8ue3gjyx6jcsf287l9hvq6yhqazc9fc0tseh2steexqdsnlqz9uaxtyjgz4k5t04cxwk74tgha69dmawas86az35shqleu29ree67zgpd6pl5qxej9323senxpuh9z674rjf24863t98a2ja4y0ffx8g33slh880uhpfwecsktr6qpjfu2s7ft3zgg3dwaxa2zje6ezuscp0cnjjtnfffnmw2klzgjxdvhypdgy02rvs3ezz8ldrzxjleuyzn50wjv2xmkqxv8jrxxknrrmlq83c9tc9p8z965zg92f4chn8jny93pk4tv3p3m9lzvgymkxuqv96ms3r4rq0rf7a9rm4mzsdltsf8fn8e34f54jy2ayqu905wmfh97r9jm7qeky6jue2zn8f2ckkeejj3swc68hx45hjc5z3pytuz5pgld0z0zayer26v96a6ysqnzdskpgqtl2u7r92x75wdsed8z395rd0dxlcfnwtchyv33n86pmuty3zlwplhzv7cls04tasz7t7g9xazud2kjzgr2sqwc
```

## Sources

Read on 2026-12-09:

- Omni: [sign-up](https://siderolabs.com/omni-signup),
  [pricing](https://www.siderolabs.com/pricing),
  [service accounts](https://docs.siderolabs.com/omni/omni-cluster-setup/create-an-omni-service-account),
  [joining machines](https://docs.siderolabs.com/omni/omni-cluster-setup/registering-machines/join-machines-to-omni),
  and the `omnictl` source at
  [v1.14.2](https://github.com/siderolabs/omni/tree/v1.14.2/client/pkg/omnictl)
  (`jointoken.go`, `serviceaccount.go`).
- OCI:
  [quota syntax](https://docs.oracle.com/en-us/iaas/Content/Quotas/Concepts/quota_policy_syntax.htm),
  [sample quotas](https://docs.oracle.com/en-us/iaas/Content/Quotas/Concepts/sample_quotas.htm),
  [compute quotas](https://docs.oracle.com/iaas/Content/Quotas/Concepts/resourcequotas_topic-Compute_Quotas.htm),
  [budgets](https://docs.oracle.com/en-us/iaas/Content/Billing/Tasks/create-budget.htm),
  [event types](https://docs.oracle.com/en-us/iaas/Content/Events/Reference/eventsproducers.htm),
  [user capabilities](https://docs.oracle.com/en-us/iaas/Content/Identity/users/edit-users-capabilities.htm),
  [API signing keys](https://docs.oracle.com/en-us/iaas/Content/API/Concepts/apisigningkey.htm),
  [Audit retention](https://docs.oracle.com/en-us/iaas/Content/Audit/Tasks/settingretentionperiod.htm).
- age: [v1.4.0 release](https://github.com/FiloSottile/age/releases/tag/v1.4.0)
  and `cmd/age-keygen/keygen.go` at that tag.
