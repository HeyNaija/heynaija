#!/usr/bin/env bash
# Exercise real Git checkouts without a server, registry or running containers.
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
export DEPLOY_TEST_GIT
DEPLOY_TEST_GIT=$(command -v git)
mkdir -p "$test_dir/bin" "$test_dir/seed/infra/deploy" "$test_dir/seed/infra/kratos/policy" "$test_dir/seed/infra/postgres"

cat > "$test_dir/bin/git" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'git %s\n' "$*" >> "$DEPLOY_TEST_EVENTS"
# A changed script needs one restart; catch accidental infinite restarts.
if [[ "$*" == *' checkout '* ]]; then
  (( $(grep -c '^git .*checkout ' "$DEPLOY_TEST_EVENTS") <= 2 ))
fi
exec "$DEPLOY_TEST_GIT" "$@"
SH
cat > "$test_dir/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'docker %s\n' "$*" >> "$DEPLOY_TEST_EVENTS"
case "$*" in
  # Kratos's image alone, asked about on its own, is here when the case says so.
  'image inspect '*-kratos:*) [[ ${DEPLOY_TEST_HAVE_KRATOS:-} == 1 && $# == 3 ]] ;;
  # The same for Postgres's image.
  'image inspect '*-postgres:*) [[ ${DEPLOY_TEST_HAVE_POSTGRES:-} == 1 && $# == 3 ]] ;;
  # The proxy's image (DEPLOY_TEST_HAVE_PROXY=0 before the first deploy with it).
  'image inspect nginx:test-alpine') [[ ${DEPLOY_TEST_HAVE_PROXY:-1} == 1 ]] ;;
  # The status container's image (where COMPOSE_PROFILES includes `status`).
  'image inspect node:test-alpine') [[ ${DEPLOY_TEST_HAVE_STATUS:-} == 1 ]] ;;
  'image inspect '*) exit 1 ;;
  'compose config --images proxy') printf 'nginx:test-alpine\n' ;;
  'compose config --images status') printf 'node:test-alpine\n' ;;
  # Which images: run_case checks the exact list.
  'compose pull --quiet '*)
    # Fail the first DEPLOY_TEST_PULL_FAILURES pulls, as a dropped connection would.
    (( $(grep -c '^docker compose pull ' "$DEPLOY_TEST_EVENTS") > ${DEPLOY_TEST_PULL_FAILURES:-0} )) ;;
  'compose config kratos') printf 'kratos config\n' ;;
  'compose up -d --wait postgres redis') ;;
  # The proxy container (docs/adr/0041). DEPLOY_TEST_STATE holds what its volume would:
  # `standin` while the stand-in copy serves, `config` for the file it loaded.
  'compose ps -q --status running proxy') [[ ${DEPLOY_TEST_PROXY_RUNNING:-1} != 1 ]] || echo proxy-id ;;
  'compose exec -T proxy test -f /run/heynaija-proxy/standin') [[ -e $DEPLOY_TEST_STATE/standin ]] ;;
  'compose exec -T proxy touch /run/heynaija-proxy/standin'|'compose run --rm --no-deps -T --entrypoint touch proxy /run/heynaija-proxy/standin')
    touch "$DEPLOY_TEST_STATE/standin" ;;
  'compose exec -T proxy rm -f /run/heynaija-proxy/standin') rm -f "$DEPLOY_TEST_STATE/standin" ;;
  'compose exec -T proxy cat /run/heynaija-proxy/config') cat "$DEPLOY_TEST_STATE/config" ;;
  'compose exec -T proxy sh -c echo '*' > /run/heynaija-proxy/config')
    loaded="$*"; loaded=${loaded#*echo }; printf '%s\n' "${loaded%% *}" > "$DEPLOY_TEST_STATE/config" ;;
  'compose exec -T proxy nginx -t -q -c /etc/heynaija-proxy/nginx.conf'|'compose exec -T proxy nginx -s reload -c /etc/heynaija-proxy/nginx.conf') ;;
  'compose run --rm --no-deps -T proxy nginx -t -q -c /etc/heynaija-proxy/nginx.conf') ;;
  # A new set of visitors' pages before each switch (docs/adr/0043). The first
  # DEPLOY_TEST_NEW_SET_FAILURES tries fail, as an old nginx process just after a
  # reload would answer.
  'compose exec -T proxy wget -q -T 5 -O /dev/null --post-data  http://127.0.0.1:8080/pages/new-set')
    (( $(grep -c '/pages/new-set$' "$DEPLOY_TEST_EVENTS") > ${DEPLOY_TEST_NEW_SET_FAILURES:-0} )) ;;
  # A copy answers through the proxy unless DEPLOY_TEST_SILENT names it.
  'compose exec -T proxy wget -q -T 5 -O /dev/null http://127.0.0.1:8080/copy/'*)
    copy="$*"; copy=${copy#*/copy/}; [[ ${copy%%/*} != "${DEPLOY_TEST_SILENT:-}" ]] ;;
  # A copy that does not start (DEPLOY_TEST_FAILS=standin or main).
  'compose up -d --wait --no-deps api-standin web-standin') [[ ${DEPLOY_TEST_FAILS:-} != standin ]] ;;
  'compose up -d --wait --no-deps api web') [[ ${DEPLOY_TEST_FAILS:-} != main ]] ;;
  'compose up -d --wait --no-deps proxy'|'compose stop api web'|'compose rm -sf api-standin web-standin') ;;
  # A rollback to a release from before the proxy finds the proxy's container.
  'ps -aq --filter label=com.docker.compose.project=heynaija --filter label=com.docker.compose.service='*)
    [[ $* != *=proxy ]] || echo proxy-id ;;
  'rm -f proxy-id') ;;
  # A migration that fails (DEPLOY_TEST_MIGRATE_FAILS=1), as one that cannot get its table lock would.
  'compose run --rm --no-deps -T migrate') [[ ${DEPLOY_TEST_MIGRATE_FAILS:-} != 1 ]] ;;
  'compose up -d --remove-orphans --wait')
    # The status container is labelled with its files' hash, on every server.
    [[ ${STATUS_AGENT_INPUTS:-} == "$DEPLOY_TEST_STATUS_HASH" ]] || exit 1
    # The video worker's own server runs no Kratos (DEPLOY_ROLE, from its .env).
    [[ ${DEPLOY_ROLE:-} == video-worker ]] \
      || [[ "$KRATOS_INPUTS" == "$DEPLOY_TEST_EXPECTED_HASH" && "$KRATOS_RELEASE" == "$DEPLOY_TEST_KRATOS_TREE" \
        && "$POSTGRES_RELEASE" == "$DEPLOY_TEST_POSTGRES_TREE" ]] ;;
  'image ls '*|'image prune -f') ;;
  'login '*) read -r password; printf 'docker password %s\n' "$password" >> "$DEPLOY_TEST_EVENTS" ;;
  'logout '*) ;;
  *) echo "Unexpected Docker call: $*" >&2; exit 1 ;;
