#!/usr/bin/env bash
# restore.sh in a real Git checkout, with Docker, age and rclone stood in for.
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
export EVENTS="$test_dir/events"

checkout="$test_dir/checkout"
mkdir -p "$test_dir/bin" "$checkout/infra/deploy" "$checkout/infra/kratos" "$checkout/infra/postgres"
cp "$repo_root/infra/deploy/restore.sh" "$checkout/infra/deploy/"
printf '{}\n' > "$checkout/infra/kratos/schema.json"
printf '{}\n' > "$checkout/infra/kratos/google.jsonnet"
printf 'FROM postgres:17-alpine\n' > "$checkout/infra/postgres/Dockerfile"
# Upper case on purpose: the registry takes only lower case, and deploy.sh lowers it.
printf '%s\n' 'IMAGE_PREFIX=ghcr.io/HeyNaija/heynaija' 'BACKUP_DESTINATION=remote:bucket/test' > "$checkout/infra/deploy/.env"
git -C "$checkout" init --quiet
git -C "$checkout" -c user.name='Restore test' -c user.email='restore-test@example.invalid' add .
git -C "$checkout" -c user.name='Restore test' -c user.email='restore-test@example.invalid' commit --quiet -m release
release=$(git -C "$checkout" rev-parse HEAD)
kratos_tree=$(git -C "$checkout" rev-parse HEAD:infra/kratos)
postgres_tree=$(git -C "$checkout" rev-parse HEAD:infra/postgres)
# What deploy.sh labels Kratos with for these files (deploy.test.sh works it out the same way).
kratos_inputs=$(printf 'kratos config\n{}\n{}\n' | sha256sum | cut -c1-16)

# `compose up` records the release names it was given; IMAGES_MISSING makes the
# images look absent from the server.
cat > "$test_dir/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'docker %s\n' "$*" >> "$EVENTS"
case "$*" in
  'compose config kratos') printf 'kratos config\n' ;;
  'compose config --images') printf '%s\n' "$IMAGE_PREFIX-api:$RELEASE" "$IMAGE_PREFIX-web:$RELEASE" "$IMAGE_PREFIX-kratos:$KRATOS_RELEASE" "$IMAGE_PREFIX-postgres:$POSTGRES_RELEASE" ;;
  'image inspect '*) [[ -z ${IMAGES_MISSING:-} ]] ;;
  'compose stop web api kratos') ;;
  'compose rm -sf api-standin web-standin') ;;
  'compose run --rm --no-deps -T --entrypoint rm proxy -f /run/heynaija-proxy/standin') ;;
  'compose exec -T postgres pg_restore '*) cat > /dev/null ;;
  'compose up -d --wait')
    printf 'up RELEASE=%s KRATOS_RELEASE=%s POSTGRES_RELEASE=%s KRATOS_INPUTS=%s IMAGE_PREFIX=%s\n' \
      "${RELEASE:-unset}" "${KRATOS_RELEASE:-unset}" "${POSTGRES_RELEASE:-unset}" "${KRATOS_INPUTS:-unset}" "${IMAGE_PREFIX:-unset}" >> "$EVENTS" ;;
  *) echo "Unexpected Docker call: $*" >&2; exit 1 ;;
esac
SH
cat > "$test_dir/bin/rclone" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'rclone %s\n' "$*" >> "$EVENTS"
case $1 in
  lsf) printf '2026-11-28T0315/\n2026-11-29T0315/\n' ;;
  copy) for db in heynaija kratos; do printf '%s dump\n' "$db" > "${*: -1}/$db.dump.age"; done ;;
esac
SH
printf '#!/usr/bin/env bash\ncat "${@: -1}"\n' > "$test_dir/bin/age"
chmod +x "$test_dir/bin/"*
export PATH="$test_dir/bin:$PATH"

fail() { echo "FAIL: $*" >&2; exit 1; }
line_of() { grep -n -F -- "$1" "$EVENTS" | head -1 | cut -d: -f1; }
restore_answering() {
  : > "$EVENTS"
  printf '%s\n' "$1" | bash "$checkout/infra/deploy/restore.sh" latest "$test_dir/key"
}

