#!/usr/bin/env bash
# Deploys a commit to this server. The GitHub workflows run it after building the
# images; you run it by hand to roll back.
#   ./deploy.sh <commit>    deploy (or go back to) that commit
#   ./deploy.sh             the latest commit on DEPLOY_BRANCH (staging or main)
#   BUILD=1 ./deploy.sh     build the images here instead of pulling them
# A failed pull is tried again up to PULL_ATTEMPTS (4) times, waiting longer each time.
# Images are tagged with the commit. The last five releases stay on the server,
# so going back to one of them needs no registry. Database migrations only ever
# add, so older code keeps working after a rollback; never write a migration that
# breaks that without planning for it.
set -euo pipefail
cd "$(dirname "$0")"
set -a; source .env; set +a
# The registry only accepts lower case; GitHub owner names may not be.
IMAGE_PREFIX=${IMAGE_PREFIX:-}
IMAGE_PREFIX=${IMAGE_PREFIX,,}

ref=${1:-origin/${DEPLOY_BRANCH:-main}}
deploy_script_hash=$(sha256sum ./deploy.sh)
git fetch --quiet origin
git -c advice.detachedHead=false checkout --quiet --detach "$ref"
RELEASE=$(git rev-parse HEAD)
export RELEASE

# Bash keeps executing the script it started, even if checkout replaced it. Use
# the requested release's instructions for manual upgrades and rollbacks too.
if [[ $(sha256sum ./deploy.sh) != "$deploy_script_hash" ]]; then
  # In a release from before the proxy container (docs/adr/0041), the web app and the
  # API hold the loopback ports themselves. So the proxy and any stand-in copy go
  # first, and the site is down until that release's API and web app have started.
  if ! grep -q '^  proxy:$' compose.yml; then
    for service in proxy web-standin api-standin; do
      docker ps -aq --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-heynaija}" \
        --filter "label=com.docker.compose.service=$service" | xargs -r docker rm -f > /dev/null
    done
  fi
  exec bash ./deploy.sh "$RELEASE"
fi

# Each step, with its time in ms, for the status page (docs/adr/0042): the status
# container sends each one as it is written, so the page shows the deploy as it goes.
# A new deploy replaces the file whole, so it is never seen empty; one that stops
# leaves its steps, then `failed`. The time comes from bash's own clock: Ubuntu
# 26.04's date (uutils 0.10) does not zero-pad %3N, so its milliseconds can go back.
steps_file=${HEALTH_STATE_DIR:-.health-state}/deploy-steps
mkdir -p "$(dirname "$steps_file")"
step_line() {
  local now=${EPOCHREALTIME//[!0-9]/}
  printf '%s %s %s\n' "${now:0:13}" "$1" "$RELEASE"
}
step() { step_line "$1" >> "$steps_file"; }
step_line start > "$steps_file.new"
mv "$steps_file.new" "$steps_file"
trap 'if (($? != 0)); then step failed; fi' EXIT

# The mail accounts' connection strings must read as URLs: Kratos and the API parse
# them, and a password with an unencoded `/`, `?`, `#` or `@` breaks that. Kratos
# then gives up on every sign-in code while the page says one was sent, and the API
# does not start. So they are checked before anything is pulled or restarted
# (docs/deployment/production.md, section 3, says how to encode a password).
mail_uri_shape='^smtps?://([-A-Za-z0-9._~!$&()*+,;=%]+(:[-A-Za-z0-9._~!$&()*+,;=%]*)?@)?[A-Za-z0-9.-]+(:[0-9]+)?(/[^[:space:]]*)?$'
broken_escape='%([^0-9A-Fa-f]|[0-9A-Fa-f][^0-9A-Fa-f]|[0-9A-Fa-f]?$)'
for name in SMTP_CONNECTION_URI KRATOS_SMTP_CONNECTION_URI SMTP_BACKUP_CONNECTION_URI; do
  value=${!name:-}
  [[ -z $value ]] && continue
  if [[ ! $value =~ $mail_uri_shape || $value =~ $broken_escape ]]; then
    echo "$name in .env is not a valid smtp:// or smtps:// address: URL-encode the password in it" \
      "(docs/deployment/production.md, section 3). Nothing was deployed." >&2
    exit 1
  fi
done

# How Kratos sends its emails (docs/adr/0035): Kratos refuses to start on any other word.
case ${KRATOS_COURIER_DELIVERY:-http} in
  http | smtp) ;;
  *)
    echo "KRATOS_COURIER_DELIVERY in .env must be http or smtp. Nothing was deployed." >&2
    exit 1
    ;;
esac

