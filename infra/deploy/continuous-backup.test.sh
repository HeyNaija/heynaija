#!/usr/bin/env bash
# Continuous backup end to end (docs/adr/0037): the real Postgres image with
# pgBackRest, MinIO over TLS standing in for R2, and the real continuous-backup.sh
# and restore.sh --to, against a throwaway copy of the deployment. The web app, API
# (both copies, docs/adr/0041) and Kratos are stand-ins that only start and stop.
# Needs Docker and bash 4 or newer; builds infra/postgres; about five minutes.
# CI runs it when what it covers changes (.github/workflows/continuous-backup.yml).
# On a Mac, from a Linux container that uses the Mac's Docker, with a folder Docker
# can mount at the same path:
#   docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:$PWD" -w "$PWD" \
#     -e TMPDIR="$PWD/.continuous-backup-test" docker:cli sh -c \
#     'apk add -q bash git curl openssl coreutils && mkdir -p "$TMPDIR" && bash infra/deploy/continuous-backup.test.sh'
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
project=continuous-backup-test
minio=cgr.dev/chainguard/minio@sha256:2136d593beacf4461187035eca949fe49abd589d5079735025c711ca58fee0c8
curl_image=curlimages/curl:8.11.1

deploy="$work/repo/infra/deploy"
cleanup() {
  (cd "$deploy" 2>/dev/null && docker compose down -v --remove-orphans >/dev/null 2>&1) || true
  docker rm -f "$project-minio" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

step() { echo; echo "=== $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; }

# A copy of the deployment as a release checkout, as restore.sh expects.
mkdir -p "$work/repo/infra" "$work/certs"
cp -R "$repo_root/infra/deploy" "$repo_root/infra/postgres" "$repo_root/infra/kratos" "$work/repo/infra/"
rm -f "$deploy/.env"
git -C "$work/repo" init --quiet
git -C "$work/repo" -c user.name=test -c user.email=test@example.invalid add -A
git -C "$work/repo" -c user.name=test -c user.email=test@example.invalid commit --quiet -m release
docker build --quiet -t "$project-postgres:$(git -C "$work/repo" rev-parse HEAD:infra/postgres)" "$work/repo/infra/postgres" >/dev/null

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=minio -addext subjectAltName=DNS:minio \
  -keyout "$work/certs/private.key" -out "$work/certs/public.crt" 2>/dev/null
chmod 644 "$work/certs/private.key"
cat > "$work/stand-ins.yml" <<'YAML'
services:
  web: &standin
    image: alpine:3
    command: ["sleep", "infinity"]
    ports: !reset []
    healthcheck: {test: ["CMD", "true"], interval: 1s}
  api: *standin
  web-standin: *standin
  api-standin: *standin
  proxy:
    ports: !reset []
  kratos:
    image: alpine:3
    command: ["sleep", "infinity"]
    # compose.yml's check asks Kratos itself, which this stands in for.
    healthcheck: {test: ["CMD", "true"], interval: 1s}
  migrate: &oneoff
    image: alpine:3
    command: ["true"]
  kratos-migrate: *oneoff
  postgres:
    environment:
      # MinIO answers on 9000, with the certificate made above.
      PGBACKREST_REPO1_STORAGE_PORT: "9000"
      PGBACKREST_REPO1_STORAGE_VERIFY_TLS: "n"
YAML
cat > "$deploy/.env" <<ENV
COMPOSE_PROJECT_NAME=$project
COMPOSE_FILE=compose.yml:$work/stand-ins.yml
IMAGE_PREFIX=$project
POSTGRES_PASSWORD=test-only
REDIS_PASSWORD=test-only
KRATOS_SECRETS_CIPHER=test-only-test-only-test-only-32
KRATOS_SECRETS_COOKIE=test-only-test-only-test-only-32
KRATOS_WEBHOOK_SECRET=test-only-test-only-test-only-32
SITE_URL=https://test.invalid
SMTP_CONNECTION_URI=smtp://mail.invalid:25/
SMTP_FROM_ADDRESS=test@test.invalid
S3_ENDPOINT=https://s3.invalid
S3_ACCESS_KEY_ID=test-only
S3_SECRET_ACCESS_KEY=test-only
S3_MEDIA_BUCKET=media
S3_UPLOADS_BUCKET=uploads
POSTGRES_SHARED_BUFFERS=128MB
POSTGRES_EFFECTIVE_CACHE_SIZE=256MB
POSTGRES_MAINTENANCE_WORK_MEM=64MB
CONTINUOUS_BACKUP_ENDPOINT=minio
CONTINUOUS_BACKUP_BUCKET=heynaija-backups
CONTINUOUS_BACKUP_KEY_ID=test-only-key
CONTINUOUS_BACKUP_SECRET=test-only-secret
CONTINUOUS_BACKUP_PATH=/pgbackrest/test
CONTINUOUS_BACKUP_PASSPHRASE=$(openssl rand -base64 33)
CONTINUOUS_BACKUP_QUEUE_MAX=128MiB
ENV

cd "$deploy"
set -a; source .env; set +a
# The images' names as deploy.sh and restore.sh give them.
RELEASE=$(git rev-parse HEAD)
KRATOS_RELEASE=$(git rev-parse HEAD:infra/kratos)
POSTGRES_RELEASE=$(git rev-parse HEAD:infra/postgres)
export RELEASE KRATOS_RELEASE POSTGRES_RELEASE
KRATOS_INPUTS=$( { KRATOS_INPUTS='' docker compose config kratos; cat ../kratos/*.json ../kratos/*.jsonnet; } | sha256sum | cut -c1-16 )
export KRATOS_INPUTS
# restore.sh starts nothing whose image is missing, as on a server that has not
# deployed the release. Postgres's was built above; the others are pulled here.
docker compose pull --quiet --ignore-buildable

q() { docker compose exec -T postgres psql -U heynaija -d "$1" -v ON_ERROR_STOP=1 -tAc "$2" < /dev/null; }
pgbr() { docker compose exec -T -u postgres postgres pgbackrest "$@" < /dev/null; }
notes() { q heynaija "select coalesce(string_agg(note, ',' order by id), '') from pitr_check"; }
switch_and_wait() {
  local wal
  wal=$(q heynaija "select pg_walfile_name(pg_switch_wal())")
  for _ in $(seq 60); do
    [[ $(q heynaija "select coalesce(last_archived_wal, '') >= '$wal' from pg_stat_archiver") == t ]] && return
    sleep 1
  done
  fail "WAL $wal was not sent: $(q heynaija 'select * from pg_stat_archiver')"
}
timeline() { q heynaija "select lpad(upper(to_hex(timeline_id)), 8, '0') from pg_control_checkpoint()"; }
restore() { printf 'restore\n%s\n' "$1" | bash restore.sh --to "$2"; }
# Postgres restarting itself, which drops every connection: what a process it did
# not start, ending with an error, looked like before compose.yml's `init: true`.
no_crash_restarts() {
  ! docker compose logs --since "$1" postgres 2>&1 | grep -q 'terminating any other active server processes' \
    || fail "Postgres restarted itself: $(docker compose logs --since "$1" postgres 2>&1 | grep -B3 'terminating any other' | head -8)"
}

step "MinIO on Postgres's network as 'minio', then the bucket, then Postgres"
# MinIO first. Postgres's first start sends its first WAL. On GitHub's runners, a
# name not yet on the network took a minute to fail, and Postgres's first start
# waited for it until Docker called it unhealthy (6 December 2026). `--no-start`
# makes the network without starting Postgres.
docker compose up --no-start postgres
docker run -d --name "$project-minio" --network "${project}_default" --network-alias minio \
  -e MINIO_ROOT_USER="$CONTINUOUS_BACKUP_KEY_ID" -e MINIO_ROOT_PASSWORD="$CONTINUOUS_BACKUP_SECRET" \
  -v "$work/certs:/certs:ro" "$minio" server /data --certs-dir /certs > /dev/null
docker run --rm --network "${project}_default" "$curl_image" -sk --retry 30 --retry-delay 1 --retry-all-errors \
  -o /dev/null https://minio:9000/minio/health/live
docker run --rm --network "${project}_default" "$curl_image" -fsSk --aws-sigv4 aws:amz:us-east-1:s3 \
  --user "$CONTINUOUS_BACKUP_KEY_ID:$CONTINUOUS_BACKUP_SECRET" -X PUT "https://minio:9000/$CONTINUOUS_BACKUP_BUCKET" -o /dev/null
docker compose up -d --wait postgres
pass 'bucket made, and Postgres started'

step 'The first nightly run makes the stanza, and a full backup since there is none'
bash continuous-backup.sh > /dev/null
pgbr info --output=json | grep -q '"type":"full"' || fail 'no full backup'
# Its summary, kept for the status page (health-check.sh --status).
grep -q '"type":"full"' .health-state/continuous-backup.json || fail 'the summary for the status page was not kept'
[[ ! -e .health-state/continuous-backup.json.tmp ]] || fail 'the summary was left half written'
pass 'full backup, and its summary kept'

step 'Changes in both databases, then a mistake'
q heynaija "create table pitr_check(id serial primary key, note text not null)" > /dev/null
q kratos "create table pitr_check(id serial primary key, note text not null)" > /dev/null
q heynaija "insert into pitr_check(note) values ('before1'), ('before2')" > /dev/null
q kratos "insert into pitr_check(note) values ('kbefore')" > /dev/null
sleep 2
# The time before the mistake, as a person on the server would write it (+01).
t1=$(q heynaija "select to_char(now() at time zone interval '+01:00', 'YYYY-MM-DD\"T\"HH24:MI:SS') || '+01:00'")
sleep 2
q heynaija "insert into pitr_check(note) values ('after')" > /dev/null
q heynaija "delete from pitr_check where note like 'before%'" > /dev/null
q kratos "insert into pitr_check(note) values ('kafter')" > /dev/null
switch_and_wait
bash continuous-backup.sh diff > /dev/null
q heynaija "insert into pitr_check(note) values ('last')" > /dev/null
switch_and_wait
pass "WAL sent, and a diff backup after the mistake; t1 is $t1"

step "Restore to t1 on the live server"
# A deploy that stopped half way, with the stand-in copy serving (docs/adr/0041): it
# would go on writing to the databases being restored.
docker compose up -d --wait --no-deps api-standin web-standin proxy
docker compose exec -T proxy touch /run/heynaija-proxy/standin < /dev/null
restore live "$t1" > "$work/out" || { cat "$work/out"; fail 'restore to t1'; }
[[ -z $(docker compose ps -aq api-standin web-standin) ]] || fail 'the stand-in copies were left after the restore'
docker compose exec -T proxy test ! -e /run/heynaija-proxy/standin < /dev/null || fail 'the proxy still sends requests to the stand-in'
[[ $(notes) == before1,before2 ]] || fail "the app's database at t1 is '$(notes)'"
[[ $(q kratos "select string_agg(note, ',' order by id) from pitr_check") == kbefore ]] || fail "Kratos's database at t1 is wrong"
[[ $(docker compose ps --status running --services | sort | tr '\n' ' ') == 'api kratos postgres proxy redis web ' ]] \
  || fail "not everything started again: $(docker compose ps --services --status running)"
pass 'both databases as they were at t1, and the site started again'

step 'The live copy goes on backing up, on its new timeline'
q heynaija "insert into pitr_check(note) values ('newtimeline')" > /dev/null
switch_and_wait
restore live end > "$work/out" || { cat "$work/out"; fail 'restore to the end'; }
[[ $(notes) == before1,before2,newtimeline ]] || fail "the end, after a live restore, is '$(notes)'"
pass "restored to the end, which follows the live copy's changes"

step 'A rehearsal restores, but never writes to the backup'
live=$(timeline)
pgbr repo-ls --recurse archive | grep -q "17-1/$live" || fail "this check cannot see the live timeline $live in the backup"
restore rehearsal end > "$work/out" || { cat "$work/out"; fail 'rehearsal'; }
docker compose exec -T postgres test -e /var/lib/postgresql/data/heynaija-rehearsal || fail 'no rehearsal marker'
rehearsal=$(timeline)
q heynaija "insert into pitr_check(note) values ('rehearsal')" > /dev/null
q heynaija "select pg_switch_wal()" > /dev/null
sleep 5
! pgbr repo-ls --recurse archive | grep -q "17-1/$rehearsal" || fail "the rehearsal copy sent timeline $rehearsal to the backup"
[[ $(bash continuous-backup.sh) == *'rehearsal copy'* ]] || fail 'continuous-backup.sh backed up a rehearsal copy'
pass "the rehearsal's timeline $rehearsal was not sent, and it is not backed up"

step 'A time the backup does not reach: stops, says so, and the site stays down'
if restore live '2030-01-01 00:00Z' > "$work/out" 2>&1; then fail 'restored to a time the backup does not reach'; fi
grep -q 'could not restore' "$work/out" || { cat "$work/out"; fail 'no explanation'; }
[[ -z $(docker compose ps --status running -q api) ]] || fail 'the API was started after a failed restore'
pass 'refused'

step 'Back to the end on the live server: the rehearsal marker goes'
restore live end > "$work/out" || { cat "$work/out"; fail 'restore to the end'; }
docker compose exec -T postgres test ! -e /var/lib/postgresql/data/heynaija-rehearsal || fail 'the rehearsal marker is still there'
[[ $(notes) == before1,before2,newtimeline ]] || fail "the end is '$(notes)'"
pass 'live again'

step 'R2 out of reach: WAL waits, but no more than the queue allows'
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
docker stop "$project-minio" > /dev/null
q heynaija "create table filler(b bytea); alter table filler alter column b set storage external" > /dev/null
for _ in $(seq 14); do
  q heynaija "insert into filler select decode(repeat(md5(random()::text), 2000), 'hex') from generate_series(1, 400)" > /dev/null
  q heynaija "select pg_switch_wal()" > /dev/null
done
sleep 15
waiting=$(docker compose exec -T postgres sh -c 'ls /var/lib/postgresql/data/pg_wal/archive_status | grep -c ready || true')
((waiting <= 10)) || fail "$waiting WAL files waiting, more than the 128MiB queue allows"
docker compose exec -T postgres sh -c 'grep -q "because archive queue exceeded" /var/log/pgbackrest/*.log' || fail 'no WAL was let go'
no_crash_restarts "$since"
docker start "$project-minio" > /dev/null
sleep 3
bash continuous-backup.sh full > /dev/null
pass "$waiting WAL files waiting, the rest let go, Postgres kept running; a full backup afterwards works"

step 'Not set up: WAL is let go at once, and nothing is sent'
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
before=$(pgbr repo-ls --recurse archive | wc -l)
CONTINUOUS_BACKUP_BUCKET='' docker compose up -d --wait postgres
failed=$(q heynaija "select failed_count from pg_stat_archiver")
archived=$(q heynaija "select archived_count from pg_stat_archiver")
for _ in 1 2 3; do q heynaija "insert into pitr_check(note) values ('off')" > /dev/null; q heynaija "select pg_switch_wal()" > /dev/null; done
sleep 3
[[ $(q heynaija "select failed_count from pg_stat_archiver") == "$failed" ]] || fail 'WAL failed to go while off'
(($(q heynaija "select archived_count from pg_stat_archiver") > archived)) || fail 'WAL was kept while off'
docker compose up -d --wait postgres
(($(pgbr repo-ls --recurse archive | wc -l) == before)) || fail 'WAL was sent while continuous backup was off'
no_crash_restarts "$since"
pass 'off means off'

echo; echo 'continuous backup ok'
