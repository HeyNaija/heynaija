# Deploying production: heynaija.ng

Production runs alone on a **netcup** server. It works exactly like staging (read
[staging.md](staging.md) first): the same images, Compose file, nginx template,
scripts and backups, with production settings, and deployed by pushes to `main`.

**How a deploy happens:** a release is a merge from `staging`, whose code is
already running on staging. The production workflow finds staging's images by the
code's tree (`staged-<tree>`, tagged once the staging deploy succeeds), tags them
with the `main` commit in the registry, and deploys them, without running CI or
building again, so production runs exactly what ran on staging. Code staging is
not running (a fix made on `main`, or a merge into a `main` that has changes
staging lacks) has no such images: it must pass CI, including the browser tests,
and is built first, as on staging.

**Do not launch publicly** until the launch rule in PLAN.md §11 holds and the
checklist in [docs/safety/abuse-material-scanning.md](../safety/abuse-material-scanning.md)
is done.

## 1. The server

netcup **RS 2000** (8 dedicated cores, 16 GB RAM, 256 GB NVMe) or larger, **Ubuntu
26.04** (production runs 26.04.1; `setup-server.sh` also takes 24.04). `compose.yml`'s defaults are sized for it (Postgres's memory settings,
200 database connections), and step 5 sets 4 web server processes (`WEB_WORKERS`)
and 4 API processes (`API_WORKERS`), each on its own core while the other cores
serve Postgres and Kratos. Only one API process runs the background jobs; each
keeps up to 12 database connections, 48 in all
([ADR 0039](../adr/0039-several-api-processes.md)). Dedicated cores matter: page
rendering, the API and Postgres are all CPU-bound. Memory is shared out by
`compose.yml` too: Postgres's shared buffers take 4 GB; the web container is
limited to 4 GB, each web process's heap to 768 MB (`WEB_MEMORY`,
`WEB_WORKER_HEAP_MB`); and the API container to 4 GB, each API process's heap to
768 MB (`API_MEMORY`, `API_WORKER_HEAP_MB`). Without those limits, the load test of
4 December 2026 grew the web processes to 7 GB and the kernel stopped a Postgres
process ([loadtest.md](../loadtest.md#results-of-the-full-scale-run)). Postgres is also the last process
the kernel picks if memory still runs out (`oom_score_adj`). Then, from your
computer (use your own public key file):

```bash
scp infra/deploy/setup-server.sh root@<server-ip>:
```

```bash
ssh root@<server-ip> "bash setup-server.sh '$(cat ~/.ssh/id_ed25519.pub)'"
```

It installs Docker and nginx, creates the `heynaija` user (with sudo; it is the
admin account), turns off password and root SSH logins, and enables the firewall
and automatic security updates. **Check `ssh heynaija@<server-ip>` works in a second
terminal before closing the root session.** The provider's web console still works
if you lock yourself out.

A server set up before 25 October 2026 lacks one part of the script: systemd
restarting nginx when it fails to start. (On 23 October nginx failed to come back
after the security updates restarted it, and the site was down until someone
started it by hand.) Add it once, as `heynaija`:

```bash
sudo install -d /etc/systemd/system/nginx.service.d && printf '[Unit]\nStartLimitIntervalSec=0\n\n[Service]\nRestart=on-failure\nRestartSec=10s\n' | sudo tee /etc/systemd/system/nginx.service.d/restart.conf && sudo systemctl daemon-reload
```

## 2. Cloudflare

1. **DNS:** `A` record `heynaija.ng` (`@`) → the netcup server, **Proxied**; `AAAA` if
   it has IPv6. Optionally `www` redirecting to `heynaija.ng`.
2. The origin certificate from staging step 1 covers `heynaija.ng`. Copy it, its
   key and the origin-pull CA into `/etc/ssl/cloudflare/` (as in staging step 3).
3. **Authenticated Origin Pulls: use the zone-level option** for production, with a
   certificate you create, instead of the global one. The global certificate proves
   a request came through Cloudflare, but anyone's Cloudflare account could send
   it; the zone-level one proves it came through yours. Cloudflare's guide:
   "Authenticated Origin Pulls → Set up → Zone-level". Point `NGINX_CLIENT_CA` at
   the CA you used.

## 3. R2 and email

- Buckets `heynaija-uploads` and `heynaija-media` (custom domain `media.heynaija.ng`,
  CORS origin `https://heynaija.ng`), set up as in [cloudflare-r2.md](cloudflare-r2.md),
  with a production-only app token.
- Backups go to the same `heynaija-backups` bucket under `production/`; give
  production its own backups-only token.
- Resend: the same sending domain; a separate API key for production, so either can
  be revoked alone.
- ZeptoMail (Zoho's transactional email, sold as Zoho CPaaS), for the sign-in codes
  and as the backup for the API's emails (ADR 0009). Resend Free stops after 100
  emails a day; ZeptoMail has no daily limit and is paid per 10,000 emails.
  - Its domain is `mail.heynaija.ng`, the sending address's. It adds a DKIM record
    (`<selector>._domainkey.mail`) and a bounce CNAME (`bounce-zem.mail`, DNS only).
    The SPF record on `mail` (for Apple's relay, [sign-in-with-apple.md](sign-in-with-apple.md))
    stays one record naming both: `v=spf1 include:send.mail.heynaija.ng include:bounce-zem.mail.heynaija.ng ~all`.
  - A production Agent of its own, with open and click tracking off and no blocking
    limit: over SMTP, mail past that limit is accepted and never sent.
  - Transactional email only. Never send newsletters or promotions through it: it
    blocks the whole account, sign-in codes included.
  - The connection string is `smtps://emailapikey:<password>@smtp.zeptomail.com:465/`,
    with the Agent's SMTP password URL-encoded:
    `python3 -c 'import getpass, urllib.parse; print(urllib.parse.quote(getpass.getpass("SMTP password: "), safe=""))'`.
    ZeptoMail's passwords contain `/`, `+` and `=`. Unencoded, the API does not start
    (and with `KRATOS_COURIER_DELIVERY=smtp`, Kratos gives up on every sign-in code
    while the page says one was sent), so `deploy.sh` refuses a connection string
    that does not read as a URL before it pulls or restarts anything.

## 4. GitHub

Same as staging step 4, with:

- the `production` environment, usable only from `main` (staging step 4.4, with
  `production` and `main`). A public repository can also require a reviewer before
  each deploy: **Settings → Environments → production → Required reviewers**;
- the deploy job's SSH key of its own (`deploy-job-production`), and the
  `production` environment's `DEPLOY_SSH_KEY`, `DEPLOY_HOST` and
  `DEPLOY_KNOWN_HOSTS`, as in staging step 4.4. Here `heynaija` is also the admin
  account: the forced-command line goes beside your own key in its
  `authorized_keys`, and your key stays as it is;
- the netcup server's own deploy key (deploy keys are already allowed for the
  organization once staging is set up).

Staging's [status table](staging.md#status-14-october-2026) lists what went wrong
there; each fix is in the steps, so follow them exactly.

## 5. First deploy

As `heynaija`, clone to `/srv/heynaija`, put the deploy job's script in place and
check its key (staging step 5), run `./gen-env.sh`, and edit `.env`:

| Setting | Production |
|---|---|
| `COMPOSE_PROJECT_NAME` | `heynaija-production` |
| `DEPLOY_BRANCH` | `main` |
| `APP_ENV` | `production` (also what an unset value means). Feature flags start from their production defaults ([feature-flags.md](../feature-flags.md)) |
| `SITE_URL` | `https://heynaija.ng` |
| `SITE_ADDRESS` | `heynaija.ng` |
| `ROBOTS` | `index` |
| `MEDIA_ORIGIN` | `https://media.heynaija.ng` |
| `S3_UPLOADS_BUCKET` / `S3_MEDIA_BUCKET` | `heynaija-uploads` / `heynaija-media` |
| `BACKUP_DESTINATION` | `r2backup:heynaija-backups/production` |
| `IMAGE_PREFIX` | `ghcr.io/heynaija/heynaija`, lower case, as for staging |
| `COMPOSE_PROFILES` | Unset, or `status` once the status page is set up ([status-page.md](status-page.md)): production's video worker runs on a server of its own (section 7), not here |
| `S3_*`, `SMTP_*`, `BACKUP_AGE_RECIPIENT` | as for staging, with production's tokens and keys |
| `KRATOS_SMTP_CONNECTION_URI`, `SMTP_BACKUP_CONNECTION_URI` | both ZeptoMail's connection string (section 3): the API sends the sign-in codes through it, with Resend as their backup ([ADR 0035](../adr/0035-sign-in-codes-sent-by-the-api.md)), and through it what Resend fails to send of the rest. Unset, codes go through `SMTP_CONNECTION_URI` and the API's other emails have no backup. To move the codes back to Resend, delete `KRATOS_SMTP_CONNECTION_URI` and deploy again |
| `SIGN_IN_CODES_PER_MINUTE` | leave unset: 600. The most sign-in emails sent in a minute; more wait their turn ([ADR 0035](../adr/0035-sign-in-codes-sent-by-the-api.md)) |
| `KRATOS_COURIER_DELIVERY` | leave unset (`http`: Kratos hands every email to the API). `smtp` puts Kratos back to sending them itself, one at a time and with no limits by email address, if the API's sending ever goes wrong; then deploy again |
| `PUSH_VAPID_*` | made by `gen-env.sh`, production's own: never staging's. Keep a copy; a new pair cuts off every browser that turned push on ([ADR 0011](../adr/0011-push-notifications.md)) |
| `FCM_SERVICE_ACCOUNT` | optional: push to the Android app, production's own key of the Firebase project's service account ([app-push.md](app-push.md)) |
| `ANDROID_CERT_SHA256` | leave unset: Play's signing certificate is in the code. Only for builds not from Play that should open heynaija.ng links ([app-links.md](app-links.md)) |
| `HEYNAIJA_REVIEW_EMAIL`, `HEYNAIJA_REVIEW_CODE` | optional: the account Google Play's and Apple's reviewers sign in to, with a fixed code ([store-review.md](store-review.md)) |
| `POSTGRES_*`, `DATABASE_POOL_MAX` | delete these lines: `compose.yml`'s defaults are sized for this 16 GB server (200 connections to Postgres; 12 for each API process when there are several) |
| `WEB_WORKERS` | `4` |
| `WEB_WORKER_HEAP_MB`, `WEB_MEMORY` | leave unset: `compose.yml`'s 768 MB a process and 4 GB in all fit 4 web processes on this server. With more processes, raise `WEB_MEMORY` to at least `WEB_WORKERS` × (heap + 256 MB) |
| `API_WORKERS` | `4` ([below](#several-api-processes)) |
| `API_WORKER_HEAP_MB`, `API_MEMORY` | leave unset: `compose.yml`'s 768 MB a process and 4 GB in all fit 4 API processes. With more processes, raise `API_MEMORY` to at least `API_WORKERS` × (heap + 256 MB) |
| `DATABASE_NAMED_STATEMENTS` | leave unset (on): Postgres plans the queries the API keeps sending once on each connection ([below](#planning-queries-once)). `off` stops it |
| `MIGRATE_LOCK_TIMEOUT_MS` | optional: how long a migration waits for a table lock before the migrate step retries and then fails the deploy (default 5000, `0` waits forever). Raise it if a needed `ALTER` on a busy table keeps timing out |

Then check no `<…>` placeholder is left: `grep -n '^[^#]*<' .env` prints nothing.

`WEB_PORT=3100` and `API_PORT=3101` are fine: nothing else runs on this server.
Raise nginx's connection limit ([below](#nginxs-connection-limit)). Then:

```bash
cd /srv/heynaija/infra/deploy && ./install-nginx.sh
```

Merge to `main` and watch **Actions → Deploy production**. Then seed, invite and
grant moderators as in staging step 5.

## 6. Backups and checks

Backups exactly as staging step 6, with production's token and the same age key
(or a separate one). **Rehearse a restore of production's backup** before launch,
as in staging's "Rehearsing a restore" (last done 6 December 2026).

The continuous backup too (staging step 6, "Continuous backup"), with:

- production's backups-only token;
- `CONTINUOUS_BACKUP_PATH=/pgbackrest/production`;
- a passphrase of its own, saved as "HeyNaija continuous backup passphrase
  (production)";
- no `CONTINUOUS_BACKUP_QUEUE_MAX` (2GiB fits production's disk).

Rehearse a restore to a minute (`./restore.sh --to '<time>'`, answering
`rehearsal`) on a throwaway server before relying on it, as in staging's
"Rehearsing a restore".

Then every check in staging step 7, except that `curl -I https://heynaija.ng` must
**not** show `x-robots-tag`, and add an uptime check for `https://heynaija.ng/`.

Health checks and alerts exactly as staging step 8, with a healthchecks.io check of
production's own for `HEALTH_PING_URL`. The video worker's server needs one of its own
too (section 7, step 7).

## 7. The video worker's server

Production's video worker runs on a server of its own, a netcup **RS 1000** (4
dedicated cores, 8 GB, Ubuntu 26.04), so encoding never takes cores from the site
([ADR 0021](../adr/0021-video-hls-on-r2.md) section 5). It reaches production's
Postgres and Redis over a private WireGuard link, and nothing else of production's:
not Kratos, the API or the web app. It runs `compose.worker.yml`, that one service.
Video stays off for members until ADR 0021's launch gate; the worker can run before
then, with nothing to do.

How the link works: production listens on UDP 51820 to the worker's address alone;
the worker connects out and keeps it open, so it opens no port. On the link
production is `10.80.0.1` and the worker `10.80.0.2`, and production publishes
Postgres and Redis on `10.80.0.1` only (`compose.tunnel.yml`). Docker's published
ports bypass ufw, so `setup-tunnel.sh` also drops any packet for `10.80.0.1` that did
not come through the link, and lets Docker publish on that address while the link is
down, so that a broken link can never stop Postgres starting.

1. **Set the server up.** From your computer (use your own public key file):

   ```bash
   scp infra/deploy/setup-server.sh root@<worker-ip>:
   ```

   ```bash
   ssh root@<worker-ip> "bash setup-server.sh --worker '$(cat ~/.ssh/id_ed25519.pub)'"
   ```

   As for production (section 1), but without nginx, and the firewall lets in SSH
   alone. **Check `ssh heynaija@<worker-ip>` works in a second terminal before closing
   the root session.** Then, as `heynaija` on the worker:

   ```bash
   git clone https://github.com/HeyNaija/heynaija.git /srv/heynaija
   ```

2. **The link.** As `heynaija`, on both servers, which prints each one's public key:

   ```bash
   sudo bash /srv/heynaija/infra/deploy/setup-tunnel.sh key
   ```

   On production, with the worker's public IP and key:

   ```bash
   sudo bash /srv/heynaija/infra/deploy/setup-tunnel.sh production <worker-ip> <worker's key>
   ```

   On the worker, with production's public IP and key, then check it answers:

   ```bash
   sudo bash /srv/heynaija/infra/deploy/setup-tunnel.sh worker <production-ip> <production's key>
   ```

   ```bash
   ping -c 3 10.80.0.1
   ```

3. **Publish Postgres and Redis on the link.** Add these two lines to production's
   `infra/deploy/.env`:

   ```
   COMPOSE_FILE=compose.yml:compose.tunnel.yml
   DATABASE_TUNNEL_ADDRESS=10.80.0.1
   ```

   Then deploy the release production already runs. **This restarts Postgres and
   Redis**, which Compose recreates to publish them, so the site pauses for a few
   seconds: do it at a quiet hour.

   ```bash
   cd /srv/heynaija/infra/deploy && ./deploy.sh "$(git rev-parse HEAD)"
   ```

   From the worker, both must print `open`:

   ```bash
   for port in 5432 6379; do timeout 3 bash -c "</dev/tcp/10.80.0.1/$port" && echo "$port open"; done
   ```

4. **The worker's settings**, made from production's `.env` and sent straight
   across, so its secrets never show on a screen. From your computer:

   ```bash
   ssh heynaija@<production-ip> /srv/heynaija/infra/deploy/worker-env.sh | ssh heynaija@<worker-ip> 'umask 077 && cat > /srv/heynaija/infra/deploy/.env'
   ```

   It holds the database and Redis passwords, the storage keys, Arachnid Shield's
   login and the email settings: what `compose.worker.yml` reads, and no Kratos,
   push, LiveKit or Cloudflare secrets. To change one later, change it on production
   and run this again.

5. **Deploys.** The production workflow deploys the worker after production, with
   production's deploy key. On the worker, as `heynaija`, add that key's line from
   production's `authorized_keys`, forced command and all, and put the script it runs
   in place:

   ```bash
   ssh heynaija@<production-ip> "grep -F ssh-deploy.sh ~/.ssh/authorized_keys" | ssh heynaija@<worker-ip> 'cat >> ~/.ssh/authorized_keys'
   ```

   ```bash
   install -m 700 /srv/heynaija/infra/deploy/ssh-deploy.sh ~/ssh-deploy.sh
   ```

   Then give GitHub's `production` environment the worker's address and host key,
   from this repository's folder, and check the fingerprint as in staging step 4:

   ```bash
   gh secret set VIDEO_WORKER_HOST --env production --body '<worker-ip>'
   ```

   ```bash
   ssh-keyscan -t ed25519 <worker-ip> | gh secret set VIDEO_WORKER_KNOWN_HOSTS --env production
   ```

   (`VIDEO_WORKER_SSH_PORT` too, if SSH is not on port 22.) Until `VIDEO_WORKER_HOST`
   is set, the workflow's "Deploy the video worker" job does nothing.

6. **First deploy.** Run **Actions → Deploy production → Run workflow** on `main`, or
   wait for the next release, and watch its second job. Then, on the worker:

   ```bash
   cd /srv/heynaija/infra/deploy && docker compose ps && docker compose logs --tail 20 video-worker
   ```

   It should be running and waiting for jobs. To roll back, run
   `./deploy.sh <commit>` on each server, production first.

7. **Health checks and alerts.** The worker's server runs `health-check.sh` too, for
   its own service and disks; production's checks the rest (staging step 8). It
   emails production's `ALERT_EMAIL`, which `worker-env.sh` copies. For its ping, make
   a healthchecks.io check of its own (a period of 5 minutes, a grace time of 10). Put
   its URL in **production's** `.env` as `VIDEO_WORKER_HEALTH_PING_URL`, then run step
   4 again: `worker-env.sh` writes it into the worker's `.env` as `HEALTH_PING_URL`. A
   URL added on the worker's server itself would be lost the next time step 4 runs.
   Then, as `heynaija` on the worker's server:

   ```bash
   cd /srv/heynaija/infra/deploy && ./health-check.sh --test-email && ./health-check.sh --show
   ```

   If the test email ends with `curl: (28) Connection timed out`, the server cannot
   reach the mail port: see staging step 8, "Send a test email".

   and add the same cron line as staging's (`crontab -e`):

   ```text
   */5 * * * * /srv/heynaija/infra/deploy/health-check.sh >> /home/heynaija/health.log 2>&1
   ```

8. **The status page** ([ADR 0042](../adr/0042-infrastructure-page.md)). The worker's
   server runs its own `status` container, which reports this server alone (staging's
   "The status page"). Its key and Access service token live in **production's**
   `.env`, as `VIDEO_WORKER_STATUS_KEY` (`openssl rand -hex 32`, never production's
   own) and `VIDEO_WORKER_STATUS_ACCESS_CLIENT_ID` and `_SECRET`. Run step 4 again:
   with the key set, `worker-env.sh` writes them into the worker's `.env` as
   `STATUS_KEY` and `STATUS_ACCESS_CLIENT_*`, and adds `COMPOSE_PROFILES=status`. Add
   the status file's cron line on the worker's server too (staging's "The status
   file"), then deploy. Its reports name it `video-worker`.

Before video opens in production, ADR 0021's launch gate also needs a 3-minute 4K
clip and a 1 GB file through this worker and Arachnid Shield. When clips start to
queue, upgrade the server to an RS 2000 in netcup's control panel (it keeps the
data), run step 4 again with `worker-env.sh 8` for its 8 cores, and deploy.

## The proxy container

From December 2026 a deploy fails no request: a proxy container of HeyNaija's
holds ports 3100 and 3101, and a stand-in copy of the web app and the API serves
while the main copy is replaced ([ADR 0041](../adr/0041-deploys-with-no-gap.md)).
nginx needs no change. How it works, what the first deploy with it does, how to
check it and how to roll back past it are in
[staging.md](staging.md#the-proxy-container); the commands are the same on
production.

The first deploy with the proxy fails requests for about a second, while the old
web app and API let go of the two ports and the proxy starts on them. Sign-in
stops for a few seconds in the same deploy, while Kratos restarts.

The proxy also keeps visitors' pages for 30 seconds
([ADR 0043](../adr/0043-visitors-pages-kept-30-seconds.md)). How to check it, and
the brake that stops it at once, are in
[staging.md](staging.md#visitors-pages-kept-for-30-seconds); the commands are the
same on production.

## The API straight from nginx

From December 2026 nginx sends `/api/v1/` straight to the API, on its own loopback
port, instead of through the web app ([ADR 0034](../adr/0034-nginx-sends-the-api-its-requests.md)).
On the running server, as `heynaija`, in this order. It is staging's
([staging.md](staging.md#the-api-straight-from-nginx)) with production's names, plus
nginx's limit:

1. **Before the release is merged to `main`,** check that port 3101 is free; it
   should print only its header line:

   ```bash
   sudo ss -ltnp 'sport = :3101'
   ```

2. **Raise nginx's connection limit** ([below](#nginxs-connection-limit)). It does
   not depend on the release, so it can be done first.
3. **Merge to `main` and let Deploy production finish.** It publishes the API on
   `127.0.0.1:3101` and checks it answers there. `/api/v1` still goes through the
   web app until step 5.
4. **Keep a copy of the current site,** for rolling back:

   ```bash
   sudo cp /etc/nginx/sites-available/heynaija-production.conf ~/heynaija-production.conf.before-api
   ```

5. **Install the new site:**

   ```bash
   cd /srv/heynaija/infra/deploy && sudo ./install-nginx.sh
   ```

6. **Check:** the first prints `{"ok":true}`; the second `2`. Then sign in on
   `https://heynaija.ng`, open Home and Notifications, and post something.

   ```bash
   curl -fsS http://127.0.0.1:3101/healthz
   ```

   ```bash
   sudo nginx -T 2>/dev/null | grep -c heynaija_api
   ```

**To roll back** (put `/api/v1` back through the web app), restore the copy and
reload. Any release works with it, since the web app keeps its rewrite:

```bash
sudo install -m 644 ~/heynaija-production.conf.before-api /etc/nginx/sites-available/heynaija-production.conf && sudo nginx -t && sudo systemctl reload nginx
```

**Rolling back to a release from before this change:** restore the old site
first, then deploy the older release. The older release stops publishing the
API's port, and the new site would answer `502` for every `/api/v1` request.

### nginx's connection limit

Production's nginx runs with Ubuntu 26.04's default `/etc/nginx/nginx.conf`
(`setup-server.sh` installs the package and leaves that file alone): one worker
process per core (`worker_processes auto`, so 8 on the RS 2000), **768
connections each** (`worker_connections 768`), and no `worker_rlimit_nofile`, so
each worker may open 1,024 files (systemd's default).

That is 8 × 768 = 6,144 connections for the whole server, and each request in
flight holds two: Cloudflare's connection to nginx and nginx's to the API or the
web app. Idle keep-alive connections from Cloudflare hold one each, as do up to 32
idle connections per worker to the API. So at most about 3,000 requests can be in
flight at once, fewer with idle connections. Since nginx sends `/api/v1` to the API
itself, this is the site's limit, no longer the web app's proxy's 1,024.

The load test found exactly that (4 December 2026, through the same nginx and
limits on a server with 8 cores, [ADR 0034](../adr/0034-nginx-sends-the-api-its-requests.md#measured)).
nginx spread the connections evenly over its 8 workers:

- **2,000 Trivia players:** at most 512 connections a worker. Nothing lost.
- **3,000:** every worker reached 740 to 764 of its 768. nginx closed idle
  connections to make room (`768 worker_connections are not enough, reusing
  connections`), and 63 requests failed: 43 answers lost of 30,000.
- **4,000:** nginx turned away 9,511 requests (`768 worker_connections are not
  enough`) and the round never started.
- **4,000 with the limit below:** all 40,000 answers taken and no request
  failed, with about 1,000 connections a worker.

**Raise it before launch, or before a Trivia round of more than about 2,000
players:** 4,096 connections a worker and 16,384 open files. That is 32,768
connections, room for about 16,000 requests in flight. nginx sets aside well under
a kilobyte per connection when it starts, about 16 MB in all. As `heynaija`, first look:

```bash
grep -nE '^\s*worker_(processes|connections|rlimit_nofile)' /etc/nginx/nginx.conf
```

It should show `worker_processes auto;` and `worker_connections 768;`, and no
`worker_rlimit_nofile`. If so, keep a copy, change both, and reload; if `nginx -t`
rejects the result, the copy goes back:

```bash
sudo cp /etc/nginx/nginx.conf ~/nginx.conf.before-limits
```

```bash
sudo sed -i -E 's/^(\s*)worker_connections\s+768;/\1worker_connections 4096;/; s/^worker_processes auto;$/worker_processes auto;\nworker_rlimit_nofile 16384;/' /etc/nginx/nginx.conf && sudo nginx -t && sudo systemctl reload nginx || sudo cp ~/nginx.conf.before-limits /etc/nginx/nginx.conf
```

Check that every worker process may now open 16,384 files (the master keeps 1,024;
only the workers hold connections):

```bash
for p in $(pgrep -f 'nginx: worker'); do grep 'open files' /proc/$p/limits; done
```

To undo it: `sudo cp ~/nginx.conf.before-limits /etc/nginx/nginx.conf && sudo nginx -t && sudo systemctl reload nginx`.

## Several API processes

Production runs 4 API processes (`API_WORKERS=4`), so the API uses 4 of the
server's 8 cores instead of one ([ADR 0039](../adr/0039-several-api-processes.md)).
They share the API's port. One of them runs the background jobs; if it stops,
another takes them over within about a second. Each keeps up to 12 database
connections. During a deploy the stand-in copy's 4 processes keep up to 48 more,
for the few seconds both copies run ([The proxy container](#the-proxy-container)).
Discover's ranking for each minute and the trending list are worked out by one
process and shared with the others through Redis.

Memory, measured in Docker on 6 December 2026:

- Each API process: about 200 MB when idle, about 230 MB under load.
- The first process, which only hands out connections: about 50 MB.
- The API container with 4 processes: about 560 MB idle, about 700 MB under load.
  Its limit is 4 GB (`API_MEMORY`), and each process's heap 768 MB
  (`API_WORKER_HEAP_MB`). That leaves room for signed-in Discover at the load
  test's size, which took one API process to 730 MB
  ([ADR 0014](../adr/0014-discover-and-top-replies.md#measured)).
- On the load-test server, with 1 million members and signed-in pages at the
  server's limit: each of the 4 processes reached about 350 MB, and the container
  about 1.2 GB.

On a running server, as `heynaija`, in this order:

1. **Merge the release to `main` and let Deploy production finish.** This deploy
   restarts Postgres once, to raise its limit from 100 connections to 200. Requests
   fail for the few seconds that takes. The API still runs one process, because
   `.env` does not set `API_WORKERS` yet.
2. **Check `.env` for old connection and memory settings.** This should print
   nothing:

   ```bash
   cd /srv/heynaija/infra/deploy && grep -nE '^(POSTGRES_MAX_CONNECTIONS|DATABASE_POOL_MAX|API_WORKERS|API_WORKER_HEAP_MB|API_MEMORY)=' .env
   ```

   Delete any line it prints. A `POSTGRES_MAX_CONNECTIONS` or `DATABASE_POOL_MAX`
   line would replace the connection sizes above. An `API_WORKER_HEAP_MB` or
   `API_MEMORY` line would replace the memory sizes above. An `API_WORKERS` line
   is added again in step 3. The command leaves out `API_PORT=3101`, which stays.
3. **Add `API_WORKERS=4` to `.env`,** then deploy the same release again. Only the
   API restarts, as in any deploy:

   ```bash
   cd /srv/heynaija/infra/deploy && ./deploy.sh "$(git rev-parse HEAD)"
   ```

4. **Check.** The first command prints
   `API: 4 processes on one port, up to 12 database connections each (48 in all)`.
   The second lists 5 `node` processes: the first process and the 4 that answer.

   ```bash
   cd /srv/heynaija/infra/deploy && docker compose logs api | grep 'processes on one port'
   ```

   ```bash
   cd /srv/heynaija/infra/deploy && docker compose top api
   ```

**To go back to one process,** delete the `API_WORKERS` line from `.env` and run
step 3's `./deploy.sh` again. Postgres keeps its 200 connections.

**Rolling back to a release from before this change** runs one API process with 20
database connections, whatever `API_WORKERS` says, and restarts Postgres once more,
back to 100 connections.

## Planning queries once

The API has Postgres plan each query it keeps sending once on each database
connection, and keep the plan
([ADR 0040](../adr/0040-plan-queries-once.md)). Before, Postgres planned every query
afresh, and on the load-test server planning took more of its time than running the
queries. Nothing needs setting: it is on unless `.env` says otherwise.

It costs Postgres memory: each connection keeps its plans. In the load test of
7 December 2026, with 4 API processes at 50 signed-in requests a second, Postgres's
processes held about 0.8 GB more than without it (about 16 MB for each of the API's
48 connections). An idle connection closes after 10 minutes, and each is replaced
after 30.

**To turn it off,** for example if Postgres runs short of memory:

1. Add `DATABASE_NAMED_STATEMENTS=off` to `.env`.
2. Deploy the same release again. Only the API restarts, as in any deploy:

   ```bash
   cd /srv/heynaija/infra/deploy && ./deploy.sh "$(git rev-parse HEAD)"
   ```

To turn it back on, delete that line and deploy again.

**After a deploy whose migration adds a column,** the API's log may show
`cached plan must not change result type` once or twice. That is a query of the old
release that reads every column of the changed table, run between the migration and
the new release's start. It fails once in each old process, then runs without a kept
plan. Nothing needs doing.