esac
SH
cat > "$test_dir/bin/curl" <<'SH'
#!/usr/bin/env bash
printf 'curl %s\n' "$*" >> "$DEPLOY_TEST_EVENTS"
SH
# Pauses are recorded, not waited for.
cat > "$test_dir/bin/sleep" <<'SH'
#!/usr/bin/env bash
printf 'sleep %s\n' "$*" >> "$DEPLOY_TEST_EVENTS"
SH
# Stands in for the server's sshd, which runs the deploy key's forced command with
# what the client asked for in SSH_ORIGINAL_COMMAND.
cat > "$test_dir/bin/ssh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'ssh %s\n' "$*" >> "$DEPLOY_TEST_EVENTS"
while [[ $1 == -* ]]; do shift 2; done
[[ $1 == heynaija@test-host ]] || { echo "Unexpected host: $1" >&2; exit 1; }
shift
SSH_ORIGINAL_COMMAND="$*" exec bash "$DEPLOY_TEST_WRAPPER"
SH
chmod +x "$test_dir/bin/"*

seed="$test_dir/seed"
"$DEPLOY_TEST_GIT" init --quiet --bare "$test_dir/origin.git"
"$DEPLOY_TEST_GIT" -C "$seed" init --quiet --initial-branch=main
"$DEPLOY_TEST_GIT" -C "$seed" config user.name 'Deploy test'
"$DEPLOY_TEST_GIT" -C "$seed" config user.email 'deploy-test@example.invalid'
"$DEPLOY_TEST_GIT" -C "$seed" remote add origin "$test_dir/origin.git"
printf '{}\n' > "$seed/infra/kratos/schema.json"
printf '{}\n' > "$seed/infra/kratos/google.jsonnet"
printf 'Not a mounted configuration file\n' > "$seed/infra/kratos/policy/README.md"
printf 'FROM postgres:17-alpine\n' > "$seed/infra/postgres/Dockerfile"

# Workflows must bootstrap a new script even when the installed script cannot
# update itself. Running this legacy fixture is always a failure.
printf '#!/usr/bin/env bash\necho "Legacy script ran" >&2\nexit 1\n' > "$seed/infra/deploy/deploy.sh"
"$DEPLOY_TEST_GIT" -C "$seed" add .
"$DEPLOY_TEST_GIT" -C "$seed" commit --quiet -m legacy
legacy_ref=$("$DEPLOY_TEST_GIT" -C "$seed" rev-parse HEAD)

# Stands in for nginx-check.sh, which deploy.sh runs after each deploy of the site:
# DEPLOY_TEST_NGINX is the status it gives (0, the same, when unset).
cat > "$seed/infra/deploy/nginx-check.sh" <<'SH'
printf 'nginx-check\n' >> "$DEPLOY_TEST_EVENTS"
case ${DEPLOY_TEST_NGINX:-0} in
  1) printf -- '--- installed\n+++ rendered\n-old line\n+new line\n'; exit 1 ;;
  2) echo 'Could not render nginx/heynaija.conf.template: render-nginx.sh failed (above).'; exit 2 ;;
esac
SH

mkdir -p "$seed/infra/deploy/proxy" "$seed/infra/deploy/status"
cp "$repo_root/infra/deploy/compose.yml" "$seed/infra/deploy/compose.yml"
cp "$repo_root/infra/deploy/proxy/nginx.conf" "$repo_root/infra/deploy/proxy/counts.js" "$repo_root/infra/deploy/proxy/pages.js" \
  "$seed/infra/deploy/proxy/"
cp "$repo_root/infra/deploy/status/agent.mjs" "$repo_root/infra/deploy/status/sign.mjs" "$seed/infra/deploy/status/"
for version in older newer; do
  cp "$repo_root/infra/deploy/deploy.sh" "$seed/infra/deploy/deploy.sh"
  printf '\nprintf "%s\\n" >> "$DEPLOY_TEST_EVENTS"\n' "$version" >> "$seed/infra/deploy/deploy.sh"
  cp "$repo_root/infra/deploy/ssh-deploy.sh" "$seed/infra/deploy/ssh-deploy.sh"
  printf '# %s\n' "$version" >> "$seed/infra/deploy/ssh-deploy.sh"
  "$DEPLOY_TEST_GIT" -C "$seed" add .
  "$DEPLOY_TEST_GIT" -C "$seed" commit --quiet -m "$version"
done
newer_ref=$("$DEPLOY_TEST_GIT" -C "$seed" rev-parse HEAD)
older_ref=$("$DEPLOY_TEST_GIT" -C "$seed" rev-parse HEAD~1)
"$DEPLOY_TEST_GIT" -C "$seed" push --quiet origin main
"$DEPLOY_TEST_GIT" --git-dir="$test_dir/origin.git" symbolic-ref HEAD refs/heads/main

