# One way to read LINE, Discord, LinkedIn and Slack

Checked on 2026-12-26 by reading source code and documentation. No account was
signed in. A [trial with a stand-in for Slack](matrix-slack-trial.md) followed.
The [LINE study](matrix-line.md) covers LINE in detail.

## Conclusion

If several of these services are wanted, a self-hosted Matrix server with one
bridge per service fits best. An agent reads them all through one interface, and
**a separate Matrix account for the agent keeps it from acting on the services**,
even when the agent is wrong or tricked.

For LINE alone, or LINE plus Slack through an approved app, two small read-only
servers are simpler. Matrix pays off once Discord or LinkedIn is wanted too, or
Slack has to go through a bridge.

The interface is the easy part. To read the person's own messages, all four
bridges sign in as the person. Add one service at a time and decide each risk
separately.

## Each service

| Service | Approved way | Bridge | Main risk of the bridge |
| --- | --- | --- | --- |
| LINE | None for personal chats | [beeper/line](https://github.com/beeper/line) signs in as an [extra Android device](https://github.com/beeper/line/blob/ffb8be2/pkg/line/legy.go#L45-L54) | Restriction or deletion of the account |
| Discord | A bot, only in servers whose managers add it. It cannot see the person's direct messages | [mautrix-discord](https://docs.mau.fi/bridges/go/discord/authentication.html) signs in as the person. It can also use a bot | Discord [forbids](https://support.discord.com/hc/articles/115002192352) automating a normal account and may close it |
| LinkedIn | None found for personal messages. Email notifications are a partial substitute | [mautrix-linkedin](https://docs.mau.fi/bridges/go/linkedin/authentication.html) uses browser cookies or email and password | An unofficial client. Its documentation warns that LinkedIn dislikes cookies used by different user agents |
| Slack | Slack's [MCP server](https://docs.slack.dev/ai/slack-mcp-server/), only through Marketplace or internal apps. It can read direct messages. The workspace may require an administrator's approval | [mautrix-slack](https://docs.mau.fi/bridges/go/slack/authentication.html) uses the browser session's token and cookie. It can also use an app, which sees only the chats it is added to | It goes around the workspace's approval of apps |

Slack messages belong to a workspace that someone else runs. Before copying them
to a private server, check that its rules allow it, or leave it out.

## Keeping the agent from acting

**Not used for Slack.** The owner wants no limit on writing
([decision](matrix-slack-trial.md#decision)). This section stays for services
where a mistake would cost more.

These bridges act for a Matrix user only if that user signed in to the remote
service. Messages, edits, reactions, read receipts and typing from anyone else
are dropped
([portal.go](https://github.com/mautrix/go/blob/2c867a2/bridgev2/portal.go#L698-L754);
mautrix-discord has the same checks in its own code). So use two accounts:

- the **owner**, who signs in to each service through the bridges;
- a **reader** for the agent, who is only invited to the rooms.

This holds only with these settings. Several defaults are different:

- List only the owner under `permissions`, and set the reader to `block`. The
  sample gives every user of the server the right to sign in.
- Set `kick_matrix_users: false`. By default the bridge removes the reader when
  it syncs the members of a chat.
- Keep `relay.enabled: false` and never set a relay.
- Turn off federation and public registration on the Matrix server. By default
  members of a private room can invite others.
- Never give the agent the owner's token or any secret of a bridge.

What it does not cover:

- The reader can still write inside the Matrix rooms, where only the owner would
  see it. Give the agent only reading tools as well.
- Opening a chat in a Matrix app as the owner marks it as read on the service.
- The LINE bridge writes to LINE on its own. It
  [turns one notification setting](https://github.com/beeper/line/blob/ffb8be2/pkg/connector/phone_notifications.go)
  to its safe value at each connection, so that the phone keeps its
  notifications, and it has code that
  [registers a group key](https://github.com/beeper/line/blob/ffb8be2/pkg/connector/e2ee_keys.go#L127-L134)
  when none exists. Whether merely receiving can reach that code is not known.

The bridge does not invite the reader to new rooms by itself. A small script
running as the owner has to do it. The trial found a way
[without a reader account](matrix-slack-trial.md#one-way-bridge) that needs
neither.

## Who runs the Matrix server

| | Own server | Beeper as the server, own bridges |
| --- | --- | --- |
| Parts to run yourself | Matrix server, database, bridges, MCP server | Bridges, Beeper Server with its MCP server |
| Where sign-in sessions live | Own server | Own server |
| Message text | Own server | Passes Beeper encrypted between the own bridge and the own client |
| What Beeper can see | Nothing | Room and member names, pictures, reactions, who wrote when. It also holds a key to the bridges' control API |
| Keeping the agent from acting | Separate reader account | Beeper Server's token can [read and write](https://developers.beeper.com/desktop-api/), so only a filter in front of it helps |
| Older history | Off by default, then 50 messages per chat | Loaded gradually by default |
| Phone and PC app | Any Matrix app | Beeper's app |
| Depends on | Own upkeep and backups | Beeper's service and a server program that is still new |

In both cases, whatever an agent reads goes to the provider of its model.

Beeper's own cloud bridges are left out because they keep the sign-in sessions
on Beeper's servers.

**Recommended: the own server**, for the reader account and because no other
company stores or carries the messages. Beeper with own bridges is the quicker
choice if keeping a Matrix server running is too much work.

Turn on `backfill` in each bridge **before** the first sign-in. Otherwise older
messages, and messages missed while the bridge is down, may not arrive.
mautrix-discord has separate limits, all 0 by default.

## Suggested order

The owner chose to use bridges and to start with **Slack**, as the service with
the lowest risk to the account (2026-12-26 14:02 UTC (23:02 JST)). The order
below was the suggestion before that.

1. Matrix server and the LINE bridge, with the reader account. LINE has no
   approved way at all, so it gains the most. This also shows whether the server
   is little enough work to keep.
2. Slack, through an approved app where the workspace allows it.
3. LinkedIn, if email notifications are not enough.
4. Discord last, and only if losing that account would be acceptable. It is the
   one service that states account termination for exactly this use.

## Not checked

- Memory use on this cluster's nodes. The trial measured about 240 MiB for the
  server and the Slack bridge elsewhere.
- Whether an existing MCP server for Matrix is good enough. A small read-only
  one may be simpler.
- LinkedIn's own rules. Its help pages could not be read automatically.
- Whether a connected bridge shows the person as online.
