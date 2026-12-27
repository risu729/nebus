# Can an AI read a personal LINE account?

Checked on 2026-12-25 by reading source code, project documentation and web
pages. **No LINE account was used and nothing was sent to LINE.** Claims marked
"reported" come from other projects' authors and were not reproduced here.

## Conclusion

**Technically, yes.** Open-source clients from about three separate code bases
(LINEJS, Beeper and Yomi) read a personal account as an extra device. Receiving
new messages, decrypting them and reading without sending a read receipt are all
covered by existing code.

Three limits remain:

- **LINE may restrict or delete the account.** No code can remove this risk. See
  [Account risk](#account-risk).
- **Older history is probably not available.** Reports say that LINE returns
  about the last 14 days. An archive starts there and grows.
- **It will break from time to time.** LINE closed one endpoint in November
  2026, or made it unreliable, and LINEJS still calls it by default.

Whether one particular account stays signed in for weeks can only be learned by
signing it in.

## What works

| Need | Finding | Evidence |
| --- | --- | --- |
| Sign in beside the phone and a PC | An `ANDROIDSECONDARY` session uses the Android slot. It can sign out another device in that slot. | Yomi's [login table](https://github.com/RikaiDev/yomi/blob/de9b35c/src/line/auth/identity.ts) records QR sign-in as a secondary device as working live on 2026-12-09. line-mcp-server, Beeper and line-cli use the same slot |
| Receive new messages | `sync` holds an idle request for about 110 s, then ends it with HTTP 410. The next call continues from saved revision numbers. | Reported by line-mcp-server, which saves messages and revisions in one transaction |
| Decrypt Letter Sealing | The phone hands over the keys at sign-in. One-to-one and group text work. | Verified by Beeper [in spring 2026](https://github.com/beeper/line/blob/ffb8be2/readme/LETTER_SEALING.md) with its earlier Chrome method, not repeated for the Android method |
| Images and files | Encrypted media can be downloaded and decrypted. | Beeper verified incoming images with the Chrome method and marks incoming encrypted files and video as not tested. LineBridge had not verified images on a live account |
| Read without a receipt | Fetching messages does not call `sendChatChecked`. Only an explicit call does. | LINEJS source; line-mcp-server also blocks the method |
| Past messages | About 14 days, not guaranteed. | [lineMCP](https://github.com/yu2001-s/lineMCP) reports 14 days for an Android secondary device. [One article](https://qiita.com/ItsukiTaishi/items/f0516c4c2c33828d4eaa) saw about two weeks in the Chrome extension. [line-cli](https://github.com/kongesque/line-cli/blob/v0.9.0/docs/CLI.md) says no period is guaranteed |

## What must be set right

These apply to LINEJS 3.6.14
([35b2658](https://github.com/evex-dev/linejs/tree/v3.6.14), the newest commit
on 2026-12-25). line-mcp-server pins 3.6.4, which has the same gateway default
but different line numbers.

1. **Turn off the encrypted gateway.** The default `legy.encrypted: "auto"`
   ([core/mod.ts](https://github.com/evex-dev/linejs/blob/v3.6.14/packages/linejs/base/core/mod.ts#L187))
   sends calls to `gf.line.naver.jp/enc`. It has returned empty 404s since
   2026-11-18. [line-rs](https://github.com/softnetics/line-rs/commit/addf69c)
   says every request fails, while
   [linejs#280](https://github.com/evex-dev/linejs/issues/280) describes
   failures that come and go. With `encrypted: false`, calls go to `/S4`, which
   a line-mcp-server
   [fork](https://github.com/mmmkmkmkm/line-mcp-server/commit/b5b29e8) reports
   as working.
2. **Block key registration.** If the phone hands over no keys, a QR sign-in
   tries to register a new key pair
   ([login/mod.ts](https://github.com/evex-dev/linejs/blob/v3.6.14/packages/linejs/base/login/mod.ts#L298-L304)).
   Other devices could then fail to decrypt new messages. Decrypting a group
   message can also register a group key
   ([e2ee/mod.ts](https://github.com/evex-dev/linejs/blob/v3.6.14/packages/linejs/base/e2ee/mod.ts#L296-L313)).
   A read-only client must refuse both.
3. **Do not use the built-in listener.** It moves its position before the caller
   has saved the messages, and it stops asking for more after some errors
   without reporting them
   ([connManager.ts](https://github.com/evex-dev/linejs/blob/v3.6.14/packages/linejs/base/push/connManager.ts#L340-L435)).
   Call `talk.sync` directly instead.
4. **Keep phone notifications on.** LINE has a setting that silences the phone
   while a secondary device is active. Beeper turns it off each time it
   connects ([bfc7f2f](https://github.com/beeper/line/commit/bfc7f2f)). Read the
   setting first and change it only if it is on. That would be the one write to
   the account. line-mcp-server has no code for this.
5. **Keep log events private.** They contain access tokens, group keys and
   decrypted text.

## Existing projects

| Project | Language, license | State on 2026-12-25 | Fit |
| --- | --- | --- | --- |
| [LINEJS](https://github.com/evex-dev/linejs) 3.6.14 | TypeScript, MIT | Active | Used by line-mcp-server and LineBridge. line-rs is a port of it |
| [line-mcp-server](https://github.com/stickerdaniel/line-mcp-server) 0.5.0 | TypeScript, Apache-2.0 | Active, last commit 2026-12-12 | **Closest to our goal** |
| [Beeper's LINE bridge](https://github.com/beeper/line) | Go, MIT | Very active, a commercial product | It targets Matrix. On the Android method only since 2026-12-14, so it says nothing yet about long-term stability |
| [line-cli](https://github.com/kongesque/line-cli) 0.9.0 | Go, MIT | Active, moved to the Android method on 2026-12-15 | Command line tool derived from Beeper's bridge |
| [line-rs](https://github.com/softnetics/line-rs) | Rust, MIT | One author, last commit 2026-11-23 | Fixes items 1 and 2, but young |
| [LineBridge](https://github.com/ryantsai/LineBridge) 0.7.18 | JavaScript, MIT | Active. LINEJS 3.6.13 not tested on a live account | Its validation notes are useful |
| [Yomi](https://github.com/RikaiDev/yomi) | TypeScript, MIT | Very active. Sign-in by phone number [failed](https://github.com/RikaiDev/yomi/issues/8) on 2026-12-03; its code records QR and email sign-in as working on 2026-12-09 | Its own protocol code |

line-mcp-server already does what a read-only receiver needs: one process per
account, transactional saving, recorded gaps, loading whatever history LINE
still returns, and guards against read receipts and key registration. The one
exception is sending to a group that has no current key, which registers one.
Two things do not fit:

- It still uses LINEJS's default gateway setting at
  [858e2e6](https://github.com/stickerdaniel/line-mcp-server/blob/858e2e6/src/session.ts#L36),
  so its own release is likely to fail, at least at times, until item 1 is
  applied.
- It can also send, react and unsend. No option to turn those tools off was
  found in its code or README, and
  [any local process](https://github.com/stickerdaniel/line-mcp-server/blob/858e2e6/.github/SECURITY.md)
  can call them.

### Through Matrix

Added on 2026-12-26. Beeper is a Matrix server with bridges and its own apps.
Its LINE bridge signs in as the same kind of extra Android device, so the
account risk and the history limit do not change. There are two ways to use it:

- **Beeper's service.** LINE is
  [cloud only](https://beeper.helpjuice.com/beeper-on-device-vs-beeper-cloud-what-goes-to-beeper-servers),
  so the bridge that holds the LINE session runs on Beeper's servers. AI access
  comes from Beeper's
  [local API and MCP server](https://developers.beeper.com/desktop-api/).
- **Everything self-hosted.** The [bridge](https://github.com/beeper/line) runs
  with an own Matrix server such as Synapse, and an agent reads through the
  Matrix client API. One user
  [reported](https://x.com/ytp4n1994/status/2136470362871509181) running LINE,
  Slack and LinkedIn this way on a small PC at home.

| | Self-hosted Matrix | line-mcp-server |
| --- | --- | --- |
| Parts to run | Matrix server, its database, the bridge and an MCP server for Matrix | One process with SQLite |
| Upkeep of the LINE part | Beeper, for its own customers. Already uses the working endpoint | One main author. Needs the gateway fix |
| Other services | Bridges exist for Slack, Discord and more | LINE only |
| Read only | The bridge sends on what the owner's Matrix user sends, including read receipts. A [separate account for the agent](matrix-bridges.md#keeping-the-agent-from-acting) prevents both | Sending tools must be removed |

For LINE alone, line-mcp-server is the smaller system. Matrix is worth its extra
parts when several services should share one interface.
[One way to read LINE, Discord, LinkedIn and Slack](matrix-bridges.md) compares
that case.

### Signing in through the bridge

Read in the code of [beeper/line](https://github.com/beeper/line/tree/8391c3b),
not tried with a real account:

- **QR code**, with
  [`network.qr_login: true`](https://github.com/beeper/line/blob/8391c3b/README.md#login).
  The owner scans the code with the phone and enters a PIN there. No password is
  stored, but the owner must scan again if renewing the session fails. If LINE
  signs the new session out at once, the bridge
  [asks for email and password](https://github.com/beeper/line/blob/8391c3b/pkg/connector/login_qr.go).
  Set `logging.min_level: warn`, because more detailed logs contain the codes.
- **Email and password**, confirmed in the phone's app. The bridge
  [stores both](https://github.com/beeper/line/blob/8391c3b/pkg/connector/connector.go)
  in its database without encryption and can sign in again by itself.

## Account risk

- The [terms](https://terms.line.me/line_terms?lang=ja) forbid operating the
  service improperly with bots, cheat tools or other technical means (chapter 1,
  article 15(5)) and reverse engineering the software (chapter 2, article 3(1);
  chapter 1, article 15(6) limits this to improper purposes or methods). LINE
  may delete an account without notice if it reasonably judges that the terms
  were or may be broken, including the user's other accounts (article 17). A
  spare account therefore does not fully separate the risk.
- LINEJS, line-mcp-server, line-rs and Yomi warn that the account may be
  restricted. LINEJS adds that
  [many sign-ins](https://linejs.evex.land/docs/auth) may lead to a ban, and
  [its command line guide](https://github.com/evex-dev/linejs/commit/c0f4a21)
  warns against many requests and fast retries.
- Searches in Japanese, Chinese and English found no concrete report of a ban
  for read-only use. That is weak evidence: people may not report it, and the
  projects are young.

To keep the risk low, sign in once and reuse the session, never retry a refused
sign-in, keep one connection, load history slowly and send nothing.

## Without an unofficial client

| Way | Gets | Misses |
| --- | --- | --- |
| Read notifications on the Android phone | New incoming messages, as the notification shows them | Own messages, muted chats, history, full media |
| Export a chat from the LINE app | One chat as a text file | Automation. Each chat is exported by hand |
| Drive the Chrome extension | Unread chats and about two weeks | Ends on [2027-01-26](https://forest.watch.impress.co.jp/docs/news/2158922.html) |
| Official Messaging API | Chats with an official account | Personal chats |

Only the first runs on its own for a long time, and it is the fallback if the
account risk is not acceptable. It was not studied in detail.

## Only a real account can tell

1. Whether sign-in works today for this account and phone.
2. Whether the phone hands over all keys, and how many messages cannot be read.
3. How many days of history come back.
4. How long the session lasts and what ends it.
5. Whether the phone keeps ringing and other devices stay signed in.
6. Whether LINE restricts the account. A trial that goes well does not prove
   that it never will.

## Suggested next step

This applies if only LINE is wanted. For several services, see the
[suggested order](matrix-bridges.md#suggested-order) there.

Before building anything else, try line-mcp-server with the gateway
setting fixed and its sending tools removed, on a machine that is always on, for
one to two weeks. It answers items 1, 2, 3 and 5
and gives a lower bound for item 4, with little new code. It needs the
owner's approval because it signs in to the real account.

## Not checked

- line-mcp-server's offline tests and a LINEJS run against a fake network were
  planned but not run, so the points above rest on reading the code.
- linejs#280 was read from a copy saved on 2026-11-18. The default in the newest
  LINEJS code is unchanged, but whether `/enc` answers again is unknown. The
  yomi and lineMCP pages were also saved copies, from 2026-12-05 and 2026-11-16.
