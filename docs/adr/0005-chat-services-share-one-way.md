# ADR 0005: All chat services share one sign-in Worker and leave through tamia

- Status: accepted (owner decision of 2026-12-29 04:57 UTC (13:57 JST)). The
  way out was changed by the owner on 2027-01-01 14:35 UTC (23:35 JST), and the
  proxy beside the bridges was dropped at 15:25 UTC (2027-01-02 00:25 JST). It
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
| An HTTPS proxy on tamia, reached through Access with `cloudflared access tcp` | The first decision. It adds a proxy, a hostname and an Access application, and LinkedIn's sign-in with a password and LINE's receiving ignore proxy settings |
| The SOCKS proxy built into tamia's `cloudflared` | It [refuses everything](https://github.com/cloudflare/cloudflared/blob/2026.12.2/ingress/ingress.go#L396) without `ipRules`, which the OpenTofu provider cannot set |
| A [Cloudflare Mesh](https://developers.cloudflare.com/mesh/) node in the pod | It [cannot choose a virtual network](https://developers.cloudflare.com/cloudflare-wan/reference/virtual-networks/) |
| The WARP client as a local proxy | It [drops requests](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/configure/modes/) that take longer than 10 seconds. A waiting LINE request takes about 110 |
| The bridges on tamia | The cluster's volume, backup, policies and delivery would not cover them |

How a bridge and the Worker reach each other:

| Option | Why not |
| --- | --- |
| A proxy in the pod that adds an Access service token to the reports | The first decision. One more program and one more token, only because a bridge cannot send Access's headers. The Worker can check the bridge's own token |
| The Worker asks each bridge for its state from time to time | The owner wants no scheduled jobs |
| The bridges' API on a public hostname behind Access | Workers VPC needs no hostname |

## Decision

- **Sign-in.** One Worker follows the steps that a bridge returns. A short table
  for each service says which fields the owner's vault and mail fill in. The
  owner answers the rest on the Worker's own page. Slack and LinkedIn sign in by
  themselves, so the vault also gives the Worker LinkedIn's password. LINE
  starts only when the owner starts it.
- **The page** has its own Access application, so that an agent with the owner's
  permission for the tools cannot read a QR code.
- **Pod.** Each bridge is one more container, with its own files, user ID,
  registration and shared secret.
- **Reports.** A bridge posts to the Worker itself with its `as_token`. The
  Worker knows only the token's SHA-256, and Access lets the path through.
- **Sign-in API.** The Worker reaches the bridges through Workers VPC. The
  cluster's network policy allows only the paths of a sign-in.
- **Way out.** A WARP client in the pod sends all traffic that leaves the
  cluster, except the backup, through the virtual network `tamia-exit`, which
  already leads to tunnel `tamia`. It also answers the pod's DNS. Nothing is
  added on tamia. Gateway rules allow only the services' names. The pod's policy
  allows no other way, so the bridges are offline while WARP or tamia is down.
- **Backup.** It goes to R2 straight from the cluster and must never pass tamia.
  It is encrypted, and the newest 3 copies stay.
- **Deletions.** Tuwunel refuses them, so a message that somebody unsends stays.
- **New messages.** Tuwunel notifies tayori at once, which passes them to Muse.
- **Namespace.** The WARP client needs more rights than Restricted or Baseline
  allow, so the namespace is Privileged and an admission policy requires
  Restricted of every other container.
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
- The WARP client can read what the containers of the pod send each other, which
  is not encrypted, and it holds a key for a device of the account. Its image
  comes from Cloudflare, which carries the traffic anyway.
- A mistake in the admission policy would leave the namespace without the
  protection that the other namespaces get from Kubernetes itself.
- A policy covers the whole pod and Gateway sees one device. A bridge that is
  taken over can reach the other services, and any address on the internet if it
  writes an allowed name into the TLS handshake, from the home address or, with
  R2's name, from the cluster. It cannot read the other bridges' files.
- Reports of a sign-out and notifications need tamia too.
- `/report` is open to the internet. Somebody who guesses a 64-character token
  could start a sign-in, nothing more.
- Agents cannot unsend a message.

## Verification

The [trial](../matrix-slack-trial.md) ran the Slack bridge with stand-ins and
the earlier way out. In a local cluster, the WARP client started with the rights
of the manifests, and the admission policy accepted the two pods and refused 24
changed ones. **The client has never connected**, so the way through
`tamia-exit`, the Gateway rule and the device profile are untested. The steps of
LinkedIn and LINE were read in the source code. No real account was used.
