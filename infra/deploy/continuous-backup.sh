#!/usr/bin/env bash
# The nightly half of continuous backup (docs/adr/0037). backup.sh runs it; or by hand:
#   ./continuous-backup.sh         a full backup on Sunday nights, otherwise what changed since
#   ./continuous-backup.sh full    a full backup now
# Postgres sends its WAL as it goes (heynaija-pgbackrest-archive); a restore starts from one
# of these backups and replays the WAL after it, up to the minute asked for
# (restore.sh --to). pgBackRest then deletes what restoring to any minute of the
# last CONTINUOUS_BACKUP_KEEP_DAYS days does not need.
# Does nothing until CONTINUOUS_BACKUP_BUCKET is set in .env.
set -euo pipefail
cd "$(dirname "$0")"
set -a; source .env; set +a

if [[ -z ${CONTINUOUS_BACKUP_BUCKET:-} ]]; then
  echo "Continuous backup is not set up (no CONTINUOUS_BACKUP_BUCKET in .env)."
  exit 0
fi
# Without every one of these, Postgres sends no WAL (heynaija-pgbackrest-archive), so a
# setup left half done is reported here every night rather than missed.
missing=()
for name in CONTINUOUS_BACKUP_ENDPOINT CONTINUOUS_BACKUP_KEY_ID CONTINUOUS_BACKUP_SECRET \
  CONTINUOUS_BACKUP_PATH CONTINUOUS_BACKUP_PASSPHRASE; do
  [[ -n ${!name:-} ]] || missing+=("$name")
done
if ((${#missing[@]})); then
  echo "Continuous backup is not working: ${missing[*]} missing from .env, so Postgres sends no WAL." >&2
  exit 1
fi

pgbackrest() { docker compose exec -T -u postgres postgres pgbackrest "$@"; }

# A copy restored on another machine to rehearse (restore.sh) never writes to the
# real backup.
if docker compose exec -T postgres test -e /var/lib/postgresql/data/heynaija-rehearsal; then
  echo "This database is a rehearsal copy (restore.sh), so it is not backed up."
  exit 0
fi

type=${1:-}
if [[ -z $type ]]; then
  type=diff
  [[ $(date +%u) == 7 ]] && type=full
fi
[[ $type == full || $type == diff ]] || { echo "usage: continuous-backup.sh [full]" >&2; exit 1; }

# The first time, this writes the backup's own records; afterwards it only checks
# that they still belong to this database. It needs every one of pgBackRest's locks,
# and sending WAL holds one for a moment each time (often, while the first sends
# fail before these records exist). So it waits its turn, for up to a minute:
# pgBackRest's error 50 is a lock another of its processes holds.
for _ in $(seq 30); do
  status=0
  out=$(pgbackrest stanza-create 2>&1) || status=$?
  ((status == 50)) || break
  sleep 2
done
echo "$out"
((status == 0)) || exit "$status"
# A diff with no full backup to compare with is made a full one.
pgbackrest backup --type="$type"
# When the last one finished, for health-check.sh: it emails if none has for 30 hours
# (docs/adr/0038).
state_dir=${HEALTH_STATE_DIR:-.health-state}
mkdir -p "$state_dir"
date +%s > "$state_dir/continuous-backup"
pgbackrest info
# What the backup holds now (each backup's times and size, the oldest WAL kept), for the
# status page: health-check.sh --status passes it on (docs/adr/0042). Kept only when
# pgBackRest could read the backup; a failure here does not fail the backup.
if pgbackrest info --output=json > "$state_dir/continuous-backup.json.tmp" 2> /dev/null; then
  mv "$state_dir/continuous-backup.json.tmp" "$state_dir/continuous-backup.json"
else
  rm -f "$state_dir/continuous-backup.json.tmp"
  echo "Could not read the backup's summary for the status page (pgbackrest info --output=json)." >&2
fi