# Kratos's image is tagged with the contents of infra/kratos, as the build job
# tags it, so a release that leaves those files alone does not restart Kratos.
KRATOS_RELEASE=$(git rev-parse HEAD:infra/kratos)
export KRATOS_RELEASE
# The same for Postgres's image (pgBackRest added, docs/adr/0037) and infra/postgres:
# only a release that changes those files restarts Postgres.
POSTGRES_RELEASE=$(git rev-parse HEAD:infra/postgres)
export POSTGRES_RELEASE

prefix=${IMAGE_PREFIX:-heynaija}
# The status container runs where COMPOSE_PROFILES includes `status` (docs/adr/0042).
# Its image is Node.js's own, named in the compose file. It is labelled with a hash of
# status/, so a release that changes the agent restarts it.
status_on=false
[[ ",${COMPOSE_PROFILES:-}," == *,status,* ]] && status_on=true
STATUS_AGENT_INPUTS=$(cat status/agent.mjs status/sign.mjs | sha256sum | cut -c1-16)
export STATUS_AGENT_INPUTS
# A server whose .env sets DEPLOY_ROLE=video-worker runs production's video worker
# and nothing else (compose.worker.yml, which COMPOSE_FILE in the same .env makes
# compose use; docs/deployment/production.md, section 7). Production's own deploy
# has already run this release's migrations.
worker_only=false
[[ ${DEPLOY_ROLE:-} == video-worker ]] && worker_only=true

# The images this server runs. Elsewhere the video worker is one of them where
# COMPOSE_PROFILES in .env includes `video` (docs/video-spike.md); compose reads the
# same setting, so `up` below starts it too.
if $worker_only; then
  pulled=(video-worker)
  images=("$prefix-video-worker:$RELEASE")
else
  # The proxy's image is nginx's own, named in compose.yml.
  proxy_image=$(docker compose config --images proxy)
  pulled=(api web kratos postgres proxy)
  images=("$prefix-api:$RELEASE" "$prefix-web:$RELEASE" "$prefix-kratos:$KRATOS_RELEASE" "$prefix-postgres:$POSTGRES_RELEASE" "$proxy_image")
  if [[ ",${COMPOSE_PROFILES:-}," == *,video,* ]]; then
    pulled+=(video-worker)
    images+=("$prefix-video-worker:$RELEASE")
  fi
fi
if $status_on; then
  status_image=$(docker compose config --images status)
  pulled+=(status)
  images+=("$status_image")
fi
if docker image inspect "${images[@]}" >/dev/null 2>&1; then
  echo "Using the images already on this server for $RELEASE"
elif [[ ${BUILD:-0} == 1 ]]; then
  echo "Building $RELEASE here"
  docker compose build
else
  # Kratos's, Postgres's and the proxy's images are pulled only when this server does
  # not have their tag yet. A tag pushed again would be a copy that differs only in
  # when it was built, and pulling that would make compose restart the service for
  # nothing: for Kratos, sign-in stops for about 12 seconds (docs/adr/0036), and for
  # the proxy, the whole site for about a second. The status container's image is
  # Node.js's own, pulled again only when compose.yml names another.
  wanted=()
  for app in "${pulled[@]}"; do
    case $app in
      kratos) docker image inspect "$prefix-kratos:$KRATOS_RELEASE" >/dev/null 2>&1 && continue ;;
      postgres) docker image inspect "$prefix-postgres:$POSTGRES_RELEASE" >/dev/null 2>&1 && continue ;;
      proxy) docker image inspect "$proxy_image" >/dev/null 2>&1 && continue ;;
      status) docker image inspect "$status_image" >/dev/null 2>&1 && continue ;;
    esac
    wanted+=("$app")
  done
  pulled=("${wanted[@]}")
  # A pull fails for two reasons: the build job has not pushed this release yet, or
  # the registry could not be reached (a dropped connection, a brief outage). Only
  # waiting tells them apart, so try a few times before giving up.
  attempts=${PULL_ATTEMPTS:-4}
  for ((attempt = 1; attempt <= attempts; attempt++)); do
    docker compose pull --quiet "${pulled[@]}" && break
    if ((attempt == attempts)); then
      echo "Could not pull the images for $RELEASE from $prefix after $attempts tries."
      echo "Either the build job has not finished, or the registry could not be reached. (BUILD=1 builds here instead.)"
      exit 1
    fi
    echo "Pulling the images for $RELEASE failed (try $attempt of $attempts); trying again in $((attempt * ${PULL_RETRY_SECONDS:-15}))s"
    sleep $((attempt * ${PULL_RETRY_SECONDS:-15}))
  done
fi