# A restore starts the stopped services on the release checked out, with its own
# images: never `latest`, which compose would build on the server.
out=$(restore_answering restore)
grep -Fxq "up RELEASE=$release KRATOS_RELEASE=$kratos_tree POSTGRES_RELEASE=$postgres_tree KRATOS_INPUTS=$kratos_inputs IMAGE_PREFIX=ghcr.io/heynaija/heynaija" "$EVENTS" \
  || fail "compose up was not given deploy.sh's release names: $(grep '^up ' "$EVENTS" || echo 'no up')"
[[ $out == *"Restored 2026-11-29T0315. Running release $release."* ]] || fail "restore did not finish: $out"
grep -Fxq "docker image inspect ghcr.io/heynaija/heynaija-api:$release ghcr.io/heynaija/heynaija-web:$release ghcr.io/heynaija/heynaija-kratos:$kratos_tree ghcr.io/heynaija/heynaija-postgres:$postgres_tree" "$EVENTS" \
  || fail 'the release images were not checked'
grep -Fq 'rclone copy --quiet remote:bucket/test/2026-11-29T0315 ' "$EVENTS" || fail 'latest is not the newest backup'
[[ $(grep -c ' pg_restore ' "$EVENTS") == 2 ]] || fail 'both databases were not restored'
(( $(line_of 'docker image inspect') < $(line_of 'rclone copy') )) || fail 'the images were checked after the backup was fetched'
(( $(line_of 'docker compose stop') < $(line_of ' pg_restore ') )) || fail 'the services were not stopped before restoring'
# A stand-in copy a deploy left running would write to the databases being restored
# (docs/adr/0041): it goes first, and the proxy sends requests to the main copy again.
(( $(line_of 'docker compose rm -sf api-standin web-standin') < $(line_of ' pg_restore ') )) || fail 'the stand-in copies were not removed before restoring'
(( $(line_of 'docker compose run --rm --no-deps -T --entrypoint rm proxy -f /run/heynaija-proxy/standin') < $(line_of 'docker compose up') )) \
  || fail 'the proxy was not sent back to the main copy'
(( $(line_of ' pg_restore ') < $(line_of 'docker compose up') )) || fail 'the services were started before restoring'

# Without the release's images on the server, nothing is fetched, stopped or replaced.
if out=$(IMAGES_MISSING=1 restore_answering restore); then fail 'restored without the images'; fi
[[ $out == *"Deploy that release first (./deploy.sh $release)"* ]] || fail "no way forward given: $out"
! grep -Eq 'rclone copy|compose stop|compose rm|compose run|pg_restore|compose up' "$EVENTS" || fail 'touched the databases without the images'

# Any answer but `restore` stops before anything changes.
if out=$(restore_answering yes); then fail 'restored without the answer restore'; fi
[[ $out == *'Stopped.'* ]] || fail "did not say it stopped: $out"
! grep -Eq 'rclone copy|compose stop|compose rm|compose run|pg_restore|compose up' "$EVENTS" || fail 'touched the databases after another answer'

# The continuous backup (restore.sh --to). What it does with real Postgres and
# pgBackRest is continuous-backup.test.sh's; here, what it refuses before touching
# anything. A time must say how far it is from UTC.
for bad in '2026-12-05 19:30' '2026-12-05' 'yesterday' '19:30+01'; do
  : > "$EVENTS"
  if out=$(printf 'restore\nlive\n' | bash "$checkout/infra/deploy/restore.sh" --to "$bad" 2>&1); then fail "restored to '$bad'"; fi
  [[ $out == *'how far it is from UTC'* ]] || fail "no way forward given for '$bad': $out"
  [[ ! -s $EVENTS ]] || fail "touched Docker for '$bad'"
done
# Not without continuous backup set up in .env.
: > "$EVENTS"
if out=$(printf 'restore\nlive\n' | bash "$checkout/infra/deploy/restore.sh" --to end 2>&1); then fail 'restored without continuous backup set up'; fi
[[ $out == *'Continuous backup is not set up'* ]] || fail "did not say why: $out"
[[ ! -s $EVENTS ]] || fail 'touched Docker without continuous backup set up'

echo 'restore ok'
