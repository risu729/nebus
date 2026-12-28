# Slack through Matrix

Design for reading and writing the owner's Slack messages from AI agents. The
decision and the options are in [ADR 0004](adr/0004-slack-through-matrix.md).
**Nothing here is deployed.**

## Design

```text
agent -> MCP Portal -> tunnel nebus -> matrix-mcp -> Tuwunel <- mautrix-slack <-> Slack
                                                     (one pod)

sign-in Worker -> Workers VPC -> tunnel nebus -> sign-in API of mautrix-slack
  ^ mautrix-slack -> proxy in the pod -> Access: a session ended
  ^ vault (Recludat): email address and TOTP code
  ^ mail (fumi): Slack's code
```

### Pod

- A StatefulSet with one replica and four containers: Tuwunel, mautrix-slack,
  the backup and the proxy. They share one 5 GB volume of the StorageClass
  [`replicated`](vaultwarden.md#piraeus-on-the-cluster), and each container sees
  only its own part. Only the backup sees all of it.
- matrix-mcp runs outside the pod. It takes requests from outside, and inside
  the pod it could reach the bridge's sign-in API on localhost.
- Federation and registration are off. Only the owner is under the bridge's
  `permissions`, with `login: true` and `commands: false`. An agent uses the
  owner's Matrix account and must not sign the bridge in or out through a chat
  command.
- Tuwunel has `grant_admin_to_first_user = false` and a separate administrator.
  Text from Slack is untrusted, so the agent's account gets no administrator
  rights.
- The bridge's API has `allow_matrix_auth: false`.
- Only `cloudflared` may connect to the pod, and only to Tuwunel's sign-in and
  the parts of the bridge's API that the Worker uses (`whoami` and `login/*`).
  matrix-mcp may connect to Tuwunel.
- Egress is limited to DNS, Slack, R2 and the Worker's hostname.
- Secrets are SOPS files. The key that decrypts backups is not in the cluster.

### Proxy

The bridge posts each change of its state to `homeserver.status_endpoint` and
repeats it until it is accepted. The proxy listens on localhost only and
forwards `POST` to one URL.

- It removes `Authorization`, which holds the bridge's `as_token`, and adds the
  two headers of the Access service token. No other container sees that token.
- It answers the bridge with an error for anything but a 2xx answer. With an
  invalid token, Access can redirect to its login page. The bridge would follow
  the redirect and could take the page as success.

### Sign-in Worker

It lives in infra. One Durable Object runs one sign-in at a time.

| Path | Who may call it |
| --- | --- |
| The bridge's reports | Only the service token of the proxy |
| `/mcp` | Only the owner, through the MCP Portal |

Each path has its own Access application, and the Worker checks the audience of
each. No path is outside Access.

1. A report of `BAD_CREDENTIALS` that a new sign-in can fix starts one. The
   owner's agent starts the first sign-in of a workspace.
2. The Worker starts the bridge's email sign-in with the address from the vault.
3. fumi hands over Slack's code. The Worker uses it only for the sign-in that it
   started, within 10 minutes and from Slack's authenticated domain. fumi offers
   the mail to the browser extension Pateat first, so that a fault here cannot
   stop the owner's own sign-ins.
4. It picks the workspace whose domain matches exactly and sends the TOTP code
   if the bridge asks for it.
5. It stops and tells the owner after a CAPTCHA, single sign-on, an unknown step
   or the same step twice. It does not try again by itself, and signs in at most
   once a day per workspace.

It never logs or returns a code, and it never sees Slack's token. Agents can
start a sign-in and read its state, nothing else.

### Service token

It reaches this cluster like
[the backup tokens of Vaultwarden](https://github.com/risu729/infra/blob/main/docs/adr/0018-nebus-r2-tokens.md):
OpenTofu creates it, a workflow in infra replaces its secret and encrypts the
new one for the cluster, and a PR adds the file here. It does not expire,
because an expired token would silently stop the reports.

### Backup

Once a day the backup container copies the bridge's SQLite database, a Tuwunel
checkpoint and the media in that order, encrypts them with a public key and
sends them to R2. Copies are kept for 7 days. If new copies stop, the last good
one must not expire.

## Changes in other repositories

| Repository | Change |
| --- | --- |
| infra | The Worker, its hostname and Access applications, the service token and its workflow, the VPC service, matrix-mcp's hostname and Portal entry, the R2 bucket and its tokens |
| [recludat](https://github.com/risu729/recludat) | Allow the Worker to read the marked logins |
| [fumi](https://github.com/risu729/fumi) | Register the Worker as a plugin after Pateat |

## Order of work

1. Test the email sign-in, the proxy, matrix-mcp and a restore with the stand-in
   for Slack. The owner paused local tests on 2026-12-27 at 04:33 UTC (13:33
   JST), so ask first.
2. Prepare the PRs in each repository.
3. Deploy, after the owner's approval.
4. Sign in to one workspace, after the owner's approval. Watch it for a few days
   before adding others.

LINE follows once Slack works.

## Open

- How the owner signs in to matrix-mcp. Tuwunel would need an OpenID Connect
  provider such as Access. Not tested.
- How often Slack asks for a CAPTCHA from this cluster's addresses.
- How the owner is told that a sign-in stopped.
- Whether the Cloudflare provider's
  [problem with existing service tokens](https://github.com/risu729/infra/blob/main/docs/deferred-adoption-options.md)
  also affects a token that it created and a workflow rotated.
