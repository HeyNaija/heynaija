# Deploying staging: staging.heynaija.ng

Staging runs on the **Contabo server that already hosts Koinovera staging**. The
two share the server and nothing else: separate GitHub repositories, separate
containers, networks, volumes and databases, and separate nginx sites.
Production is on its own netcup server: [production.md](production.md).

```text
Browser ── Cloudflare (TLS, cache, CSAM scanning) ──> Contabo server :443, the host's nginx
   ├── staging.koinovera.com …                  ──> Koinovera (127.0.0.1:3001, :8000, :4433)
   └── staging.heynaija.ng
         ├── /media/*   ──> R2 media bucket (media-staging.heynaija.ng)
         ├── /api/v1/*  ──> 127.0.0.1:3101 ─┐
         └── the rest   ──> 127.0.0.1:3100 ─┴─> HeyNaija's proxy container (docs/adr/0041)
                                                  ├── 3101 ──> the API (docs/adr/0034)
                                                  └── 3100 ──> the web app ──> the API, kratos
                              (a private Docker network, with postgres and redis; only
                               the proxy's two ports are published, on loopback)
```

**How a deploy happens:** a push to the `staging` branch runs CI; if it passes,
GitHub's machines build the API, web and authentication images and push them to GitHub's container
registry, tagged with the commit; then a job on GitHub's machines connects to the
server over SSH with a key that can do one thing there: deploy a commit that is on
`staging` (`infra/deploy/ssh-deploy.sh`), which pulls the images and restarts
HeyNaija with `infra/deploy/deploy.sh`. There is no GitHub runner on the server:
the repository is public, and anyone's pull request could run code on a runner
registered to it. The server never builds
anything, so Koinovera never competes with a build for memory. Kratos uses the
version-pinned HeyNaija image that enforces the Google account policy. That image
is tagged with the contents of `infra/kratos` rather than the commit, so Kratos
restarts only when those files or its configuration change: `deploy.sh` also
labels it with a hash of its rendered configuration, so mounted files cannot
remain stale.

Once the site answers, a last job also tags the API and web images
`staged-<tree>`, with the tree of the code rather than the commit. Merging staging
into `main` makes a new commit with the same tree, so production finds those tags
and deploys the images staging is running, without testing or building that code
again ([production.md](production.md)).

`ssh-deploy.sh` checks out the requested commit before starting its deploy script.
Manual deployments also restart the script if checkout changes it, so upgrades
and rollbacks use the instructions from the requested release.

