# Slack bridge trial without Slack

Run on 2026-12-26 in a cloud container with 4 CPU cores and 15 GiB of memory. A
small local server stood in for Slack with invented users and messages, on a
network without internet access. **No Slack account was used and nothing reached
Slack.** The owner chose to use bridges and to start with Slack (2026-12-26
14:02 UTC (23:02 JST)).

The scripts of this first trial, including the stand-in and the receiver, are
not kept here. They were written for containers that were set up by hand, and
that setup was not saved, so they do not run on their own.

## Result

- The bridge works with [Tuwunel](https://github.com/matrix-construct/tuwunel),
  a lighter Matrix server than Synapse. Both programs together used about
  **240 MiB of memory**.
- A **separate reader account cannot act on Slack**. Its message, edit,
  reaction, typing notice, read receipt and sign-in attempt all stopped at the
  bridge.
- Tuwunel's search does **not find Japanese words** inside a sentence, so an
  agent has to read the chat or use another search.
- Two settings could make the bridge [one way](#one-way-bridge), even for the
  account that is signed in to Slack.

## Decision

The owner wants **no limit on writing** (2026-12-26 14:47 UTC (23:47 JST)). An
agent may use the owner's Matrix account with reading and writing tools, so
neither the reader account nor the one-way settings are used. What remains is:

- Tuwunel, the Slack bridge and an existing MCP server for Matrix. No program of
  our own is needed.
- Federation and open registration off, and only the owner under the bridge's
  `permissions`. These keep other people out and do not limit the owner.

Messages, edits, reactions and read receipts sent through this account appear in
Slack as the owner's own.

It will run on this cluster (owner, 2026-12-27 04:20 UTC (13:20 JST)). Nothing
is deployed yet. [Slack through Matrix](matrix.md) is the design.

## Matrix server

The stand-in offered 60 channels and 10 direct messages with 60 messages each.
The bridge loaded the latest 50 from each, 3,500 in total.

| | Tuwunel 2.1.1 | Synapse 1.167.1 with PostgreSQL 18 |
| --- | --- | --- |
| Loading the messages | All 3,500 within about 20 seconds | About 6 per second. Stopped before the end |
| Memory of the server | 197 MiB | 175 MiB, and 116 MiB for PostgreSQL |
| Memory of the bridge | 35 to 43 MiB | 54 MiB |
| Parts to run | One program | Server and database |

Synapse's memory was read after 482 messages and Tuwunel's after all 3,500, so
the columns are not directly comparable. Synapse kept a little over one CPU core
busy while loading. A run on SQLite was about as slow. Loading happens once per
chat, so it matters less afterwards.

Tuwunel depends mostly on
[one developer](https://github.com/matrix-construct/tuwunel/graphs/contributors).
Its project says that the government of Switzerland sponsors it. Moving to
another server would need a new sign-in, and only the latest messages of each
chat would load again.

## Reader account

The settings came from
[Keeping the agent from acting](matrix-bridges.md#keeping-the-agent-from-acting):
only the owner under `permissions`, no entry for the reader, relay off and
`kick_matrix_users: false`. The same actions were sent from both accounts in the
same channel. Reaction and edit were tested in a second run, with
`kick_matrix_users` at its default.

| Action in Matrix | Reader | Owner, as a control |
| --- | --- | --- |
| Send a message | Nothing reached the stand-in | `chat.postMessage` |
| Typing notice | Nothing | `typing` on the websocket |
| Read receipt | Nothing | `conversations.mark` |
| Reaction | Nothing | `reactions.add` |
| Edit | Nothing | `chat.update` |
| Sign in through the bridge's bot | Refused | Works |

The control shows that an owner's Matrix app **does** mark Slack as read.

Renaming a room and deleting a message were not proven, because the owner's
attempts produced no Slack call either.

The reader stayed in its rooms after a restart with `kick_matrix_users` at its
default. That does not show that the default is safe: the bridge removes others
only when it has a complete member list, and the stand-in never gave one.

## Receiver without an account

The reader account needs someone to invite it to every room, and that job would
hold the owner's token, which can post to Slack. A second trial avoided both. A
small receiver was registered with Tuwunel as an
[application service](https://spec.matrix.org/latest/application-service-api/)
for all rooms, so that Tuwunel sends it every event.

- All 3,500 messages, from channels and direct messages, arrived. The owner had
  not joined any room and no reader existed.
- New messages arrived too. One sent while the receiver was stopped arrived
  after it started again.
- The receiver needs only the token that proves the sender is Tuwunel
  (`hs_token`). The token it could write with (`as_token`) stays out of its
  configuration.
- During the whole run the stand-in received only reading calls.
- It must be registered before the sign-in to Slack, because earlier events are
  not sent. If it loses its data, history is not sent again.

The sign-in went through the bridge's
[provisioning API](https://github.com/mautrix/go/blob/2c867a2/bridgev2/matrix/provisioning.go)
instead of a chat message to its bot, so the Slack token never entered a Matrix
room. The bridge keeps the token unencrypted in its own database.

## One-way bridge

A third trial kept only the owner's account and turned off everything the bridge
passes on to Slack:

- In the bridge, `permissions` gives the owner `{login: true}` and nothing else.
  Without `send_events` the bridge
  [drops](https://github.com/mautrix/go/blob/2c867a2/bridgev2/matrix/matrix.go#L36-L45)
  messages, edits and reactions.
- In the registration file that Tuwunel loads, both `receive_ephemeral` and
  `de.sorunome.msc2409.push_ephemeral` are `false`, so Tuwunel never tells the
  bridge about read receipts and typing.

With the first setting alone, messages, edits and reactions stopped, but typing
notices and `conversations.mark` still reached the stand-in. With both, a
message, edit, typing notice, read receipt on an unread message and leaving a
room all produced no Slack call that writes. New messages still arrived in
Matrix.

Tuwunel's `rooms.invites.auto_accept` and `auto_accept_local_only` put the owner
into all bridged rooms without a client.

The owner decided against these limits. They are kept here in case that changes.

## Signing in

Read in the
[bridge's code](https://github.com/mautrix/slack/tree/a45ed0a/pkg/connector),
not tried with a real account:

| Way | What the owner enters | Limits |
| --- | --- | --- |
| [Email](https://github.com/mautrix/slack/blob/a45ed0a/pkg/connector/login-email.go) | Email address, a CAPTCHA if Slack asks, the 6-character code from the email, the workspace, and the 6-digit code if two-factor authentication is on | Some workspaces need the browser way instead |
| [Browser](https://github.com/mautrix/slack/blob/a45ed0a/pkg/connector/login-cookie.go) | A token and a cookie copied from a browser that is signed in | Probably ends when that browser signs out |
| [Slack app](https://github.com/mautrix/slack/blob/a45ed0a/pkg/connector/login-app.go) | The tokens of an app installed in the workspace | Sees only the chats that the app is in |

Each workspace needs its own sign-in. The bridge
[keeps the token and cookie](https://github.com/mautrix/slack/blob/a45ed0a/pkg/slackid/dbmeta.go)
in its database without encryption, so a backup of that database holds them too.

The CAPTCHA needs a browser window, so a script in a terminal is not enough.
[mautrix-manager](https://github.com/mautrix/manager/tree/b95f1cb), an existing
desktop app for signing in to bridges, has code to
[open such a page](https://github.com/mautrix/manager/blob/b95f1cb/src/webview.ts)
and to
[show QR codes](https://github.com/mautrix/manager/blob/b95f1cb/src/app/BridgeLoginView.tsx).
It was not run. It must be able to reach the bridge.

## Connecting agents

[matrix-mcp](https://github.com/mindroom-ai/matrix-mcp) 0.13.1 has tools to list
rooms, read history, show unread messages, search, send and mark as read. The
[second trial](#matrix-mcp) ran it. Tuwunel has no MCP server of its own.

## Search

After a message containing `明日の会議メモを共有します` arrived, the server's
search for `会議` and `会議メモ` returned nothing. `履歴`, a separate word in
the test messages, was found. Tuwunel
[splits text](https://github.com/matrix-construct/tuwunel/blob/72fdf30/src/service/rooms/search/mod.rs#L343-L348)
only at spaces and punctuation, so a Japanese phrase counts as one word.
Searching for the whole phrase `未読の連絡` found it, and `未読` did not.

## What Slack can see

The bridge does not name itself. Its requests carry the user agent of Firefox on
Linux
([misc.go](https://github.com/beeper/slackgo/blob/d53e399e6cfb/misc.go#L603)),
while its websocket says `Go-http-client/1.1`. Slack's
[audit log](https://docs.slack.dev/reference/audit-logs-api/anomalous-events-reference)
has event types for an unexpected client, a user agent that does not match, an
unexpected session cookie, scraping, more API calls than a normal client makes
and an address of a cloud provider. On Enterprise plans some events can
[end all sessions](https://slack.com/help/articles/37193054707603) of that
person. Ending them for data scraping is on by default. That is a sign-out
rather than a ban, but a workspace can also remove an account at any time.

This cluster runs at a cloud provider, OCI, so that event type may apply to it
unless the traffic leaves another way. An address at home should stand out less.
The owner was told this on 2026-12-26 at 14:03 UTC (23:03 JST), before choosing
this cluster.

## Second trial

Run on 2026-12-28 from 02:29 to 02:45 UTC (11:29 to 11:45 JST) in a cloud
container with 4 x86 cores, to test the parts of the [design](matrix.md) that
the first trial left out. Stand-ins replaced Slack, Access, the Worker, the mail
and the vault, with invented accounts and secrets. The names of Slack's servers
pointed to the stand-in. **No real account was used.**

[`.github/matrix/run.sh`](../.github/matrix/run.sh) repeats the trial with
Docker in under a minute and removes everything it created. Since the
[third trial](#third-trial) it uses the cluster's own configuration and scripts,
with a local folder in the place of R2. It checks the
sign-in, the reports while the Worker is down or the service token is wrong, the
paths of the API, messages in both directions, an image, the sign-out, the
Access JWT, and the backup and restore. All other results below were checked by
hand. It starts from a small history of 6 channels and 2 direct messages in each
workspace.

| Program | Version | Image digest (`sha256:`) |
| --- | --- | --- |
| Tuwunel | 2.1.1 | `9f6c4e472b63fb0be4c81ad346c32cd596adc9a4370e7b455a7d4c481d869c42` |
| mautrix-slack | [a45ed0a](https://github.com/mautrix/slack/tree/a45ed0a) | `8e60f13bc33996542fdd565fc3ca61ff8ca02a2d5056b19b7168ffb7f9b46323` |
| matrix-mcp | 0.13.1 | `94a9ec2c08312a8060a11cf6439a6e4310405c470a1a2a6b8985e7a4b4e1ad94` |
| Caddy | 2.11.9 | `003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0` |

All four images also exist for Arm64. Tuwunel, the bridge and Caddy shared one
network like a pod and ran without root, without capabilities and with a
read-only root filesystem.

### Email sign-in

A script did the Worker's part. It called the bridge's API and chose each answer
by `step_id`.

| Case | Result |
| --- | --- |
| Emailed code, workspace and TOTP | Signed in within 1 second |
| Workspace without two-factor authentication | Signed in, no TOTP step |
| Wrong emailed code or wrong TOTP | The same step again, so the script stopped |
| CAPTCHA | A `cookies` step before the email is sent |
| Workspace with single sign-on | A `cookies` step after the workspace is chosen |

After a sign-out, a new sign-in kept the same login ID and rooms.

### Report of a sign-out

| Case | Result |
| --- | --- |
| Slack refuses the session | `BAD_CREDENTIALS` arrived through the proxy after 2 seconds |
| The bridge restarts while signed out | It reports `BAD_CREDENTIALS` again, with `slack-not-logged-in` |
| Proxy not running, wrong service token, or Worker answers 500 | The bridge repeats the report until it is accepted |
| Wrong token, and the proxy passes Access's redirect on | **The bridge follows it to the login page and counts the report as sent** |
| Connection open, but Slack refuses API calls | No report |

The `as_token` never reached the stand-in for Access. The proxy's port was not
reachable from another container. The second port passed `whoami` and `login/*`
and answered 404 for `logout`, `contacts` and paths with `..`.

### Backup and restore

The bridge's database was copied first, then a Tuwunel checkpoint, then the
media. The archive was encrypted with `age`. The containers were removed and
started from the copy.

- All rooms, the images and both Slack sessions were back without a new sign-in,
  and a message could be sent.
- A message that arrived after the backup was fetched again. One that arrived
  between the first two copies appeared twice. None was missing.
- The archive had 29 MB for 143 rooms and about 23,600 messages. The upload to
  R2 was not tested.

### matrix-mcp

| Mode | Result |
| --- | --- |
| Its HTTP mode, with a stand-in as OpenID Connect provider for Tuwunel | Signed in to the existing account. An address without an account was refused. The browser passes two pages to confirm |
| Its mode for one user, served over HTTP behind a check of the Access JWT | Worked. Requests without a JWT, or with a wrong audience, issuer, key or an expired one, got 401 |

Both offered 43 tools. Listing rooms, reading and sending worked in both, and a
sent message reached the stand-in for Slack. Two workspaces can have channels
with the same name, and the list of rooms did not say which workspace a room is
in.

**The mode for one user can send a message to the wrong room.** It gives each
room a short number and keeps the numbers in a file. Every call reads that file
at its start, and a call that returns rooms or messages overwrites it later. On
2026-12-28 at about 03:07 UTC (12:07 JST) two calls at the same time, for two
rooms without a number, both got the number 1. A message to room 1 then went to
the second room, although the agent had been told that it was the first
([id_state.py](https://github.com/mindroom-ai/matrix-mcp/blob/f85f3f3/src/matrix_mcp/id_state.py#L45-L78),
version 0.13.1, with a stand-in for the Matrix server).

[serve_matrix_mcp.py](../kubernetes/matrix/config/serve_matrix_mcp.py) therefore
uses the tools of the HTTP mode, which take only full room IDs, for the one
account. They also cannot attach a file from the container. The trial was
repeated with it on the same day:

- It refuses a number and a file path.
- Channels and direct messages with the same name in both workspaces have
  different names in Matrix.
- After a second sign-in the token of the first one is refused. Tuwunel 2.1.1
  does not do this by itself, not even for the same device ID.

### CPU and memory of the second trial

| | Idle for 25 s | Loading, limit 1 core each | Loading, limit 0.2 core each |
| --- | --- | --- | --- |
| Tuwunel | 2.2m, 46 MiB | 978m, 166 MiB | 195m, 73 MiB |
| mautrix-slack | 0.1m, 15 MiB | 314m, 56 MiB | 76m, 43 MiB |
| Caddy | 0m, 11 MiB | 0.2m, 11 MiB | 0.1m, 11 MiB |
| matrix-mcp | 2.2m, 98 MiB | not running | not running |
| Messages loaded | | 2,302 in 32 s | 376 in 42 s |

CPU is the mean in thousandths of a core, memory the highest value seen. After a
longer run Tuwunel's container used 443 MiB including file cache.

### Hosts

The bridge contacted `slack.com`, `app.slack.com`, `edgeapi.slack.com`,
`files.slack.com` and `wss-primary.slack.com`. Its code also names
`ca.slack-edge.com` and `emoji.slack-edge.com`. Caddy contacted only the
Worker's address.

## Third trial

Run on 2026-12-28 from 03:49 to 04:00 UTC (12:49 to 13:00 JST) with the
[manifests](../kubernetes/matrix), in a local kind cluster with one x86 node,
Kubernetes 1.37.0 and this cluster's Cilium 1.20.6 configuration. The same
stand-ins ran outside the cluster behind TLS, and `rclone serve s3` stood in for
R2. Its bucket had no lock. The trial used synthetic Secrets, and the node's
local disk in the place of the replicated volume. **No real account was used.**

| Case | Result |
| --- | --- |
| Checks of the second trial: sign-in, reports, API, messages, sign-out, matrix-mcp | Passed |
| Pod Security `restricted` and the quota | Both pods admitted |
| A volume owned by root with mode 2775 and group 2000, as `fsGroup` leaves it | Every container could write its own folder |
| Snapshot, encrypted upload, reading back | Done one minute after the start |
| Empty volume while there is a copy | The pod did not start |
| `RESTORE` with the name of a copy | Started with the messages, the image and both Slack sessions. A later message was fetched again |
| `RESTORE=empty` | Started without messages |

Connections that worked, from a pod with cloudflared's labels: the sign-in port
and matrix-mcp. From matrix-mcp: Tuwunel and the certificates of Access. From
the pod: Slack, the Worker and R2. These did not work:

- cloudflared to Tuwunel or the bridge's own port
- another pod to any port of either pod
- the pod or matrix-mcp to the Kubernetes API, or to a name that is not in its
  policy

Except for the two containers with Tuwunel's user ID, no container could read
the files or environment of another one through the shared process namespace.

The trial showed one trap: `RESTORE=empty` was still set when the volume was
lost again, and the pod started without the copy.

## Not checked

- Real Slack, and how long a session lasts there.
- R2, its lock and the replicated volume with these manifests.
- The pod in a cluster since it leaves through tamia: the new network policy,
  quota and folders. What was tried of the WARP client is
  [below](#trial-of-the-warp-client).
- Speed and memory on this cluster's nodes.
- Tuwunel with the bridges for LINE, LinkedIn and Discord.
- Threads, and files sent to Slack. An image from Slack arrived.
- Whether an open connection shows the person as active or changes the phone's
  notifications.

## Trial with a proxy on tamia

This way out and the proxy were
[replaced](adr/0005-chat-services-share-one-way.md) on 2027-01-01. The run of
2026-12-29 passed all 63 checks.

## Trial without the proxy

Run on 2027-01-01 from 15:39 to 15:40 UTC (2027-01-02 00:39 to 00:40 JST) with
[`.github/matrix/run.sh`](../.github/matrix/run.sh).
**No real account, tunnel or WARP client was used**, and the bridge reached the
stand-in for Slack directly. All checks passed. New in this run:

- The bridge reports straight to the stand-in for the Worker, which compares the
  SHA-256 of its `as_token`. After a change of the hash the reports get 401 and
  the bridge repeats them.
- A message deleted in Slack stays in Matrix, because Tuwunel refuses.
- Tuwunel notifies the stand-in for tayori once about a new message. The request
  has the push key and the IDs, not the text, and the IDs lead to the message.
- The newest 3 backups stay.

The network policy was tried in a kind cluster with Cilium 1.20.6 and the
cluster's settings:

- `POST` to `login/start`, `login/step` and `login/cancel` arrives. Other
  methods and paths get 403, also `logout`, `whoami`, Tuwunel's own path and
  paths with `..`. Another pod cannot connect.
- Only a TLS handshake with R2's name leaves the cluster. Another name, no name
  or plain HTTP is refused.
- An answer that takes 70 seconds passes. A request answered with 500 is
  repeated three times.

## Trial of the WARP client

Run on 2027-01-01 in a kind cluster (Kubernetes 1.37.0) with a made-up
organization. **It never connected**, because that needs a real device.

- The container starts as in the manifests: only `NET_ADMIN` and `NET_RAW`, a
  read-only root filesystem, and `/dev/net/tun` and the volume mounted. It reads
  its file and reports the mode `TunnelOnly`, which was the plan then.
- While it is not connected, the pod stays at `Init` and the next container does
  not start.
- It used 0.35% of a core and about 60 MiB while it tried to register.
- The admission policy accepts both pods of the manifests and refuses 24 changed
  ones, such as a bridge with `NET_ADMIN`, another path of the node or a
  privileged WARP client. Pods of another namespace are not affected.