# A release from before the proxy container (docs/adr/0041): no proxy in its
# compose.yml, and a deploy.sh of its own.
"$DEPLOY_TEST_GIT" -C "$seed" switch --quiet -c before-proxy
grep -v '^  proxy:$' "$repo_root/infra/deploy/compose.yml" > "$seed/infra/deploy/compose.yml"
printf '#!/usr/bin/env bash\nprintf "before-proxy\\n" >> "$DEPLOY_TEST_EVENTS"\n' > "$seed/infra/deploy/deploy.sh"
"$DEPLOY_TEST_GIT" -C "$seed" add .
"$DEPLOY_TEST_GIT" -C "$seed" commit --quiet -m before-proxy
before_proxy_ref=$("$DEPLOY_TEST_GIT" -C "$seed" rev-parse HEAD)
"$DEPLOY_TEST_GIT" -C "$seed" push --quiet origin before-proxy
"$DEPLOY_TEST_GIT" -C "$seed" switch --quiet main

# A commit on another branch, which the deploy key must not deploy.
"$DEPLOY_TEST_GIT" -C "$seed" switch --quiet -c other
printf 'Not on main\n' > "$seed/other.txt"
"$DEPLOY_TEST_GIT" -C "$seed" add .
"$DEPLOY_TEST_GIT" -C "$seed" commit --quiet -m other
other_ref=$("$DEPLOY_TEST_GIT" -C "$seed" rev-parse HEAD)
"$DEPLOY_TEST_GIT" -C "$seed" push --quiet origin other
"$DEPLOY_TEST_GIT" -C "$seed" switch --quiet main

export PATH="$test_dir/bin:$PATH"
export PULL_RETRY_SECONDS=0
export DEPLOY_TEST_EXPECTED_HASH
DEPLOY_TEST_EXPECTED_HASH=$(printf 'kratos config\n{}\n{}\n' | sha256sum | cut -c1-16)
proxy_hash=$(cat "$repo_root/infra/deploy/proxy/nginx.conf" "$repo_root/infra/deploy/proxy/counts.js" \
  "$repo_root/infra/deploy/proxy/pages.js" | sha256sum | cut -c1-16)
export DEPLOY_TEST_STATUS_HASH
DEPLOY_TEST_STATUS_HASH=$(cat "$repo_root/infra/deploy/status/agent.mjs" "$repo_root/infra/deploy/status/sign.mjs" | sha256sum | cut -c1-16)

usual_steps=$(printf '%s\n' \
  'docker compose up -d --wait postgres redis' \
  'docker compose run --rm --no-deps -T migrate' \
  'docker compose up -d --wait --no-deps api-standin web-standin' \
  'answers standin' \
  'new set' \
  'docker compose exec -T proxy touch /run/heynaija-proxy/standin' \
  'sleep 1' \
  'docker compose up -d --wait --no-deps api web' \
  'answers main' \
  'new set' \
  'docker compose exec -T proxy rm -f /run/heynaija-proxy/standin' \
  'sleep 1' \
  'docker compose rm -sf api-standin web-standin' \
  'docker compose up -d --remove-orphans --wait')
# The steps from the main copy's start on, the same in every case that gets there.
main_steps=$(sed -n '/--no-deps api web$/,$p' <<< "$usual_steps")

# The steps deploy.sh wrote for the status page (docs/adr/0042), as one line of names.
# Each line of the file is `<ms> <step> <release>`, in time order, for this release.
usual_deploy_steps='start migrate standin-start standin-check to-standin main-replace main-check to-main standin-stop rest done'
deploy_steps() {
  local case_dir=$1 release=$2
  awk -v release="$release" '
    NF != 3 || length($1) != 13 || $1 !~ /^[0-9]+$/ || $3 != release || (NR > 1 && $1 + 0 < last + 0) {
      print "bad line: " $0; bad = 1; exit 1
    }
    { last = $1; names = names (NR > 1 ? " " : "") $2 }
    END { if (!bad) print names }
  ' "$case_dir/repo/infra/deploy/.health-state/deploy-steps"
}

# What deploy.sh did, in order, with each check that a copy answers through the
# proxy (its API and then its web app) written as one line, and each new set of
# visitors' pages as `new set`.
steps() {
  grep -E '^(docker compose (up|run|stop|rm|exec -T proxy (touch|rm|nginx|sh|wget))|docker (ps|rm) |sleep 1$)' "$DEPLOY_TEST_EVENTS" \
    | sed -E 's#^docker compose exec -T proxy wget .*/copy/([a-z]+)/api$#answers \1#; /\/copy\/[a-z]+\/web$/d
      s#^docker compose exec -T proxy wget .*/pages/new-set$#new set#'
}

prepare_case() {
  local name=$1 start_ref=$2
  case_dir="$test_dir/$name"
  mkdir -p "$case_dir/home"
  export DEPLOY_TEST_REPO="$case_dir/repo" DEPLOY_TEST_EVENTS="$case_dir/events" DEPLOY_TEST_STATE="$case_dir/proxy"
  : > "$DEPLOY_TEST_EVENTS"
  # The proxy has loaded this release's file, and the main copy serves, unless the case says otherwise.
  mkdir -p "$DEPLOY_TEST_STATE"
  printf '%s\n' "${DEPLOY_TEST_LOADED:-$proxy_hash}" > "$DEPLOY_TEST_STATE/config"
  [[ ${DEPLOY_TEST_STANDIN_SERVING:-} != 1 ]] || touch "$DEPLOY_TEST_STATE/standin"
  "$DEPLOY_TEST_GIT" clone --quiet "$test_dir/origin.git" "$DEPLOY_TEST_REPO"
  "$DEPLOY_TEST_GIT" -C "$DEPLOY_TEST_REPO" -c advice.detachedHead=false checkout --quiet --detach "$start_ref"
  printf 'IMAGE_PREFIX=ghcr.io/HeyNaija/heynaija\nDEPLOY_BRANCH=main\nBUILD=0\n%s' "${DEPLOY_TEST_ENV_EXTRA:-}" > "$DEPLOY_TEST_REPO/infra/deploy/.env"
  # The deploy key's forced command: a copy installed outside the checkout.
  export DEPLOY_TEST_WRAPPER="$case_dir/ssh-deploy.sh" DEPLOY_CHECKOUT="$DEPLOY_TEST_REPO"
  install -m 700 "$repo_root/infra/deploy/ssh-deploy.sh" "$DEPLOY_TEST_WRAPPER"
}

