# ADR 0005: All chat services share one sign-in Worker and leave through tamia

- Status: accepted (owner decision of 2026-12-29 04:57 UTC (13:57 JST)). It
  changes the sign-in and the network of
  [ADR 0004](0004-slack-through-matrix.md); the rest of that ADR stays.
- Date: 2026-12-29

## Context

ADR 0004 names LINE as the next service, but its sign-in, its proxy and its
backup were designed around Slack alone. On 2026-12-29 the owner said that LINE,
LinkedIn and others will be connected too, that LinkedIn should sign in by
itself like Slack, and that the bridges should leave through the home connection
of [tamia](../tamia.md).

The bridges for Slack, LinkedIn and LINE are built on the same library. They
have the same sign-in API, which says step by step what it needs next, and send
the same reports. Their steps differ:

| Service | Steps | Without the owner |
| --- | --- | --- |
| [Slack](https://github.com/mautrix/slack/tree/a45ed0a) | Email address, emailed code, workspace, TOTP code | Yes |
| [LinkedIn](https://github.com/mautrix/linkedin/tree/095f581) | Email address and password, then a code by mail, SMS or TOTP, or an approval in the app | With a TOTP code. A code by mail or SMS, or the app, needs the owner |
| [LINE](https://github.com/beeper/line/tree/8391c3b) | A QR code and a PIN on the phone | No |

[mautrix-discord](https://github.com/mautrix/discord/tree/c27e0d3) has an older
API of its own and is not covered.

## Options considered

How to sign in:

| Option | Why not |
| --- | --- |
| A separate sign-in for each service | States, mails and entries for agents multiply with each service |
| The owner signs in to everything on a page | Smallest. But each time Slack ends a session, the owner has to act in a browser, which ADR 0004 rules out where Slack allows it |

How to leave through tamia:

| Option | Why not |
| --- | --- |
| [Cloudflare Mesh](https://developers.cloudflare.com/mesh/) on this cluster | Needs `NET_ADMIN`, `NET_RAW` and `/dev/net/tun`, which the namespace's Restricted level forbids |
| The WARP client as a local proxy | It [drops requests](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/configure/modes/) that take longer than 10 seconds. A waiting LINE request takes about 110 |
| The bridges on tamia | The cluster's volume, backup, policies and delivery would not cover them |

## Decision

- **Sign-in.** One Worker follows the steps that a bridge returns. A short table
  for each service says which fields the owner's vault and mail fill in. The
  owner answers the rest on the Worker's own page. Slack and LinkedIn sign in by
  themselves, so the vault also gives the Worker LinkedIn's password. LINE
  starts only when the owner starts it.
- **The page** has its own Access application, so that an agent with the owner's
  permission for the tools cannot read a QR code.
- **Pod.** Each bridge is one more container, with its own files, user ID,
  registration and shared secret. The proxy passes a report only from the bridge
  that it names.
- **Way out.** The bridges use an HTTPS proxy on tamia, through `cloudflared` in
  the pod, Access and tunnel `tamia`. The proxy allows only the services' names.
  It is a NixOS service, because the owner decided on 2026-12-29 at 14:09 UTC
  (23:09 JST) that tamia does not become a cluster. If it is down, the bridges
  are offline. The pod has no other way to the services.
- **Order.** Slack, LINE, LinkedIn. Each sign-in to a real account is approved
  on its own, including whether agents may write there.

[Chat services through Matrix](../matrix.md) holds the settings.

## Consequences

- The Worker can sign in to LinkedIn as the owner, and the password works
  outside it too. If it leaks, the owner has to change it.
- LinkedIn may restrict an account that an unofficial client signs in to.
  [LINE may delete one](../matrix-line.md#account-risk).
- tamia's restarts and outages interrupt all bridges. It restarts every day, and
  its Wi-Fi was down for 76 minutes on 2026-12-27.
- Cloudflare
  [recommends WARP](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/)
  over `cloudflared access tcp` for connections that stay open for long. Slack
  shows first whether they hold.
- A policy covers the whole pod and the proxy on tamia cannot tell the bridges
  apart, so a bridge that is taken over can also reach the other services. It
  cannot read the other bridges' files.
- LinkedIn is served through Cloudflare, like the relay and the Worker. A bridge
  that is taken over could probably reach it from this cluster's address,
  because the policy knows only names and addresses. `serverNames` has to close
  that before LinkedIn is added.

## Verification

The [trial](../matrix-slack-trial.md) runs the Slack bridge through the real
`cloudflared access tcp`, with stand-ins for Access, the tunnel and the proxy.
The proxy's own configuration was tested in a virtual machine. The steps of
LinkedIn and LINE were read in the source code. No real account or tunnel was
used, and nothing ran on tamia.
