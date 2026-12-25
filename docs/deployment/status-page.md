# The status page

The status page shows staging and production: what each runs, whether each part is
healthy, the builds and deploys, and each blue/green deploy step by step
([ADR 0042](../adr/0042-infrastructure-page.md)). It runs on a Cloudflare Worker, off
our servers, so it still works when they do not.

It has two addresses:

| Address | Who | What |
|---|---|---|
| `status.heynaija.ng` | Everyone | The public view |
| `ops.heynaija.ng` | The people you list in Cloudflare Access | The owner's view, and the address the servers send their reports to |

The Worker is in `infra/status-page/`. It is deployed by hand from your Mac with
Wrangler, not by GitHub. Its keys are Worker secrets: none is in GitHub or in the
repository.

## What it answers

| Request | Answer |
|---|---|
| `POST ops.heynaija.ng/ingest` | Takes a server's signed report. Access first checks the server's service token. The Worker then checks the signature, the time and `seq` ("How a report is checked") |
| `GET ops.heynaija.ng/` | The page, with the owner's numbers too. Only for a person Access let in |
| `GET ops.heynaija.ng/data` | The owner's view, as JSON. Only for a person Access let in |
| `GET ops.heynaija.ng/history?server=production&hours=24` | One point a minute for that server, up to 168 hours (7 days) |
| `GET status.heynaija.ng/data` | The public view, as JSON. Each Cloudflare data centre keeps it for 10 seconds, or 2 while a server deploys. Browsers keep nothing (`Cache-Control: no-cache`) |
| `GET status.heynaija.ng/` | The page, made from the public view only. `?app=staging` shows staging. Kept like `/data`, one copy per application |
| `/app.js`, `/app.css`, `/fonts/…`, `/brand/…` | The page's script, styles, font and logo, on both addresses. Cloudflare serves them without asking the Worker |

Anything else is "Not found". `status.heynaija.ng` never answers the report address or
the owner's data. Every answer on `ops.heynaija.ng` has `X-Robots-Tag: noindex` and
`Cache-Control: no-store`.

The Worker sets the browser's `Cache-Control` itself. A copy that Cloudflare hands back
from its cache carries the zone's **Browser Cache TTL** (4 hours by default) in place of
the 10 seconds it was stored with. Before this, browsers kept the public data for hours,
and the page stopped moving.

Once a minute, a Cron Trigger asks `https://heynaija.ng/healthz` and
`https://staging.heynaija.ng/healthz` from outside, and the Worker asks GitHub again.
It also asks production's LiveKit server, which carries the sound in Gists:
`https://rtc.heynaija.ng/`. LiveKit answers `OK` there. Nothing runs on the LiveKit
server for the page yet, so the page knows only whether it answers. Staging has no
LiveKit server for now (taken down to save cost), so the page shows staging's LiveKit
as off, not as down. If it comes back, set staging's `livekit` in `src/servers.ts`.

## The page

The Worker sends the whole page with the numbers of that moment, so it reads without
JavaScript. Its script (`src/page/client.ts`) then:

- asks for `/data` again every 10 seconds while the tab is on screen, and every 2
  seconds while a server deploys; **Pause updates** stops it;
- switches between production and staging without a reload;
- opens a box's details panel (Esc closes it);
- zooms the tree, and fits it to the screen;
- plays the last deploy again at its recorded pace (**Replay last deploy**);
- shows the theme button: a moon in the light theme, a sun in the dark one.

The page follows the device's light or dark setting. The theme button switches to the
other theme. The choice is kept in that browser only, under `hn-theme` as in the web
app, and `theme.js` applies it in `<head>` before the page is drawn. Switching back to
the device's own theme forgets the choice. Without JavaScript the button is hidden and
the page follows the device.

The same code (`src/page/model.ts` and `render.ts`) draws the page in the Worker and in
the browser. The page runs only its own files: its Content-Security-Policy allows no
inline script or style and no other site. `build.mjs` builds the scripts and the styles
into `public/`, and stops if the two dark themes in `style.css` differ; `pnpm test` and `wrangler deploy` run it first. The words for each box
are in `src/page/parts.ts`: when a part changes, change its words there.

