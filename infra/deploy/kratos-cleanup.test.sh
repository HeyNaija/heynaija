#!/usr/bin/env bash
# kratos-cleanup.sh, and backup.sh running it and continuous-backup.sh, with Docker,
# age, rclone and curl stood in for. continuous-backup.test.sh runs the real thing.
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
export EVENTS="$test_dir/events"

mkdir -p "$test_dir/bin" "$test_dir/deploy"
cp "$repo_root/infra/deploy/kratos-cleanup.sh" "$repo_root/infra/deploy/backup.sh" \
  "$repo_root/infra/deploy/continuous-backup.sh" "$test_dir/deploy/"
real_date=$(command -v date)

# psql answers how many rows the delete removed, or fails when CLEANUP_FAILS is set;
# pg_dump writes something bigger than an empty dump. The rehearsal marker is there
# when REHEARSAL is set, and pgBackRest fails when PGBACKREST_FAILS is. stanza-create
# finds its locks taken (error 50) as many times as the file STANZA_BUSY says.
cat > "$test_dir/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'docker %s\n' "$*" >> "$EVENTS"
case "$*" in
  *' psql '*) [[ -z ${CLEANUP_FAILS:-} ]] || exit 1; printf '3\n' ;;
  *' pg_dump '*) head -c 2048 /dev/zero ;;
  *' test -e /var/lib/postgresql/data/heynaija-rehearsal') [[ -n ${REHEARSAL:-} ]] ;;
  *' pgbackrest stanza-create')
    if [[ -n ${STANZA_BUSY:-} ]] && (( $(cat "$STANZA_BUSY") > 0 )); then
      echo $(( $(cat "$STANZA_BUSY") - 1 )) > "$STANZA_BUSY"
      echo 'ERROR: [050]: unable to acquire lock' >&2; exit 50
    fi
    [[ -z ${PGBACKREST_FAILS:-} ]] ;;
  *' pgbackrest '*) [[ -z ${PGBACKREST_FAILS:-} ]] ;;
  *) echo "Unexpected Docker call: $*" >&2; exit 1 ;;
esac
SH
printf '#!/usr/bin/env bash\ncat\n' > "$test_dir/bin/age"
printf '#!/usr/bin/env bash\nprintf "rclone %%s\\n" "$*" >> "$EVENTS"\n' > "$test_dir/bin/rclone"
printf '#!/usr/bin/env bash\nprintf "curl %%s\\n" "$*" >> "$EVENTS"\n' > "$test_dir/bin/curl"
printf '#!/usr/bin/env bash\n' > "$test_dir/bin/sleep"
# The day of the week is DAY (1 is Monday, 7 Sunday), Wednesday unless set.
printf '#!/usr/bin/env bash\nif [[ $* == +%%u ]]; then echo "${DAY:-3}"; else exec %s "$@"; fi\n' "$real_date" > "$test_dir/bin/date"
chmod +x "$test_dir/bin/"*
export PATH="$test_dir/bin:$PATH"

fail() { echo "FAIL: $*" >&2; exit 1; }
cleanup_with() {
  printf '%s\n' "$@" > "$test_dir/deploy/.env"
  : > "$EVENTS"
  bash "$test_dir/deploy/kratos-cleanup.sh"
}

# Seven days unless set, also when set empty.
for env in '' 'KRATOS_SENT_MAIL_KEEP_DAYS='; do
  out=$(cleanup_with "$env")
  grep -q "delete from courier_messages where created_at < now() - make_interval(days => 7)" "$EVENTS" || fail "default period not used for '$env'"
  [[ $out == *'deleted 3 of Kratos'"'"'s sent emails older than 7 days' ]] || fail "unexpected report: $out"
done

out=$(cleanup_with 'KRATOS_SENT_MAIL_KEEP_DAYS=30')
grep -q 'make_interval(days => 30)' "$EVENTS" || fail 'a set period is not used'
grep -q -- '-d kratos -v ON_ERROR_STOP=1' "$EVENTS" || fail 'not run against the kratos database, stopping on errors'

# Anything that is not a plain number of days never reaches the database.
for bad in 0 -1 1.5 abc 10000 "7) or (true" '7; drop table identities'; do
  if cleanup_with "KRATOS_SENT_MAIL_KEEP_DAYS='$bad'" 2> "$test_dir/err" > /dev/null; then fail "accepted '$bad'"; fi
  grep -q 'must be a whole number of days' "$test_dir/err" || fail "no reason given for '$bad'"
  [[ ! -s $EVENTS ]] || fail "reached Docker with '$bad'"