# how: empty runs deploy.sh by hand; `ssh` runs the deploy key's forced command as
# sshd would; a workflow file runs that workflow's deploy step, whose ssh reaches
# the forced command through the stand-in above.
run_case() {
  local name=$1 start_ref=$2 target_ref=$3 expected_version=$4 how=${5:-}
  local case_dir
  prepare_case "$name" "$start_ref"
  # Kratos's image is tagged with the contents of infra/kratos, not the commit.
  export DEPLOY_TEST_KRATOS_TREE
  DEPLOY_TEST_KRATOS_TREE=$("$DEPLOY_TEST_GIT" -C "$seed" rev-parse "$target_ref:infra/kratos")
  # Postgres's with the contents of infra/postgres.
  export DEPLOY_TEST_POSTGRES_TREE
  DEPLOY_TEST_POSTGRES_TREE=$("$DEPLOY_TEST_GIT" -C "$seed" rev-parse "$target_ref:infra/postgres")

  if [[ $how == ssh ]]; then
    printf 'deployer\nregistry-token\n' | SSH_ORIGINAL_COMMAND="deploy $target_ref" bash "$DEPLOY_TEST_WRAPPER" \
      > "$case_dir/output" 2>&1 || { cat "$case_dir/output"; return 1; }
  elif [[ -n $how ]]; then
    # The actual workflow step, with stand-in secrets. The body ends at its first
    # line indented less, where later jobs may follow.
    awk '
      /^      - name: Deploy / { deploy = 1 }
      deploy && /^        run: \|$/ { body = 1; next }
      body && $0 != "" && !/^          / { exit }
      body && /^          / { sub(/^          /, ""); print }
    ' "$repo_root/.github/workflows/$how" > "$case_dir/run.sh"
    HOME="$case_dir/home" GITHUB_SHA="$target_ref" GITHUB_ACTOR=deployer REGISTRY_TOKEN=registry-token \
      DEPLOY_SSH_KEY='test key' DEPLOY_KNOWN_HOSTS='test-host ssh-ed25519 test' DEPLOY_HOST=test-host DEPLOY_SSH_PORT='' \
      bash "$case_dir/run.sh" > "$case_dir/output" 2>&1 || { cat "$case_dir/output"; return 1; }
    grep -Eq "^ssh -i .*/home/\.ssh/deploy -p 22 .*-o StrictHostKeyChecking=yes .*heynaija@test-host deploy $target_ref\$" "$DEPLOY_TEST_EVENTS"
    [[ $(cat "$case_dir/home/.ssh/deploy") == 'test key' ]]
  else
    bash "$DEPLOY_TEST_REPO/infra/deploy/deploy.sh" "$target_ref" > "$case_dir/output" 2>&1 \
      || { cat "$case_dir/output"; return 1; }
  fi

  if [[ -n $how ]]; then
    # Logged in with the token from standard input, for this deploy only; and the
    # installed forced command is now the release's.
    grep -Fxq 'docker login ghcr.io --username deployer --password-stdin' "$DEPLOY_TEST_EVENTS"
    grep -Fxq 'docker password registry-token' "$DEPLOY_TEST_EVENTS"
    grep -Fxq 'docker logout ghcr.io' "$DEPLOY_TEST_EVENTS"
    grep -Fxq "# $expected_version" "$DEPLOY_TEST_WRAPPER"
  fi

  grep -Fxq "$expected_version" "$DEPLOY_TEST_EVENTS"
  [[ $(grep -Ec '^(older|newer)$' "$DEPLOY_TEST_EVENTS") == 1 ]]
  # The video worker's image too, where the server runs it (COMPOSE_PROFILES=video),
  # and the status container's (`status`), unless the server has that already.
  local worker_pull='' worker_image='' status_pull='' status_image=''
  if [[ ${DEPLOY_TEST_ENV_EXTRA:-} =~ COMPOSE_PROFILES=([a-z,]*) ]]; then
    if [[ ,${BASH_REMATCH[1]}, == *,video,* ]]; then
      worker_pull=' video-worker' worker_image=" ghcr.io/heynaija/heynaija-video-worker:$target_ref"
    fi
    if [[ ,${BASH_REMATCH[1]}, == *,status,* ]]; then
      status_image=' node:test-alpine'
      [[ ${DEPLOY_TEST_HAVE_STATUS:-} == 1 ]] || status_pull=' status'
    fi
  fi
  # Kratos's, Postgres's and the proxy's images are pulled only when the server does
  # not have their tags already.
  local kratos_pull=' kratos' postgres_pull=' postgres' proxy_pull=''
  [[ ${DEPLOY_TEST_HAVE_KRATOS:-} == 1 ]] && kratos_pull=''
  [[ ${DEPLOY_TEST_HAVE_POSTGRES:-} == 1 ]] && postgres_pull=''
  [[ ${DEPLOY_TEST_HAVE_PROXY:-1} == 1 ]] || proxy_pull=' proxy'
  grep -Fxq "docker compose pull --quiet api web$kratos_pull$postgres_pull$proxy_pull$worker_pull$status_pull" "$DEPLOY_TEST_EVENTS"
  grep -Fxq "docker image inspect ghcr.io/heynaija/heynaija-api:$target_ref ghcr.io/heynaija/heynaija-web:$target_ref ghcr.io/heynaija/heynaija-kratos:$DEPLOY_TEST_KRATOS_TREE ghcr.io/heynaija/heynaija-postgres:$DEPLOY_TEST_POSTGRES_TREE nginx:test-alpine$worker_image$status_image" "$DEPLOY_TEST_EVENTS"
  # The migrations while the old release serves. Then the new release as the stand-in
  # copy, which serves once it answers through the proxy, while the main copy is
  # replaced; then the main copy serves again, and the stand-in goes. Then the rest.
  # DEPLOY_TEST_STEPS gives other steps, for the cases below that need them.
  [[ $(steps) == "${DEPLOY_TEST_STEPS:-$usual_steps}" ]] \
    || { diff <(steps) <(printf '%s\n' "${DEPLOY_TEST_STEPS:-$usual_steps}"); return 1; }
  [[ ! -e $DEPLOY_TEST_STATE/standin ]]
  [[ $(cat "$DEPLOY_TEST_STATE/config") == "$proxy_hash" ]]
  # Each step, written as it starts; DEPLOY_TEST_DEPLOY_STEPS for the cases that differ.
  [[ $(deploy_steps "$case_dir" "$target_ref") == "${DEPLOY_TEST_DEPLOY_STEPS:-$usual_deploy_steps}" ]] \
    || { cat "$case_dir/repo/infra/deploy/.health-state/deploy-steps" >&2; return 1; }
  grep -Fq "$target_ref" "$DEPLOY_TEST_REPO/infra/deploy/releases.log"
  # Then the installed nginx site is compared with the template, once.
  [[ $(grep -c '^nginx-check$' "$DEPLOY_TEST_EVENTS") == 1 ]]
  echo "PASS: $name"
}

