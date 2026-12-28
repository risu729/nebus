# Slack bridge trial without Slack

Run on 2026-12-26 in a cloud container with 4 CPU cores and 15 GiB of memory. A
small local server stood in for Slack with invented users and messages, on a
network without internet access. **No Slack account was used and nothing reached
Slack.** The owner chose to use bridges and to start with Slack (2026-12-26
14:02 UTC (23:02 JST)).

The scripts of the trial, including the stand-in and the receiver, are not kept
here. They were written for containers that were set up by hand, and that setup
was not saved, so they do not run on their own.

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
rooms, read history, show unread messages, search, send and mark as read.
**It was read but not run.** Tuwunel has no MCP server of its own.

Over HTTP it signs in each client through the Matrix server's browser sign-in
([hosted.md](https://github.com/mindroom-ai/matrix-mcp/blob/f85f3f3/docs/hosted.md)).
Tuwunel offers that once it has an
[identity provider](https://github.com/matrix-construct/tuwunel/blob/72fdf30/docs/authentication/providers.md),
which can be any OpenID Connect service. A provider marked `trusted`, with
`registration` off, can sign in to the existing owner account. The sign-in page
and the MCP server then need addresses that the owner's browser and the MCP
client can reach. This has to be tested before use.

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

## Not checked

- Real Slack, and how long a session lasts there.
- Speed and memory on this cluster's nodes.
- Tuwunel with the bridges for LINE, LinkedIn and Discord.
- Attachments and threads.
- Whether an open connection shows the person as active or changes the phone's
  notifications.