done

# A failing delete fails the script.
if CLEANUP_FAILS=1 cleanup_with '' > /dev/null 2>&1; then fail 'a failed delete was reported as done'; fi

# backup.sh clears the old emails before dumping, and still backs up when that fails.
backup_env=('BACKUP_AGE_RECIPIENT=age1test' 'BACKUP_DESTINATION=remote:bucket/test')
printf '%s\n' "${backup_env[@]}" > "$test_dir/deploy/.env"
: > "$EVENTS"
out=$(bash "$test_dir/deploy/backup.sh")
first_psql=$(grep -n ' psql ' "$EVENTS" | head -1 | cut -d: -f1)
first_dump=$(grep -n ' pg_dump ' "$EVENTS" | head -1 | cut -d: -f1)
(( first_psql < first_dump )) || fail 'the clean-up did not run before the dumps'
[[ $out == *'backed up to remote:bucket/test/'* ]] || fail "backup did not finish: $out"
# Without it, Ubuntu's rclone fails every upload's first try against R2 (501).
grep -q '^rclone copy .*--s3-no-head .* remote:bucket/test/' "$EVENTS" || fail 'the upload does not skip the HEAD R2 answers with 501'
# When it finished, for health-check.sh (docs/adr/0038); continuous backup is off, so no time for it.
marks="$test_dir/deploy/.health-state"
[[ $(cat "$marks/nightly-backup") =~ ^[0-9]{10}$ ]] || fail 'the finished backup left no time for health-check.sh'
[[ ! -e $marks/continuous-backup ]] || fail 'continuous backup, off, left a time'

: > "$EVENTS"
out=$(CLEANUP_FAILS=1 bash "$test_dir/deploy/backup.sh" 2>/dev/null)
[[ $out == *"clearing Kratos's old sent emails failed; backing up anyway"* ]] || fail "the failure was not reported: $out"
[[ $out == *'backed up to remote:bucket/test/'* ]] || fail 'a failed clean-up stopped the backup'
[[ $(grep -c ' pg_dump ' "$EVENTS") == 2 ]] || fail 'both databases were not dumped'

# Continuous backup, off: nothing is sent, and the backup and its ping go ahead.
backup_env+=('BACKUP_PING_URL=https://ping.example.invalid/test')
printf '%s\n' "${backup_env[@]}" > "$test_dir/deploy/.env"
: > "$EVENTS"
out=$(bash "$test_dir/deploy/backup.sh")
[[ $out == *'Continuous backup is not set up'* ]] || fail "off was not said: $out"
! grep -q 'pgbackrest\|heynaija-rehearsal' "$EVENTS" || fail 'continuous backup ran while off'
grep -q '^curl .*ping.example.invalid' "$EVENTS" || fail 'no ping with continuous backup off'

# Half set up: says what is missing, still dumps both, but fails and does not ping.
continuous_env=('CONTINUOUS_BACKUP_BUCKET=heynaija-backups' 'CONTINUOUS_BACKUP_ENDPOINT=r2.example.invalid'
  'CONTINUOUS_BACKUP_KEY_ID=id' 'CONTINUOUS_BACKUP_SECRET=secret' 'CONTINUOUS_BACKUP_PATH=/pgbackrest/test'
  'CONTINUOUS_BACKUP_PASSPHRASE=passphrase')
printf '%s\n' "${backup_env[@]}" "${continuous_env[@]:0:4}" > "$test_dir/deploy/.env"
: > "$EVENTS"
if out=$(bash "$test_dir/deploy/backup.sh" 2> "$test_dir/err"); then fail 'a half setup was not reported as failed'; fi
grep -q 'CONTINUOUS_BACKUP_PATH CONTINUOUS_BACKUP_PASSPHRASE missing from .env' "$test_dir/err" || fail "missing settings not named: $(cat "$test_dir/err")"
[[ $out == *"continuous backup's nightly backup failed"* ]] || fail "the failure was not in the log: $out"
[[ $(grep -c ' pg_dump ' "$EVENTS") == 2 ]] || fail 'a half setup stopped the dumps'
! grep -q '^curl ' "$EVENTS" || fail 'pinged with continuous backup failing'

