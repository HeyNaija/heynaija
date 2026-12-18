# ADR 0017 — Calls, meetings, Gists and screen sharing on a self-hosted LiveKit server

**Date:** 30 October 2026 · **Status:** Proposed. Partly built: the staging
LiveKit server (section 2) and Gists (section 4a; migrations
`packages/db/drizzle/0029_gists.sql` and `0032_gist_reports.sql`). Gists are off
unless the `LIVEKIT_*` settings are set, and then open to the members the `gists`
feature flag is on for ([docs/feature-flags.md](../feature-flags.md)): a **temporary
gate**, not the verified-adult gate this ADR designs (section 4a). Until 10 November
2026 production opened only through the flag's allow-list, never to everyone; the
owner dropped that rule that day, so the flag can open Gists to everyone there too,
on the stated-age rule for the stage (ADR 0020, section 4) and an 18+ only beta. The
sections below that say Gists widen "past the allow-list" describe the rollout as
first planned. Until 3 November
2026 the env switches `CALLS_ENABLED`, `CALLS_GISTS_ENABLED` and the `CALLS_MEMBERS`
handle list did this job, and the sections below still name them; read them as the
flag and its allow-list. The owner tested Gists on staging on 31 October 2026. The
code is in `main`, so production has it too, off unless LiveKit is configured there
and an admin turns the flag on. On 1 November 2026 the owner dropped 1:1 calls and
meetings (PRs #54 and #62 closed, work parked); 1:1 calls, meetings and screen
sharing are design only and parked, not live work. · **Roadmap:**
`calls-and-meetings` (its dependencies include `direct-messages` and
`age-verification`, which gate calls and meetings, not Gists) · **UI spec:** `apps/web/DESIGN.md`, "Calls and
meetings" · **Related:** [ADR 0006](0006-age-status-model.md),
[ADR 0009](0009-notification-emails.md), [ADR 0011](0011-push-notifications.md),
[ADR 0016, direct messages](0016-direct-messages.md) (its design is on `staging`, the feature is not built),
`docs/governance/under-18-rollout.md`

## Decision

Members can make one-to-one voice and video calls, later join small group
meetings, later share their screen, host and join **Gists** (live audio rooms
with a few speakers and a large audience, modelled on X Spaces), and much later
record. The media server is
**LiveKit, self-hosted on its own small server** (not on the staging box, which
is memory-tight, and not LiveKit Cloud). The API decides who may join which room
and mints short-lived tokens; LiveKit only moves media.

**Owner decision (30 October 2026): self-host LiveKit.** Everything else here is
a proposal. The feature ships dark (off by default everywhere), and calls follow
the same gate as direct messages: 18 or over, age-verified, opted in, both
sides. Gists have their own gate (section 4a): verified adults, with no DM
opt-in. Until age verification exists, the built Gists use a temporary gate
instead: an active account whose handle is on the `CALLS_MEMBERS` allow-list,
with no age check (`apps/api/src/gists/eligibility.ts`); every account is an
adult's today (ADR 0006). **Minors are never in a call or a Gist.**

Facts about LiveKit below come from its documentation, read on 30 October 2026
and cited inline. Anything marked **(verify)** is from memory or an estimate and
must be checked before it is relied on. Prices and version numbers change.

## Context

- When this was written there were no calls, no realtime layer and no private
  content; Gists have since added the realtime layer (see Status). Phones are
  low-end Android on patchy, metered data (`apps/web/DESIGN.md`). Staging shares
  a Contabo box with Koinovera (`docs/deployment/staging.md`); production is its
  own netcup server. Neither should carry media.
- Media needs UDP and public IPs. Cloudflare's proxy carries HTTP(S) and
  WebSockets, not WebRTC UDP, so the media server cannot sit behind it
  (**verify** against Cloudflare's current product list; Cloudflare's separate
  TURN/Calls products are not used here).
- [ADR 0016, direct messages](0016-direct-messages.md) already defines the contact rules (opt-in, verified adults, requests,
  blocks, mutes). Calls reuse them rather than invent a second set.

## 1. Why LiveKit, self-hosted

**Options.** (a) LiveKit Cloud. (b) Self-hosted LiveKit. (c) Self-hosted Jitsi
Meet.

| | LiveKit Cloud | LiveKit self-hosted | Jitsi Meet self-hosted |
| --- | --- | --- | --- |
| Ops | none | one Go service plus a TLS proxy | several services (web, XMPP, focus, bridge); heavier **(verify)** |
| Auth fit | API mints tokens | same | JWT possible, but its own room and user model |
| UI | any, via SDKs | any, via SDKs | its own app, or an iframe; hard to match our 320px design |
| Data and cost control | vendor | ours | ours |
| Licence | service | Apache 2.0 | Apache 2.0 **(verify)** |

LiveKit server is Apache 2.0 (its README, via
[pkg.go.dev](https://pkg.go.dev/github.com/livekit/livekit-server@v1.13.1); the
newest release seen there was v1.13.1, June 2026, **not confirmed on GitHub**).
It is a single binary, scales on CPU and bandwidth, and its token model fits an
API that already knows who may do what.

**Recommendation: (b).** It is the owner's decision, it keeps media and metadata
under HeyNaija's control, and it gives full control of the UI. Jitsi is the
better pick only if we wanted a finished meeting product with no UI work; we do
not. **Keep (a) as a fallback:** the client and API must read the server URL and
keys from config and use only the LiveKit SDKs, so pointing a dev or staging
environment at Cloud is a config change, not a rewrite.

Cloud's published prices, for the cost model below
([livekit.com/pricing](https://livekit.com/pricing), read 30 Oct 2026): Build
free (5,000 participant minutes, 50 GB); Ship from $50/month (150,000 minutes,
250 GB, then $0.0005/min and $0.12/GB); Scale from $500/month. **Verify before
use.**

## 2. Server topology

**One dedicated small VPS, one node, no Redis at first.**

**Built for staging (31 October 2026).** `infra/livekit/` and
[`docs/deployment/livekit.md`](../deployment/livekit.md): a Contabo Cloud VPS 4 in
the EU (4 vCPU, 8 GB RAM, a 200 Mbit/s port), `rtc-staging.heynaija.ng` and `turn-staging.heynaija.ng` (DNS only),
LiveKit v1.13.11 and Caddy with its layer-4 module, both on the host network. It
differs from the sketches below in two ways, both noted where they apply: TURN
runs on 443 behind Caddy, and the webhook comes through Cloudflare.

- **Not behind Cloudflare.** The media host gets a **DNS-only** (grey cloud)
  record, for example `rtc.heynaija.ng`, and `turn.heynaija.ng` (names are
  placeholders). The orange-cloud proxy would break UDP.
- **Redis:** not needed for a single node; LiveKit enters distributed mode only
  when Redis is configured, and then Redis is required for the shared data
  store and message bus
  ([distributed mode](https://docs.livekit.io/transport/self-hosting/distributed/)).
  Do not point it at the app's Redis across the internet. If we ever run two
  nodes, give them their own Redis. Egress (recording, stage 4) probably also
  needs Redis **(verify)**.
- **Location:** the closest good-network region to Lagos. Candidates are a
  European city and Johannesburg; **I do not know which is faster to Nigerian
  mobile networks.** Measure round-trip time and loss from Lagos on MTN, Airtel
  and Glo before buying (open question 2).
- **Staging and production:** LiveKit's webhook config takes one signing key
  and a list of URLs, so two environments on one server would each receive the
  other's events. Recommend **one server per environment**: staging first, a
  second for production when the beta leaves the allow-list. **Owner decision
  (31 October 2026):** staging's is a Contabo Cloud VPS 4; production's is a
  netcup VPS 1000 ARM G12.5 of its own, not the production app server, which
  should not carry media.

### Ports

From [LiveKit's port list](https://docs.livekit.io/transport/self-hosting/ports-firewall/)
(read 30 Oct 2026):

| Port | Protocol | Use | Open to |
| --- | --- | --- | --- |
| 443 | TCP | HTTPS and WebSocket signalling, via Caddy to LiveKit's 7880 | world |
| 80 | TCP | Let's Encrypt HTTP challenge, redirect | world |
| 7881 | TCP | ICE over TCP, fallback when UDP is blocked | world |
| 7882 | UDP | all media on one port ("UDP mux"); when set, the 50000-60000 range is ignored | world |
| 5349 | TCP | TURN over TLS (built-in TURN) | world |
| 3478 | UDP | built-in TURN/STUN, optional | world |
| 6789 | TCP | Prometheus metrics, only if enabled | private only |
| 22 | TCP | SSH, as on the other servers | deploy key only |

**UDP: one port (7882 mux) over the 50000-60000 range.** Two ports per
participant by default makes a large range to open and review; one port is
simpler to firewall. The cost is that the kernel and LiveKit handle all media
on one socket, which is fine at our scale **(verify under load)**.

**TURN on 443 or 5349.** LiveKit says TURN/TLS defaults to 5349, and to use 443
when there is no load balancer, because 443 is the port restrictive networks
let through. Caddy owns 443 for signalling. Options: (a) TURN/TLS on 5349 and
accept that some networks block it; (b) a second public IP, Caddy on one and
TURN on 443 on the other; (c) TURN on 443 and a TCP-level router in front. **Recommendation:
(a) to start,** because most mobile carriers pass 5349 and 7881/TCP covers a
good share of the rest, and measure how many calls need relay. Move to (b) if
relay failures show up. **Built: (c).** LiveKit's own VM setup already puts a
layer-4 Caddy on 443 that routes by name: TLS for `turn-` is ended there and
passed to LiveKit's TURN as plain TCP (`turn.external_tls`), so TURN gets 443 on
one address with no certificate files to share. TURN needs its own domain and a CA-issued certificate
(self-signed does not work); LiveKit needs `turn.domain`, `turn.tls_port`,
`turn.cert_file` and `turn.key_file`
([deployment](https://docs.livekit.io/transport/self-hosting/deployment/)).

**Firewall and Docker.** Docker's published ports bypass ufw (the staging nginx
template says so). Run LiveKit and Caddy with `network_mode: host` **(verify
this is LiveKit's recommended mode)**, so ufw rules are the real rules.

### TLS

Caddy obtains and renews Let's Encrypt certificates for `rtc.` and `turn.` and
proxies 443 to `127.0.0.1:7880`. **Built:** Caddy also ends TLS for `turn.` and
passes TURN on as plain TCP (above), so LiveKit reads no certificate files and
needs no restart after a renewal.

### Config sketch (`infra/livekit/livekit.yaml`, not final; built as the `livekit` config in `infra/livekit/compose.yml`)

```yaml
port: 7880                       # behind Caddy; never published
log_level: info
keys:
  # LIVEKIT_API_KEY: LIVEKIT_API_SECRET, injected from .env, never committed
rtc:
  tcp_port: 7881
  udp_port: 7882                 # single-port mux
  use_external_ip: true
turn:
  enabled: true
  domain: turn.heynaija.ng
  tls_port: 5349
  udp_port: 3478
  cert_file: /certs/turn.crt
  key_file: /certs/turn.key
room:
  auto_create: false             # (verify the key) only rooms the API created
  empty_timeout: 300
  max_participants: 8            # stage 2; the API enforces it as well
webhook:
  api_key: LIVEKIT_API_KEY       # signs webhooks; must be one of `keys`
  urls:
    - https://<webhook host>/internal/livekit/webhook
prometheus_port: 6789            # bound to a private interface (verify the setting)
```

### Compose sketch (`infra/livekit/compose.yml`, consistent with `infra/deploy/`; built)

Same conventions as `infra/deploy/compose.yml`: a `name:`, the shared `logging`
anchor (10 MB x 5), `restart: unless-stopped`, settings and secrets from an
`.env` the deploy script reads and never commits, images pinned by version (the
LiveKit version is **chosen and verified at build time**, not here), config
rendered into a Compose `configs:` block as Kratos's is.

```yaml
name: heynaija-livekit
services:
  livekit:
    image: livekit/livekit-server:${LIVEKIT_VERSION:?}
    network_mode: host
    command: ["--config", "/etc/livekit.yaml"]
    configs: [{ source: livekit, target: /etc/livekit.yaml }]
    volumes: [caddy-data:/certs:ro]
    restart: unless-stopped
    logging: *logging
  caddy:
    image: caddy:2
    network_mode: host
    volumes: [./Caddyfile:/etc/caddy/Caddyfile:ro, caddy-data:/data]
    restart: unless-stopped
    logging: *logging
volumes: { caddy-data: {} }
```

Deploy like the others: a restricted SSH key that can only run a deploy script
(`docs/deployment/staging.md` step 4.4), the repo checked out at a commit on
`staging`, no builder on the box. A `docs/deployment/livekit.md` runbook comes
with the build PR.

### Webhook reachability (a trap)

Staging and production serve only Cloudflare's connections
(Authenticated Origin Pulls, `infra/deploy/nginx/heynaija.conf.template`).
LiveKit's server is not Cloudflare, so its webhook POST would be refused.
Options: (a) a separate DNS-only hostname with an nginx server block that serves
only `/internal/livekit/webhook` and allows only the LiveKit server's IP,
signature checked on top; (b) a private link (WireGuard) between the two
servers; (c) no webhooks, and the API polls LiveKit's room API. **Recommendation
(a).** (c) is the fallback if webhooks prove unreliable, which they may: LiveKit
says delivery is not guaranteed
([webhooks](https://docs.livekit.io/intro/basics/rooms-participants-tracks/webhooks-events/)).

**Built instead (31 October 2026): (d), through Cloudflare.** (a) needs a DNS-only
name pointing at the web server, which would publish the address Cloudflare
hides. So LiveKit posts to `https://<site>/api/internal/livekit/webhook` like any
other client; Cloudflare connects to the origin with its client certificate as
for every request; nginx lets only the LiveKit server's own address
(`LIVEKIT_WEBHOOK_FROM`, read from `CF-Connecting-IP`) reach that one path; a Next
rewrite passes the body unchanged to the API; and the API checks the signature.
A once-a-minute reconcile against LiveKit's room API (the API's `gist-queue.ts`)
covers lost deliveries, so (c) is already half there.

### Sizing and bandwidth (estimates, verify with a load test)

LiveKit's benchmark was a 16-core c2-standard-16: 150 publishers and 150
subscribers in one video room used 85% CPU with about 50 MB/s in and 93 MB/s
out; 10 audio publishers to 3,000 subscribers used 80%
([benchmarks](https://docs.livekit.io/transport/self-hosting/benchmark/)).
Our rooms are tiny, so the limit is more likely bandwidth than CPU.

- **Server:** 2 to 4 vCPU, 4 GB RAM, a 1 Gbps port and a bandwidth allowance of
  several TB a month or unmetered. **Estimate;** the first load test sets it.
  Memory is not the constraint (Go service, no Redis).
- **Per participant, estimates:** audio (Opus, voice) 16 to 32 kbps each way,
  so 0.12 to 0.24 MB per minute; 360p video 300 to 600 kbps, so 2 to 4.5 MB per
  minute; screen share 0.5 to 2 Mbps.
- **Server egress for a room of N with everyone on video** is about N x (N-1) x
  video bitrate. Eight people at 400 kbps is about 22 Mbps per room, which is why
  group video is capped and audio-first.
- **Cap by capacity, not hope.** The API counts live participants and refuses
  new calls past a configured ceiling ("Calls are busy, try again"), so an
  overloaded box degrades by saying no, not by dropping everyone.

### Nigerian mobile conditions (defaults)

- **Audio first.** Every call starts audio-only; the camera is an explicit
  choice. A "Data saver / audio only" switch is on by default when the browser
  reports `saveData` **(verify support)**.
- **Simulcast** on for camera (three layers, the top layer capped at 360p for
  camera; 720p allowed for screen share only), **adaptive stream** and
  **dynacast** on, so each viewer gets the layer that fits their tile and the
  publisher stops sending layers no one watches. These are `livekit-client`
  room options; the documentation describes adaptive stream and receiver-side
  quality caps
  ([subscribing](https://docs.livekit.io/transport/media/subscribe/)) but not
  defaults, so set them explicitly **(verify option names)**.
- **Low-resolution defaults:** 360p at 15 to 24 fps; audio with DTX (silence
  costs almost nothing) and redundant audio (RED) on lossy links. Screen
  share favours sharpness over frame rate (5 to 15 fps).
- **Clear voices on poor networks (Gists, built).** What makes a call sound
  clear is mostly the network path and noise, not bitrate, so the client
  (`apps/web/app/ui/gists/audio.ts`) does this. Opus is capped at **32 kbps**:
  `livekit-client` 2.23 defaults to 48 kbps ("music"), more on the wire with
  RED, which loses more to congestion on patchy mobile data. RED and DTX are on,
  stated explicitly though they are the SDK's defaults. While noise suppression is on,
  **RNNoise** removes background noise on the device (`noise.ts`, open question
  20), where the room's audio runs at 48 kHz; elsewhere the browser's own noise
  suppression is all there is. A web page cannot route sound to the earpiece
  as a phone call does, so a speaker is told once to use earphones, and the
  microphone settings say that Bluetooth makes a microphone sound muffled.
  LiveKit's per-participant connection quality puts **Weak connection** on a
  speaker's tile and tells a member when their own is weak, and a
  **Connection** sheet shows the route (UDP, TCP or relay), round trip, loss,
  jitter and concealment, with a line to copy for the Lagos measurement (open
  question 2).
- **Reconnect gracefully:** show "Reconnecting..." and keep the call; do not
  drop to a login page. Mid-call network changes (Wi-Fi to mobile) are the
  normal case.
- Show an approximate data-use line before a video call starts.

### Monitoring, health, backup

- Prometheus metrics on 6789, private only, scraped or checked by hand at
  first; alert on CPU, outbound bandwidth against the allowance, and packet
  loss. An uptime check on `https://rtc.<domain>/` as for the web app
  (**verify** what the root returns). The API also logs a call's join failures
  and reconnect counts (counts, never content).
- **Backup: none.** With no Redis the server holds no durable state; config is in
  git, secrets in `.env`. Rebuild is redeploy. The Caddy volume holds only
  certificates, which are reissued. Recording (stage 4) changes this.

## 3. Auth: the API decides, LiveKit obeys

LiveKit access tokens are JWTs signed with the API secret and carry the room,
the participant identity and grants (`roomJoin`, `canPublish`, `canSubscribe`,
`canPublishSources`) ([tokens](https://docs.livekit.io/frontends/authentication/tokens/)).

- **One endpoint:** `POST /v1/calls/:id/token`, session-authenticated. It runs
  `canJoinCall(member, call)` on live data and returns `{ url, token }`. The
  browser never holds the API secret.
- **Identity** is the member's opaque id, not the handle or email (LiveKit says
  identity and room name appear in logs). **Room name** is the call's uuid. The
  display name goes in the token's `name`, which is already public.
- **TTL: 10 minutes.** The token is for connecting; it is not the session. A
  short TTL bounds how long a removed member could reuse one, and LiveKit
  itself suggests 10 minutes or less
  ([tokens](https://docs.livekit.io/frontends/authentication/tokens/): the
  default is 6 hours, which is far too long). How an already-connected client
  keeps its session after expiry and how reconnects refresh tokens is
  **(verify in the SDK)**; the API must also mint a fresh token on each
  client-initiated reconnect.
- **Grants by role:** guests of a 1:1 call and meeting participants get
  `canPublish` limited to `microphone` and `camera`; `screen_share` is added
  only for a participant the host allowed (stage 3). `canPublishData` is false
  (no data channel; chat stays out of band).
- **Rooms are created by the API** (`CreateRoom` with `max_participants` and a
  short `empty_timeout`), never by a client joining; the server config keeps
  auto-create off **(verify)**.
- **Who may join which room** (checked at token mint, and again when LiveKit
  reports the join):
  1. The member is call-eligible (section 5) and the call is not ended.
  2. 1:1: only the two members of the call.
  3. Meeting: only members the host invited (or admitted from the waiting
     room), under `max_participants`.
  4. No block either way between the member and anyone already in the room or
     invited. A new join that would put a blocker and the blocked together is
     refused with a neutral "You can't join this meeting".
  5. Not on the call's removed list.
- **Kick and revoke.** The API calls LiveKit's room service: remove the
  participant, mute a track, update permissions, or delete the room to end the
  call. Kicking also adds the member to the call's removed list so no new token
  is minted. Without that list, a kick lasts only until the old token's TTL (on
  Cloud, LiveKit documents that a removed participant can rejoin with an
  unexpired token after a 10-minute window; **verify** the self-hosted
  behaviour). A member losing eligibility (block, suspension, lapse of age
  verification) is removed by a sweep every 60 seconds over live participants,
  and cannot get a new token.
- **Webhooks from LiveKit to the API.** `POST /internal/livekit/webhook`. The
  body is read raw and verified with the server SDK's webhook receiver
  (Authorization is a JWT containing a SHA-256 of the body, signed with the
  configured key); a bad signature is a 401 and logged. Events used:
  `room_started`, `room_finished`, `participant_joined`, `participant_left`,
  and (stage 4) `egress_*`. Handlers are idempotent by event `id`. **Delivery is
  not guaranteed**, so a webhook is a hint: call state (ringing, active, ended,
  missed) lives in Postgres, and a job reconciles it against LiveKit's list of
  participants every minute, so a lost `room_finished` does not leave a call
  "active". **For Gists the reconcile also compares each participant's
  permissions with the role stored in the database**, not only who is present:
  a failed demote, mute or remove `UpdateParticipant` call would otherwise leave
  the database saying listener while LiveKit still allows publishing, and nothing
  would repair it. A mismatch is corrected to the stored role (and the removed
  list is enforced) and logged. A `participant_joined` for someone who is no longer eligible gets
  them removed at once.

## 4. Product scope, in stages

Stages 1 to 4 (1:1 calls, meetings, screen share, recording) are parked since
1 November 2026 and kept as design; stage 5 (Gists) is built; section 4b says which of its gaps shipped.

Each stage ships behind the flag and is switched on for allow-listed adults
before widening, as in [ADR 0016, direct messages](0016-direct-messages.md).

1. **1:1 calls (voice, optional video).** Call from a DM thread or an accepted
   conversation's header. Ring for 30 seconds, then "missed call" in the thread.
   Either side can end. Audio-first. No groups, no screen share, no recording.
2. **Small group meetings.** A host creates a meeting, invites specific
   members, gets a waiting room, and has host controls. Up to 8 participants
   (an estimate, set by a load test). No public join links, no guests: everyone
   is an eligible member.
3. **Screen share.** One sharer at a time, host-allowed, in meetings and 1:1.
   Sharing is started from desktop browsers; whether Android and iOS browsers can
   share is **(verify; believed unsupported on most)**, so phones view only.
4. **Recording.** Server-side recording through LiveKit Egress to private R2
   storage, host-started only with every participant's visible consent. Blocked
   on counsel and governance (open questions 5 and 6). Not designed in detail
   here.

5. **Gists: live audio rooms.** Section 4a. Needs stage 1's server and token
   endpoint, not stages 2 to 4, so it can ship before them. Its gates are its
   own (`canListen`, `canHostGist`), not stage 1's `canCall`.

Out of scope: guests without accounts, video webinars, phone dial-in (SIP),
live captions in the first three stages (open question 8), virtual
backgrounds, chat inside a call.

## 4a. Gists (stage 5), modelled on X Spaces

A Gist is a live audio room: a host and a few speakers talk, and a larger
audience listens. It is not a meeting: most people in it can hear and cannot
speak, and anyone eligible may listen without an invitation.

**The name is Gists, never Spaces.** "Spaces" is X's name for its product, so
HeyNaija does not use it for this feature anywhere: not in the UI, copy, code,
routes, flags or tables. "Gist" is what Nigerians call a good chat, which is
what the room is for. X's product is named in this ADR only to compare with it.

**What X has** (from [X's Spaces help](https://help.x.com/using-x/spaces) and
[hosting help](https://help.x.com/en/using-x/spaces-hosting), read 30 October
2026; the sources disagree on exact limits):

| X Spaces | What HeyNaija does |
|---|---|
| Host starts a Space; up to 2 co-hosts and 11 speakers including the host (a third-party guide says 13 in all; **verify**) | Host, up to 2 co-hosts, up to 10 other speakers. Config values, set by a load test. |
| Listeners join from a card in the timeline, a profile, or a link | Listeners join from a **Live now** card (Home, the community page, the host's profile) or a link, shown only to eligible members (below). Audio only. |
| Listener taps Request, host or co-host approves | Same. The host can turn requests off. Approval changes the member's role, not a new join. |
| Host can invite a listener to speak directly | Same. Speakers are always chosen by a host or co-host; nobody takes the mic on their own. |
| Host and co-hosts mute, remove, report and block; blocking also blocks the account | Same, enforced by revoking publish rights and removing the participant through LiveKit, not by a client-side mute. A removed member is on the Gist's removed list and cannot rejoin it. Block rules are the Gist rules below, not section 3's. |
| Listeners react with preset emojis | Preset reactions only, sent to the API and rate-limited (see Signalling). No listener text in the room itself: nothing is typed into LiveKit, and there is no data channel or chat panel. |
| Replies under a Space | A **reply thread on the Gist's page**, under the room, not in LiveKit (migration `0037_gist_replies.sql`). Each reply is a post with `posts.gist_id`; replies under it inherit the id. It reuses the post reply stack (`createThreadReply`, `replyPage`, the reply bar, "Replying to @handle"), is loaded with the page and refreshed by "load new" (no realtime push), and is open before, during and after the Gist, with no end date; replies stay when it ends. Who may write: anyone who can see the Gist (the `gists` flag, the eligibility check, community membership, and no block with the host or the reply's author), narrowed by the host's reply controls (`gists.reply_audience`: everyone, following, mentioned, off; "mentioned" means named in one of the host's replies there), behind the `gistReplies` flag. The host can hide a reply (`posts.hidden_by_host_at`, its own placeholder, apart from a moderator's takedown). A reply is never read outside the Gist's routes: no feed, profile, search, hashtag page, trending, Discover or export for someone who cannot see it. A reply to the host or to a reply notifies as `reply`, linking to the Gist. Rollback: a release before migration 0037 reads only `reply_parent_id is null`, so rolling back with Gist replies in the database would show them in feeds, search, profiles and `/p/:id`; turning the flag off does not hide them. Before rolling back past 0037, soft-hide them (`removed_at = now()` where `gist_id is not null`) or accept that they appear; no sentinel `reply_parent_id`. |
| Schedule a Space and set a reminder | Built on 17 December 2026 (migration `0069_scheduled_gists.sql`, flag `gistScheduling`): see **Scheduling** under Data below. The host schedules on the website; members tap **Remind me**, and are told in the app and by push (ADR 0011) when the host starts it. Not by email: a digest (ADR 0009) arrives 5 to 30 minutes late. |
| Recording and replay, indefinite on newer apps | **None in stage 5.** Recording stays stage 4, blocked on counsel (open questions 5 and 6). |
| Co-host takes over if the host leaves | Same: co-hosts are tried in the order they were added, and the first who passes the standing check (below) becomes host. If none does, the Gist ends after 2 minutes. |

**Roles and LiveKit permissions.** One LiveKit room per Gist, created by the
API. LiveKit's documentation says a participant can join with publishing off and
be upgraded during the session, and that the server API `UpdateParticipant`
changes permissions
([access tokens](https://docs.livekit.io/guides/access-tokens),
[authentication](https://docs.livekit.io/home/get-started/authentication/);
**(verify)** both pages and the current URL layout at build time, since the rest
of this ADR cites the newer layout).

| Role | Token grant | Can do |
|---|---|---|
| Listener | `roomJoin`, `canSubscribe`; `canPublish` and `canPublishData` false | Hear, react, request to speak, leave |
| Speaker | listener token, then `UpdateParticipant` sets `canPublish` true, `canPublishSources` to the microphone only and `hidden` false | Also speak |
| Co-host | speaker, plus the API (not LiveKit) lets them approve, mute, remove | Moderate |
| Host | co-host, plus end the Gist, settings, add or remove co-hosts | Everything |

**Every Gist token is a listener token**, whoever holds the role, so a token
that outlives a role change can never speak. It comes from section 3's token
endpoint, which for a Gist room checks `canListen`, the Gist block rule, the
removed list, the room lock and the listener cap (all below) instead of
`canJoinCall`. Speaking is granted only by the API calling `UpdateParticipant`
after it has re-checked eligibility and the role in the database, and is taken
back the same way (demote, remove, ban). On every join, reconnect and
`participant_joined` webhook, the API resets the participant's permissions to the role stored in the database, so a rejoin after
a demotion comes back as a listener. Section 3's note that an unexpired token
can rejoin a room still applies, which is why the token carries nothing but
listening. Source limiting means a speaker cannot publish video or share a
screen. Host "mute" means revoking `canPublish` (LiveKit's server-side track
mute may not stop a publisher unmuting themselves, **verify**); a muted speaker
asks to speak again.

**Signalling.** Requests to speak, invites, approvals, reactions and role
changes do not use LiveKit data messages: listeners have `canPublishData` false.
They go to the API over its normal HTTP endpoints and come back over the web
app's existing live channel or short polling (the Context section says there is
no realtime layer, so this is a build-time choice to make, not a given).
Reactions are rate-limited per member and batched into counts, and a listener
can have one open speak request at a time.

**Who can see whom.** Listeners join LiveKit as `hidden` where its grant allows
(**verify**), so the 200 clients do not receive a participant list that names
them. Promotion clears `hidden` in the same `UpdateParticipant` call, so
listeners can see who is speaking; a demotion and the reset on rejoin set it
again. The room shows speakers and a listener count. The host and co-hosts see
the listener list through the API, because they moderate; other listeners do
not. Nobody can use presence to tell what a particular member is listening to.

**Who may take part (the safety question that is new here).**
- **Gists have their own gates, not `canCall`.** Section 5's `canCall` needs
  DMs opted in and the separate "Allow calls" switch (default off), which suits
  a private call and would leave almost nobody able to listen to a public room.
  Two functions, both server-side from live data: **`canListen`** (active,
  age-verified at `verified`, not suspended; no DM opt-in and no "Allow calls")
  and **`canHostGist`** (everything in `canListen`, plus the standing rule
  below). A **speaker** needs `canListen` plus `canHostGist`'s standing check; a
  member's own choice to speak is still made by tapping Request. **Built
  instead, for now:** `canJoinGist` (the design's `canListen`) and `canHostGist`
  in `apps/api/src/gists/eligibility.ts` both end in one temporary check: the
  account is active and its handle is on the `CALLS_MEMBERS` allow-list. There is
  no age check, because age verification does not exist yet (ADR 0018), and no
  standing rule. When age verification exists, that one check is replaced by this
  section's gate.
- **Host and speakers: verified adults in good standing** (the gate above).
  Hosting also needs a clean standing: no active suspension and no
  upheld report for abuse in a Gist in the last 90 days (a proposal). The same
  standing check applies when someone is **made a co-host** and when a co-host
  **takes over**; a member who may not host cannot be appointed, a co-host who
  fails the check is passed over for the next, and if none passes the Gist ends
  instead.
- **Listeners: `canListen`, verified adults too** (open question 12). A public live room
  cannot be previewed, and **minors are never in a call or a Gist.** Letting
  unverified adults listen is a governance decision, not an engineering one.
- **Who is shown a Gist.** The Live now card, the join page and a shared link
  all require `canListen` (not `canCall`). A minor, an
  unverified or opted-out member, and a logged-out visitor get nothing: no card,
  and the link shows the same not-found page as any other missing page. **Changed
  (1 November 2026):** while Gists are on, a logged-out visitor is first asked to
  sign in, at the link's own address, and comes back to it afterwards to get the
  Gist or the not-found page like anyone else; before, a member who was on the
  list but signed out had no way back to a shared link. The prompt is the same
  at every Gist address, real or not, so it says nothing about any Gist, and a
  link preview (fetched signed out) shows only what a Gist is. With Gists off it is
  still the not-found page. A **Gist
  card inside a post** (stage 5, section 4b) shows an ineligible viewer exactly
  the deleted-post placeholder, byte for byte, with no title, host, time or
  Live/Ended state, so the card cannot be told apart from a deleted post. A Gist
  can be public (any eligible member) or **community-only** (members of one
  community); never invite-only, never guests without accounts. "Public" here
  means open to any eligible member, not discoverable by strangers. **Built
  (31 October 2026):** the Live now card on Home, from `GET /v1/gists/live`,
  which lists a Gist only when opening it would succeed (allow-list, community,
  removed list, the block rule); community pages and profiles come later.
- **Blocks in a Gist are not section 3's meeting rule.** That rule refuses any
  join that puts a blocker and a blocked member in one room, which in a
  200-person room lets one early joiner lock others out. In a Gist a block is
  checked against the host, co-hosts and speakers only: you cannot join a Gist
  when the host or a current speaker is someone you blocked or who blocked you,
  and a speaker is not promoted past that check. Two listeners who blocked each
  other can share a room, and blocking never reveals itself to the other side.
  **Blocks that arise inside a room** (a listener's block is only checked at
  join, so something must say what happens after): when a member is promoted, a
  co-host takes over as host, or someone blocks the host or a speaker mid-Gist,
  the **affected listener is the one who leaves**: the next reconcile (and an
  immediate check on promotion or takeover) disconnects any listener who has
  blocked, or been blocked by, the host or a current speaker, and shows them
  the neutral "This Gist ended for you". Promotion is not refused on a
  listener's account, so one listener's block cannot stop a Gist from adding a
  speaker (the lock-out this rule exists to avoid). A promoted speaker or new
  host is still checked against the host and the other speakers, as above. A
  proposal for governance to confirm.
- **Moderation is live and human.** There is no text to review and no
  recording, so the tools are the host's: mute, remove, end. Any participant
  can **Report** a Gist (not just a person): the report carries the Gist id,
  host, time and participant list, and stage 5 stores no audio. Moderators see
  that metadata, not the conversation (open question 4). Reports do not stop a
  Gist on their own, since a group could file false ones. Instead:
  a moderator can **end a Gist** and revoke its link on the metadata alone;
  reports from distinct, long-standing members count more than a burst from new
  accounts; and a Gist with several such reports is hidden from the Live now
  card and queued for a moderator (a proposal, tuned by use). **Built (31
  October 2026):** Report in the room, for everyone in it but the host; the
  report records who is in the room then (`gist_report_participants`); the
  moderation queue shows it to site moderators and to the Gist's community
  moderators, with **End the Gist** (the room is closed first, then the decision
  logged). Account deletion keeps a reported Gist as evidence. Not yet: hiding a
  much-reported Gist from Live now, weighting reports by account age, and the
  host standing rule.
- **Raids and hosts.** The host can **lock the room** (no new listeners), set a
  lower listener cap for that Gist (both built), and require that listeners
  follow the host or are in the community (design only: not built). Joins are
  rate-limited per member and per Gist, so a
  group cannot fill the cap in a burst; the cap counts only eligible, joined
  members. A host who repeatedly has Gists ended is barred from hosting by
  the standing rule above.
- **No new surface for strangers.** A Gist card never shows a member to someone
  who blocked them or was blocked by them, and a blocked member cannot join.

**Capacity and cost (estimates, verify with a load test).** Listeners only
subscribe to audio. Speaking is the expensive part: each active speaker's audio
is sent to every listener. At about 32 kbps per Opus speaker stream
(**verify**), 3 people talking at once and 200 listeners is roughly
19 Mbps of audio payload out of the server; plan for about 30 Mbps once
packet overhead and a few noisy speakers are counted. The server is sized on outbound bandwidth, not CPU,
and one node's NIC and provider bandwidth quota set the audience cap. Start
with a configured cap of 200 listeners, measured on the real server in Lagos,
and a hard refusal (not a degraded stream) above it. The API sets
`max_participants` on every Gist room at creation, since the server default in
the config sketch is 8. **Cost:** one hour at that load is about 13.5 GB out at
the 30 Mbps planning figure (8.6 GB of it audio payload) and about 12,000
participant-minutes (200 listeners for 60 minutes). One such hour is close to
the whole growth-stage 15 GB a month in section 7, and more than twice the Cloud
Build tier's 5,000 minutes. Section 7's finding that Cloud is "cheaper or free
through the growth stage" holds for meetings and calls, not for Gists, so Gists
are costed against the self-hosted server's bandwidth quota instead. Listeners
download about 43 MB an hour of audio, more with packet overhead; the room shows
this, and the design adds a data-saver choice (section 4b, gap 3: the hint is
built, the choice is not). A bigger audience means a
second node and LiveKit's distributed mode, which needs Redis (section 2); that
is a later decision.

**Data (built; migrations `0029_gists.sql` and `0032_gist_reports.sql`).**
`gists`: id, host, optional community, title, status (`scheduled | live |
ended`), `scheduled_for`, started and ended times, peak listeners, and the host's
room settings (`locked`, `listener_cap`, `requests_open`). `gist_members`: gist,
member, role (`host | cohost | speaker | listener`), joined and left times, the
LiveKit connection, `speak_requested_at`, who changed their role and when, and
who removed them and when. Reports on a Gist use `reports.gist_id`, with
`gist_report_participants` recording who was in the room. Ended Gists keep these
rows and no audio. Retention is open question 13.

**Scheduling (built 17 December 2026; migration `0069_scheduled_gists.sql`).**
- On **Start a Gist** the host picks **When**: **Now** or **Later**, and **Who can
  listen**: everyone, or the members of one of their communities. **Later** is
  offered only with the `gistScheduling` flag on. Off, nobody can schedule, and
  Gists already scheduled can still be started, moved and cancelled. The flag stays
  off in production until the apps that understand a scheduled Gist (1.3.0) are out:
  older apps treat every status but `ended` as live.
- A scheduled Gist has `status = 'scheduled'`, its `scheduled_for`, and no LiveKit
  room. It may be set 10 minutes to 30 days ahead, and a host may have 3 waiting at
  once (`GistsService` `SCHEDULE`, checked under an advisory lock per host).
- Its page shows when it starts, its host, and **Remind me** (`gist_reminders`, one
  row per member). Its host sees how many asked, and has **Start now** (from 15
  minutes before), **Change time** (website only), **Cancel Gist** and **Copy link**.
  Replies under it work as for a live Gist. Joining it answers `not_started`.
- Nothing starts by itself. **Start now** (`POST /v1/gists/:id/start`) makes the room
  and turns it live, refused while the host has another live Gist. If nobody starts
  it, the Gist job (`reconcile`, every minute) ends it 1 hour after its time.
- **Coming up** on Home lists the next 7 days' scheduled Gists the member may open,
  at most 5, soonest first, each with **Remind me** (`GET /v1/gists/upcoming`). It
  applies the same checks as Live now: the flag, community membership, the removed
  list and blocks. A Gist that did not start stays on it for an hour after its time.
- Anyone who can open a scheduled Gist can report it; a moderator's **End the Gist**
  calls it off. Account deletion ends the member's scheduled Gists and deletes their
  reminders and the reminders on their Gists; the export lists their reminders
  (format 28).

**Notifications.** One kind, `gist_reminder`, with `notifications.gist_id` and a
`detail`: `started` when the host presses **Start now**, `moved` when the time
changes, `cancelled` when the host or a moderator calls it off, and `missed` when it
ends unstarted. It goes only to members who tapped **Remind me** and can still open
the Gist (checked when it is written and again when it is read), in the app and by
push, never by email (it is written with `email_settled_at` set). It is not in the
notification settings: a member who does not want it does not tap **Remind me**.
Started, cancelled and missed are sent once per member; moved, each time. A live
Gist notifies **no one** by default beyond the Live now card; "Notify my followers"
is a host option limited to once per Gist and rate-limited per host, so a Gist
cannot become a broadcast tool (design only: not built).

**Feature flag.** Gists have their own switch, `CALLS_GISTS_ENABLED`,
separate from meetings and screen share (section 7), off by default, and stage
5 is rolled out on its own: allow-listed adults first, then wider. Stage numbers
are scope labels, not release order.

**Web client.** The Live now card and the Gist room are in
`apps/web/DESIGN.md`, "Calls and meetings", which has a "Gists" subsection
for what is built. On a phone the room is a bottom sheet that stays when the
reader leaves the page, with a mini bar to return; mute and leave are always in
reach, and the page works with a mic denied (listen only).

## 4b. Gaps in the first design, and what stage 5 does about each

These came out of a review of 4a against X Spaces and against how our members
use the web. Each has a recommendation. Gists are
built, and this is what shipped, checked against `staging` on 2 November 2026
(rows 2, 4, 8 and 9 rechecked on 3 November 2026):

| Gap | State | Evidence |
|---|---|---|
| 1 Phone audio | shipped | screen wake lock and "keep this screen open" note (`gist-room.tsx`); since 13 November 2026 the Gist is held above the pages (`gist-provider.tsx`), so it keeps playing while the member reads the rest of the site, with a bar on every other page (`gist-dock.tsx`), a Gists button in the top bar (`gists-button.tsx`; since 16 November 2026 its panel is where Start a Gist is offered, and Home no longer has the form), and a Media Session entry whose pause silences the Gist without leaving it (`lib/gist-media.ts`); listening with a phone locked is still unmeasured |
| 2 Captions | not shipped | the room neither says it has no captions nor offers "Captions by the host" |
| 3 Listener data use | partly | a text data-use hint (`apps/web/lib/gists.ts` `dataUseHint`); sound starts only when the member taps Join; no data-saver choice |
| 4 Testing | partly | shipped: unit tests of the gate (`apps/api/src/gists/eligibility.test.ts`); one e2e test with Chromium's fake-media flags against a local LiveKit container (host goes live, a listener asks to speak and is given the mic: `e2e/tests/gists.spec.ts`, skipped in CI, which has no LiveKit) and the switched-off cases (`gists-dark.spec.ts`); not shipped: e2e tests for a removed or a blocked member |
| 5 Sharing | partly | Live now card on Home (`live-now.tsx`); no Gist card in a post |
| 6 Host tools | partly | shipped: speaker queue (`requests_open`, `gist_members.speak_requested_at`, `requestToSpeak`) and visible muted state (`stage.tsx`, `audio.ts`); design only: pinned links, host handover |
| 7 Abuse | partly | shipped: reports and moderator end (`0032_gist_reports.sql`, `end_gist`, `report-gist.tsx`), one live Gist per host (`gists_one_live_per_host_idx`), 5 starts an hour (`rate-limit.ts`), lock-room and lower-cap tools (`locked`, `listener_cap`, `settings()`, `host-panel.tsx`); design only: daily cap for accounts under 30 days, "Notify my followers" and its rate limit, category, host-standing rule |
| 8 Operations | partly | shipped: a setup runbook and day-to-day table with status, logs and an off switch (`docs/deployment/livekit.md`); not shipped: bandwidth alerts, node metrics, a webhook-silence alert, an on-call name |
| 9 Cost | not shipped | no Gist-hours counter in the admin view; a provider-account bandwidth cap, if any, is not recorded in the repo |

The text below is the original recommendation for each gap.

1. **Phone audio.** A web page can lose its audio when the screen locks or the
   member switches apps, most of all on iOS Safari. Gists are listened to with
   the phone in a pocket, so this is the largest product risk. Stage 5 on the
   web is **listen with the screen on**, said plainly in the room ("keep this
   screen open"). A Media Session entry and a wake lock are used where the
   browser allows it **(verify per browser)**. Reliable background listening
   needs the native apps (roadmap `native-apps`), so stage 5 does not promise
   background listening on phones until it is measured. Recommend a spike on real
   Android and iPhone before any promise.
2. **Captions.** A live audio room with no text excludes deaf and
   hard-of-hearing members, and X offers captions. The cost and privacy of
   transcription are open question 8. Recommend: not in the first release of
   stage 5, said plainly in the room, and a Gist can be marked **"Captions by
   the host"** (a speaker types key points into a pinned note) as a stopgap.
   Revisit before widening past the allow-list.
3. **Listener data use.** About 43 MB an hour of audio at three speakers, more
   with packet overhead (section 4a). Recommend a **data-saver choice** on
   mobile data (no audio until the listener taps Listen, never autoplay), a
   visible "using mobile data" hint where the browser reports the connection
   type **(verify support)**, and the room never starting video. Measure real
   use on a Nigerian mobile connection during the load test.
4. **Testing.** Browsers need a real audio device to test WebRTC. Recommend
   Chromium's fake-media flags (`--use-fake-device-for-media-stream`,
   `--use-fake-ui-for-media-stream`) for end-to-end tests against a LiveKit
   server in a container, with one test per role (host, speaker, listener,
   removed member, blocked member) **(verify the flags in the pinned Playwright
   version)**. Unit tests cover the role and eligibility functions. Real
   network conditions (loss, jitter) are a manual test on the production server,
   not CI.
5. **Sharing a Gist.** X lets a Space be posted as a card. Stage 5 allows
   sharing a Gist's link and a **Gist card in a post** (title, host, time, and
   "Live" or "Ended"), which obeys the same eligibility: a member who cannot
   join sees exactly the deleted-post placeholder, with no title, host, time
   or Live/Ended state (section 4a, "Who is shown a Gist"). The card carries no
   listener names.
6. **Host tools.** Beyond mute, remove and end: a **speaker queue** (requests
   in the order made, one open request per member), **pinned links** (the host
   pins up to three links, each checked against the existing link rules), a
   visible muted state for each speaker, and a **host handover** prompt before
   the host leaves. No polls or co-streaming in stage 5.
7. **Abuse by hosts and rooms.** A per-host limit (for example one live Gist at
   a time, and a daily cap on Gists started by an account under 30 days old), a
   rate limit on "Notify my followers", a required title and category that are
   checked like post text, and the lock-room, lower-cap and moderator-end tools
   in 4a. A host whose Gists are repeatedly ended loses hosting through the
   standing rule. Numbers are proposals, tuned from use.
8. **Operations.** The media server needs its own checks and a runbook before
   anyone is told it exists: bandwidth against the provider quota with alerts at
   60 and 80 percent, CPU and packet loss per node, live rooms and listeners as
   metrics, an alert if the webhook endpoint stops receiving, a documented way to
   end every live room (the flag deletes rooms, section 7), and a named person
   on call during the first allow-listed Gists. Section 2's monitoring list is
   extended with these; the load test that sets the 200-listener cap also sets
   the alert thresholds.
9. **Cost.** Gists are costed on bandwidth (4a): about 13.5 GB an hour at the
   example load, 8.6 GB of it audio payload. Recommend a monthly cap on
   bandwidth in the provider account, a Gist-hours counter in the admin view, and a decision from the numbers after
   the allow-listed period on whether a Gist listener cap or a longer-term
   plan is needed. No dollar figure is given here because provider pricing and
   the server choice are open (open question 2).

## 5. Safety

Calls are live and leave no text for a moderator to read, so the gate is
tighter, not looser.

**1:1 calls follow the DM gate ([ADR 0016, direct messages](0016-direct-messages.md)), and would be built on it (they are parked).** A member is
**call-eligible** only when they are DM-eligible (active, age-verified at
`verified`, DMs opted in) **and** have turned on a separate "Allow calls" switch
(default off). Both sides must be eligible on every call, checked server-side
from live data in one function (`canCall`), the way `canMessage` is.

- **No calls from strangers.** A call rings only inside a conversation that is
  in the recipient's inbox: the recipient follows the caller, or the
  conversation is accepted. Otherwise the caller can only send a **call
  request**, which is a message request ([ADR 0016, direct messages](0016-direct-messages.md) section 2): the recipient sees
  "[name] would like to call you" in Requests with Accept, Decline and
  Block-and-report. Accepting opens the conversation; it does not start a call.
  The caller is told only "Waiting for [name]". Muted senders' requests go to
  Requests with no notification; blocked ones are refused with the same neutral
  error as DMs.
- **Minors never.** Under-18, unknown-age, `declared`-only and `reviewed`-only
  members are not eligible, so cannot start, receive, join, be invited to or be
  listed in a call, and the UI shows them nothing about calls except the
  Settings prompt to verify. The age rule lives in code, not config, as for
  DMs, with a test that fails the build if it is bypassed. A lapse removes the
  member from any live call within a minute.
- **Rate limits.** Call attempts per member per hour and per recipient, and
  call requests per day, to stop ring-spam. A recipient who declines twice in a
  row suppresses that caller for 24 hours **(proposal)**.
- **Mute and Do Not Disturb.** A muted conversation does not ring. A global "no
  calls" switch is the Settings switch above.

**Group meetings.**

- **Host controls:** invite, admit or deny from the waiting room, mute a
  participant, turn off a participant's camera or screen share, remove (with
  the removed list above), lock the meeting, end it for everyone. Moving the
  host role if the host leaves, to the longest-present participant, never to
  nobody.
- **Waiting room:** a participant who is invited but arrives after the host or
  after the meeting is locked waits; they receive no token until admitted, so it
  is enforced by the API, not the client.
- **Report.** In-call "Report" on a participant or the meeting. With no
  recording the evidence is metadata only: the call id, who was present, join
  and leave times, and the reporter's note. This feeds the existing reports queue
  with a `call` target and the `child_safety` reason from [ADR 0016, direct messages](0016-direct-messages.md). Block and
  Leave in the same step.
- **Moderator access** to a live or past call is an **open question for
  governance** (question 4). Recommendation: no moderator ever joins a call
  silently or listens in; moderators see report metadata only, as for DMs.
- **No call content in logs.** The API stores call rows and participant times,
  not media. LiveKit logs carry identities (opaque ids), not names.

**Recording** (stage 4, all open): consent must be explicit and visible; a
member who does not consent cannot be in a recorded meeting; retention, who may
view, and how law enforcement preservation works are for counsel (question 5).

**Notifications (ADR 0009 and 0011 rules).** A lock screen is public. Push for an
incoming call: title "Incoming call", body "[display name] is calling", **no
handle, no thread text, never the call's topic**, one notification per call,
replaced by "Missed call from [display name]" or removed on answer. A call
request: "New call request", no name. No email for calls; the digest may carry
"You have a missed call" with a count and a link and no name. Calls on the web
are not like a phone: a web push is a notification, not a ringing screen, and a
browser tab that is closed cannot ring. The call UI says so ("keep HeyNaija open
to receive calls") and the design does not promise reliable ringing.

**Privacy copy** (for counsel, as in [ADR 0016, direct messages](0016-direct-messages.md) section 8): calls pass through our
server and are not end-to-end encrypted; media is not recorded or stored unless
a recording is announced; the server sees who called whom and when.

## 6. Web client plan

**Options.** (a) `livekit-client` with our own components. (b)
`@livekit/components-react` prebuilt layouts. (c) A mix: `livekit-client` plus
the hooks and headless parts of `@livekit/components-react`.

**Recommendation: (c).** The prebuilt conference UI will not match our
tokens or fit 320px, but the hooks (participants, tracks, connection state)
save real work. Load all of it with a dynamic import on the call route only, so
the feed's bundle does not grow. Bundle size is **unmeasured**; put a budget
check in the build PR.

- **Permissions UX.** A pre-join screen before any browser prompt: who is
  calling, "Join with audio" (default) and "Join with video" buttons, a mic
  level meter and device picker, a preview that never publishes. Ask for the
  microphone on audio joins, the camera only when the camera is turned on. Our
  own explainer comes first ("HeyNaija needs your microphone so others can hear
  you"), then the browser prompt. If denied: a card with how to re-enable in the
  browser, and an option to join listen-only. Never auto-start the camera.
- **320px layout.** One active speaker large, others as a horizontally
  scrolling strip of at most 4 tiles, the rest behind a "People (n)" sheet.
  Controls in a bottom bar of 44px targets (mic, camera, share if available,
  people, end), with the bar visible without scrolling at 320 x 568. Text 16px
  in inputs. Adaptive stream means only visible tiles cost data. Landscape
  hides the strip.
- **Accessibility.** Every control is a button with an accessible name and
  state ("Microphone, on"); full keyboard operation and visible focus; shortcuts
  (M mute, V camera, Esc to leave the people sheet) that do not clash with
  screen readers and are listed in a help dialog. A polite live region
  announces "Ada joined", "Ada left", "You are muted", "Reconnecting", "Call
  ended"; never announce speaking changes continuously. Respect reduced motion
  (no speaking animation beyond an outline). Contrast per DESIGN.md tokens.
  **Captions are an open question** (question 8).
- **Failure states:** no network, token refused ("This call is no longer
  available", never why), server busy, browser unsupported, microphone in use by
  another app.

## 7. Feature flag, rollout and cost

**Flag.** `CALLS_ENABLED` (API env, default `false` everywhere), read by the web
only through `GET /v1/me` as `features.calls`, so a build with it off ships no
live call route. `CALLS_MEMBERS` allow-list of handles for the beta. Settings
`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and the webhook key are
optional in `infra/deploy/compose.yml` (the `:-` pattern), empty means calls are
off. Separate stage switches `CALLS_MEETINGS_ENABLED`, `CALLS_SCREENSHARE_ENABLED`,
`CALLS_GISTS_ENABLED` and `CALLS_RECORDING_ENABLED` (the last locked off in code until counsel
signs off). Flag off ends nothing in the database but refuses new calls; live
calls are ended by deleting their rooms. A kill switch for a stuck server is
the flag.

**Rollout.**

1. This ADR reviewed; open questions answered.
2. LiveKit server stood up for staging, reachable, load-tested from Lagos on
   mobile networks (RTT, loss, relay rate). No feature code yet.
3. Backend (rooms, tokens, `canCall`, webhooks, reconciliation) behind the flag,
   tests first for every rule in section 5 and 3.
4. Web client, 1:1 only, with e2e tests of the flows that can run without real
   media (the gate, tokens, webhooks, UI states) and a manual device matrix.
5. Safeguards sign-off: `age-verification` and `direct-messages` live, privacy
   copy, moderator runbook, governance answers.
6. Enable for a named adult allow-list, then all eligible members; then repeat
   per stage (meetings, screen share, Gists).

**Cost model (a sketch; every number is an assumption to replace with
measurement).**

Assumptions: 200 call-eligible members after the beta; 20% make calls in a
month; average 6 calls of 8 minutes each, 80% audio-only; group meetings later.
That is 40 x 6 x 8 x 2 sides = about 3,840 participant minutes a month, rising to
perhaps 20,000 with growth and meetings. Data: audio 0.2 MB/min and video 3
MB/min per participant, so 20,000 minutes at 80/20 is about 20,000 x (0.8 x 0.2 +
0.2 x 3) = about 15 GB a month.

| | Self-hosted | LiveKit Cloud |
| --- | --- | --- |
| Early (about 4,000 min, 3 GB) | a small VPS, **about $10 to $40/month (estimate)**, plus operator time | Build free tier covers it (5,000 min, 50 GB) |
| Growth (about 20,000 min, 15 GB) | the same VPS | Ship at $50/month covers it (150,000 min, 250 GB) |
| Heavy (about 500,000 min, 400 GB) | one larger VPS or two, **$50 to $150/month (estimate)** | roughly $50 + 350,000 x $0.0005 + 150 x $0.12 = about $243/month |

On these numbers Cloud is cheaper or free through the growth stage and
self-hosting wins only at high volume. The reasons to self-host are control,
data location and independence, not money, and the bill that matters early is
operator time (patching, TLS renewal, a 3am server). That is the owner's
decision; this ADR records the trade-off so no one is surprised. Check the
real VPS and bandwidth prices at purchase. Recording adds storage and egress
CPU, not modelled.

## Consequences

- A second server to run, patch, monitor and pay for, with UDP exposed to the
  internet; one more thing that can be down.
- Calls inherit DM's dependencies: nothing is switchable until an age check
  yields `verified` and DMs exist. Until then the calls and meetings parts stay design only (and are parked); Gists are built.
- The webhook path needs a deliberate hole in the Cloudflare-only origin rule.
- Moderators cannot see calls; abuse handling depends on reports and metadata.
- Web ringing is weaker than a phone's; some members will miss calls. We say so.

## Open questions

Each has a recommendation; the PR description repeats them.

1. **Is Cloud acceptable as the interim host** while the server and runbook are
   built (and fallback if the VPS fails)? Recommend yes for dev and staging
   experiments only, never production, because the code is the same.
2. **Where is the server, and which provider?** Needs a measured Lagos test.
   Recommend choosing on measured loss and RTT, not on price. *Provider decided
   (31 October 2026): netcup for production (its own VPS 1000 ARM G12.5),
   Contabo for staging. Still open: which netcup location, chosen on the Lagos
   measurement.* The room's Connection sheet gives the figures to record
   (`docs/deployment/livekit.md`, "Measuring from Lagos").
3. **TURN on 443 (second IP) or 5349?** Recommend 5349 first, measure.
4. **Moderator access to live or past calls?** Recommend none; metadata from
   reports only. Governance decision.
5. **Recording: consent, retention, preservation, lawful requests.** For counsel
   (including Nigerian data-protection duties). Recommend not building stage 4
   until answered, and recording locked off in code.
6. **Is stage 4 wanted at all?** Recommend defer; the privacy and safety cost is
   high for a community platform.
7. **Group size and who may host.** Recommend 8 and verified, opted-in adults
   only; no guests.
8. **Captions.** Options: none; browser speech recognition (unreliable,
   sends audio to the browser vendor); server transcription (cost, privacy,
   and it is a form of recording). Recommend none for stages 1 to 3, and
   revisit with governance; say plainly that calls have no captions.
9. **One server or two (staging and production)?** Recommend two.
10. **Is "no calls without an existing conversation" too strict?** It means
    first contact is always a request. Recommend keep: it is the same rule as
    DMs and the safe default.
11. **Roadmap dependencies.** *Closed (3 November 2026):* [ADR 0016, direct
    messages](0016-direct-messages.md) is on `staging`, and `direct-messages` and
    `age-verification` are now in the `calls-and-meetings` roadmap entry's
    dependencies. They gate 1:1 calls and meetings, which are parked since
    1 November 2026, not the built Gists.
12. **Who may listen?** Recommend verified adults, the same age rule as calls,
    through `canListen` (section 4a), without the DM opt-in or "Allow calls"
    that `canCall` needs. Opening it to unverified adults or to minors is a
    governance decision, and a public live audio room cannot be moderated
    beforehand. Until age verification exists, the built Gists answer this with
    the temporary `CALLS_MEMBERS` allow-list (section 4a), so this question is
    still open for when Gists leave that beta.
13. **How long are Gist records kept?** Metadata only (no audio). Recommend 90
    days, longer for a Gist under a report.
14. **Audience cap and node size.** Recommend 200 listeners and, on the mic,
    the host, 2 co-hosts and 10 other speakers (13 in all) to start, set from a
    load test, with a hard refusal above the cap.
15. **Should a Gist be able to notify followers when it goes live?** Recommend
    once per Gist, rate-limited, host-chosen.
16. **How do clients get live role changes, requests and reactions?** The app
    has no realtime layer today. Recommend short polling (a few seconds) for
    stage 5, and a decision on a push channel only if a Gist proves it is
    needed; never `canPublishData` for listeners.
17. **Do listeners join `hidden` and is the listener list visible to
    co-hosts only?** Recommend yes (section 4a), subject to LiveKit supporting
    it as described **(verify)**.
18. **Phone audio.** Is "listen with the screen on" acceptable for the first
    release, or is Gists held until the native apps exist? Recommend ship to
    the allow-list with the limit stated, and measure before widening.
19. **Captions for Gists.** Is the "captions by the host" stopgap enough to
    start, or must server transcription (open question 8) come first? Recommend
    the stopgap for the allow-list, a decision before widening.
20. **Voice effects (pitch shifting, voice changers, "voice masks") in Gists
    and calls.** Not built. The audio path cleans up the sound around a voice
    and never changes the voice: the browser's own noise suppression, echo
    cancellation and automatic gain control, and RNNoise noise removal on the
    device while noise suppression is on. *Decided (5 November 2026): removing
    background noise does not change who a voice sounds like, so it is outside
    this question.* A disguised voice in a live public room is a
    means of impersonating someone and of evading a mute, a removal or a
    report, and a room that leaves no recording cannot be corrected afterwards.
    Recommend: do not offer any effect that changes who a voice sounds like,
    until governance decides; if one is ever allowed, say so in the room to
    everyone ("this speaker is using a voice effect"), and let a host switch it
    off for their Gist.