Several people behind one network address share the rate-limiting rule's 30 requests
in 10 seconds. If more than five of them watch a deploy at once, some refreshes are
refused, and the page says it could not refresh.

## How a report is checked

The Worker refuses a report:

- from a server it has no key for (403);
- with a wrong signature (401), so a staging key cannot speak for production;
- whose time is more than 60 seconds from the Worker's clock (400);
- whose `seq` is not above the last one taken from that server (409). The last `seq`
  is kept on disk, so a copied report is refused even after the Worker restarts;
- over 64 KB (413);
- whose body is not that server's report (400).

The owner's view counts the refused reports for each server, with the last reason. A
wrong key shows there at once.

## What each view holds

**The public view** has, for each server:

- when it was last heard from: `ok`, `late` after 30 seconds, `silent` after 90;
- whether its site answered the outside check;
- which copy serves (`main` or `standin`), and since when;
- its release, the run that deployed it (or "by hand"), and whether it is the head of
  its branch;
- its last 5 releases;
- each service's state, health and image;
- whether the web app, the API and Kratos answer;
- each box's health level (`ok`, `warn` or `bad`), from `health-check.sh`'s checks;
- when the backups last moved;
- its last 5 deploys, step by step, with the requests answered and failed. The agent
  counts these in memory. When it restarts, the Worker keeps the counts of a deploy
  that had finished. A deploy it was following when it restarted shows "—".

It also has the deploy workflows' runs and jobs, and what staging has that production
lacks.

The public view copies only the fields on its allow-list (`src/views.ts`,
`publicView`). A test sends reports full of marker values and checks that none of
them reaches the public view (`test/public.test.ts`).

**The owner's view adds:**

- each server's last report, whole: load, CPU, memory, traffic, queues, database
  connections, disks, the checks' sentences, the open problems;
- **Sign-ups**: how many members joined today and in the last 7 days, how many there
  are, and when the last one joined. Each server counts its own every minute, so a new
  member shows within about a minute and a half. Totals only, never who;
- the refused reports;
- how fast each site answered the outside check;
- GitHub's error, if any, how many requests the token has left, and when it ends.

## Setting it up, once

Do the steps in this order. Until step 8, the Worker takes no reports and shows no
owner data, so deploying it first is safe.

### 1. Check the two names are free

In the Cloudflare dashboard, open **heynaija.ng → DNS → Records**.

- Look for records named `status` and `ops`.
- If UptimeRobot's public status page uses `status.heynaija.ng`, decide first. The
  Worker takes that name over.
- Delete any record with either name. A Worker's custom domain cannot share its name
  with another DNS record.

### 2. Move to Workers Paid

In the Cloudflare dashboard, open **Workers & Pages**. On the right, beside **Usage**,
click **Upgrade**, and choose **Workers Paid** ($5 a month). The public view needs it
("Costs"). While **Requests today** shows a limit of 100,000, the account is still on
the Free plan.

Do not use **Create application** here: step 4 makes the Worker. Leave the page's
**Cloudflare Access** switch off: step 5 puts Access on `ops.heynaija.ng` alone.

### 3. Sign Wrangler in, on your Mac

```bash
cd infra/status-page
```

```bash
pnpm install
```

```bash
pnpm exec wrangler login
```

The Worker's tools are installed apart from the rest of the repository
(`infra/status-page/pnpm-lock.yaml`). Wrangler sends Cloudflare no usage data from
this folder (`send_metrics = false`).

### 4. Deploy the Worker

Run the tests first, then deploy, in `infra/status-page`:

```bash
pnpm test
```

```bash
pnpm exec wrangler deploy
```

This makes the Worker, its Durable Object, the Cron Trigger, and both custom domains
with their DNS records and certificates.

### 5. Put `ops.heynaija.ng` behind Access

