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
  exec bash ./deploy.sh "$RELEASE"
fi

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
  pulled=(api web kratos postgres)
  images=("$prefix-api:$RELEASE" "$prefix-web:$RELEASE" "$prefix-kratos:$KRATOS_RELEASE" "$prefix-postgres:$POSTGRES_RELEASE")
  if [[ ",${COMPOSE_PROFILES:-}," == *,video,* ]]; then
    pulled+=(video-worker)
    images+=("$prefix-video-worker:$RELEASE")
  fi
fi
if docker image inspect "${images[@]}" >/dev/null 2>&1; then
  echo "Using the images already on this server for $RELEASE"
elif [[ ${BUILD:-0} == 1 ]]; then
  echo "Building $RELEASE here"
  docker compose build
else
  # Kratos's and Postgres's images are pulled only when this server does not have
  # their tag yet. A tag pushed again would be a copy that differs only in when it
  # was built, and pulling that would make compose restart the service for nothing:
  # for Kratos, sign-in stops for about 12 seconds (docs/adr/0036).
  if ! $worker_only; then
    wanted=()
    for app in "${pulled[@]}"; do
      case $app in
        kratos) docker image inspect "$prefix-kratos:$KRATOS_RELEASE" >/dev/null 2>&1 && continue ;;
        postgres) docker image inspect "$prefix-postgres:$POSTGRES_RELEASE" >/dev/null 2>&1 && continue ;;
      esac
      wanted+=("$app")
    done
    pulled=("${wanted[@]}")
  fi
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

# Compose replaces a container by stopping the old one, then waits for whatever
# the new one depends on before starting it, and that wait runs the one-off
# migrate and kratos-migrate again. In one `up` the site was down for about 8
# seconds; with the API's `up` and then the rest, still 4.5 seconds for the API
# and then 3.2 for the web app (staging, 5 December 2026). So, in this order
# (docs/adr/0036):
# 1. Postgres and Redis, which stay running unless their settings changed. A release
#    that changes infra/postgres restarts Postgres, and the old release's requests
#    fail for the few seconds that takes.
# 2. The migrations, while the old release still serves. They only ever add
#    (scripts/migrations.mjs), so the old code works with them; a table lock they
#    cannot get fails them within seconds (MIGRATE_LOCK_TIMEOUT_MS). One that
#    fails stops the deploy here, with the old release still running.
# 3. The API on its own, and then the web app, each with --no-deps: nothing runs
#    between stopping the old container and starting the new one.
# 4. Everything else: Kratos if it changed, the video worker, and anything no
#    longer in compose.yml. --wait returns once every service is healthy, or fails.
if ! $worker_only; then
  docker compose up -d --wait postgres redis
  docker compose run --rm --no-deps -T migrate
  docker compose up -d --wait --no-deps api
  docker compose up -d --wait --no-deps web
fi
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
