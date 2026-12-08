#!/usr/bin/env bash
# Restores both databases (the app's and Kratos's), from either backup
# (docs/deployment/staging.md, section 6):
#   ./restore.sh <stamp|latest> <age-identity-file>   a nightly backup made by backup.sh
#   ./restore.sh latest ~/heynaija-backup.key
#   ./restore.sh --to '<time>'                         the continuous backup, as the
#   ./restore.sh --to '2026-12-05 19:30+01'            databases were at that minute
#   ./restore.sh --to end                              the continuous backup, up to its last change
# A time says how far it is from UTC: +01 is this server's clock and Nigerian time,
# and Z is UTC. The continuous backup reaches back CONTINUOUS_BACKUP_KEEP_DAYS days
# (7); the nightly backups 30 days, a night at a time.
# It REPLACES what is in this deployment's databases, so rehearse it on a spare
# server or a laptop first (docs/deployment/staging.md, "Rehearsing a restore").
# The web, API and Kratos are stopped while it runs and started again afterwards, on
# the release checked out here (the one deploy.sh last deployed). Starting them runs
# that release's migrations again, so a backup made before them catches up. A
# stand-in copy of the web app and the API left by a deploy is removed, and the proxy
# sends requests to the main copy again (docs/adr/0041).
set -euo pipefail
cd "$(dirname "$0")"
set -a; source .env; set +a

usage='usage: restore.sh <stamp|latest> <age-identity-file>, or restore.sh --to <time|end>'
if [[ ${1:-} == --to ]]; then
  target=${2:?$usage}
  if [[ $target == end ]]; then
    recovery=(--type=default)
    what='everything in the continuous backup, up to its last change'
  # pgBackRest picks the backup to start from only with a time written
  # 'YYYY-MM-DD HH:MM:SS+HH'; given another form it starts from the newest, which
  # may be after the time asked for. So other forms are rewritten to that one.
  elif [[ $target =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})[T\ ]([0-9]{2}:[0-9]{2})(:[0-9]{2})?\ ?(Z|[+-][0-9]{2}(:?[0-9]{2})?)$ ]]; then
    zone=${BASH_REMATCH[4]}
    [[ $zone == Z ]] && zone=+00
    target="${BASH_REMATCH[1]} ${BASH_REMATCH[2]}${BASH_REMATCH[3]:-:00}$zone"
    recovery=(--type=time "--target=$target" --target-action=promote)
    what="the databases as they were at $target"
  else
    echo "Give the time with how far it is from UTC, such as '2026-12-05 19:30+01' (this server's"
    echo "clock, Nigerian time) or '2026-12-05 18:30Z', or 'end' for the last change backed up."
    exit 1
  fi
  if [[ -z ${CONTINUOUS_BACKUP_BUCKET:-} || -z ${CONTINUOUS_BACKUP_PATH:-} ]]; then
    echo "Continuous backup is not set up in .env (CONTINUOUS_BACKUP_BUCKET, CONTINUOUS_BACKUP_PATH), so nothing was restored."
    exit 1
  fi
else
  stamp=${1:?$usage}
  identity=${2:?$usage}
fi