# Set up: before the dumps, a diff on weekdays and a full backup on Sundays.
printf '%s\n' "${backup_env[@]}" "${continuous_env[@]}" > "$test_dir/deploy/.env"
for day in 3 7; do
  : > "$EVENTS"
  DAY=$day bash "$test_dir/deploy/backup.sh" > /dev/null
  expected=diff; [[ $day == 7 ]] && expected=full
  grep -q -- "-u postgres postgres pgbackrest backup --type=$expected$" "$EVENTS" || fail "day $day did not make a $expected backup"
  first_backup=$(grep -n 'pgbackrest backup' "$EVENTS" | cut -d: -f1)
  first_dump=$(grep -n ' pg_dump ' "$EVENTS" | head -1 | cut -d: -f1)
  (( first_backup < first_dump )) || fail 'the continuous backup did not run before the dumps'
  grep -q '^curl ' "$EVENTS" || fail "no ping after a working continuous backup on day $day"
done
grep -q 'pgbackrest stanza-create' "$EVENTS" || fail 'the stanza was not made or checked'
[[ $(cat "$marks/continuous-backup") =~ ^[0-9]{10}$ ]] || fail "continuous backup's nightly backup left no time for health-check.sh"
: > "$EVENTS"
(cd "$test_dir/deploy" && bash continuous-backup.sh full > /dev/null)
grep -q -- 'pgbackrest backup --type=full$' "$EVENTS" || fail "'full' did not make a full backup"
if (cd "$test_dir/deploy" && bash continuous-backup.sh incr > /dev/null 2>&1); then fail "an unknown type was accepted"; fi

# pgBackRest failing: the dumps go ahead, but no ping; an error other than a lock
# is not tried again.
rm "$marks/continuous-backup" "$marks/nightly-backup"
: > "$EVENTS"
if out=$(PGBACKREST_FAILS=1 bash "$test_dir/deploy/backup.sh" 2>/dev/null); then fail 'a failed continuous backup was reported as done'; fi
# Only the backup that finished counts as done.
[[ ! -e $marks/continuous-backup ]] || fail 'a failed continuous backup left a time'
[[ -s $marks/nightly-backup ]] || fail 'the dumps that finished left no time'
[[ $out == *'backed up to remote:bucket/test/'* ]] || fail 'a failed continuous backup stopped the dumps'
! grep -q '^curl ' "$EVENTS" || fail 'pinged with continuous backup failing'
[[ $(grep -c 'pgbackrest stanza-create' "$EVENTS") == 1 ]] || fail 'a failure other than a lock was tried again'

# Sending WAL holds a lock stanza-create needs: it waits its turn, then backs up.
echo 2 > "$test_dir/busy"
: > "$EVENTS"
STANZA_BUSY="$test_dir/busy" bash "$test_dir/deploy/backup.sh" > /dev/null || fail 'a lock held for a moment failed the backup'
[[ $(grep -c 'pgbackrest stanza-create' "$EVENTS") == 3 ]] || fail 'stanza-create was not tried again while its locks were taken'
grep -q 'pgbackrest backup --type=' "$EVENTS" || fail 'no backup after the locks were free'
# A lock that is never let go: it gives up after 30 tries, and says why.
echo 100 > "$test_dir/busy"
: > "$EVENTS"
if out=$(STANZA_BUSY="$test_dir/busy" bash "$test_dir/deploy/backup.sh" 2>&1); then fail 'a lock never let go was reported as done'; fi
[[ $(grep -c 'pgbackrest stanza-create' "$EVENTS") == 30 ]] || fail "not 30 tries: $(grep -c 'pgbackrest stanza-create' "$EVENTS")"
[[ $out == *'unable to acquire lock'* ]] || fail "the lock error was not shown: $out"
! grep -q 'pgbackrest backup --type=' "$EVENTS" || fail 'backed up without its records checked'

# A rehearsal copy (restore.sh) is never backed up into the real backup.
: > "$EVENTS"
out=$(REHEARSAL=1 bash "$test_dir/deploy/backup.sh")
[[ $out == *'rehearsal copy'* ]] || fail "the rehearsal was not said: $out"
! grep -q 'pgbackrest' "$EVENTS" || fail 'a rehearsal copy was backed up'

echo 'kratos-cleanup ok'
