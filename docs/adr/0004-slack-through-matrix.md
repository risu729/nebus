# ADR 0004: Slack through a Matrix server and a bridge on this cluster

- Status: accepted (owner decision of 2026-12-28 02:22 UTC (11:22 JST)). The
  sign-in and the way to the services are changed by
  [ADR 0005](0005-chat-services-share-one-way.md).
- Date: 2026-12-28

## Context

The owner wants AI agents to read and write the owner's own messages, first in
Slack and later in LINE. The [comparison](../matrix-bridges.md) found that a
self-hosted Matrix server with one bridge per service covers all of them through
one interface. A [trial](../matrix-slack-trial.md) with a stand-in for Slack
worked.

The owner's conditions, from 2026-12-26 to 2026-12-28:

- Agents may write, without limits.
- It runs on this cluster, not on tamia.
- Signing in needs no app and no kubeconfig on the owner's laptop, and no
  browser where Slack allows it.
- The bridge reports a sign-out. Nothing polls it on a schedule.
- A daily full copy is enough as a backup.

## Options considered

How to sign in:

| Option | Why not |
| --- | --- |
| [mautrix-manager](https://github.com/mautrix/manager) on the laptop | Another app to install |
| mautrix-manager on the cluster, shown through Selkies | An own image to maintain for a rare task |
| The browser service Lustret signs in and hands over the token and cookie | Needed only if Slack often asks for a CAPTCHA. Kept as a fallback |

How the bridge reports a sign-out to the Worker. The bridge can only
[send its own `as_token`](https://github.com/mautrix/go/blob/2c867a2/bridgev2/status/bridgestate.go#L199)
as a bearer token:

| Option | Why not |
| --- | --- |
| A path without Access that checks the bearer token | The `as_token` leaves the cluster, and the path needs a WAF rule |
| [Cloudflare Mesh](https://developers.cloudflare.com/mesh/) with Gateway's [Forward action](https://developers.cloudflare.com/cloudflare-one/traffic-controls/integrate-workers/forward-traffic/) | Needs `NET_ADMIN`, `NET_RAW` and `/dev/net/tun`. Forward is in beta. `cloudflared` stays for public hostnames |
| A client certificate (mTLS) | [Access has it only on paid plans](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/mutual-tls-authentication/). The zone feature needs a certificate to renew and a WAF rule |

## Decision

- **Server.** One pod with
  [Tuwunel](https://github.com/matrix-construct/tuwunel) and
  [mautrix-slack](https://github.com/mautrix/slack) on a Piraeus volume, and
  [matrix-mcp](https://github.com/mindroom-ai/matrix-mcp) as a separate
  workload.
- **Sign-in.** A small Worker in infra signs in through the bridge's API with
  the code that Slack sends by email and the TOTP code from the owner's vault.
  It reaches the bridge through Workers VPC and the tunnel `nebus`.
- **Report of a sign-out.** The bridge sends it to a small proxy in its own pod.
  The proxy replaces the bearer token with an Access service token, so Access
  covers the whole hostname of the Worker.
- **Agents.** They reach matrix-mcp through the MCP Portal. Its hostname is
  behind Access, and the Matrix server has no public hostname.
- **Backup.** A daily full copy to R2, encrypted before the upload.

[Slack through Matrix](../matrix.md) holds the settings and the order of work.
Accepting this design approves no deployment, no wider permission and no sign-in
to a real account. Each one is approved on its own.

## Consequences

- Messages that agents send appear in Slack as the owner's own.
- The bridge is an unofficial client at a cloud provider's address. Slack or a
  workspace may [end its session](../matrix-slack-trial.md#what-slack-can-see).
- Slack's tokens and the message text are readable in the volume.
- A workspace that requires single sign-on stops the automatic sign-in. The
  owner is told and decides what to do. A CAPTCHA waits until the owner has
  solved it.
- infra's Cloudflare token needs `Connectivity Directory Admin`, which covers
  every tunnel of the account. Creating and rotating the service token probably
  works with the permissions it has.

## Verification

[Two trials](../matrix-slack-trial.md) with stand-ins for Slack, Access and the
Worker covered the sign-in with an emailed code and TOTP, the reports,
matrix-mcp, and a backup and restore. The real Slack, Access, Workers VPC, R2
and this cluster were not used.