# From a release whose deploy.sh cannot update itself, the requested release's runs.
run_case staging-bootstrap "$legacy_ref" "$newer_ref" newer deploy-staging.yml
run_case production-bootstrap "$legacy_ref" "$newer_ref" newer deploy-production.yml
run_case ssh-rollback "$newer_ref" "$older_ref" older ssh
run_case manual-upgrade "$older_ref" "$newer_ref" newer
run_case manual-rollback "$newer_ref" "$older_ref" older
run_case unchanged-script "$newer_ref" "$newer_ref" newer

# A server that runs the video worker pulls its image with the others, and only there.
DEPLOY_TEST_ENV_EXTRA=$'COMPOSE_PROFILES=video\n' run_case video-worker "$newer_ref" "$newer_ref" newer
DEPLOY_TEST_ENV_EXTRA=$'COMPOSE_PROFILES=other\n' run_case no-video-worker "$newer_ref" "$newer_ref" newer
! grep -Fq video-worker "$test_dir/no-video-worker/events"
echo "PASS: no-video-worker-image"

# A server that runs the status container (COMPOSE_PROFILES=status) pulls Node.js's
# image with the others, unless it has that tag already.
DEPLOY_TEST_ENV_EXTRA=$'COMPOSE_PROFILES=status\n' run_case status-agent "$older_ref" "$newer_ref" newer
DEPLOY_TEST_ENV_EXTRA=$'COMPOSE_PROFILES=video,status\n' run_case status-agent-and-video "$older_ref" "$newer_ref" newer
DEPLOY_TEST_HAVE_STATUS=1 DEPLOY_TEST_ENV_EXTRA=$'COMPOSE_PROFILES=status\n' run_case status-agent-image-here "$older_ref" "$newer_ref" newer
! grep -Eq '^docker compose pull .* status$|node:test-alpine' "$test_dir/no-video-worker/events"
echo "PASS: status-image-only-with-its-profile"

# A server that has this Kratos image already does not pull it again, so compose
# leaves Kratos running; one that runs the video worker still pulls that.
DEPLOY_TEST_HAVE_KRATOS=1 run_case kratos-already-here "$older_ref" "$newer_ref" newer
DEPLOY_TEST_HAVE_KRATOS=1 DEPLOY_TEST_ENV_EXTRA=$'COMPOSE_PROFILES=video\n' run_case kratos-already-here-video "$older_ref" "$newer_ref" newer
# Likewise Postgres's, so a release that leaves infra/postgres alone does not restart it.
DEPLOY_TEST_HAVE_POSTGRES=1 run_case postgres-already-here "$older_ref" "$newer_ref" newer
DEPLOY_TEST_HAVE_KRATOS=1 DEPLOY_TEST_HAVE_POSTGRES=1 run_case kratos-and-postgres-already-here "$older_ref" "$newer_ref" newer