# Name the release's images as deploy.sh does. Without RELEASE, compose looks for
# `latest` images, which no server has, and builds them here instead of starting the
# stopped containers. KRATOS_INPUTS is the label deploy.sh gave Kratos, so Kratos is
# started as it was rather than recreated.
IMAGE_PREFIX=${IMAGE_PREFIX:-}
IMAGE_PREFIX=${IMAGE_PREFIX,,}
RELEASE=$(git rev-parse HEAD)
KRATOS_RELEASE=$(git rev-parse HEAD:infra/kratos)
POSTGRES_RELEASE=$(git rev-parse HEAD:infra/postgres)
export RELEASE KRATOS_RELEASE POSTGRES_RELEASE
KRATOS_INPUTS=$( { KRATOS_INPUTS='' docker compose config kratos; cat ../kratos/*.json ../kratos/*.jsonnet; } | sha256sum | cut -c1-16 )
export KRATOS_INPUTS
# Every image compose will start must be here already, so nothing is pulled or built
# while the site is down. Checked before anything is touched.
images=$(docker compose config --images)
# shellcheck disable=SC2086 # one image per word
if ! docker image inspect $images >/dev/null 2>&1; then
  echo "This server does not have every image for release $RELEASE, so nothing was restored."
  echo "Deploy that release first (./deploy.sh $RELEASE), then run this again."
  exit 1
fi

# The stand-in copies (docs/adr/0041): a deploy that stopped half way may have left
# them serving, and they would go on writing to the databases being restored. The
# proxy sends requests to the main copy again from when it next starts.
standins_gone() {
  docker compose rm -sf api-standin web-standin
  docker compose run --rm --no-deps -T --entrypoint rm proxy -f /run/heynaija-proxy/standin < /dev/null
}

if [[ -z ${target:-} ]]; then
  if [[ $stamp == latest ]]; then
    stamp=$(rclone lsf --dirs-only "$BACKUP_DESTINATION" | sort | tail -1 | tr -d /)
  fi
  echo "Restoring backup $stamp from $BACKUP_DESTINATION into the databases on $(hostname)."
  read -r -p "This replaces the current data. Type 'restore' to continue: " answer
  [[ $answer == restore ]] || { echo "Stopped."; exit 1; }

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  rclone copy --quiet "$BACKUP_DESTINATION/$stamp" "$work"

  standins_gone
  docker compose stop web api kratos
  for db in heynaija kratos; do
    age --decrypt --identity "$identity" "$work/$db.dump.age" \
      | docker compose exec -T postgres pg_restore -U heynaija --dbname "$db" --clean --if-exists --no-owner
  done
  docker compose up -d --wait
  echo "Restored $stamp. Running release $RELEASE."
  exit 0
fi

# The continuous backup. pgBackRest runs in a container of its own, made from
# Postgres's image with its settings and its data, while Postgres itself is stopped.
# Docker is given no input here and below: it would read the answers typed (or
# piped) for the questions that follow.
pgbackrest() { docker compose run --rm --no-deps -T -u postgres --entrypoint pgbackrest postgres "$@" < /dev/null; }

echo "The continuous backup in $CONTINUOUS_BACKUP_BUCKET$CONTINUOUS_BACKUP_PATH holds:"
pgbackrest info
echo "Restoring $what, into the databases on $(hostname)."
read -r -p "This replaces the current data. Type 'restore' to continue: " answer
[[ $answer == restore ]] || { echo "Stopped."; exit 1; }
# A copy restored anywhere else must not send its own changes into the backup: they
# would sit beside the real server's, and a later restore could follow the copy's.
echo "Is this the server members use, which goes on backing up afterwards ('live')? Or a"
echo "rehearsal on another machine, which must never write to the backup ('rehearsal')?"
read -r -p "Type 'live' or 'rehearsal': " kind
[[ $kind == live || $kind == rehearsal ]] || { echo "Stopped."; exit 1; }

standins_gone
docker compose stop
# --delta keeps the files that already match, so a restore on this server is quicker.
pgbackrest --delta "${recovery[@]}" restore
if [[ $kind == rehearsal ]]; then
  docker compose run --rm --no-deps -T -u postgres --entrypoint touch postgres /var/lib/postgresql/data/heynaija-rehearsal < /dev/null
fi

# Postgres replays the WAL after the backup up to the time asked for, then starts
# taking changes. It may take a while; its health check passes before it is done.
docker compose up -d --no-deps postgres
container=$(docker compose ps -q postgres)
restarts=$(docker inspect -f '{{.RestartCount}}' "$container")
echo "Postgres is replaying the changes made after the backup."
until [[ $(docker compose exec -T postgres psql -U heynaija -d postgres -tAc 'select pg_is_in_recovery()' < /dev/null 2>/dev/null || true) == f ]]; do
  # Postgres stops if the backup does not reach the time asked for.
  if [[ $(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$container") != "true $restarts" ]]; then
    docker compose logs --tail 15 postgres
    docker compose stop postgres
    echo "Postgres could not restore $what (its log is above). The site is still stopped."
    echo "If the backup does not reach that time, run this again with an earlier one, or with 'end'."
    exit 1
  fi
  sleep 2
done
docker compose up -d --wait
echo "Restored $what. Running release $RELEASE."
if [[ $kind == rehearsal ]]; then
  echo "This copy will not write to the backup (it has /var/lib/postgresql/data/heynaija-rehearsal)."
  exit 0
fi
# The restored database goes on from the time asked for, as a new branch of its
# history, and its changes are backed up again from the start. But no earlier
# backup leads into that branch: the next restore has to start from a backup made
# on it. So one is made now, while the site is already back.
echo "The site is back. Making a full backup to start from on the next restore (this can take a while)."
if ! bash continuous-backup.sh full; then
  echo "That full backup failed. Run ./continuous-backup.sh full until it works: until then, no later restore can start." >&2
  exit 1
fi