# Compose recreates a container only when its service definition changes. Kratos
# also reads its inline config (configs.kratos, with values from .env) and files
# mounted one by one from ../kratos; a change to those alone would leave it running
# the old ones (git checkout replaces the files, and a single-file mount keeps
# showing the replaced copy). So the kratos service is labelled with a hash of all
# of them, worked out with the label itself empty.
if ! $worker_only; then
  KRATOS_INPUTS=$( { KRATOS_INPUTS='' docker compose config kratos; cat ../kratos/*.json ../kratos/*.jsonnet; } | sha256sum | cut -c1-16 )
  export KRATOS_INPUTS
fi

# Compose replaces a container by stopping the old one and then starting the new one,
# so requests failed in between: on production, 2.1 seconds for the API and 0.8 for
# the web app (5 December 2026). Now the server's nginx sends every request to the
# proxy container, which passes it on to the main copy of the web app and the API,
# or during a deploy to a stand-in copy, and is not itself replaced (docs/adr/0041).
# In this order:
# 1. Postgres and Redis, which stay running unless their settings changed. A release
#    that changes infra/postgres restarts Postgres, and the old release's requests
#    fail for the few seconds that takes.
# 2. The migrations, while the old release still serves. They only ever add
#    (scripts/migrations.mjs), so the old code works with them; a table lock they
#    cannot get fails them within seconds (MIGRATE_LOCK_TIMEOUT_MS). One that
#    fails stops the deploy here, with the old release still running.
# 3. The new release as the stand-in copy. Once it answers through the proxy, the
#    proxy sends it every new request, and the old main copy finishes those it has.
# 4. The new release as the main copy: compose stops the old one, which is sent
#    nothing now, and starts the new one. Once that answers through the proxy, the
#    proxy sends it every new request, and the stand-in finishes its own and goes.
# 5. Everything else: Kratos if it changed, the video worker, and anything no
#    longer in compose.yml. --wait returns once every service is healthy, or fails.
# The stand-in copies are in a profile of their own, which is never turned on, so
# only a command that names them starts or stops them.

# A command in the proxy's container.
in_proxy() { docker compose exec -T proxy "$@" < /dev/null; }
# Which copy the proxy sends requests to: `main`, or `standin` while it serves.
serving() {
  if in_proxy test -f /run/heynaija-proxy/standin; then echo standin; else echo main; fi
}
# Whether a copy's web app and API both answer through the proxy, waiting up to 30
# seconds: the proxy finds a new container's address within a second or two.
answers() {
  local tries
  for ((tries = 0; tries < 60; tries++)); do
    in_proxy wget -q -T 5 -O /dev/null "http://127.0.0.1:8080/copy/$1/api" \
      && in_proxy wget -q -T 5 -O /dev/null "http://127.0.0.1:8080/copy/$1/web" \
      && return 0
    sleep 0.5
  done
  return 1
}
# Sends every new request to a copy. A request the proxy had already passed to the
# other copy may still be connecting to it; the pause lets it arrive before that
# copy is stopped, which then answers it before it exits.
# First the proxy starts a new set of visitors' pages (docs/adr/0043). It keeps
# each page for 30 seconds, under a key that holds the set and the copy that drew
# it, so from the switch on it gives out only pages drawn by the copy now serving,
# which runs this release. Without the new set, the new main copy could be given
# pages the old main copy drew under 30 seconds before the switch to the stand-in.
# Just after a reload, an old nginx process may answer instead and not know the
# address yet, so it is tried for up to 10 seconds.
new_set() {
  local tries
  for ((tries = 0; tries < 20; tries++)); do
    in_proxy wget -q -T 5 -O /dev/null --post-data '' http://127.0.0.1:8080/pages/new-set && return 0
    sleep 0.5
  done
  return 1
}
serve() {
  new_set || { echo "The proxy did not start a new set of visitors' pages, so it still sends requests to the $(serving) copy."; exit 1; }
  if [[ $1 == standin ]]; then
    in_proxy touch /run/heynaija-proxy/standin
  else
    in_proxy rm -f /run/heynaija-proxy/standin
  fi
  sleep 1
}
# The proxy notes which proxy/nginx.conf, counts.js and pages.js it loaded.
loaded() { in_proxy sh -c "echo $proxy_config > /run/heynaija-proxy/config"; }

if ! $worker_only; then
  proxy_config=$(cat proxy/nginx.conf proxy/counts.js proxy/pages.js | sha256sum | cut -c1-16)
  docker compose up -d --wait postgres redis
  step migrate
  docker compose run --rm --no-deps -T migrate

  if [[ -z $(docker compose ps -q --status running proxy) ]]; then
    # No proxy running: the first deploy with it, or a new server, or the proxy was
    # stopped. The web app and the API from before it may hold its ports, so they
    # stop first, and requests fail until the proxy has started (about a second),
    # sending them to the stand-in. Its file is checked before anything stops.
    docker compose run --rm --no-deps -T proxy nginx -t -q -c /etc/heynaija-proxy/nginx.conf < /dev/null
    step standin-start
    docker compose up -d --wait --no-deps api-standin web-standin
    step to-standin
    docker compose run --rm --no-deps -T --entrypoint touch proxy /run/heynaija-proxy/standin < /dev/null
    docker compose stop api web
    step proxy-start
    docker compose up -d --wait --no-deps proxy
    loaded
    step standin-check
    answers standin || { echo "The stand-in copy of $RELEASE does not answer through the proxy."; exit 1; }
  else
    # A changed proxy/nginx.conf (or one of its .js files) is checked, then loaded
    # by a reload: nginx's new processes take new requests, and the old ones finish
    # theirs. Pages it keeps for visitors survive a reload.
    if [[ $(in_proxy cat /run/heynaija-proxy/config 2> /dev/null || true) != "$proxy_config" ]]; then
      in_proxy nginx -t -q -c /etc/heynaija-proxy/nginx.conf
      in_proxy nginx -s reload -c /etc/heynaija-proxy/nginx.conf
      loaded
    fi
    # A deploy that stopped after step 3 left the stand-in serving: it goes on serving
    # while the main copy is replaced.
    if [[ $(serving) == main ]]; then
      step standin-start
      if ! docker compose up -d --wait --no-deps api-standin web-standin || ! { step standin-check; answers standin; }; then
        docker compose rm -sf api-standin web-standin
        echo "The stand-in copy of $RELEASE did not start, or does not answer through the proxy."
        echo "Nothing changed for members: the main copy still serves."
        exit 1
      fi
      step to-standin
      serve standin
    fi
  fi

  step main-replace
  if ! docker compose up -d --wait --no-deps api web || ! { step main-check; answers main; }; then
    echo "The main copy of $RELEASE did not start, or does not answer through the proxy."
    echo "The stand-in copy is serving members. Deploy again once it is fixed: the stand-in"
    echo "goes on serving until the main copy answers (docs/deployment/staging.md, \"Day to day\")."
    exit 1
  fi
  step to-main
  serve main
  step standin-stop
  docker compose rm -sf api-standin web-standin
fi
step rest
docker compose up -d --remove-orphans --wait

# The web app end to end (web, API, database), on its loopback port, and the
# API on its own, where nginx sends /api/v1/. nginx is not in this check: it
# only accepts Cloudflare's client certificate.
if ! $worker_only; then
  curl -fsS -o /dev/null --max-time 20 "http://127.0.0.1:${WEB_PORT:-3100}/" \
    || { echo "The site did not answer after deploying $RELEASE"; exit 1; }
  curl -fsS -o /dev/null --max-time 20 "http://127.0.0.1:${API_PORT:-3101}/healthz" \
    || { echo "The API did not answer on its port after deploying $RELEASE"; exit 1; }
fi

echo "$(date -u +%FT%TZ) $RELEASE" >> releases.log
# Deployed: what follows (the nginx comparison, removing old images) does not change that.
step done
trap - EXIT
echo "Deployed $RELEASE. Earlier releases: tail releases.log"

# Deploys never install nginx: install-nginx.sh does, with sudo. So say when the site
# installed here is not what this release's template renders. health-check.sh emails
# it too (docs/adr/0038). Only a warning: the release itself is deployed.
if ! $worker_only; then
  nginx_status=0
  nginx_diff=$(bash nginx-check.sh 2>&1) || nginx_status=$?
  case $nginx_status in
    0) ;;
    1)
      echo "Warning: the nginx site installed on this server is not what nginx/heynaija.conf.template renders."
      echo "Deploys never install it. Install it with install-nginx.sh, from an account with sudo (docs/deployment/staging.md, \"Day to day\")."
      head -n 60 <<< "$nginx_diff"
      ;;
    *) echo "Could not compare the installed nginx site with the template: $(tail -n 1 <<< "$nginx_diff")" ;;
  esac
fi

# Keep the five most recent images of each for rollback; remove older ones.
kept=("api $RELEASE" "web $RELEASE" "kratos $KRATOS_RELEASE" "postgres $POSTGRES_RELEASE" "video-worker $RELEASE")
$worker_only && kept=("video-worker $RELEASE")
for image in "${kept[@]}"; do
  read -r app tag <<< "$image"
  docker image ls --format '{{.Tag}}' "$prefix-$app" | tail -n +6 \
    | grep -vx "$tag" | xargs -r -I{} docker image rm "$prefix-$app:{}" >/dev/null || true
done
docker image prune -f >/dev/null