In the Cloudflare dashboard, open **Zero Trust**. Cloudflare's guide:
[self-hosted applications](https://developers.cloudflare.com/cloudflare-one/applications/configure-apps/self-hosted-public-app/).

1. Add a **self-hosted** application:
   - **Application domain:** `ops.heynaija.ng`. Only that name: `status.heynaija.ng`
     gets no Access application.
   - **Session duration:** 24 hours.
   - **Login methods:** One-time PIN. Add Google if you use it.
2. Add a policy named **Owner**:
   - **Action:** Allow.
   - **Include:** Emails, with your address. Add other people's addresses later, here.
3. Copy the application's **Application Audience (AUD) Tag**. Step 8 needs it.
4. Note your team domain, `<team>.cloudflareaccess.com`. Zero Trust shows it under
   **Settings**. Step 8 needs it too.

### 6. Make three service tokens

Cloudflare's guide: [service tokens](https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/).

1. Make one service token for each server: `status-staging`, `status-production` and
   `status-video-worker`.
2. Copy each token's **Client ID** and **Client Secret** when they are shown. The
   secret is shown only once. Step 9 needs them.
3. In the `ops.heynaija.ng` application, add a second policy named **Servers**:
   - **Action:** Service Auth.
   - **Include:** Service Token, with the three tokens.

A service token lets a server send reports and nothing else: the Worker gives the
owner's view only to a person.

### 7. Add the rate-limiting rule

Open **heynaija.ng → Security → WAF → Rate limiting rules**, and create a rule.
Cloudflare's guide: [rate limiting rules](https://developers.cloudflare.com/waf/rate-limiting-rules/create-zone-dashboard/).

- **Name:** status page.
- **If incoming requests match:** URI Path equals `/data`. The expression is
  `(http.request.uri.path eq "/data")`.
- **With the same characteristics:** IP.
- **When rate exceeds:** 30 requests per 10 seconds.
- **Then take action:** Block, for 10 seconds.

On the Free plan a rule can match only the path, not the hostname. So the rule also
counts `/data` on `ops.heynaija.ng`, where the owner's page asks once every 10
seconds, far under the limit. `heynaija.ng` and `staging.heynaija.ng` have no `/data`
page, so members are not affected. Other paths on `status.heynaija.ng` are not
limited. Each still counts as a Worker request, at $0.30 for each million past the
10 million included.

The Free plan has one such rule. If another rule already uses it, tell the person
looking after the page before replacing it.

### 8. Give the Worker its secrets

Make a key for each server, once each:

```bash
openssl rand -hex 32
```

Keep each key for that server's `.env` (step 9), and nowhere else.

Make a GitHub token: **GitHub → Settings → Developer settings → Fine-grained tokens →
Generate new token**.

- **Resource owner:** HeyNaija.
- **Expiration:** one year.
- **Repository access:** Only select repositories, `HeyNaija/heynaija`.
- **Permissions:** Actions, Contents and Pull requests, each **Read-only**.

Then, in `infra/status-page`, put each secret. Each command asks for the value:

```bash
pnpm exec wrangler secret put STATUS_KEY_STAGING
```

```bash
pnpm exec wrangler secret put STATUS_KEY_PRODUCTION
```

```bash
pnpm exec wrangler secret put STATUS_KEY_VIDEO_WORKER
```

```bash
pnpm exec wrangler secret put GITHUB_TOKEN
```

```bash
pnpm exec wrangler secret put ACCESS_TEAM_DOMAIN
```

```bash
pnpm exec wrangler secret put ACCESS_AUD
```

- `ACCESS_TEAM_DOMAIN` is `<team>.cloudflareaccess.com`, from step 5.
- `ACCESS_AUD` is the AUD tag, from step 5.

Each secret takes effect at once, without another deploy.

### 9. Turn on each server's `status` container

On each server, as `heynaija`, in `/srv/heynaija/infra/deploy`. Staging first.

1. In `.env`, set:
   - `STATUS_URL=https://ops.heynaija.ng/ingest`;
   - `STATUS_KEY`, this server's key from step 8;
   - `STATUS_ACCESS_CLIENT_ID` and `STATUS_ACCESS_CLIENT_SECRET`, this server's token
     from step 6;
   - `status` in `COMPOSE_PROFILES`: `COMPOSE_PROFILES=status`, or `video,status`
     where the video worker runs on the same server.
2. On production, also set the video worker's server's own key and token:
   `VIDEO_WORKER_STATUS_KEY`, `VIDEO_WORKER_STATUS_ACCESS_CLIENT_ID` and
   `VIDEO_WORKER_STATUS_ACCESS_CLIENT_SECRET` ([production.md](production.md),
   section 7, step 8).
3. Add the status file's cron line (`crontab -e`):

   ```
   * * * * *  /srv/heynaija/infra/deploy/health-check.sh --status >> /home/heynaija/health.log 2>&1
   ```

4. Deploy: **Actions → Deploy staging → Run workflow**, or **Deploy production → Run
   workflow**. Not `./deploy.sh <commit>` on the server: the first deploy with
   `status` needs an image the server does not have yet, so `deploy.sh` pulls every
   image again, and the server keeps no login to GitHub's registry (only the
   workflow logs in). It stops with `unauthorized`.

