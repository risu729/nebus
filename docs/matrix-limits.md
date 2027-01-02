# What agents cannot do through the bridges

Recorded on 2027-01-01 at the owner's request (17:59 UTC (2027-01-02 02:59
JST)). It covers the [chat services through Matrix](matrix.md). Read in the
source code and our settings. Only the notes on the search and on how far back
LINE goes come from real accounts, on 2027-01-02. For the rest nothing was run.

| Part | Version |
| --- | --- |
| [mautrix-slack](https://github.com/mautrix/slack/tree/a45ed0a) | a45ed0a |
| [LINE bridge](https://github.com/beeper/line/tree/8391c3b) | 8391c3b |
| [mautrix-linkedin](https://github.com/mautrix/linkedin/tree/095f581) | 095f581 |
| [mautrix-go](https://github.com/mautrix/go/tree/v0.34.0), the library of all three | v0.34.0; the LINE bridge uses a commit before it |
| [matrix-mcp](https://github.com/mindroom-ai/matrix-mcp/tree/v0.13.1) | 0.13.1, and the [changes](https://github.com/mindroom-ai/matrix-mcp/compare/v0.13.1...v0.13.2) up to 0.13.2, which add and remove no tool |
| [Tuwunel](https://github.com/matrix-construct/tuwunel/tree/v2.1.1) | 2.1.1 |

All three bridges have code for reading, sending, replying and adding a
reaction, and matrix-mcp has the tools. For the functions below, a bridge has
the code but an agent cannot use it. There are three reasons.

## matrix-mcp has no tool

A tool added to
[our start script](../kubernetes/matrix/config/serve_matrix_mcp.py) should be
enough. None is planned yet.

| Function | Services | What the tool has to send |
| --- | --- | --- |
| Block a person | LINE, LinkedIn. LinkedIn cannot unblock | `com.beeper.block_user` |
| Delete a chat on the own side | LINE, LinkedIn | `com.beeper.delete_chat` |
| Accept a request without answering it | LINE group invitations. Sending a message accepts them too | `com.beeper.accept_message_request` |
| Send a sticker | LINE, only stickers that the account owns | `m.sticker` |
| Send a voice message | Slack, LinkedIn. LINE takes a normal audio file, LinkedIn refuses one | `m.audio` with `org.matrix.msc3245.voice` |
| Send a location | LINE | `m.location` |
| Post a thread reply in the channel too | Slack | A field of the message that [the bridge reads](https://github.com/mautrix/slack/blob/a45ed0a/pkg/msgconv/from-matrix.go#L135) |
| Send a file with a text | Slack, LinkedIn. LINE takes none | A `body` that differs from `filename` |
| Show that somebody is typing | Slack, LinkedIn | The typing call of the Matrix API |

Deleting a chat also deletes its room in Matrix, and with it the saved messages.

The names with `com.beeper.` are
[additions by Beeper](https://github.com/mautrix/go/blob/v0.34.0/event/type.go#L248-L250),
which is not part of the Matrix standard. They are ordinary room events, so
Tuwunel should pass them on without knowing them. That was not tried.

**Pictures.** A tool exists, but an agent cannot see the picture.
[`matrix_download_media`](https://github.com/mindroom-ai/matrix-mcp/blob/v0.13.1/src/matrix_mcp/matrix_media.py#L27)
returns up to 5 MiB as base64 text and not as an image. Clients also limit the
size of a result. Claude's
[documentation](https://claude.com/docs/connectors/building) gives about 150,000
characters for its web and desktop apps, which is a file of about 110 KB. The
tool would have to return a smaller copy as image content. Uploads take base64
as well, so only small files are practical. A received sticker has no `media`
field, and an agent sees only its file name.

## Our settings stop it

| Function | Setting |
| --- | --- |
| Unsend a message, remove a reaction | `disable_local = true` in Tuwunel ([deleted messages](matrix.md#deleted-messages)) |
| Leave a chat in the service | `bridge_matrix_leave` is false by default, so `matrix_leave_room` leaves only the Matrix room |
| Start a direct chat, add a person to a chat | `commands: false`. The bridge then [rejects every invitation](https://github.com/mautrix/go/blob/v0.34.0/bridgev2/queue.go#L97) of a person from a service, and `matrix_create_dm` and `matrix_invite_user` send one |
| Create a group, search for people | `commands: false`, and the bridge's API is open [only for a sign-in](matrix.md#reports-and-sign-in) |

`commands: true` would allow invitations, but also the chat commands that sign a
bridge in and out. That is [why it is off](matrix.md#pod).

## Matrix does not pass it on

Starring a chat, muting it and marking it as unread. A new tool would not help.

Matrix stores these three as private settings of one user for a room (room
account data). What a Matrix server sends to a bridge has
[no place for them](https://spec.matrix.org/latest/application-service-api/#put_matrixappv1transactionstxnid).
Beeper's own server adds the field
[`com.beeper.room_account_data`](https://github.com/mautrix/go/blob/v0.34.0/appservice/protocol.go#L29),
and the bridges read nothing else. Tuwunel
[does not send it](https://github.com/matrix-construct/tuwunel/blob/v2.1.1/src/service/sending/sender/dispatch/appservice.rs#L180-L188).
The change stays in Matrix and never reaches the service. LinkedIn's bridge has
code for all three, Slack's for starring and marking as unread, and LINE's for
none.

## Limits of what works

- **Attachments** are saved automatically up to 24 MiB, Tuwunel's default
  `max_request_size`.
- **History** starts with the last messages of each chat: 50 in Slack, up to
  1,000 in LINE and LinkedIn (`max_initial_messages`; owner, 2027-01-02 09:59
  UTC (18:59 JST)). Older ones cannot be fetched later, because that part of the
  library works only with Beeper's server. A higher number needs a new room.
  On 2027-01-02 LINE returned nothing older than about two weeks, so chats
  without a message since then are empty.
- **The search misses most Japanese words.** Tuwunel
  [splits a text](https://github.com/matrix-construct/tuwunel/blob/v2.1.1/src/service/rooms/search/mod.rs#L341)
  only at characters that are neither letters nor digits, finds only whole
  pieces and leaves out those over 50 bytes, about 16 Japanese characters. Seen
  on 2027-01-02: a word at the start of a short message was not found. The
  server tells agents to read the history instead.
- **Reading leaves no receipt.** `matrix_mark_read` is private by default. Only
  `public_receipt: true` marks a chat as read in the service.
- **A reply in Slack is always a thread reply**, because Slack has no other
  kind. Use `matrix_send_message` without `thread_id` to post in the channel.
- **Failures can go unnoticed.** The bridge posts most of them as a notice in
  the room. Some have none, such as an emoji that LINE does not accept.
- **What the owner sends from the phone** comes from another Matrix user,
  because the bridges have no `double_puppet.secrets`. An agent cannot edit
  those messages. Chats that the owner read on the phone probably stay unread in
  Matrix.

## Missing in the bridges themselves

- **Slack:** pins, bookmarks, reminders, scheduled messages, slash commands and
  buttons. A huddle appears as a notice with a link.
- **LINE:** adding friends, editing, OpenChat, and notes and albums beyond the
  notice with its preview. Calls appear as a notice and cannot be answered.
- **LinkedIn:** everything but messages, such as posts, connection requests and
  jobs.