# Production's video worker on a server of its own (DEPLOY_ROLE=video-worker): only
# its image, and neither Kratos's config nor the site's check, which it does not run.
# By hand, and through the production workflow's second job, which does nothing
# until the environment names the server.
run_worker_case() {
  local name=$1 target_ref=$2 how=${3:-} host=${4-test-host}
  local case_dir
  DEPLOY_TEST_ENV_EXTRA=$'DEPLOY_ROLE=video-worker\nCOMPOSE_FILE=compose.worker.yml\n'"${DEPLOY_TEST_WORKER_EXTRA:-}" prepare_case "$name" "$older_ref"
  if [[ -n $how ]]; then
    awk '
      /^      - name: Deploy the video worker / { deploy = 1 }
      deploy && /^        run: \|$/ { body = 1; next }
      body && $0 != "" && !/^          / { exit }
      body && /^          / { sub(/^          /, ""); print }
    ' "$repo_root/.github/workflows/$how" > "$case_dir/run.sh"
    HOME="$case_dir/home" GITHUB_SHA="$target_ref" GITHUB_ACTOR=deployer REGISTRY_TOKEN=registry-token \
      DEPLOY_SSH_KEY='test key' VIDEO_WORKER_KNOWN_HOSTS='test-host ssh-ed25519 test' VIDEO_WORKER_HOST="$host" \
      VIDEO_WORKER_SSH_PORT='' bash "$case_dir/run.sh" > "$case_dir/output" 2>&1 || { cat "$case_dir/output"; return 1; }
    if [[ -z $host ]]; then
      grep -Fq 'No VIDEO_WORKER_HOST' "$case_dir/output"
      ! grep -Eq '^(ssh|git|docker) ' "$DEPLOY_TEST_EVENTS"
      echo "PASS: $name"
      return
    fi
    grep -Eq "^ssh -i .*/home/\.ssh/deploy -p 22 .*-o StrictHostKeyChecking=yes .*heynaija@test-host deploy $target_ref\$" "$DEPLOY_TEST_EVENTS"
    grep -Fxq 'docker password registry-token' "$DEPLOY_TEST_EVENTS"
  else
    bash "$DEPLOY_TEST_REPO/infra/deploy/deploy.sh" "$target_ref" > "$case_dir/output" 2>&1 \
      || { cat "$case_dir/output"; return 1; }
  fi
  local status_pull='' status_image=''
  if [[ ${DEPLOY_TEST_WORKER_EXTRA:-} == *COMPOSE_PROFILES=status* ]]; then
    status_pull=' status' status_image=' node:test-alpine'
  fi
  grep -Fxq "docker compose pull --quiet video-worker$status_pull" "$DEPLOY_TEST_EVENTS"
  grep -Fxq "docker image inspect ghcr.io/heynaija/heynaija-video-worker:$target_ref$status_image" "$DEPLOY_TEST_EVENTS"
  [[ $(deploy_steps "$case_dir" "$target_ref") == 'start rest done' ]]
  [[ $(grep -E '^docker compose (up|run) ' "$DEPLOY_TEST_EVENTS") == 'docker compose up -d --remove-orphans --wait' ]]
  ! grep -Eq '^(curl |docker compose config kratos)' "$DEPLOY_TEST_EVENTS"
  ! grep -Eq '^docker image ls .*-(api|web|kratos|postgres)$' "$DEPLOY_TEST_EVENTS"
  ! grep -Fxq nginx-check "$DEPLOY_TEST_EVENTS"
  grep -Fq "$target_ref" "$DEPLOY_TEST_REPO/infra/deploy/releases.log"
  echo "PASS: $name"
}
run_worker_case worker-server "$newer_ref"
run_worker_case worker-server-workflow "$newer_ref" deploy-production.yml
run_worker_case worker-server-not-set-up "$newer_ref" deploy-production.yml ''
DEPLOY_TEST_WORKER_EXTRA=$'COMPOSE_PROFILES=status\n' run_worker_case worker-server-status "$newer_ref"