[staging.md](staging.md), "The status page", says what the container sends and how to
see its log.

### 10. Check it works

1. Open `https://ops.heynaija.ng/data` in your browser. Sign in with the code Access
   emails you. Each server you set up shows `"state":"ok"` under `heard`.
2. Open `https://status.heynaija.ng/data` in a private window. It answers without a
   sign-in, and has no `report` field.
3. Without signing in, `ops.heynaija.ng` gives Access's sign-in page, not the Worker:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://ops.heynaija.ng/data
   ```

   It prints `302` or `403`: Access answered. `401` would mean the Worker answered, so
   Access is not in front.
4. A report without a service token is refused by Access, the same way:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://ops.heynaija.ng/ingest -d '{}'
   ```

   It prints `302` or `403`. `403` with the body `refused: unknown server` would mean
   the Worker answered.
5. The rate-limiting rule blocks a loop of 50 requests:

   ```bash
   for i in $(seq 50); do curl -s -o /dev/null -w '%{http_code}\n' https://status.heynaija.ng/data; done | sort | uniq -c
   ```

   Some answers are `429`.
6. Open `https://status.heynaija.ng` in a private window. The page shows production's
   tree. **staging** shows staging's. Open `https://ops.heynaija.ng`, signed in: the
   same page, with **Numbers to watch**.
7. After a day, open **Workers & Pages → heynaija-status → Metrics**. **CPU time**
   should stay under 10 ms a request.

## Day to day

| Task | How |
|---|---|
| Deploy a change to the Worker | In `infra/status-page`: `pnpm install`, `pnpm test`, then `pnpm exec wrangler deploy` |
| Go back to the Worker's last version | `pnpm exec wrangler rollback`, in `infra/status-page` |
| See its requests live | `pnpm exec wrangler tail`. It shows visitors' addresses: look, then stop it |
| Let another person see the owner's view | Add their email to the **Owner** policy in Zero Trust |
| See who signed in | **Zero Trust → Logs → Access** |
| Change a server's key | A new key in that server's `.env` and `pnpm exec wrangler secret put STATUS_KEY_<NAME>`, then deploy the server. Until both match, its reports are refused, and the owner's view counts them |
| Cut a server off | Delete its service token in Zero Trust |
| The GitHub token is ending | The owner's view has `github.token.warn: true` 14 days before. Make a new token, then `pnpm exec wrangler secret put GITHUB_TOKEN` |
| A server shows `silent` | It has sent nothing for 90 seconds. Check its `status` container: `docker compose logs --tail 20 status` on the server |

The Worker keeps one Durable Object, `StatusStore`. It holds:

- each server's last report, and the highest `seq` taken from it;
- one point a minute for 7 days;
- each server's last 20 deploys;
- the refused reports, and the outside checks.

Deleting the Worker deletes it all.

## Costs

- **Workers Paid:** $5 a month, with 10 million requests. Reports from three servers
  every 10 seconds are about 780,000 a month. Each open tab of the page asks every 10
  seconds, and the cache answers most of them.
- **The Durable Object:** the reports keep it awake all day. At 128 MB that is at most
  about 324,000 GB-s a month, under the 400,000 Workers Paid includes. Check the
  figure under **Workers & Pages → Durable Objects** after the first week.
- **Zero Trust:** free for up to 50 people.
- **The rate-limiting rule:** free (one rule).
