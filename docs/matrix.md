# Chat services through Matrix

Design for reading and writing the owner's messages in Slack, LINE and LinkedIn
from AI agents. The decisions and the options are in
[ADR 0004](adr/0004-slack-through-matrix.md) and
[ADR 0005](adr/0005-chat-services-share-one-way.md).
Flux applies the [manifests](../kubernetes/matrix). Slack was the first service
(owner, 2027-01-01 15:34 UTC (2027-01-02 00:34 JST)), LinkedIn and LINE followed
(owner, 2027-01-02 07:45 UTC (16:45 JST)). What is done and
what is left is under [Order of work](#order-of-work).

## Design

```text
agent -> MCP Portal -> Access -> tunnel nebus -> matrix-mcp -> Tuwunel <- bridges
                                                               (one pod)

bridge -> WARP in the pod -> tamia-exit -> tunnel tamia -> service
backup -> R2, straight from this cluster
Tuwunel -> push-filter -> WARP -> tamia-exit -> tayori -> Muse: a new message

sign-in Worker -> Workers VPC -> tunnel nebus -> bridge
  ^ bridge -> WARP -> tamia-exit: a session ended
  ^ vault (Recludat): addresses, TOTP codes, LinkedIn's password
  ^ mail (fumi): Slack's code
  ^ owner, on the Worker's page: QR code, PIN and the rest
```

### Pod

- A StatefulSet with one replica and these containers: Tuwunel, one bridge for
  each service, the [filter of the notifications](#new-messages), the
  [WARP client](#way-out-through-tamia) and [two for the backup](#backup). They
  share one 5 GB volume of the StorageClass
  [`replicated`](vaultwarden.md#piraeus-on-the-cluster), and each container sees
  only its own part. Only the one that takes snapshots and the one that restores
  a backup see all of it.
- The bridges are in Tuwunel's pod because each message passes between the two,
  and neither is useful alone. They talk over localhost in plain HTTP, so the
  text does not leave the pod. A bridge also stores
  which message in Matrix belongs to which one in the service, so both share a
  volume and one backup. In return, an update of one container restarts all of
  them. A crash restarts only its own container.
- All containers have a read-only root filesystem. All except the WARP client
  run without root and without capabilities. Each bridge has its own user ID,
  folder, registration and shared secret. The bridges start with `--no-update`,
  because the images' own start scripts need root and rewrite the configuration.
  Each bridge adds its defaults to our settings
  ([Slack](../kubernetes/matrix/config/slack.yaml),
  [LinkedIn](../kubernetes/matrix/config/linkedin.yaml),
  [LINE](../kubernetes/matrix/config/line.yaml)) in memory.
- In Slack the names of channels and people end with the workspace
  (`channel_name_template` and `displayname_template`), because two workspaces
  can have the same ones. LinkedIn's bridge adds "(LinkedIn)" to people, and
  LINE's adds nothing. A direct message takes the name of the person. Two
  people in one workspace can still share a name, so the agent instructions of
  the MCP server say to compare the member's ID then.
- Federation and registration are off. Only the owner is under each bridge's
  `permissions`, with `commands: false`. An agent uses the owner's Matrix
  account and must not sign a bridge in or out through a chat command.
- Tuwunel has `grant_admin_to_first_user = false` and no administrator. Text
  from the services is untrusted, so the agent's account gets no such rights.
  Tuwunel runs administrator commands at its start with `--execute` and at
  `SIGUSR2` without an account.
- An init container creates the owner's account and gives it the password of the
  Secret at every start. Its log level is `error`, because at `info` Tuwunel
  prints the password. It ignores errors, because it cannot create the account
  twice. If it fails for another reason, matrix-mcp cannot sign in.
- To change a Secret, merge the new file and delete the pods that use it. They
  read it only at their start. For the owner's password, delete the pod of
  Tuwunel first and then the one of matrix-mcp.
- The server name `matrix.risunosu.com` is part of every ID and cannot change
  later. It is only a name: nothing resolves it and it is not published.
- Secrets are SOPS files. Each registration and its two tokens come from the
  bridge's option `-g` with our settings, the password and the push key are
  random. Slack's are in the Secret `matrix`, the others in `matrix-linkedin`
  and `matrix-line`.
- The bridges log from `warn` on. At `info` they log every step of a sign-in, in
  LINE's case with the QR code and the PIN.

### Reports and sign-in

Nothing stands between a bridge and the [sign-in Worker](#sign-in-worker).

**Reports of the bridges.** A bridge posts each change of its state to
`homeserver.status_endpoint`, here `https://<Worker>/report/<service>`, and
repeats it until it gets a 2xx answer. It sends its `as_token` with it and can
[send nothing else](https://github.com/mautrix/go/blob/v0.34.0/bridgev2/status/bridgestate.go#L199).
The Worker knows the SHA-256 of each bridge's token and answers 401 to any
other, so one bridge cannot report for another. Access lets this path through.
It would need a header that the bridge cannot send, and so a proxy in the pod.
The hash changes together with the token.

**The sign-in API.** The bridges have no public hostname. The Worker reaches
them through
[Workers VPC](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/):
one VPC Service for each bridge names the tunnel `nebus`, the host
`matrix.matrix.svc.cluster.local` and the bridge's port. `cloudflared` gets the
destination from Cloudflare with each request. The tunnel's ingress rules, which
lead public hostnames such as matrix-mcp's to their Services, play no part.

- The pod's [policy](../kubernetes/matrix/policy.yaml) lets `cloudflared` only
  `POST` to `/_matrix/provision/v3/login/` with `start`, `step` or `cancel`.
  Cilium answers 403 to everything else, such as `logout`.
- The [connector's policy](../kubernetes/cloudflared/policy.yaml) lists the same
  ports for the way out. Without it, a connection to a new bridge times out.
- Each bridge accepts one shared secret of its own, because `allow_matrix_auth`
  is false. Other Workers of the account that may use the tunnel could reach the
  port too, but not without the secret.
- Cilium's proxy
  [repeats a request](../omni/cilium/cilium.yaml) that the bridge answers with a
  5xx status up to three times. For a step this is harmless, because the bridge
  [remembers how a sign-in failed](https://github.com/mautrix/go/blob/v0.34.0/bridgev2/matrix/provisioninglogin.go#L779)
  and gives the same answer again.
- A workflow in infra creates the secrets, stores them in the Worker and prints
  them encrypted for this cluster. They never enter OpenTofu's state. To rotate
  one, run the workflow again, merge the new file and delete the pod. Sign-ins
  fail in between.

### New messages

Tuwunel tells [tayori](https://github.com/risu729/tayori) about every new
message at once, and tayori passes it on to Muse (owner, 2027-01-01 15:34 UTC
(2027-01-02 00:34 JST)). It is a
[pusher](https://spec.matrix.org/latest/client-server-api/#push-notifications)
of the owner's account with the format `event_id_only`: the request holds the
IDs of the room and the event, not the text. tayori knows the sender by the
`pushkey` in the request, a random secret. Access is not in front of that path,
because Tuwunel cannot add a header. The agent reads the message through
matrix-mcp.

- [matrix-mcp's start script](../kubernetes/matrix/config/sign_in_matrix_mcp.py)
  sets the pusher at each start, because Tuwunel removes it together with the
  device that set it.
- Every new message counts, in every channel, also Slack's notes about a huddle.
  Edits and reactions do not. What the owner writes in Slack's own app counts
  too, because the bridge shows it under the name of the Slack account.
- If tayori does not answer, for example while tamia restarts, Tuwunel tries
  again after 10 seconds and then at most every 5 minutes, and the other
  notifications wait as well.
- Only messages of the last 24 hours go out. Tuwunel notifies for each old
  message of a history like for a new one, and a bridge can fetch a history at
  any start. On 2027-01-02 at 08:46 UTC (17:46 JST) that sent 159 old messages:
  two channels had got no history at the sign-in. The owner wants the whole
  history in Matrix and the filter in front of Muse (2027-01-02 08:59 UTC (17:59
  JST)). So Tuwunel tells only the container
  [`push-filter`](../kubernetes/matrix/config/filter_pushes.py) in its own pod.
  It reads the event as a bridge's bot, drops old messages and invitations, and
  passes the rest on unchanged. If tayori or Tuwunel does not answer, it says so
  to Tuwunel, which tries again. After an outage of more than a day the messages
  of its first hours do not notify any more. What it cannot read passes. Until
  the fix after 2027-01-02 10:14 UTC (19:14 JST) that was every message: it did
  not name the bot, and without a name a token stands for a user who is in no
  room. An import of LinkedIn chats then sent 74 old messages.
- Tuwunel refuses to notify a private address. Its
  [settings](../kubernetes/matrix/config/tuwunel.toml) therefore repeat its
  default list without `127.0.0.0/8`.
- `PUSH_PAUSED` in [`matrix-mcp.yaml`](../kubernetes/matrix/matrix-mcp.yaml)
  names services without any notification, separated by spaces. The start script
  adds a push rule for each that keeps every message of that service's users
  quiet, also new ones.

### Deleted messages

Tuwunel has `disable_local = true` under `rooms.redaction` and refuses every
deletion (owner, 2027-01-01 15:25 UTC (2027-01-02 00:25 JST)). If somebody
unsends a message in LINE or deletes one in Slack, the bridge asks Tuwunel to
delete it, gets 403, and the message stays.

- This covers reactions as well. A removed one stays, and a changed one appears
  beside the old one.
- Agents cannot unsend a message. The owner does that in the service's own app.
- What was unsent before the bridge read it is not there.
- An edit arrives as a new event, and agents see the new text. Slack edits a
  message instead of deleting it if it has replies.

### Way out through tamia

The services see the address of the owner's home and not one of a cloud
provider.

- The container `warp` runs the ordinary
  [Cloudflare One Client](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/)
  (WARP). It sets up a network interface for the pod, so the other containers
  need no setting, and programs that ignore proxy settings are covered too.
- It is a device of its own on the virtual network `tamia-exit`, whose only
  IPv4 route leads to tunnel `tamia`. The `cloudflared` there opens the
  connections to the internet, and
  [tamia's firewall](tamia.md#the-connectors-firewall) keeps it from the home
  network. Nothing is added on tamia.
- TLS runs from the bridge to the service and is not opened on the way, as long
  as TLS decryption in Gateway is off for this device. Today it is off for the
  account. Gateway's log holds the names and addresses, not the contents.
- It carries everything that the pod sends outside the cluster except the
  backup, also the reports and the notifications. While tamia is down, a bridge
  repeats its reports.
- **The backup must not go through tamia** (owner, 2027-01-01 15:10 UTC
  (2027-01-02 00:10 JST)). The device's profile excludes R2's hostname from the
  tunnel
  ([Split Tunnels by domain](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/configure/route-traffic/split-tunnels/#domain-based-split-tunnels)),
  so it leaves this cluster directly, whatever address the name has. A
  Gateway network rule blocks that hostname for this device. If the exclusion is
  ever missing, the backup fails instead of going through tamia. DNS still goes
  through the client, so without WARP there is no backup, and the next one makes
  up for it.
- The pod's [policy](#network) allows only the WARP client's own connections and
  R2. If WARP or tamia is down, the bridges are offline and connect again later.
  They do not fall back to this cluster's address, because a change of address
  may look suspicious.
- A Gateway network rule refuses this device any name in the TLS handshake but
  the ones below, the Worker and tayori, and everything that is not TLS on port
  443. This stops mistakes and unexpected connections, but not a bridge that is
  taken over: it can write an allowed name into the handshake and connect to any
  address, through tamia or, with R2's name, from this cluster.
- IPv6 must stay out of the tunnel, because on `tamia-exit` it leaves through
  [another machine](exit.md). The device's profile excludes `::/0`, and the
  pod's policy then drops it.
- The client also answers the pod's DNS, which the exclusion by name needs. It
  listens on `127.0.2.2` and `127.0.2.3`, and the pod has `dnsPolicy: None` with
  these two addresses. It asks Gateway inside the tunnel.
- The client itself must find `risu729.cloudflareaccess.com` for its first
  registration, when it cannot answer yet. Only its container therefore gets
  [a `resolv.conf`](../kubernetes/matrix/config/warp-resolv.conf) with the
  cluster's DNS, and the policy answers only for that name. Once connected, the
  client writes its own addresses into that file, so it has to be writable.
- The registration stays on the volume, in a folder that is not backed up. A new
  volume adds a new device. Remove the old one in Cloudflare then.
- The client writes detailed logs with names and addresses to the same folder,
  [at most 4 files of 10 MB](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/troubleshooting/diagnostic-logs/)
  for each of about ten logs. They do not go to the log of the container.

| Service | Names |
| --- | --- |
| Slack | `slack.com`, `*.slack.com`, `*.slack-edge.com` |
| LinkedIn | `linkedin.com`, `*.linkedin.com`, `licdn.com`, `*.licdn.com` |
| LINE | `line-apps.com`, `*.line-apps.com`, `line-scdn.net`, `*.line-scdn.net`, `line-cdn.net`, `*.line-cdn.net` |

LinkedIn's and LINE's names were read in the source code of the bridges. Both
services can name another host for a picture, which Gateway then refuses.
Its log shows the name.

Setting up an interface needs `NET_ADMIN`, `NET_RAW`, root and the node's device
`/dev/net/tun`. Pod Security Admission forbids them at the level Restricted, and
all but root at Baseline, and knows no exception for one container. The
namespace therefore has the level Privileged, and an
[admission policy](../kubernetes/matrix/admission.yaml) repeats the rules of
Restricted for every container but `warp`. The manifest gives `warp` these four
things and its own Secret. The capabilities count only inside the pod's own
network.

The container starts first and the others wait until it is connected. After a
later loss of the connection they keep running.

Its Secret holds this file:

```xml
<dict>
  <key>organization</key><string>risu729</string>
  <key>auth_client_id</key><string>(Client ID of the service token)</string>
  <key>auth_client_secret</key><string>(its secret)</string>
  <key>auto_connect</key><integer>1</integer>
  <key>onboarding</key><false/>
  <key>service_mode</key><string>warp</string>
</dict>
```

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
- [What agents cannot do](matrix-limits.md), such as blocking a person or seeing
  a picture, is mostly a missing tool.
- One replica with `strategy: Recreate`, because a new pod signs the old one
  out. After Tuwunel is restored from a backup, replace the pod.
- Tuwunel allows an account five sign-ins at once and then one about every five
  and a half minutes. Only many new pods in a row would reach that.

### Network

A policy covers a whole pod, so every container in the pod can reach what one of
them needs. Separate mounts protect the secrets.

| From | To |
| --- | --- |
| `cloudflared` | The bridges' ports, only the [paths of a sign-in](#reports-and-sign-in), and matrix-mcp |
| matrix-mcp | Tuwunel, the certificates of Access |
| The node | Health checks |
| The pod | R2, and the [WARP client's own connections](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/deployment/firewall/): the tunnel, the API for devices and the team's sign-in |

The policy sees only the tunnel, not what is inside. Gateway limits that
([way out](#way-out-through-tamia)). For R2 and the team's sign-in the policy
compares the name in the TLS handshake. Many customers of Cloudflare share the
addresses of the second, and it cannot know those of the first, because the
client resolves that name inside the tunnel.

### Sign-in Worker

It lives in infra. One Durable Object runs one sign-in at a time.

| Path | Access application | Who may call it |
| --- | --- | --- |
| The whole hostname, for `/mcp` | One with Managed OAuth | Only the owner, through the MCP Portal |
| `/report/<service>` | A second one for `/report` that lets everyone through | Only the bridge of this service, by the hash of its `as_token` |
| `/page` | A third one, without Managed OAuth | Only the owner's browser |

The page needs its own application. With the one of `/mcp`, an agent that has
the owner's permission for the tools could open the page and read a QR code.

For `/mcp` and `/page` the Worker checks the signature, issuer and audience of
Access's JWT and requires the owner's identity. A form must come from the page
itself.
`workers.dev` and preview URLs are off.

It accepts every valid report, stores it and only then answers 2xx, because the
bridge does not repeat a report after that. Before the first sign-in the bridge
reports `UNCONFIGURED` and
[does not finish starting](https://github.com/mautrix/go/blob/2c867a2/bridgev2/bridge.go#L449)
until it gets a 2xx.

1. A report of `BAD_CREDENTIALS` with `user_action: RELOGIN` starts a sign-in to
   Slack or LinkedIn. For LINE the owner gets a mail with a link to the page,
   where one button starts it. With `RESTART`, the account or the workspace is
   closed and a sign-in cannot help. The owner or an agent starts the first
   sign-in of an account.
2. The Worker takes the steps as the bridge returns them. For each service it
   knows which fields the vault or a mail fills in:
   - Slack: the address and the TOTP code from the vault, the code from fumi,
     and the workspace whose domain matches exactly. If the address has only one
     workspace, the bridge signs in to it without asking, so the Worker also
     compares the team ID in the result.
   - LinkedIn: the address, the password and the TOTP code from the vault.
   - LINE: nothing.
3. fumi hands over Slack's code. The Worker uses it only for the sign-in that it
   started, within 10 minutes and from Slack's authenticated domain. fumi offers
   the mail to the browser extension Pateat first, so that a fault here cannot
   stop the owner's own sign-ins.
4. Any other step goes to the page: another field, LINE's QR code and PIN, or
   the approval in LinkedIn's app. If the sign-in did not start there, the owner
   gets a mail.
5. Slack asks for a CAPTCHA before it sends the code. The owner solves it on
   Slack's own page with the help of the Worker's page (owner, 2027-01-02 05:28
   UTC (14:28 JST)). The rest goes on by itself.
6. It stops with the reason after single sign-on, a step that wants a browser's
   cookies, a password that the vault does not fill in, or the same
   automatic step twice. It does not try again by itself. A sign-in that the
   owner did not start on the page is possible once a day for each account.

While the bridge waits for the phone, its answer can take minutes, and
Cloudflare's proxy cuts a request after
[125 seconds](https://developers.cloudflare.com/fundamentals/reference/connection-limits/).
The Worker therefore ends the request after 100 seconds and sends it again with
the same `txn_id`. The bridge
[takes that as the same wait](https://github.com/mautrix/go/blob/v0.34.0/bridgev2/matrix/provisioninglogin.go#L649).

It never logs a code, a password, a QR code or a PIN, or gives one to an agent,
and it never sees a service's own token. Agents can start a sign-in and read its
state, nothing else.

### Service token

The WARP client registers with one. It reaches this cluster like
[the backup tokens of Vaultwarden](https://github.com/risu729/infra/blob/main/docs/adr/0018-nebus-r2-tokens.md):
OpenTofu creates it, a workflow in infra replaces its secret and encrypts the
new one for the cluster, and a PR adds the file here. It does not expire,
because a new volume could not register with an expired one. For the same
reason, Access's setting that disables unused service tokens stays off.

- After the PR is merged, delete the pod so that it reads the new secret.
- The first rotation ends the old secret at once, because that one is in
  OpenTofu's state. Later ones can keep the old secret valid for a while.
- After a rotation, change none of the token's settings in OpenTofu. The
  provider would send the old `client_secret_version` again, and what Cloudflare
  does then is not documented. A plan must show no change after the creation and
  after the first rotation.

### Backup

Once a day a copy goes to R2, encrypted by rclone. The key is a SOPS file, so a
restore needs only this repository, the [recovery key](bootstrap.md) of SOPS and
the bucket. The owner approved the encryption and the numbers below on
2027-01-01 at 15:25 UTC (2027-01-02 00:25 JST).

1. [`snapshot.py`](../kubernetes/matrix/config/snapshot.py) copies the SQLite
   database of every bridge, a Tuwunel checkpoint and the media, in that order,
   into a folder of the volume. Tuwunel's files are hard links. They take space
   only for what Tuwunel replaces or deletes until the next day.
   - The order matters. A message that arrives during a backup appears twice in
     Matrix after a restore. In the opposite order it could be missing. Messages
     that arrived after the backup are fetched from Slack again, by default up
     to 500 in each chat.
   - If one bridge has not opened its database, there is no snapshot.
     A stopped bridge therefore also stops the backup of the others, and the
     monitor below reports it after 26 hours.
     `check-matrix.js` compares the list of bridges in the script with the
     containers. The folder of a bridge that was removed stays on the volume and
     is not copied.
   - `SIGUSR2` makes Tuwunel write the checkpoint. The container that sends it
     needs `shareProcessNamespace` and the same user ID as Tuwunel, so these two
     can read each other's secrets. The others have user IDs of their own.
2. [`upload.sh`](../kubernetes/matrix/config/upload.sh) sends the folder as one
   encrypted file, reads it back and compares it. Only then it adds a file with
   the checksum, which marks the copy as good.
   - Each file has a new name, because the bucket's lock refuses to overwrite or
     delete a file for 3 days.
   - It keeps the newest 3 good copies, however old they are, and everything
     from the last 4 days. If new copies stop, the last good one does not
     expire. The bucket has no lifecycle rule for the same reason.
   - Each copy holds all messages so far, so older copies add no messages. They
     only help if the data was damaged before the newest copy was made.

A [monitor](https://developers.cloudflare.com/notifications/monitors/) in infra
sends the owner mail when no checksum file arrived for 26 hours, as for
[Vaultwarden](vaultwarden.md#alert). Cloudflare records the operations on the
bucket with their object names, so the pod sends no extra sign. This covers a
failed snapshot, a failed upload and a pod that does not run.

#### Restore

If the volume is empty but R2 has a copy, the pod does not start. Otherwise new
copies would replace the good ones after four days. Decide in a PR:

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

### Images

Renovate opens a PR for each new image, and the
[daily review](delivery.md) merges it. Most images come from their projects. A
merge restarts the whole pod, for about a minute.

Nobody publishes the LINE bridge for arm64, so
[a workflow](../.github/workflows/matrix-line.yml) builds
`ghcr.io/risu729/matrix-line` from the project's own
[Dockerfile](https://github.com/beeper/line/blob/79f9254/Dockerfile) and a
pinned commit (owner, 2027-01-02 07:49 UTC (16:49 JST)):

1. Renovate moves the commit in the workflow to the newest one of `main`,
   because the newest release, of May 2026, is far behind it. This merges by
   itself if the image builds and the binary runs.
2. The merge builds the image again and pushes it. Nothing in the cluster
   changes yet.
3. Renovate opens a PR with the new digest. The image's label
   `org.opencontainers.image.revision` names the commit, so the review can read
   what changed in the bridge.

The image also holds Alpine packages such as FFmpeg, which opens files that
others send. They are updated with each build. If the project stands still, run
the workflow by hand to get newer ones.

### CPU and memory

Measured in the [trial](matrix-slack-trial.md#second-trial) on x86, not on this
cluster:

| Container | Idle | Loading 2 workspaces | Memory |
| --- | --- | --- | --- |
| Tuwunel | 2m | All it gets, 1 core | 46 MiB idle, 166 MiB loading |
| mautrix-slack | under 1m | 0.3 core | 15 MiB idle, 56 MiB loading |
| WARP client | 0.35%, not connected | not measured | about 60 MiB, not connected |
| Snapshot | under 1m | not measured | 9 MiB |
| Upload | under 1m | not measured | under 1 MiB idle |
| matrix-mcp | 2m | not measured | about 100 MiB |
| mautrix-linkedin | under 1m, not signed in | not measured | 8 MiB, not signed in |
| LINE bridge | under 1m, not signed in | not measured | 11 MiB, not signed in |

The last two were measured on 2027-01-02. LINE's bridge converts pictures and
sound with FFmpeg, so it may use more memory than the others. The pod requests
45m and matrix-mcp 10m, and both prefer `nebus-1`. Loading a
workspace is slow with little CPU, but it happens once. While `nebus-1` is down,
[25m are free on `nebus-3`](arc.md) beside a runner, so the pod may have to wait
for a node.

### From infra

| Made in infra | Used here as |
| --- | --- |
| The bucket and its token | `nebus-matrix-backup-write` with `access-key-id` and `secret-access-key` |
| The service token for the WARP client | `nebus-matrix-warp` with `mdm.xml`, as shown [above](#way-out-through-tamia) |
| The shared secrets of the sign-in API | `nebus-matrix-sign-in` with `slack-shared-secret`, `nebus-matrix-sign-in-linkedin` with `linkedin-shared-secret`, `nebus-matrix-sign-in-line` with `line-shared-secret` |
| A policy for the service token on the Access application for enrolling devices, a device profile and a Gateway network rule | The [WARP client](https://github.com/risu729/infra/blob/main/cloudflare/network-matrix.tf) |
| The Worker, its hostname and a VPC Service for each bridge | `aikagi.takuk.me` in each bridge's settings, and the ports 29335 (Slack), 29341 (LinkedIn) and 29322 (LINE) of the Service `matrix` |
| matrix-mcp's hostname and Access application | `ACCESS_AUDIENCE` in `matrix-mcp.yaml` |

In the other direction, the Worker's configuration has the SHA-256 of each
bridge's `as_token`, `as-token` in its SOPS file. tayori has the one of
`push-key`. Workflows in infra
[replace these Secrets](https://github.com/risu729/infra/blob/main/docs/token-management.md#replace-a-secret-of-the-chat-bridges).

### Another service

A service gets its own container, settings file, port, registration, `as_token`,
shared secret and folder under `bridge`, an entry in `snapshot.py`, its token in
`push-filter`, its port in the Service and both network policies, a VPC Service,
an entry in the Worker's configuration, its names in the Gateway rule, and more
in the quota. What it needs from the vault or from fumi is released there.
matrix-mcp and the page stay as they are.

LINE runs [an image of our own](#images) with `network.qr_login: true`, which
adds the sign-in by QR code. The bridge still offers email and password, also
when LINE ends a QR sign-in, and would store both without encryption. The Worker
refuses every field for a password there.

## Changes in other repositories

| Repository | Change |
| --- | --- |
| infra | The Worker, its hostname and Access applications, the WARP client's enrollment policy, device profile and Gateway rules, the service token and the shared secrets with their workflows, the VPC Services, matrix-mcp's hostname, Access application and Portal entry, the R2 bucket, its tokens and the monitor |
| tayori | An entrance for Tuwunel's notifications that checks the `pushkey` and passes them to Muse |
| [recludat](https://github.com/risu729/recludat) | Allow the Worker to read the marked logins. LinkedIn's need a binding of their own that includes the password |
| [fumi](https://github.com/risu729/fumi) | Register the Worker as a plugin after Pateat |

### Permissions that the owner must approve

- infra's token needs `Connectivity Directory Admin` to create
  the VPC service, and its plan token `Connectivity Directory Read`. Admin
  covers every tunnel of the account.
- infra's token needs access to the new Worker, whose name the owner approves.
- A separate permission to edit service tokens is probably not needed.
  Cloudflare's API accepts `Zero Trust Write`, which infra's token has. This was
  not tried.

## Order of work

infra took this over (owner, 2026-12-28 02:27 UTC (11:27 JST)). The owner
approved the deployment for Slack on 2027-01-01 at 15:34 UTC (2027-01-02 00:34
JST).

1. Done: the PRs in each repository, and infra's part with the Portal entries.
2. Done on 2027-01-01 at 18:25 UTC (2027-01-02 03:25 JST): the pods, with an
   empty `PUSH_URL`.
3. [Checked](#first-start) without any account: the WARP client and the way of
   the backup. Still to see are the address that Slack shows for the session,
   and what happens when tamia is down.
4. Done on 2027-01-02, from 05:54 UTC (14:54 JST) on: the sign-ins to Slack with
   the logins from the vault. In the first workspace reading, receiving and
   pictures work, and a message, an edit and a reaction were sent without an
   error.
5. Done after the first import of the history: new messages go to Muse through
   tayori. On 2027-01-02 from 08:45 UTC (17:45 JST) on tayori took them all.
6. Done: the sign-ins to LinkedIn and LINE, which the owner asked for on
   2027-01-02 at 07:45 UTC (16:45 JST). LinkedIn took the saved password and
   wanted one confirmation by the owner, at 08:54 UTC (17:54 JST). LINE followed
   at 08:55 UTC with the QR code on the Worker's page.
7. Done: the [filter](#new-messages). After its first start `PUSH_PAUSED` was
   emptied, so that all three services notify.
8. Done: the [longer history](matrix-limits.md#limits-of-what-works) of LINE and
   LinkedIn, on 2027-01-02 at 10:14 UTC (19:14 JST). Three LINE chats had
   reached the earlier limit of 50 messages and got new rooms. LinkedIn's rooms
   stayed, and its older chats came in. matrix-mcp's start script leaves the
   three old rooms with the owner's account.

### First start

Seen in Cloudflare between 18:25 and 18:29 UTC (03:25 and 03:29 JST), about a
minute after the merge:

- The WARP client registered by itself with MASQUE and got the profile meant for
  it. Every connection in Gateway's log left through a tunnel on `tamia-exit`,
  and none used IPv6.
- Gateway's rule applied to this device alone. It refused DNS to `1.1.1.1` and
  `1.0.0.1`, `risunosu.com`, and time servers of Cloudflare, which are asked
  about six times a minute. What asks them is not known.
  `www.cloudflarestatus.com` passed under a rule that is not ours.
- The first backup arrived in R2 at 18:27 UTC (03:27 JST). Gateway's
  network log has no connection for it, and the rule would have refused one, so
  it did not go through tamia.

In the [Flux check](flux.md#installation-and-verification) matrix-mcp had failed
to sign in three times before Tuwunel was up, and was ready soon after.

## Open

- Whether Slack always asks for a CAPTCHA. It did at the first two sign-ins on
  2027-01-02.
- How long connections through WARP and tamia stay open, and how much memory the
  client needs then.
- Which codes LinkedIn asks the bridge for.
- Whether the owner can sign in to LINE with the phone alone, without a second
  screen for the QR code.
- How much memory the bridges for LINE and LinkedIn need once signed in.
- How full the 5 GB volume gets with a snapshot on it.
- After a power loss, the bridge may remember a message that Tuwunel lost,
  because neither writes every change to the disk at once. That message would
  stay missing in Matrix.
- `slack-imgs.com` is not among the allowed names, so pictures that apps show
  inside their messages may be missing. The same goes for profile pictures at
  `gravatar.com`.
- Whether LINE and LinkedIn continue after a restore. Their bridges replace
  their tokens and cookies from time to time, and the copy may hold old ones.
- The bridge reports a sign-out when its connection to Slack is refused. While
  the connection stays open, refused API calls alone produce no report.
