#!/usr/bin/env bash
# Restores both databases from a backup made by backup.sh.
#   ./restore.sh <stamp> <age-identity-file>
#   ./restore.sh latest ~/heynaija-backup.key
# It REPLACES what is in this deployment's databases, so rehearse it on a spare
# server or a laptop first (docs/deployment/staging.md, "Rehearsing a restore").
# The web, API and Kratos are stopped while it runs and started again afterwards, on
# the release checked out here (the one deploy.sh last deployed). Starting them runs
# that release's migrations again, so a backup made before them catches up.
set -euo pipefail
cd "$(dirname "$0")"
set -a; source .env; set +a

stamp=${1:?usage: restore.sh <stamp|latest> <age-identity-file>}
identity=${2:?usage: restore.sh <stamp|latest> <age-identity-file>}

# Name the release's images as deploy.sh does. Without RELEASE, compose looks for
# `latest` images, which no server has, and builds them here instead of starting the
# stopped containers. KRATOS_INPUTS is the label deploy.sh gave Kratos, so Kratos is
# started as it was rather than recreated.
IMAGE_PREFIX=${IMAGE_PREFIX:-}
IMAGE_PREFIX=${IMAGE_PREFIX,,}
RELEASE=$(git rev-parse HEAD)
KRATOS_RELEASE=$(git rev-parse HEAD:infra/kratos)
export RELEASE KRATOS_RELEASE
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

if [[ $stamp == latest ]]; then
  stamp=$(rclone lsf --dirs-only "$BACKUP_DESTINATION" | sort | tail -1 | tr -d /)
fi
echo "Restoring backup $stamp from $BACKUP_DESTINATION into the databases on $(hostname)."
read -r -p "This replaces the current data. Type 'restore' to continue: " answer
[[ $answer == restore ]] || { echo "Stopped."; exit 1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rclone copy --quiet "$BACKUP_DESTINATION/$stamp" "$work"

docker compose stop web api kratos
for db in heynaija kratos; do
  age --decrypt --identity "$identity" "$work/$db.dump.age" \
    | docker compose exec -T postgres pg_restore -U heynaija --dbname "$db" --clean --if-exists --no-owner
done
docker compose up -d --wait
echo "Restored $stamp. Running release $RELEASE."
