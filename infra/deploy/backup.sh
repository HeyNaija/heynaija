#!/usr/bin/env bash
# Nightly backup of both databases (the app's and Kratos's), encrypted on this
# server to an age public key and copied off it with rclone. Run from cron:
#   15 3 * * *  /srv/heynaija/infra/deploy/backup.sh >> /home/heynaija/backup.log 2>&1
# The private key that can decrypt the backups is never on this server.
# Before backing up it deletes the old sent emails Kratos keeps (kratos-cleanup.sh),
# and runs continuous backup's nightly backup (continuous-backup.sh, docs/adr/0037).
# health-check.sh emails when neither has finished for 30 hours (docs/adr/0038).
#
# Media is not copied here: R2 stores it redundantly. A deleted bucket would lose
# it; see docs/deployment/staging.md, "What backups cover".
set -euo pipefail
cd "$(dirname "$0")"
set -a; source .env; set +a
stamp=$(date -u +%Y-%m-%dT%H%MZ)

# First clear the old sent emails Kratos keeps, so no backup holds them. It does
# not depend on backups being set up, and its failing does not stop the backup.
bash kratos-cleanup.sh || echo "$stamp: clearing Kratos's old sent emails failed; backing up anyway"

# Before the dumps, so that a dump that fails does not stop it. Its own failure
# does not stop the dumps, but it does stop the ping at the end, so a person hears.
continuous=ok
bash continuous-backup.sh || { echo "$stamp: continuous backup's nightly backup failed"; continuous=failed; }

: "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT in .env}"
: "${BACKUP_DESTINATION:?set BACKUP_DESTINATION in .env}"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for db in heynaija kratos; do
  docker compose exec -T postgres pg_dump -U heynaija --format=custom "$db" \
    | age --recipient "$BACKUP_AGE_RECIPIENT" > "$work/$db.dump.age"
  # A dump of a few hundred bytes means pg_dump failed and age encrypted nothing.
  [[ $(wc -c < "$work/$db.dump.age") -gt 1024 ]] || { echo "$stamp: $db dump looks empty"; exit 1; }
done

# --s3-no-head: Ubuntu's rclone (1.60) checks each upload by asking R2 for the
# version R2 named in its reply, and R2 answers any versionId with 501 Not
# Implemented. The upload itself had worked, but rclone logged "Failed to copy"
# and counted the night as failed until its second try found the files there
# (rclone 1.61 stopped asking). Uploads are still checked: R2 refuses a file
# whose MD5 is not the one rclone sends, and rclone compares the MD5 R2 returns.
rclone copy --quiet --s3-no-head "$work" "$BACKUP_DESTINATION/$stamp"
rclone delete --quiet --min-age "${BACKUP_KEEP_DAYS:-30}d" "$BACKUP_DESTINATION"
rclone rmdirs --quiet --leave-root "$BACKUP_DESTINATION"
echo "$stamp: backed up to $BACKUP_DESTINATION/$stamp"
# When the last one finished, for health-check.sh: it emails if none has for 30 hours
# (docs/adr/0038).
mkdir -p "${HEALTH_STATE_DIR:-.health-state}"
date +%s > "${HEALTH_STATE_DIR:-.health-state}/nightly-backup"
[[ $continuous == ok ]] || exit 1
# Tell a monitoring service it ran; if the pings stop, it alerts a person.
if [[ -n ${BACKUP_PING_URL:-} ]]; then curl -fsS -m 10 --retry 3 -o /dev/null "$BACKUP_PING_URL"; fi
