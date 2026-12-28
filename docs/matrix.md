# Slack through Matrix

Design for reading and writing the owner's Slack messages from AI agents. The
decision and the options are in [ADR 0004](adr/0004-slack-through-matrix.md).
**Nothing here is deployed.** The [manifests](../kubernetes/matrix) are ready
except for [what infra creates](#before-deployment), and Flux does not use them
yet.

## Design

```text
agent -> MCP Portal -> Access -> tunnel nebus -> matrix-mcp -> Tuwunel <- mautrix-slack <-> Slack
                                                               (one pod)

sign-in Worker -> Workers VPC -> tunnel nebus -> proxy in the pod -> mautrix-slack
  ^ mautrix-slack -> proxy in the pod -> Access: a session ended
  ^ vault (Recludat): email address and TOTP code
  ^ mail (fumi): Slack's code
```

### Pod

- A StatefulSet with one replica and five containers: Tuwunel, mautrix-slack,
  the proxy and [two for the backup](#backup). They share one 5 GB volume of the
  StorageClass [`replicated`](vaultwarden.md#piraeus-on-the-cluster), and each
  container sees only its own part. Only the one that takes snapshots sees all
  of it.
- All containers run without root, without capabilities and with a read-only
  root filesystem. The bridge starts with `--no-update`, because the image's own
  start script needs root and rewrites the configuration. The bridge adds its
  defaults to [our settings](../kubernetes/matrix/config/slack.yaml) in memory.
- The names of channels and people end with the workspace
  (`channel_name_template` and `displayname_template`), because two workspaces
  can have the same ones. A direct message takes the name of the person. Two
  people in one workspace can still share a name, so the agent instructions of
  the MCP server say to compare the member's ID then.
- Tuwunel and the bridge talk over localhost. The bridge's port is not open to
  other pods.
- Federation and registration are off. Only the owner is under the bridge's
  `permissions`, with `commands: false`. An agent uses the owner's Matrix
  account and must not sign the bridge in or out through a chat command.
- Tuwunel has `grant_admin_to_first_user = false` and no administrator. Text
  from Slack is untrusted, so the agent's account gets no such rights. Tuwunel
  runs administrator commands at its start with `--execute` and at `SIGUSR2`
  without an account.
- An init container creates the owner's account and gives it the password of the
  Secret at every start. Its log level is `error`, because at `info` Tuwunel
  prints the password. It ignores errors, because it cannot create the account
  twice. If it fails for another reason, matrix-mcp cannot sign in.
- To change a Secret, merge the new file and delete the pods that use it. They
  read it only at their start. For the owner's password, delete the pod of
  Tuwunel first and then the one of matrix-mcp.
- The server name `matrix.risunosu.com` is part of every ID and cannot change
  later. It is only a name: nothing resolves it and it is not published.
- Secrets are SOPS files.

### Proxy

[Caddy](https://caddyserver.com/) with a
[configuration file](../kubernetes/matrix/config/Caddyfile) and no code of our
own. It has two jobs.

**Reports of the bridge.** The bridge posts each change of its state to
`homeserver.status_endpoint` and repeats it until it is accepted. Caddy listens
for it on localhost and forwards `POST` to one URL of the Worker.

- It removes `Authorization`, which holds the bridge's `as_token`, and adds the
  two headers of the Access service token. Only this container mounts that
  token.
- It answers the bridge with 502 for anything but a 2xx answer. The bridge
  follows redirects, and in the trial it took Access's login page as success.

**The sign-in API.** Caddy passes only `/_matrix/provision/v3/whoami` and
`/_matrix/provision/v3/login/*` to the bridge and answers 404 for the rest, such
as `logout`. This is the only port of the bridge that `cloudflared` may reach.

The API accepts one shared secret, because `allow_matrix_auth` is false. It is
also the only lock on this path: Access does not cover Workers VPC, and other
Workers of the account that may use this tunnel could reach the port. A workflow
in infra creates the secret, stores it in the Worker and prints it encrypted for
this cluster. It never enters OpenTofu's state. To rotate it, run the workflow
again, merge the new file and delete the pod. Sign-ins fail in between.

### matrix-mcp

It runs as its own Deployment, because it takes requests from outside. A
[short script](../kubernetes/matrix/config/serve_matrix_mcp.py) serves its tools
over HTTP for the owner's Matrix account alone and accepts only requests with a
valid Access JWT for its application.

- Its whole hostname is behind Access with Managed OAuth, like the owner's other
  MCP servers. The Portal signs in to Access, not to matrix-mcp.
- Its own HTTP mode is not used as it is. That mode signs in through the Matrix
  server, so Tuwunel would need a public hostname and an OpenID Connect
  provider, and matrix-mcp's endpoints could not be behind Access. It worked in
  the trial.
- The script takes only the tools of that mode. Those of matrix-mcp's local mode
  give each room a short number, and two calls at the same time can
  [give two rooms the same one](matrix-slack-trial.md#matrix-mcp). A message
  could then go to the wrong person.
- An init container
  [signs in](../kubernetes/matrix/config/sign_in_matrix_mcp.py) and leaves the
  token on a volume in memory. Only this container mounts the password, which
  can also remove devices. It signs out the devices of earlier starts, because
  their tokens never expire.
- One replica with `strategy: Recreate`, because a new pod signs the old one
  out. After Tuwunel is restored from a backup, replace the pod.
- Tuwunel allows an account five sign-ins at once and then one about every five
  and a half minutes. Only many new pods in a row would reach that.

### Network

A policy covers a whole pod, so every container in the pod can reach what one of
them needs. Separate mounts protect the secrets.

| From | To |
| --- | --- |
| `cloudflared` | Caddy's port for the sign-in API, matrix-mcp |
| matrix-mcp | Tuwunel, the certificates of Access |
| The node | Health checks |
| The pod | DNS, the Worker's hostname, R2, `slack.com`, `*.slack.com`, `*.slack-edge.com` |

Many customers share Cloudflare's addresses, so a rule by name alone does not
limit traffic to the Worker. Cilium's `serverNames` can narrow it.

### Sign-in Worker

It lives in infra. One Durable Object runs one sign-in at a time.

| Path | Access application | Who may call it |
| --- | --- | --- |
| The whole hostname, for `/mcp` | One with Managed OAuth | Only the owner, through the MCP Portal |
| The bridge's reports | A second one for this path, which answers 401 instead of redirecting | Only the proxy's service token |

The Worker checks the signature, issuer and audience on both. For reports it
also compares `common_name` with the token's Client ID, and for `/mcp` it
requires the owner's identity. `workers.dev` and preview URLs are off.

It accepts every valid report, stores it and only then answers 2xx, because the
bridge does not repeat a report after that. Before the first sign-in the bridge
reports `UNCONFIGURED` and
[does not finish starting](https://github.com/mautrix/go/blob/2c867a2/bridgev2/bridge.go#L449)
until it gets a 2xx.

1. A report of `BAD_CREDENTIALS` with `user_action: RELOGIN` starts a sign-in.
   With `RESTART`, the account or the workspace is closed and a sign-in cannot
   help. The owner's agent starts the first sign-in of a workspace.
2. The Worker starts the bridge's email sign-in with the address from the vault.
3. fumi hands over Slack's code. The Worker uses it only for the sign-in that it
   started, within 10 minutes and from Slack's authenticated domain. fumi offers
   the mail to the browser extension Pateat first, so that a fault here cannot
   stop the owner's own sign-ins.
4. It picks the workspace whose domain matches exactly and sends the TOTP code
   if the bridge asks for it. If the address has only one workspace, the bridge
   signs in to it without asking, so the Worker also compares the team ID in the
   result.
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
because an expired token would silently stop the reports. For the same reason,
Access's setting that disables unused service tokens stays off.

- After the PR is merged, delete the pod so that the proxy reads the new secret.
  The bridge repeats its reports until then.
- The first rotation ends the old secret at once, because that one is in
  OpenTofu's state. Later ones can keep the old secret valid for a while.
- After a rotation, change none of the token's settings in OpenTofu. The
  provider would send the old `client_secret_version` again, and what Cloudflare
  does then is not documented. A plan must show no change after the creation and
  after the first rotation.

### Backup

Once a day a copy goes to R2, encrypted by rclone. The key is a SOPS file, so a
restore needs only this repository, the [recovery key](bootstrap.md) of SOPS and
the bucket. The encryption and the 7 days below are proposals that the owner has
not approved yet.

1. [`snapshot.py`](../kubernetes/matrix/config/snapshot.py) copies the bridge's
   SQLite database, a Tuwunel checkpoint and the media, in that order, into a
   folder of the volume. Tuwunel's files are hard links. They take space only
   for what Tuwunel replaces or deletes until the next day.
   - The order matters. A message that arrives during a backup appears twice in
     Matrix after a restore. In the opposite order it could be missing. Messages
     that arrived after the backup are fetched from Slack again, by default up
     to 500 in each chat.
   - `SIGUSR2` makes Tuwunel write the checkpoint. The container that sends it
     needs `shareProcessNamespace` and the same user ID as Tuwunel, so these two
     can read each other's secrets. The others have user IDs of their own.
2. [`upload.sh`](../kubernetes/matrix/config/upload.sh) sends the folder as one
   encrypted file, reads it back and compares it. Only then it adds a file with
   the checksum, which marks the copy as good.
   - Each file has a new name, because the bucket's lock refuses to overwrite or
     delete a file for 7 days.
   - It keeps the newest 7 good copies, however old they are. If new copies
     stop, the last good one does not expire. The bucket has no lifecycle rule
     for the same reason.

#### Restore

If the volume is empty but R2 has a copy, the pod does not start. Otherwise new
copies would replace the good ones after a week. Decide in a PR:

1. Set `RESTORE` in [`rclone.env`](../kubernetes/matrix/config/rclone.env) to
   the name of the newest `.tar` file that has a `.sha256` beside it. The names
   show the time of the snapshot and of the upload. To start without a copy, set
   it to `empty`.
2. The pod brings the file back, checks it and starts. The Slack sessions
   continue without a new sign-in.
3. Delete the pod of matrix-mcp, because its token is newer than the copy.
4. Set `RESTORE` to nothing again. A leftover `empty` would hide the next loss.

An existing volume is never overwritten. To go back to an older copy, delete the
claim first.

### CPU and memory

Measured in the [trial](matrix-slack-trial.md#second-trial) on x86, not on this
cluster:

| Container | Idle | Loading 2 workspaces | Memory |
| --- | --- | --- | --- |
| Tuwunel | 2m | All it gets, 1 core | 46 MiB idle, 166 MiB loading |
| mautrix-slack | under 1m | 0.3 core | 15 MiB idle, 56 MiB loading |
| Caddy | under 1m | under 1m | 11 MiB |
| Snapshot | under 1m | not measured | 9 MiB |
| Upload | under 1m | not measured | under 1 MiB idle |
| matrix-mcp | 2m | not measured | about 100 MiB |

The pod requests 30m and matrix-mcp 10m, and both prefer `nebus-1`. Loading a
workspace is slow with little CPU, but it happens once. While `nebus-1` is down,
[25m are free on `nebus-3`](arc.md) beside a runner, so the pod may have to wait
for a node.

### Before deployment

[`check-matrix.js`](../.github/scripts/check-matrix.js) fails if Flux or Omni
would deploy the manifests. These come from infra first:

| Missing | Used as |
| --- | --- |
| The bucket and its token | `nebus-matrix-backup-write` with `access-key-id` and `secret-access-key` |
| The service token for reports | `nebus-matrix-report` with `client-id` and `client-secret` |
| The shared secret of the sign-in API | `nebus-matrix-sign-in` with `shared-secret` |
| The Worker's hostname | `aikagi.takuk.me` is a placeholder in `server.yaml` and `policy.yaml` |
| The audience tag of matrix-mcp's Access application | `ACCESS_AUDIENCE` in `matrix-mcp.yaml` |

The PR that deploys them adds the Flux Kustomization and one egress rule for
each of the two ports to
[cloudflared's policy](../kubernetes/cloudflared/policy.yaml).

## Changes in other repositories

| Repository | Change |
| --- | --- |
| infra | The Worker, its hostname and Access applications, the service token and the shared secret with their workflows, the VPC service, matrix-mcp's hostname, Access application and Portal entry, the R2 bucket and its tokens |
| [recludat](https://github.com/risu729/recludat) | Allow the Worker to read the marked logins |
| [fumi](https://github.com/risu729/fumi) | Register the Worker as a plugin after Pateat |

### Permissions that the owner must approve

- infra's token needs `Connectivity Directory Admin` to create the VPC service,
  and its plan token `Connectivity Directory Read`. Admin covers every tunnel of
  the account.
- infra's token needs access to the new Worker, whose name the owner approves.
- A separate permission to edit service tokens is probably not needed.
  Cloudflare's API accepts `Zero Trust Write`, which infra's token has. This was
  not tried.

## Order of work

infra takes this over (owner, 2026-12-28 02:27 UTC (11:27 JST)), once the design
and the trial results are merged.

1. Prepare the PRs in each repository.
2. Deploy, after the owner's approval. The Worker, Access and the service token
   come before the pod, because the bridge waits for them.
3. Sign in to one workspace, after the owner's approval. Watch it for a few days
   before adding others.

LINE follows once Slack works.

## Open

- How often Slack asks for a CAPTCHA from this cluster's addresses.
- How the owner is told that a sign-in stopped.
- How full the 5 GB volume gets with a snapshot on it.
- After a power loss, the bridge may remember a message that Tuwunel lost,
  because neither writes every change to the disk at once. That message would
  stay missing in Matrix.
- The policy does not allow `slack-imgs.com`, so pictures that apps show inside
  their messages may be missing.
- Whether rclone's encryption and 7 days are right for the backup.
- How the owner is told that backups stopped.
- The bridge reports a sign-out when its connection to Slack is refused. While
  the connection stays open, refused API calls alone produce no report.