**Tested** on a laptop (14 October 2026): the images, the stack, the nginx site on
nginx 1.24 (Ubuntu 24.04's version) with client certificates, an invite signup
with a verification email, and a backup and restore.

## Status (14 October 2026)

Staging is **live** at `https://staging.heynaija.ng`: Cloudflare, the origin
certificate and Authenticated Origin Pulls, the nginx site, GitHub Actions with the
runner, images from GitHub's registry, and the first deploy all work. Invite codes
are checked on `/join`.

**Sign-in changed after the first deploy:** members now sign in with an emailed
code or Google, never a password ([ADR 0003](../adr/0003-passwordless-sign-in.md)).
Accounts made before that need the one-off step in
[google-sign-in.md](google-sign-in.md#existing-accounts) once that change is
deployed.

**Handles are unique again:** with that change Kratos stopped checking that a
handle is free, at sign-up or when renaming. Once the fix is deployed, accounts
made or renamed in between need a one-off re-save. First look for handles two
accounts already share (it changes nothing, and lists any it finds):

```bash
cd /srv/heynaija/infra/deploy && docker compose exec -e KRATOS_ADMIN_URL=http://kratos:4434 api node dist/cli/unique-handles.js --check
```

If it lists any, give all but one account of each a new handle; usually the
oldest (listed first) keeps it. Look an account up by the ID it printed:

```bash
docker compose exec api node -e "fetch('http://kratos:4434/admin/identities/<id>').then((r) => r.json()).then((i) => console.log(i.error?.message ?? [i.traits, i.created_at]))"
```

Rename it (3–20 lowercase letters, numbers or underscores, not taken), then
correct the API's copy at once, so profiles and moderator commands stop finding
it under the old handle:

```bash
docker compose exec api node -e "fetch('http://kratos:4434/admin/identities/<id>', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify([{ op: 'replace', path: '/traits/handle', value: '<new handle>' }]) }).then(async (r) => console.log(r.status, (await r.json()).traits?.handle))"
```

```bash
docker compose exec postgres psql -U heynaija -d heynaija -c "update members set handle = '<new handle>' where id = '<id>'"
```

Then run the check again, and without `--check` once it finds none. Running it
again is harmless.

The same release holds a handle given up by renaming for 30 days
([ADR 0004](../adr/0004-handles-held-after-rename.md)).

**Not yet confirmed:** a complete invite signup on staging since the fix below is
deployed, the verification email through Resend, images through R2, backups and a
restore rehearsal, and the uptime check. Work through step 7.

**What went wrong on the way, and is now handled in the steps below:**

| Symptom | Cause | Fix |
| --- | --- | --- |
| GitHub: "Deploy keys — Disabled by HeyNaija" | The organization forbids deploy keys | Step 4.3: allow them in the organization's settings first |
| `zsh: command not found: age-keygen` on a Mac | `age` is not installed | Step 6: `brew install age` |
| `.env: line 39: ACCOUNT_ID: No such file or directory` | A `<…>` placeholder left in `.env`; scripts load it as shell, where `<` reads a file | Step 5: replace every `<…>` |
| Deploy: `repository name (HeyNaija/heynaija-web) must be lowercase` | `IMAGE_PREFIX` had capitals | Step 5: all lower case; `deploy.sh` now lowercases it too |
| Deploy: `cat: ../kratos/policy: Is a directory` | The previous deploy script kept running after checking out a release with the new policy directory | Rerun the failed deploy job: checkout already installed the corrected script. Updated workflows now check out the release before starting it. |
| Browser: `400 Bad Request — No required SSL certificate was sent` | Authenticated Origin Pulls was still off in Cloudflare | Step 1.4 |
| Entering a valid invite code just reloads `/join` | A bug in the web app (fixed in `e88f28a`) | Deploy that commit or later |

## Moving off the self-hosted runner (October 2026)

Until October 2026 a GitHub runner on each server ran the deploy job. A public
repository cannot have one: anyone's pull request can add a workflow that runs on
it, and on this server that is as good as root, with every secret in `.env` and
Koinovera beside it. Deploys now come over SSH (step 4.4). On a server that
already runs HeyNaija, in this order:

1. **Before the repository is made public,** stop the runner and remove it, as
   your admin user. Koinovera's runner is separate; leave it alone.

   ```bash
   sudo bash -c 'cd /home/heynaija/actions-runner && ./svc.sh stop && ./svc.sh uninstall'
   ```

   ```bash
   gh api -X DELETE repos/HeyNaija/heynaija/actions/runners/$(gh api repos/HeyNaija/heynaija/actions/runners --jq '.runners[] | select(.name == "heynaija-staging") | .id')
   ```

   (That one from your computer.) Then, on the server:

   ```bash
   sudo rm -rf /home/heynaija/actions-runner
   ```

2. The deploy job's key and the `staging` environment's secrets: step 4.4.
3. The script, as `heynaija`. The checkout is on a release from before it existed,
   so take it from the `staging` branch:

   ```bash
   git -C /srv/heynaija fetch --quiet origin && git -C /srv/heynaija show origin/staging:infra/deploy/ssh-deploy.sh > ~/ssh-deploy.sh && chmod 700 ~/ssh-deploy.sh
   ```

4. The check and clean-up at the start of step 5 (`ssh … whoami`, then delete the
   key files).
5. Once the change is on `staging` and the repository is public, **Actions →
   Deploy staging → Run workflow** on `staging`.

Production is the same, with `heynaija-production` and the `production`
environment ([production.md](production.md), step 4). For the script, take it
from `origin/staging` there too until a release has brought it to `main`.

## The API straight from nginx

From December 2026 nginx sends `/api/v1/` straight to the API, on its own loopback
port, instead of through the web app ([ADR 0034](../adr/0034-nginx-sends-the-api-its-requests.md)).
The new nginx site needs that port, which only a deploy of this change publishes.
On a server that already runs HeyNaija, as your admin user, in this order:

1. **Before the change is merged,** check that port 3101 is free:

   ```bash
   sudo ss -ltnp 'sport = :3101'
   ```

   It should print only its header line. If something listens there, add
   `API_PORT=<a free port>` to `/srv/heynaija/infra/deploy/.env` first: the
   deploy would otherwise fail to start the API.
2. **Merge it and let the deploy finish.** It publishes the API on
   `127.0.0.1:3101`, and `deploy.sh` checks it answers there. `/api/v1` still
   goes through the web app until step 4, so nothing changes for members yet.
3. **Keep a copy of the current site,** for rolling back:

   ```bash
   sudo cp /etc/nginx/sites-available/heynaija-staging.conf ~/heynaija-staging.conf.before-api
   ```

4. **Install the new site:**

   ```bash
   cd /srv/heynaija/infra/deploy && sudo ./install-nginx.sh
   ```

   If `nginx -t` rejects it, the script puts the previous site back and reloads
   nothing.
5. **Check:** the first prints `{"ok":true}`; the second `2`.

   ```bash
   curl -fsS http://127.0.0.1:3101/healthz
   ```

   ```bash
   sudo nginx -T 2>/dev/null | grep -c heynaija_api
   ```

   Then sign in on the site, open Home and Notifications, and post something.
6. **nginx's own limit (optional here).** Ubuntu's default `nginx.conf` allows 768
   connections per worker process, one process per core, and each request in
   flight holds two, so this server takes about `nproc` × 384 requests at once:
   more than the 256 the web app's proxy allowed. Production raises it
   ([production.md](production.md#nginxs-connection-limit)); the same change works
   here, but `nginx.conf` is shared with Koinovera's sites. For them it only
   allows more connections.

**To roll back** (put `/api/v1` back through the web app), restore the copy and
reload. This works with any release, since the web app keeps its `/api/v1` rewrite:

```bash
sudo install -m 644 ~/heynaija-staging.conf.before-api /etc/nginx/sites-available/heynaija-staging.conf && sudo nginx -t && sudo systemctl reload nginx
```

**Rolling back to a release from before this change:** restore the old site
first, as above, then deploy the older release. The older release stops
publishing the API's port, and the new site would answer `502` for every
`/api/v1` request from then on.

## The proxy container

From December 2026 a deploy fails no request
([ADR 0041](../adr/0041-deploys-with-no-gap.md)). The server's nginx sends
requests to the same two ports as before, but a proxy container of HeyNaija's
holds them now, and passes each request to one of two copies of the web app and
the API:

- **the main copy** (`web`, `api`), which normally serves;
- **the stand-in copy** (`web-standin`, `api-standin`), which runs only during a
  deploy and serves while the main copy is replaced.

A deploy starts the new release as the stand-in. Once it answers, the proxy sends
it every new request, and the main copy finishes the requests it has. Then the main
copy is replaced with the new release, the proxy sends requests to it again, and
the stand-in is removed. Commands keep their names: `docker compose exec api`
and `docker compose logs api` reach the main copy.

The server's nginx needs no change for this: the ports are the same.

**The first deploy with the proxy** (the one that brings it) fails requests once,
for about a second: the old web app and API let go of the two ports, and then the
proxy starts on them. Kratos also restarts in that deploy, because it now calls the
API through the proxy, so sign-in stops for a few seconds. Afterwards, these show
the proxy running and both ports answering through it:

```bash
cd /srv/heynaija/infra/deploy && docker compose ps proxy
```

```bash
curl -fsS http://127.0.0.1:3101/healthz && curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/healthz
```

The first prints the proxy as `Up` and `(healthy)`. The second prints
`{"ok":true}` and then `200`.

**Rolling back to a release from before the proxy:** `deploy.sh` removes the proxy
first, because that release's web app and API hold the ports themselves. Requests
fail for a few seconds, until they have started.

### Visitors' pages kept for 30 seconds

From December 2026 the proxy keeps a public page drawn for a visitor (someone who
is not signed in) for 30 seconds, and gives the same page to the next visitors
([ADR 0043](../adr/0043-visitors-pages-kept-30-seconds.md)). Members' requests
always reach the web app. The web app says which pages may be kept
(`KEPT_PAGES` in `apps/web/lib/page-cache.ts`).

Each page a visitor asks for has an `X-HeyNaija-Cache` header:

- `MISS`: drawn now. A page the web app does not let the proxy keep says `MISS`
  every time.
- `HIT`: a kept page.
- `EXPIRED`: out of date, so drawn again for this request.
- `UPDATING`: out of date, and being drawn again for another request; this one got
  the kept page.

A member's request has no such header. To see it work, run this twice. The first
prints `MISS`, the second `HIT`:

```bash
curl -s -o /dev/null -D - http://127.0.0.1:3100/about | grep -i x-heynaija-cache
```

**Deploys.** Before each switch between the main copy and the stand-in, `deploy.sh`
asks the proxy for a new set of pages. So after a deploy no visitor gets a page
from the release before. The web app's `PAGE_CACHE_FORGET_URL` (in `compose.yml`,
not `.env`) is where it tells the proxy to forget a page that failed while it was
drawn.

**The first deploy with this change** reloads the proxy instead of restarting it,
and fails no request.

**The brake.** To stop keeping pages at once, for every page:

```bash
cd /srv/heynaija/infra/deploy && docker compose exec -T proxy touch /run/heynaija-proxy/no-kept-pages
```

From the next request on, every request reaches the web app, as before this
change. The file stays through deploys and restarts. To keep pages again:

```bash
cd /srv/heynaija/infra/deploy && docker compose exec -T proxy rm -f /run/heynaija-proxy/no-kept-pages
```

To drop every kept page once, and keep new ones from then on:

```bash
cd /srv/heynaija/infra/deploy && docker compose exec -T proxy wget -q -O - --post-data '' http://127.0.0.1:8080/pages/new-set
```

## How HeyNaija stays out of Koinovera's way

- **Ports.** Two ports are published on the host, both on loopback for nginx: the
  web app's on `127.0.0.1:3100` (`WEB_PORT`) and the API's on `127.0.0.1:3101`
  (`API_PORT`), which nginx sends `/api/v1/` to. HeyNaija's proxy container holds
  both and passes each request to the web app or the API
  ([The proxy container](#the-proxy-container)). Postgres, Redis and Kratos
  publish nothing; their ports exist only inside HeyNaija's own Docker network, so
  they cannot clash with Koinovera's Kratos on 4433 or anything else. Nothing of
  HeyNaija's touches the server's nginx except its own site file.
- **Feature flags.** Set `APP_ENV=staging` in the server's `.env` (the template says
  `production`, the safe default). Without it staging runs with production's
  defaults: new features are off until an admin turns them on
  ([feature-flags.md](../feature-flags.md)).
- **Video.** Set `COMPOSE_PROFILES=video` so deploys run the video worker (the
  `videoPosts` flag is on in staging, and without the worker uploaded videos are
  never processed), with `VIDEO_WORKER_CPUS=1` and `VIDEO_WORKER_MEMORY=1g` so it
  leaves room for Koinovera. A scanner login (`ARACHNID_SHIELD_USERNAME` and
  `ARACHNID_SHIELD_PASSWORD`) lets videos be published; without one each is held
  for a safety check ([video-spike.md](../video-spike.md#deploying-the-worker)).
- **Names.** `COMPOSE_PROJECT_NAME=heynaija-staging` prefixes every container,
  network and volume.
- **nginx.** HeyNaija adds one site file, `heynaija-staging.conf`, answering only
  for `staging.heynaija.ng`. `install-nginx.sh` puts the previous file back if
  `nginx -t` fails, so a mistake never reaches Koinovera's sites.
- **Do not run `setup-server.sh` here.** It is for a fresh server: it rewrites SSH
  and firewall settings and restarts Docker, which would restart Koinovera.
- **Memory and cores.** `infra/deploy/compose.yml` sizes Postgres for
  production's own 16 GB server (`shared_buffers=4GB`, `effective_cache_size=10GB`,
  `work_mem=16MB`, `maintenance_work_mem=512MB`) and gives the API 20 database
  connections. That is too much for a server shared with Koinovera, so staging's
  `.env` sets smaller values, one web server process and one API process (they
  are in `.env.example`):

  ```ini
  POSTGRES_SHARED_BUFFERS=256MB
  POSTGRES_EFFECTIVE_CACHE_SIZE=768MB
  POSTGRES_WORK_MEM=4MB
  POSTGRES_MAINTENANCE_WORK_MEM=64MB
  DATABASE_POOL_MAX=10
  WEB_WORKERS=1
  API_WORKERS=1
  ```

  `API_WORKERS=1` is also what an unset value means. Postgres allows 200
  connections on both servers (`POSTGRES_MAX_CONNECTIONS`). The first deploy with
  that setting restarts Postgres once, which fails requests for a few seconds
  ([ADR 0039](../adr/0039-several-api-processes.md)).

  A `.env` made before these settings existed does not have them, and would get
  production's sizes: **add these lines to `/srv/heynaija/infra/deploy/.env`
  before deploying a commit that includes them.**

  One more is optional: `MIGRATE_LOCK_TIMEOUT_MS` (milliseconds, default 5000, `0`
  waits forever) is how long a migration waits for a table lock before the migrate
  step retries and then fails the deploy. Add it to `.env` if a necessary `ALTER`
  on a busy table keeps timing out; left out or empty, the default applies.
- **One Docker daemon.** Any user in the `docker` group can manage every container
  on the server, Koinovera's included. Fine while both projects are yours.

## 1. Cloudflare

`heynaija.ng` is on Cloudflare.

1. **DNS:** `A` record `staging` → the Contabo server's IPv4, **Proxied**. (`AAAA`
   too, if the server has IPv6.)
2. **SSL/TLS → Overview:** **Full (strict)**. **Edge Certificates:** Always Use HTTPS
   on, minimum TLS 1.2.
3. **SSL/TLS → Origin Server → Create Certificate** for `heynaija.ng` and
   `*.heynaija.ng`, 15 years (one certificate then covers staging and production).
   Save it as `heynaija-origin.pem` and the key as `heynaija-origin-key.pem`; the key
   is shown once. Koinovera's origin certificate is for `koinovera.com` and does not
   cover these names.
4. **SSL/TLS → Origin Server → Authenticated Origin Pulls: On** (the zone-wide
   switch, not per-hostname). Download Cloudflare's CA:
   <https://developers.cloudflare.com/ssl/static/authenticated_origin_pull_ca.pem>.
   Turning this on also makes Cloudflare present the certificate to Koinovera's
   origin; Koinovera's nginx does not ask for it, so nothing changes there.
   **If you forget,** the site answers `400 Bad Request — No required SSL
   certificate was sent` through Cloudflare.

## 2. R2 and Resend

Already done. Check against [cloudflare-r2.md](cloudflare-r2.md): the media
bucket's custom domain is `media-staging.heynaija.ng`, its CORS origin is
`https://staging.heynaija.ng`, and the uploads bucket's lifecycle rules cover only
`avatars/` and `posts/`, never `quarantine/`. Note which domain you verified in
Resend: `SMTP_FROM_ADDRESS` must be on it.

For backups, make sure there is a `heynaija-backups` bucket and an R2 token
limited to it (Object Read & Write), separate from the app's token.

## 3. The server

As your usual admin user on the Contabo server. First check there is room
(HeyNaija staging needs about 1.5 GB of memory and a few GB of disk):

```bash
free -h && df -h /
```

A user for HeyNaija, its folder, and the tools it needs (most are probably there):

```bash
sudo useradd --create-home --shell /bin/bash --groups docker heynaija
```

```bash
sudo install -d -o heynaija -g heynaija /srv/heynaija
```

```bash
sudo apt-get install -y age rclone gettext-base
```

The Cloudflare files from step 1, beside Koinovera's:

```bash
sudo install -m 644 heynaija-origin.pem authenticated_origin_pull_ca.pem /etc/ssl/cloudflare/
```

```bash
sudo install -m 600 heynaija-origin-key.pem /etc/ssl/cloudflare/
```

## 4. GitHub

1. Push this repository to a private GitHub repository and create the `staging`
   branch (and `main`).
2. **Settings → Environments:** create `staging` (and `production` later).
3. **Read access for the server.** The `HeyNaija` organization blocks deploy keys
   by default, so an organization owner first allows them:
   <https://github.com/organizations/HeyNaija/settings/member_privileges> →
   **Deploy keys** → allow → **Save**. Then, as `heynaija` on the server, make a key
   and add it under the repository's **Settings → Deploy keys → Add deploy key**
   (<https://github.com/HeyNaija/heynaija/settings/keys>), with **Allow write
   access** left off. The server needs it on every deploy: `deploy.sh` fetches the
   commit it deploys.

   ```bash
   sudo -u heynaija mkdir -p -m 700 /home/heynaija/.ssh
   ```

   ```bash
   sudo -u heynaija ssh-keygen -t ed25519 -N "" -C heynaija-staging -f /home/heynaija/.ssh/id_ed25519
   ```

   (`sudo -u`, not `sudo -iu`: a login shell drops the empty `""` passphrase.)

   ```bash
   sudo cat /home/heynaija/.ssh/id_ed25519.pub
   ```

   Paste that whole line (`ssh-ed25519 … heynaija-staging`) as the key. Check it:

   ```bash
   sudo -u heynaija ssh -T git@github.com
   ```

4. **The deploy job's SSH key.** The deploy job logs in as `heynaija` with a key
   that can run one thing: `ssh-deploy.sh`, which deploys a commit on `staging` and
   refuses anything else, whatever the key asks for. Make it on your own computer,
   one per server:

   ```bash
   ssh-keygen -t ed25519 -N "" -C deploy-job-staging -f deploy-job-staging
   ```

   On the server, as your admin user, let it in with that one command forced. Put
   the whole line of `deploy-job-staging.pub` in place of `<public key>`:

   ```bash
   printf 'restrict,command="/home/heynaija/ssh-deploy.sh" %s\n' '<public key>' | sudo -u heynaija tee -a /home/heynaija/.ssh/authorized_keys >/dev/null && sudo -u heynaija chmod 600 /home/heynaija/.ssh/authorized_keys
   ```

   (The script is put in place in step 5, once the code is on the server.) If the
   server's SSH settings list who may log in, add `heynaija` to that list. This prints
   nothing when there is no such list:

   ```bash
   sudo grep -rE '^\s*(AllowUsers|AllowGroups)' /etc/ssh/
   ```

   Give GitHub's `staging` environment the key and the server's address, with the
   GitHub CLI from this repository's folder. The address is the server's own IP,
   not `staging.heynaija.ng`, which Cloudflare answers for web traffic only. It is a
   secret so it stays out of the workflow logs, which anyone can read.

   ```bash
   gh secret set DEPLOY_SSH_KEY --env staging < deploy-job-staging
   ```

   ```bash
   gh secret set DEPLOY_HOST --env staging --body '<server-ip>'
   ```

   ```bash
   ssh-keyscan -t ed25519 <server-ip> | gh secret set DEPLOY_KNOWN_HOSTS --env staging
   ```

   Check that last one is the server's own key: these two print the same
   fingerprint, the first on your computer and the second on the server.

   ```bash
   ssh-keyscan -t ed25519 <server-ip> | ssh-keygen -lf -
   ```

   ```bash
   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   ```

   If SSH is not on port 22, give `ssh-keyscan` `-p <port>` too, and
   `gh secret set DEPLOY_SSH_PORT --env staging --body '<port>'`.

   Then let only the `staging` branch use the environment and its secrets:

   ```bash
   gh api -X PUT repos/HeyNaija/heynaija/environments/staging -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
   ```

   ```bash
   gh api repos/HeyNaija/heynaija/environments/staging/deployment-branch-policies -f name=staging -f type=branch
   ```

   To roll back by running the workflow on a tag, allow tags too
   (`-f name='*' -f type=tag`). `ssh-deploy.sh` still deploys only commits on
   `staging`.
5. **Only `staging` goes to `main`.** Make `staging` the default branch, so pull
   requests open against it:

   ```bash
   gh api -X PATCH repos/HeyNaija/heynaija -f default_branch=staging
   ```

   `.github/workflows/main-takes-staging.yml` moves a pull request into `main`
   from any other branch to `staging`, and fails where it cannot. Require its
   check on `main` (15368 is GitHub Actions; admins can still bypass, for a fix
   that cannot wait for staging):

   ```bash
   gh api repos/HeyNaija/heynaija/rulesets --input - <<'EOF'
   {"name": "Main takes staging only", "target": "branch", "enforcement": "active",
    "conditions": {"ref_name": {"include": ["refs/heads/main"], "exclude": []}},
    "bypass_actors": [{"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}],
    "rules": [{"type": "required_status_checks", "parameters": {"strict_required_status_checks_policy": false,
      "required_status_checks": [{"context": "Only staging goes to main", "integration_id": 15368}]}}]}
   EOF
   ```

## 5. First deploy

As `heynaija` (`sudo -iu heynaija`):

```bash
git clone git@github.com:<you>/heynaija.git /srv/heynaija
```

Put the deploy job's script where its key's forced command points, outside the
checkout so that checking out a release never changes it mid-run. Each deploy then
replaces it with the release's copy:

```bash
install -m 700 /srv/heynaija/infra/deploy/ssh-deploy.sh ~/ssh-deploy.sh
```

Check the key can do nothing else. From your computer, in the folder with the key
files, this must print `This key can only run: deploy <full commit hash>`.
`IdentitiesOnly` makes ssh offer only that key: without it, a key of your own
that also logs in as `heynaija` (production's admin key) would answer instead.

```bash
ssh -o IdentitiesOnly=yes -i deploy-job-staging heynaija@<server-ip> whoami
```

If it prints `heynaija`, the key got in without its forced command: its line in
`authorized_keys` lacks `restrict,command=…`. `Permission denied (publickey)`
means the line is missing, or the SSH settings do not let `heynaija` log in.

Then delete both `deploy-job-staging` files: GitHub has the private key and the
server the public one, and a new pair is quick to make.

```bash
cd /srv/heynaija/infra/deploy && ./gen-env.sh
```

Edit `.env`: `IMAGE_PREFIX=ghcr.io/heynaija/heynaija` (**all lower case**: the
registry rejects capitals, and the organization is `HeyNaija`), the R2 settings
(`S3_*`, with your account ID in `S3_ENDPOINT`),
`SMTP_CONNECTION_URI=smtps://resend:<API key>@smtp.resend.com:465/`,
`SMTP_FROM_ADDRESS`, and `BACKUP_AGE_RECIPIENT` (step 6). The rest is already right
for staging, including the push notification keys `gen-env.sh` made (`PUSH_VAPID_*`).
To try ZeptoMail here before production, add `KRATOS_SMTP_CONNECTION_URI` with the
staging Agent's connection string ([production.md](production.md), section 3).
Keep a copy of the whole file in the password manager.

A server set up before push notifications existed has no `PUSH_VAPID_*` lines. Add
them empty and let `gen-env.sh` fill them, then deploy again:

```bash
printf 'PUSH_VAPID_PUBLIC_KEY=\nPUSH_VAPID_PRIVATE_KEY=\n' >> .env && ./gen-env.sh
```

The scripts load `.env` as shell, so a placeholder left in it breaks them with an
error like `ACCOUNT_ID: No such file or directory`. This must print nothing:

```bash
grep -n '^[^#]*<' .env
```

Install the nginx site, as your admin user (it needs root, and `.env` is readable
only by `heynaija`):

```bash
cd /srv/heynaija/infra/deploy && sudo ./install-nginx.sh
```

Then push to `staging` and watch **Actions** in GitHub. When the deploy job is
green, create the communities and the first invite. These run inside the running
`api` container (`exec`, not `run`: images are tagged by commit, never `latest`):

```bash
docker compose exec api node node_modules/@heynaija/db/dist/seed.js
```

```bash
docker compose exec api node dist/cli/create-invite.js --uses 5 --days 14 --note "staging testers"
```

After signing up, make yourself a site moderator:

```bash
docker compose exec api node dist/cli/moderator.js grant <your-handle>
```

If you are one of the founding team, give yourself the Founder badge too
(`revoke` takes it away):

```bash
docker compose exec api node dist/cli/founder.js grant <your-handle>
```

## 6. Backups

On **your own computer**, make the key that can read the backups. Keep the file in
the password manager and offline, never on the server. On a Mac, install `age`
first:

```bash
brew install age
```

```bash
age-keygen -o heynaija-backup.key
```

Save the **whole file** in the password manager. Its last line, `AGE-SECRET-KEY-1…`,
is the private key, and only it can open the backups. The `age1…` line is the public
key: it locks backups but cannot open them, so keeping it alone is not enough. Delete
the file from your computer once it is in the password manager.

Its public key (`age1…`) goes in `.env` as `BACKUP_AGE_RECIPIENT`. On the server,
as `heynaija`, connect rclone to the backups bucket with the backups-only token:

```bash
rclone config create r2backup s3 provider=Cloudflare access_key_id=<id> secret_access_key=<secret> endpoint=https://<ACCOUNT_ID>.r2.cloudflarestorage.com no_check_bucket=true
```

`backup.sh` uploads with `--s3-no-head`. Without it, Ubuntu's rclone (1.60)
checks each upload by asking R2 for the version R2 just named, and R2 answers
that with `501 Not Implemented`. The files did arrive, but every night logged
`Failed to copy: NotImplemented` for both of them and passed only on rclone's
second attempt. Add the flag to any upload of your own with that rclone.

Run one backup by hand, then schedule it (`crontab -e` as `heynaija`). It ends
with `backed up to r2backup:heynaija-backups/staging/<time>`, and no `ERROR` line:

```bash
/srv/heynaija/infra/deploy/backup.sh
```

```text
15 3 * * * /srv/heynaija/infra/deploy/backup.sh >> /home/heynaija/backup.log 2>&1
```

Recommended: a free healthchecks.io check expecting a daily ping, its URL in
`BACKUP_PING_URL`, so you hear if backups stop.

Backups cover both databases (members, posts, moderation; accounts and
sessions). Media lives only in R2.

Before each backup, `backup.sh` runs `kratos-cleanup.sh`, which deletes Kratos's
copies of the emails it sent once they are older than
`KRATOS_SENT_MAIL_KEEP_DAYS` (7 by default). Kratos would otherwise keep every
sign-in code email, with its address, for good, even after the account is
deleted (docs/adr/0016). It runs from the same cron line; nothing else to set up.
To run it by hand: `bash /srv/heynaija/infra/deploy/kratos-cleanup.sh`.

**Rehearse a restore** before inviting anyone, on a spare server (see "Rehearsing a
restore" below): `./restore.sh latest ~/heynaija-backup.key`. It asks you to type
`restore`, replaces both databases, then starts the services again on the release
checked out there. That runs the release's migrations again, so a backup made
before them catches up. If that release's images are not on the machine, it stops
before touching anything and says to deploy first.

### Continuous backup

The nightly backup can lose up to a day. The continuous backup restores both
databases to any minute of the last 7 days (docs/adr/0037). Postgres sends every
change to R2 within a minute, through pgBackRest in Postgres's own image. Every
night, `backup.sh` also runs `continuous-backup.sh`: a full backup on Sunday
nights, and what changed since on the other nights. The nightly backups stay as
they are, for 30 days.

It is off until `.env` has its settings. To set it up:

1. On your own computer, make the passphrase that encrypts it, and save it in the
   password manager as "HeyNaija continuous backup passphrase (staging)". Without
   it, the backup cannot be read, not even to restore:

   ```bash
   openssl rand -base64 48
   ```

2. On the server, add these lines to `infra/deploy/.env` (as in
   `.env.example`). The key ID and secret are the backups-only token's, the
   same as rclone's. The endpoint is the host alone, without `https://`:

   ```text
   CONTINUOUS_BACKUP_BUCKET=heynaija-backups
   CONTINUOUS_BACKUP_ENDPOINT=<ACCOUNT_ID>.r2.cloudflarestorage.com
   CONTINUOUS_BACKUP_KEY_ID=<id>
   CONTINUOUS_BACKUP_SECRET=<secret>
   CONTINUOUS_BACKUP_PATH=/pgbackrest/staging
   CONTINUOUS_BACKUP_PASSPHRASE=<the passphrase>
   ```

   Staging's disk is small, so add `CONTINUOUS_BACKUP_QUEUE_MAX=512MiB` too. That
   is how much may wait on the disk while R2 cannot be reached (2GiB unset).

3. Deploy the release already running again, so Postgres restarts with the
   settings. Requests fail for the few seconds that takes. Then make the first
   full backup:

   ```bash
   cd /srv/heynaija/infra/deploy && ./deploy.sh "$(git rev-parse HEAD)" && ./continuous-backup.sh full
   ```

   It ends with `pgbackrest info`, which shows `status: ok` and one full backup.

Do not add a lifecycle rule for the `pgbackrest/` folder in the bucket.
pgBackRest deletes what it no longer needs; a rule could delete a file a restore
still needs.

The nightly run reports a problem in `backup.log` and does not ping
`BACKUP_PING_URL`:

- "continuous backup's nightly backup failed": its log is just above.
- "Continuous backup is not working: … missing from .env": a setting is empty, and
  Postgres is sending nothing.

**Restore to a minute.** Give the time with how far it is from UTC: `+01` is the
server's clock and Nigerian time, and `Z` is UTC.

```bash
./restore.sh --to '2026-12-05 19:30+01'
./restore.sh --to end
```

`--to end` restores everything up to the last change backed up. Both show what the
backup holds, then ask you to type `restore`, then ask whether this is the server
members use (`live`) or a rehearsal on another machine (`rehearsal`). The site is
stopped until Postgres has replayed the changes up to that time. If the backup
does not reach that time, it says so and leaves the site stopped: run it again
with an earlier time, or with `end`.

- **After a `live` restore,** it makes a full backup straight away. The restored
  database is a new branch of its history, and no earlier backup leads into it.
  Until that backup is done, no later restore can start.
- **A `rehearsal` copy never writes to the backup.** It is marked with
  `/var/lib/postgresql/data/heynaija-rehearsal`, and Postgres sends nothing from it.
  See "Rehearsing a restore" below.

A restore to a time before a member's account was erased brings the account back,
as with the nightly backups (docs/adr/0016, Rollback).

### Rehearsing a restore

Rehearse both backups of each server: the nightly one and the continuous one. Do
it on a throwaway server, never on staging or production, and delete the server
afterwards. Last done on 6 December 2026, for both servers and both backups
(docs/adr/0037, "Tested").

**Do not copy the server's `.env` there.** The copy runs the API, and the API runs
its jobs. With the server's settings, it would email and notify real members, and
it could delete media from the real buckets. The rehearsal's `.env` is made fresh,
and only what a restore needs is copied into it.

1. Create a server with Ubuntu 26.04 on x86 (not Arm), 8 GB of memory, your
   computer's SSH key, and a firewall that lets in only SSH.
2. Install Docker as `setup-server.sh` does (from Docker's apt repository), and
   `git rclone age zstd`.
3. Put the code there at the server's release (`git rev-parse HEAD` on the
   server). The repository is private, so send it from your computer:

   ```bash
   git fetch origin && git bundle create heynaija.bundle origin/main origin/staging
   scp heynaija.bundle root@<spare>:
   ```

   Then on the spare:

   ```bash
   git init /srv/rehearsal/staging && cd /srv/rehearsal/staging
   git fetch ~/heynaija.bundle 'refs/remotes/origin/*:refs/remotes/origin/*'
   git checkout --detach <the server's release>
   ```

4. Copy the release's images from the server. They are private on GHCR, so stream
   them across. They are `api` and `web` tagged with the release, and `kratos` and
   `postgres` tagged with their folders (`git rev-parse HEAD:infra/kratos`,
   `HEAD:infra/postgres`). `redis` and `oryd/kratos` can be pulled.

   ```bash
   ssh heynaija@<server> 'docker save <the four images> | zstd' | ssh root@<spare> 'zstd -d | docker load'
   ```

5. Make the `.env`: run `./gen-env.sh` in `infra/deploy`, which writes fresh
   secrets. Then copy in from the server's `.env` only `COMPOSE_PROJECT_NAME`,
   `APP_ENV`, `IMAGE_PREFIX`, `BACKUP_DESTINATION`, `POSTGRES_PASSWORD` and every
   `CONTINUOUS_BACKUP_*` line. The database password comes too because the
   continuous backup holds the server's own database files. Then point mail and
   storage at nothing, and empty the push keys:

   ```text
   SITE_URL=https://rehearsal.invalid
   SMTP_CONNECTION_URI=smtp://127.0.0.1:1025/?disable_starttls=true
   SMTP_FROM_ADDRESS=rehearsal@rehearsal.invalid
   S3_ENDPOINT=http://127.0.0.1:9
   S3_ACCESS_KEY_ID=rehearsal
   S3_SECRET_ACCESS_KEY=rehearsal
   S3_UPLOADS_BUCKET=rehearsal-uploads
   S3_MEDIA_BUCKET=rehearsal-media
   PUSH_VAPID_PUBLIC_KEY=
   PUSH_VAPID_PRIVATE_KEY=
   ```

   Leave every other outside service's key empty, as `.env.example` has them.
6. Copy the server's rclone remote into a file of its own: the output of
   `rclone config show r2backup` on the server, saved on the spare as
   `/root/rclone-staging.conf`.
7. Put the age key on the spare: the `AGE-SECRET-KEY-1…` line, in a file with
   `chmod 600`. `age-keygen -y <the file>` must print the server's
   `BACKUP_AGE_RECIPIENT`.

**The continuous backup.** Run this in `infra/deploy`, typing `restore`, then
`rehearsal`:

```bash
./restore.sh --to end
```

Then restore to a minute after the last full backup: `./restore.sh --to '<time>'`.
To check it, pick a table that changes on its own (Keno makes a round every 5
minutes). Its rows up to that time are there, and none after it.

**The nightly backup.** First empty `CONTINUOUS_BACKUP_BUCKET` in the rehearsal's
`.env`. This restore leaves no rehearsal mark, so Postgres would try to send the
copy's changes into the real backup. Then start an empty stack and restore into it:

```bash
docker compose down -v
export RELEASE=$(git rev-parse HEAD) KRATOS_RELEASE=$(git rev-parse HEAD:infra/kratos) POSTGRES_RELEASE=$(git rev-parse HEAD:infra/postgres)
export KRATOS_INPUTS=$( { KRATOS_INPUTS='' docker compose config kratos; cat ../kratos/*.json ../kratos/*.jsonnet; } | sha256sum | cut -c1-16 )
docker compose up -d --wait
RCLONE_CONFIG=/root/rclone-staging.conf ./restore.sh latest /root/staging-backup.key
```

**Check each copy:**

- The API's `/healthz` and the web app's front page answer `200` (`curl` on
  `127.0.0.1`, at the ports in `.env`).
- Every table has as many rows as on the server. A nightly copy is behind by what
  changed since the backup was made. This counts every table, in each database
  (`heynaija` and `kratos`):

  ```sql
  select format('select %L, count(*) from %I.%I', schemaname || '.' || relname, schemaname, relname)
  from pg_stat_user_tables order by 1 \gexec
  ```

- A post's page reads the same on the copy as on the site.

Signing in cannot be checked there, because the copy sends no email.

**Afterwards,** delete the spare server. That removes the key, the settings and
the data.

## 7. Check it works

- [ ] `https://staging.heynaija.ng` loads; `curl -I` shows `x-robots-tag: noindex`.
- [ ] Koinovera staging still works.
- [ ] Nobody gets in around Cloudflare: from your computer,
      `curl -k --resolve staging.heynaija.ng:443:<server-ip> https://staging.heynaija.ng/`
      returns **400** (no client certificate).
- [ ] Sign up with an invite; the code email arrives (check spam, and Resend's
      logs). Sign out and sign in again with a code.
- [ ] Notification emails: turn on **Email me my notifications** in Settings, have
      another member reply to one of your posts, and the email arrives within
      about ten minutes (Resend's logs show it). Its link turns email off again.
      They need the same `SMTP_*` settings as the sign-in codes; the API reaches
      Kratos's admin API on the private network for the address.
- [ ] Push notifications ([ADR 0011](../adr/0011-push-notifications.md)): on an
      Android phone, in Chrome, press **Turn on push notifications** in Settings and
      allow them. Have another member reply to one of your posts: the notification
      arrives within seconds and tapping it opens the reply; no email follows for it.
      A second like on one post replaces the first like's notification. On an iPhone,
      add HeyNaija to the Home Screen, open it from there and do the same. Signing
      out stops them.
- [ ] If Google sign-in is on ([google-sign-in.md](google-sign-in.md)): sign in
      with Google, and connect Google to an existing account in Settings.
- [ ] A profile photo and a post with images work: the checks in
      [cloudflare-r2.md](cloudflare-r2.md), step 8.
- [ ] A backup exists in `heynaija-backups/staging/`, and a restore rehearsal worked.
- [ ] If continuous backup is set up: `./continuous-backup.sh` ends with `status: ok`, and a
      rehearsal of `./restore.sh --to end` on a spare machine worked.
- [ ] An uptime check on `https://staging.heynaija.ng/` (UptimeRobot or Better
      Stack, free) emails you when it is down.
- [ ] Health checks and alerts are set up (section 8), and the test email arrived.

## 8. Health checks and alerts

`health-check.sh` checks the server every 5 minutes. It emails you when something
needs a person: one email when a problem starts, and one when it is over
([ADR 0038](../adr/0038-health-checks-and-alerts.md)). It checks:

- every service runs, and passes its health check;
- each disk is under 75% full;
- under 80% of the database's connections are in use;
- no job has waited over 10 minutes, and no sign-in code over 60 seconds;
- both backups finished in the last 30 hours;
- Postgres can send its changes to the continuous backup, if it is set up;
- the nginx site installed is what the template renders (once an hour).

A problem is emailed only once two checks in a row have seen it, so a deploy sends
nothing. It is over once the number is back under a lower limit (60% for a disk), so
a number hovering around a limit does not send an email every 5 minutes.

### Set it up

As `heynaija`, in `/srv/heynaija/infra/deploy`:

1. **Who gets the emails.** Add to `.env` (several addresses: separated by commas,
   with no spaces):

   ```text
   ALERT_EMAIL=you@example.com
   ```

   It sends with the API's mail accounts (`SMTP_CONNECTION_URI`, then
   `SMTP_BACKUP_CONNECTION_URI`), from `SMTP_FROM_ADDRESS`. There is nothing else to
   set.

2. **Send a test email**, and check it arrives (look in spam too):

   ```bash
   ./health-check.sh --test-email
   ```

   It tries each mail account for up to a minute. If it ends with
   `curl: (28) Connection timed out`, the server cannot reach the mail account's
   port: some providers block outgoing mail ports on new servers. On 6 December 2026
   the video worker's server (netcup) and a new Hetzner server both could not reach
   port 465 at first. To see which ports are open, with the host from
   `SMTP_CONNECTION_URI`:

   ```bash
   for port in 465 587; do timeout 5 bash -c "</dev/tcp/smtp.resend.com/$port" && echo "$port open" || echo "$port closed"; done
   ```

   Ask the provider to open the port the mail settings use. Port 587 (`smtp://` and
   `:587` in the address) is often open where 465 is not, but the API and Kratos send
   with the same settings: after changing them, deploy, and check a sign-in code
   still arrives. On the video worker's server, change them on production, since
   `worker-env.sh` writes the worker's.

3. **See what it finds now.** This emails nothing and remembers nothing:

   ```bash
   ./health-check.sh --show
   ```

   Each line starts with `ok`, `warn` (over the lower limit, under the higher one) or
   `bad`.

4. **Schedule it** (`crontab -e` as `heynaija`):

   ```text
   */5 * * * * /srv/heynaija/infra/deploy/health-check.sh >> /home/heynaija/health.log 2>&1
   ```

   To see that cron runs it (a `CMD` line every 5 minutes):

   ```bash
   sudo journalctl -u cron --since "15 min ago" | grep health-check
   ```

5. **Recommended: hear when the checks stop.** Make a free healthchecks.io check with
   a period of 5 minutes and a grace time of 10 minutes. Put its ping URL in `.env` as
   `HEALTH_PING_URL`. If the server is down, cron stops, or no mail account can send,
   the pings stop and healthchecks.io emails you. Use a check of its own for each
   server.

`/home/heynaija/health.log` has one line for each email sent, and one for each email
that could not be sent. A check that changes nothing writes nothing. An email that
could not be sent is tried again at the next check.

To stop the checks for a while (a restore, work on the server), put `#` before the
cron line. Take it out afterwards: the next check emails what changed meanwhile.

### What each email means

Each email lists **New problems**, then **Cleared**, then **Still open**. What to do
about each problem, in `/srv/heynaija/infra/deploy`:

| The email says | What to do |
| --- | --- |
| The `<service>` service is stopped, keeps stopping and starting again, or is not running | `docker compose logs --tail 100 <service>` says why. To start it again on this release: `./deploy.sh "$(git rev-parse HEAD)"` |
| The `<service>` service is unhealthy | It runs, but its health check fails. `docker inspect --format '{{json .State.Health.Log}}' "$(docker compose ps -q <service>)"` shows the last checks' output. The video worker's log says what failed, on a line starting `video worker heartbeat:` |
| Docker does not answer | From an account with sudo: `sudo systemctl status docker` |
| The disk at `<path>` is `<n>`% full | `df -h` and `docker system df` show what fills it. Postgres's data and WAL waiting for R2 are the usual big ones. Deploys keep five releases' images |
| `<n>` of `<max>` database connections are in use | `docker compose exec postgres psql -U heynaija -c "select application_name, state, count(*) from pg_stat_activity group by 1, 2 order by 3 desc"` shows who holds them |
| A job in the `<queue>` queue has waited | Nothing is taking its jobs. The API runs them, all but `video`, which the video worker runs. `docker compose logs --tail 100 api` (or `video-worker`) says why |
| A sign-in code has waited | Members cannot sign in. Look at the API's log, and at the mail account's own logs (Resend, ZeptoMail) |
| The last nightly backup, or the continuous backup's, finished over 30 hours ago | `tail -n 30 /home/heynaija/backup.log`, then run `./backup.sh` by hand (section 6) |
| Postgres cannot send its changes to the continuous backup | `docker compose logs --tail 50 postgres`, then "Continuous backup" in section 6 |
| The nginx site installed is not what the template renders | The email ends with the difference. From an account with sudo: `sudo ./install-nginx.sh` |

A deploy also says when the nginx site differs from the template, after "Deployed".
It does not stop the deploy.

### The status file

For the infrastructure page ([ADR 0042](../adr/0042-infrastructure-page.md)),
`health-check.sh --status` writes `.health-state/status.json`. It holds what `--show`
prints, with the number behind each line, and also:

- each service's state, image, CPU (in cores) and memory;
- the last five releases from `releases.log`;
- the problems emailed and not over yet, with when each was emailed;
- the continuous backup's summary, which `continuous-backup.sh` keeps after each
  nightly run (`.health-state/continuous-backup.json`);
- how many members joined today (Nigerian time) and in the last 7 days, how many there
  are, and when the last one joined. Automated accounts and erased ones are left out.
  If Postgres does not answer, this is `null`.

It holds no value from `.env`, and nothing about any one member: only those totals. Like `--show`, it emails nothing and changes nothing
the checks remember. For the nginx site, it repeats what the hourly check last found.
A run takes a few seconds, most of it `docker stats`.

To see it, as `heynaija` in `/srv/heynaija/infra/deploy`:

```bash
./health-check.sh --status && python3 -m json.tool .health-state/status.json
```

To keep it fresh, add a line under the checks' one (`crontab -e` as `heynaija`):

```text
* * * * * /srv/heynaija/infra/deploy/health-check.sh --status >> /home/heynaija/health.log 2>&1
```

It writes to `health.log` only when a run is skipped because the last one is still
going. The `status` container sends it to the infrastructure page (below).

### The status page

The `status` container (`status/agent.mjs`, [ADR 0042](../adr/0042-infrastructure-page.md))
sends the infrastructure page's Worker a signed report of this server every 10 seconds.
It only sends: nothing listens on it, and it has no published port. A report holds:

- the status file above;
- the server's load, CPU and memory, from `/proc`;
- which copy serves (main or stand-in) and whether the web app, the API and Kratos answer;
- the requests the proxy passed on since the last report: how many, how many failed
  (5xx), and the slowest 5%;
- the deploy going on or last done, step by step, with the requests answered and
  failed since it began.

It holds no value from `.env`. It is given no password and no Docker socket. It reads
`.health-state`, the proxy's volume and `/proc`, all read only, and runs with a
read-only root, no capabilities, a quarter of a core and 192 MB.

**Where the numbers come from:**

- **The proxy counts its own requests** (`proxy/counts.js`, nginx's JavaScript): each
  request it passes on, each 5xx, and how long each took, in shared memory. It writes
  no log. A reload keeps the counts. A restarted proxy starts again from zero, and
  the next report says so. Long-polls (Trivia rounds, chess games) count as requests,
  but not toward the slowest 5%: they wait on purpose. The container asks for the
  counts on the proxy's port 8081, which only Docker's network reaches.
- **`deploy.sh` writes each step** to `.health-state/deploy-steps` as it starts it:
  one line each, `<time in ms> <step> <release>`. The steps are `start`, `migrate`,
  `standin-start`, `standin-check`, `to-standin`, `main-replace`, `main-check`,
  `to-main`, `standin-stop`, `rest` and `done`. The first deploy with the proxy also
  has `proxy-start`. A deploy that stops ends with `failed`. The container sends a
  new step at once, without waiting for the next report.

**To turn it on**, once the status page's Worker is set up ([status-page.md](status-page.md), steps 1 to 8):

1. In `.env`, set `STATUS_URL`, `STATUS_KEY` (`openssl rand -hex 32`, this server's
   own) and `STATUS_ACCESS_CLIENT_ID` and `STATUS_ACCESS_CLIENT_SECRET` (this server's
   Access service token), and add `status` to `COMPOSE_PROFILES`
   (`COMPOSE_PROFILES=status`, or `video,status` where the video worker runs).
2. Keep the status file fresh with the cron line above.
3. Deploy. `deploy.sh` pulls the container's image and starts it.

To see what it does, as `heynaija` in `/srv/heynaija/infra/deploy`:

```bash
docker compose logs --tail 20 status
cat .health-state/deploy-steps
```

It logs a line when it starts, when sending fails, and when sending works again.
With a setting missing, it logs what is missing once an hour and sends nothing: the
page then shows this server as silent. A release that changes `status/` restarts it.

## Day to day

| Task                  | How                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Deploy                | Push or merge to `staging`                                                                                                                   |
| Roll back             | **Actions → Deploy staging → Run workflow** on a tag of an earlier `staging` commit, or on the server: `./deploy.sh <commit from releases.log>`. To a release from before December 2026, first see [The API straight from nginx](#the-api-straight-from-nginx); to one from before the proxy, see [The proxy container](#the-proxy-container) |
| Change a setting      | edit `.env` in `/srv/heynaija/infra/deploy`, then `./deploy.sh "$(git rev-parse HEAD)"` there. Not `docker compose up`: it builds images   |
| Status                | `docker compose ps` in `/srv/heynaija/infra/deploy`                                                                                          |
| Health                | `./health-check.sh --show` in `/srv/heynaija/infra/deploy`; what its emails mean: [section 8](#8-health-checks-and-alerts)                  |
| Logs                  | `docker compose logs -f --tail 100 api` (or `web`, `kratos`, `proxy`). During a deploy the stand-in's are under `api-standin` and `web-standin`, until it is removed |
| A deploy stopped half way | `docker compose ps api-standin web-standin` shows whether the stand-in still runs. If it does, it is serving members: deploy again, and the deploy puts the main copy back |
| Invite people         | `docker compose exec api node dist/cli/create-invite.js --uses 5 --days 14`                                                              |
| Change the nginx site | edit `infra/deploy/nginx/heynaija.conf.template`, deploy, then `sudo ./install-nginx.sh`                                                     |
| Gists (LiveKit)       | its own server: [livekit.md](livekit.md); turning Gists on here is its step 5                                                                |
| Push to the app       | `FCM_SERVICE_ACCOUNT` in `.env`: [app-push.md](app-push.md)                                                                                  |
| Links open the apps   | production only: [app-links.md](app-links.md)                                                                                                |

A deploy runs the migrations while the old release still serves. Then it starts
the new release as the stand-in copy, which serves while the main copy is replaced
([The proxy container](#the-proxy-container)), then anything else that changed.
Kratos restarts only when `infra/kratos` or its settings changed. No request should
fail. A deploy takes a few seconds longer than before, because the new release
starts twice. The old API's log ends with `stopped in … ms`, and the new one says
`this API process runs the background jobs`: only one API process runs them, the
one holding the job lock ([ADR 0036](../adr/0036-one-api-process-runs-the-jobs.md)).
During a deploy the lock goes from the old main copy to the stand-in and then to
the new main copy, so jobs pause for about a second twice.
With `API_WORKERS` above 1, the log starts with `API: 4 processes on one port`,
each process says `stopped in … ms`, one says it runs the background jobs and the
others that another one does ([ADR 0039](../adr/0039-several-api-processes.md)).

The server keeps the last five releases' images, so a rollback to one of them
needs no registry. For an older one, `deploy.sh` pulls from GitHub's registry,
which needs `docker login ghcr.io` with a token that can read packages. Database
migrations only ever add, so older code keeps working; a migration that removes or
renames something needs its own plan. CI enforces this for every migration after
0027: one that is not additive (a drop, including of a unique index, a rename, a
type change, a removed default, a constraint without `NOT VALID`, `TRUNCATE`, a
backfill, a volatile default, or an index on an existing table) fails
`pnpm migrations:check` unless the line before that statement (or its own line)
carries `-- allow-breaking: <reason>` saying why. The waiver covers that one
statement. `CREATE INDEX CONCURRENTLY` is not an alternative: Drizzle runs all
pending migrations in one transaction and Postgres refuses it there, so an index
on a busy table needs the waiver and a plan. The check refuses it, and anything
else that cannot run in a transaction (`DROP INDEX CONCURRENTLY`, `VACUUM`), with
or without a waiver. The migrate step takes a lock so
overlapping deploys queue, and fails, rather than waiting forever, if a migration
cannot get its table lock within `MIGRATE_LOCK_TIMEOUT_MS` (default 5000, `0`
disables; set it in the server's `.env`). It retries the whole run a few times
first, so one long query at the wrong moment does not fail the deploy. A deploy
whose migrations fail stops before it replaces the API, so the old release keeps
running.
