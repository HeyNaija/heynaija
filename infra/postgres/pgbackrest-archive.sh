#!/bin/sh
# Postgres's archive_command (infra/deploy/compose.yml): hands each finished WAL
# file to pgBackRest, which sends it to the continuous backup (docs/adr/0037).
#   heynaija-pgbackrest-archive <the WAL file, Postgres's %p>
#
# Postgres keeps every WAL file until this says it is safely stored. It says so
# straight away, and the file is let go, in two cases:
# - Continuous backup is not set up: a setting is missing from .env, so nothing
#   would ever store the file (continuous-backup.sh says which, every night).
# - This database is a rehearsal copy, restored from the backup on another machine
#   (restore.sh leaves the file below): it must never write into the real backup.
# Otherwise pgBackRest answers. While the backup cannot be reached it says no, and
# Postgres keeps the file and asks again. Once more than archive-push-queue-max is
# waiting, pgBackRest lets files go so the disk never fills, and the backup has a
# gap until the next nightly backup.
set -eu
for setting in "${PGBACKREST_REPO1_S3_BUCKET:-}" "${PGBACKREST_REPO1_S3_ENDPOINT:-}" "${PGBACKREST_REPO1_S3_KEY:-}" \
  "${PGBACKREST_REPO1_S3_KEY_SECRET:-}" "${PGBACKREST_REPO1_PATH:-}" "${PGBACKREST_REPO1_CIPHER_PASS:-}"; do
  [ -n "$setting" ] || exit 0
done
[ ! -e "${PGDATA:?}/heynaija-rehearsal" ] || exit 0
exec pgbackrest archive-push "$1"