# GitHub skips a job when any job before it was skipped, unless the job has a
# condition of its own, and production skips check and images whenever staging's
# images are reused. So every production job that needs another says when it runs.
awk '
  /^  [a-z-]+:$/ { if (needs && !cond) { print "No condition of its own: " job; bad = 1 } job = $1; sub(/:$/, "", job); needs = cond = 0 }
  /^    needs:/ { needs = 1 }
  /^    if: \$\{\{ !cancelled\(\)/ { cond = 1 }
  END { if (needs && !cond) { print "No condition of its own: " job; bad = 1 } exit bad }
' "$repo_root/.github/workflows/deploy-production.yml"
echo "PASS: production-jobs-after-skips"

# The nginx site installed on the server is compared with what the release's template
# renders (docs/adr/0038). The same says nothing; a difference is a warning with the
# difference; a comparison that cannot be made is one line. None fails the deploy.
! grep -Fq nginx "$test_dir/manual-upgrade/output"
echo "PASS: nginx-same"
DEPLOY_TEST_NGINX=1 run_case nginx-differs "$older_ref" "$newer_ref" newer
grep -Fxq 'Warning: the nginx site installed on this server is not what nginx/heynaija.conf.template renders.' "$test_dir/nginx-differs/output"
grep -Fq 'Install it with install-nginx.sh, from an account with sudo' "$test_dir/nginx-differs/output"
grep -Fxq '+new line' "$test_dir/nginx-differs/output"
echo "PASS: nginx-differs-warns"
DEPLOY_TEST_NGINX=2 run_case nginx-cannot-tell "$older_ref" "$newer_ref" newer
grep -Fxq 'Could not compare the installed nginx site with the template: Could not render nginx/heynaija.conf.template: render-nginx.sh failed (above).' "$test_dir/nginx-cannot-tell/output"
! grep -Fq Warning "$test_dir/nginx-cannot-tell/output"
echo "PASS: nginx-cannot-tell-says-so"

# A dropped connection while pulling is tried again; a registry that stays down is
# reported after PULL_ATTEMPTS tries, saying why it may have failed.
DEPLOY_TEST_PULL_FAILURES=2 run_case pull-retried "$newer_ref" "$newer_ref" newer
[[ $(grep -c '^docker compose pull ' "$test_dir/pull-retried/events") == 3 ]]
grep -Fq 'try 1 of 4' "$test_dir/pull-retried/output"
echo "PASS: pull-retried-count"

if DEPLOY_TEST_PULL_FAILURES=99 run_case pull-gives-up "$newer_ref" "$newer_ref" newer > "$test_dir/gives-up.out" 2>&1; then
  echo 'FAIL: deploy succeeded though every pull failed' >&2; exit 1
fi
[[ $(grep -c '^docker compose pull ' "$test_dir/pull-gives-up/events") == 4 ]]
grep -Fq 'after 4 tries' "$test_dir/gives-up.out"
[[ $(deploy_steps "$test_dir/pull-gives-up" "$newer_ref") == 'start failed' ]]
! grep -Eq '^docker compose (up|run) ' "$test_dir/pull-gives-up/events"
echo "PASS: pull-gives-up"

# A migration that fails stops the deploy before the API or the web app is
# replaced, so the old release keeps serving, and the release is not recorded.
if DEPLOY_TEST_MIGRATE_FAILS=1 run_case migration-fails "$older_ref" "$newer_ref" newer > "$test_dir/migration.out" 2>&1; then
  echo 'FAIL: deployed though the migrations failed' >&2; exit 1
fi
[[ $(grep -E '^docker compose (up|run) ' "$test_dir/migration-fails/events") == "$(printf '%s\n' \
  'docker compose up -d --wait postgres redis' \
  'docker compose run --rm --no-deps -T migrate')" ]]
! grep -Fq "$newer_ref" "$test_dir/migration-fails/repo/infra/deploy/releases.log" 2>/dev/null
[[ $(deploy_steps "$test_dir/migration-fails" "$newer_ref") == 'start migrate failed' ]]
echo "PASS: migration-fails"

# The proxy container (docs/adr/0041). The first deploy with it, or a server where it
# is not running: the stand-in starts, the proxy's volume is told to send requests to
# it, the web app and the API from before let go of the ports, and the proxy starts.
# Its file is checked before anything stops.
DEPLOY_TEST_PROXY_RUNNING=0 DEPLOY_TEST_HAVE_PROXY=0 DEPLOY_TEST_LOADED=none DEPLOY_TEST_STEPS="$(printf '%s\n' \
  'docker compose up -d --wait postgres redis' \
  'docker compose run --rm --no-deps -T migrate' \
  'docker compose run --rm --no-deps -T proxy nginx -t -q -c /etc/heynaija-proxy/nginx.conf' \
  'docker compose up -d --wait --no-deps api-standin web-standin' \
  'docker compose run --rm --no-deps -T --entrypoint touch proxy /run/heynaija-proxy/standin' \
  'docker compose stop api web' \
  'docker compose up -d --wait --no-deps proxy' \
  "docker compose exec -T proxy sh -c echo $proxy_hash > /run/heynaija-proxy/config" \
  'answers standin' \
  "$main_steps")" DEPLOY_TEST_DEPLOY_STEPS='start migrate standin-start to-standin proxy-start standin-check main-replace main-check to-main standin-stop rest done' \
  run_case first-with-proxy "$older_ref" "$newer_ref" newer

# A changed proxy/nginx.conf is checked and reloaded before the stand-in starts.
DEPLOY_TEST_LOADED=an-older-file DEPLOY_TEST_STEPS="$(printf '%s\n' \
  'docker compose up -d --wait postgres redis' \
  'docker compose run --rm --no-deps -T migrate' \
  'docker compose exec -T proxy nginx -t -q -c /etc/heynaija-proxy/nginx.conf' \
  'docker compose exec -T proxy nginx -s reload -c /etc/heynaija-proxy/nginx.conf' \
  "docker compose exec -T proxy sh -c echo $proxy_hash > /run/heynaija-proxy/config" \
  "$(sed -n '3,$p' <<< "$usual_steps")")" run_case proxy-file-changed "$older_ref" "$newer_ref" newer

# A deploy that stopped with the stand-in serving: it serves on while the main copy is
# replaced, and is not replaced itself.
DEPLOY_TEST_STANDIN_SERVING=1 DEPLOY_TEST_STEPS="$(printf '%s\n' \
  'docker compose up -d --wait postgres redis' \
  'docker compose run --rm --no-deps -T migrate' \
  "$main_steps")" DEPLOY_TEST_DEPLOY_STEPS='start migrate main-replace main-check to-main standin-stop rest done' \
  run_case standin-left-serving "$older_ref" "$newer_ref" newer

# A stand-in that does not start, or does not answer through the proxy, is removed and
# never serves: the main copy goes on serving, and the release is not recorded.
for why in fails silent; do
  name=standin-$why
  if [[ $why == fails ]]; then export DEPLOY_TEST_FAILS=standin; else export DEPLOY_TEST_SILENT=standin; fi
  if run_case "$name" "$older_ref" "$newer_ref" newer > "$test_dir/$name.out" 2>&1; then
    echo "FAIL: deployed though the stand-in $why" >&2; exit 1
  fi
  unset DEPLOY_TEST_FAILS DEPLOY_TEST_SILENT
  events="$test_dir/$name/events"
  grep -Fq 'Nothing changed for members: the main copy still serves.' "$test_dir/$name.out"
  grep -Fxq 'docker compose rm -sf api-standin web-standin' "$events"
  ! grep -Eq '^docker compose (exec -T proxy touch|up -d --wait --no-deps api web$|up -d --remove-orphans)' "$events"
  [[ ! -e $test_dir/$name/proxy/standin ]]
  ! grep -Fq "$newer_ref" "$test_dir/$name/repo/infra/deploy/releases.log" 2>/dev/null
  if [[ $why == fails ]]; then
    [[ $(deploy_steps "$test_dir/$name" "$newer_ref") == 'start migrate standin-start failed' ]]
  else
    [[ $(deploy_steps "$test_dir/$name" "$newer_ref") == 'start migrate standin-start standin-check failed' ]]
  fi
  echo "PASS: $name-main-serves-on"
done

# Before each switch the proxy starts a new set of visitors' pages (docs/adr/0043).
# Just after a reload an old nginx process may answer that it does not know the
# address: it is tried again. A proxy that never starts one is not switched, so the
# main copy goes on serving, and the release is not recorded.
DEPLOY_TEST_NEW_SET_FAILURES=3 DEPLOY_TEST_STEPS="$(awk '$0 == "new set" && !done { print; print; print; done = 1 } 1' <<< "$usual_steps")" \
  run_case new-set-retried "$older_ref" "$newer_ref" newer
[[ $(grep -c '/pages/new-set$' "$test_dir/new-set-retried/events") == 5 ]]
echo "PASS: new-set-retried-count"
if DEPLOY_TEST_NEW_SET_FAILURES=99 run_case new-set-fails "$older_ref" "$newer_ref" newer > "$test_dir/new-set-fails.out" 2>&1; then
  echo 'FAIL: deployed though the proxy did not start a new set of pages' >&2; exit 1
fi
grep -Fq "The proxy did not start a new set of visitors' pages, so it still sends requests to the main copy." "$test_dir/new-set-fails.out"
[[ $(grep -c '/pages/new-set$' "$test_dir/new-set-fails/events") == 20 ]]
[[ ! -e $test_dir/new-set-fails/proxy/standin ]]
! grep -Eq '^docker compose (exec -T proxy touch|up -d --wait --no-deps api web$|up -d --remove-orphans)' "$test_dir/new-set-fails/events"
! grep -Fq "$newer_ref" "$test_dir/new-set-fails/repo/infra/deploy/releases.log" 2>/dev/null
[[ $(deploy_steps "$test_dir/new-set-fails" "$newer_ref") == 'start migrate standin-start standin-check to-standin failed' ]]
echo "PASS: new-set-fails-main-serves-on"

# A main copy that does not start leaves the stand-in serving, says so, and records nothing.
if DEPLOY_TEST_FAILS=main run_case main-fails "$older_ref" "$newer_ref" newer > "$test_dir/main-fails.out" 2>&1; then
  echo 'FAIL: deployed though the main copy did not start' >&2; exit 1
fi
grep -Fq 'The stand-in copy is serving members.' "$test_dir/main-fails.out"
[[ -e $test_dir/main-fails/proxy/standin ]]
! grep -Eq '^docker compose (rm -sf|up -d --remove-orphans)' "$test_dir/main-fails/events"
! grep -Fq "$newer_ref" "$test_dir/main-fails/repo/infra/deploy/releases.log" 2>/dev/null
[[ $(deploy_steps "$test_dir/main-fails" "$newer_ref") == 'start migrate standin-start standin-check to-standin main-replace failed' ]]
echo "PASS: main-fails-standin-serves-on"

# Back to a release from before the proxy: its web app and API hold the ports
# themselves, so the proxy and any stand-in are removed first; then its deploy.sh runs.
prepare_case rollback-before-proxy "$newer_ref"
bash "$DEPLOY_TEST_REPO/infra/deploy/deploy.sh" "$before_proxy_ref" > "$test_dir/rollback-before-proxy/output" 2>&1 \
  || { cat "$test_dir/rollback-before-proxy/output"; exit 1; }
[[ $(grep -E '^(docker |before-proxy)' "$test_dir/rollback-before-proxy/events") == "$(printf '%s\n' \
  'docker ps -aq --filter label=com.docker.compose.project=heynaija --filter label=com.docker.compose.service=proxy' \
  'docker rm -f proxy-id' \
  'docker ps -aq --filter label=com.docker.compose.project=heynaija --filter label=com.docker.compose.service=web-standin' \
  'docker ps -aq --filter label=com.docker.compose.project=heynaija --filter label=com.docker.compose.service=api-standin' \
  'before-proxy')" ]]
echo "PASS: rollback-before-proxy"

# Mail accounts' connection strings that parse are deployed; a password with an
# unencoded `/` is refused before anything is pulled, saying what to do.
DEPLOY_TEST_ENV_EXTRA=$'SMTP_CONNECTION_URI=smtps://resend:re_key@smtp.resend.com:465/\nKRATOS_SMTP_CONNECTION_URI=smtps://emailapikey:wSs%2FVR%2B6%3D%3D@smtp.zeptomail.com:465/\nSMTP_BACKUP_CONNECTION_URI=smtp://mailpit:1025/?disable_starttls=true\n' \
  run_case mail-settings-encoded "$newer_ref" "$newer_ref" newer
for bad in 'smtps://emailapikey:wSs/VR+6==@smtp.zeptomail.com:465/' 'smtps://emailapikey:50%off@smtp.zeptomail.com:465/' 'smtps://emailapikey:pass word@smtp.zeptomail.com:465/'; do
  if DEPLOY_TEST_ENV_EXTRA="KRATOS_SMTP_CONNECTION_URI='$bad'"$'\n' run_case mail-settings-unencoded "$newer_ref" "$newer_ref" newer > "$test_dir/mail.out" 2>&1; then
    echo "FAIL: deployed with KRATOS_SMTP_CONNECTION_URI=$bad" >&2; exit 1
  fi
  grep -Fq 'KRATOS_SMTP_CONNECTION_URI in .env is not a valid smtp:// or smtps:// address' "$test_dir/mail.out"
  ! grep -Eq '^docker compose (pull|up|run) ' "$test_dir/mail-settings-unencoded/events"
  [[ $(deploy_steps "$test_dir/mail-settings-unencoded" "$newer_ref") == 'start failed' ]]
  rm -rf "$test_dir/mail-settings-unencoded"
done
echo "PASS: mail-settings-unencoded"

# The deploy key runs nothing but a deploy of a full commit hash on DEPLOY_BRANCH:
# anything else is refused before Git or Docker are touched.
refused() {
  local name=$1 command=$2
  local case_dir
  prepare_case "$name" "$older_ref"
  if printf 'deployer\nregistry-token\n' | SSH_ORIGINAL_COMMAND="$command" bash "$DEPLOY_TEST_WRAPPER" \
    > "$case_dir/output" 2>&1; then
    echo "FAIL: $name: the deploy key ran \"$command\"" >&2; exit 1
  fi
  ! grep -Eq '^(git .*checkout |docker )' "$DEPLOY_TEST_EVENTS"
  [[ $("$DEPLOY_TEST_GIT" -C "$DEPLOY_TEST_REPO" rev-parse HEAD) == "$older_ref" ]]
  echo "PASS: $name"
}

refused ssh-refuses-a-shell 'bash -i'
refused ssh-refuses-no-command ''
refused ssh-refuses-a-short-hash "deploy ${newer_ref:0:12}"
refused ssh-refuses-extra-words "deploy $newer_ref; rm -rf /srv/heynaija"
refused ssh-refuses-another-branch "deploy $other_ref"
grep -Fq "is not on main" "$test_dir/ssh-refuses-another-branch/output"
echo "PASS: ssh-refuses-another-branch-says-why"
