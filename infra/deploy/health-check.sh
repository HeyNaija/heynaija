#!/usr/bin/env bash
# Checks this server and emails ALERT_EMAIL when something needs a person (docs/adr/0038):
# one email when a problem starts, and one when it is over. Run from cron every 5 minutes,
# as heynaija (docs/deployment/staging.md, "Health checks and alerts"):
#   */5 * * * *  /srv/heynaija/infra/deploy/health-check.sh >> /home/heynaija/health.log 2>&1
# By hand:
#   ./health-check.sh               check, and email what changed since the last check
#   ./health-check.sh --show        print what it finds now; emails nothing and remembers nothing
#   ./health-check.sh --test-email  send a test email to ALERT_EMAIL
#   ./health-check.sh --status      write what it finds now to .health-state/status.json, with
#                                   each service's CPU and memory, the last releases, the
#                                   continuous backup's summary and how many members joined,
#                                   for the status page (docs/adr/0042). Emails nothing and
#                                   remembers nothing. From cron every minute:
#   * * * * *  /srv/heynaija/infra/deploy/health-check.sh --status >> /home/heynaija/health.log 2>&1
#
# What it checks. The limits are the scaling plan's "Numbers to watch": a problem starts
# over the "act" limit, and is over once the number is back under the "look into it" one.
# - Every service in compose.yml runs, and passes its health check where it has one.
# - Each disk the server uses: over 75% full (fine again under 60%).
# - Database connections: over 80% of Postgres's max_connections (fine again under 60%).
# - The oldest waiting job in each queue: over 10 minutes (fine again under 1 minute).
#   Sign-in codes: over 60 seconds (fine again under 10 seconds).
# - The last nightly backup (backup.sh), and the continuous backup's last nightly backup
#   (continuous-backup.sh): over 30 hours old (fine again under 26 hours).
# - The continuous backup: Postgres can send it its changes.
# - The nginx site installed is what nginx/heynaija.conf.template renders (nginx-check.sh),
#   once an hour.
# On the video worker's own server (DEPLOY_ROLE=video-worker), only its service and its disks.
#
# A problem is emailed once two checks in a row have seen it, so a deploy's few seconds
# or a passing spike send nothing; the backups and nginx need one, as they do not flicker.
# Mail is tight (Resend Free's 100 a day are shared with sign-in codes and notifications),
# so one email carries everything that changed, and nothing is sent while nothing changes.
# What it remembers is in .health-state/ here, with the backups' finishing times.
set -euo pipefail
# Nothing here reads from a person, so nothing may wait on the terminal. Run by hand,
# each command under `timeout` is in a process group of its own; one that reads the
# terminal (docker compose exec does) is stopped by the system, for good, and Ctrl-C
# cannot reach it (found on staging, 6 December 2026). Every `timeout` also has `-k`, to
# kill what does not stop. `pnpm shell:test` (scripts/shell-scripts.test.mjs) checks
# every script for both.
exec < /dev/null
cd "$(dirname "$0")"
set -a; source "${ENV_FILE:-.env}"; set +a

mode=check
case ${1:-} in
  '') ;;
  --show) mode=show ;;
  --test-email) mode=test-email ;;
  --status) mode=status ;;
  *) echo "usage: health-check.sh [--show | --test-email | --status]" >&2; exit 2 ;;
esac

state_dir=${HEALTH_STATE_DIR:-.health-state}
mkdir -p "$state_dir"
state_file=$state_dir/alerts
server=${COMPOSE_PROJECT_NAME:-heynaija}
server=${server#heynaija-}
worker_only=false
[[ ${DEPLOY_ROLE:-} == video-worker ]] && worker_only=true
now=$(date +%s)

# Services that run once and exit (migrations): every other service in compose.yml runs
# all the time. health-check.test.sh checks the compose files agree.
one_off='migrate kratos-migrate'

# Times are Nigerian time (UTC+1 all year), which this needs no time zone files for.
at() { TZ=WAT-1 date -d "@$1" '+%-d %B %Y, %H:%M WAT'; }
stamp() { date -u +%Y-%m-%dT%H:%MZ; }
took() {
  local s=$1
  if ((s < 120)); then echo "$s seconds"
  elif ((s < 7200)); then echo "$((s / 60)) minutes"
  elif ((s < 172800)); then echo "$((s / 3600)) hours"
  else echo "$((s / 86400)) days"
  fi
}

# --- Sending ------------------------------------------------------------------------

# Through curl, which speaks SMTP, so an alert goes out even when Docker or the API does
# not run. The main account first, then the backup, as the API sends (docs/adr/0038).
send_mail() { # send_mail <subject> <file with the body>
  local subject=$1 body=$2 message=$state_dir/mail.txt name uri tls rcpt=() to
  [[ -n ${SMTP_FROM_ADDRESS:-} ]] || { echo "$(stamp): SMTP_FROM_ADDRESS is not set in .env, so nothing can be emailed"; return 1; }
  IFS=',' read -ra to <<< "${ALERT_EMAIL// /}"
  for address in "${to[@]}"; do [[ -n $address ]] && rcpt+=(--mail-rcpt "$address"); done
  {
    printf 'From: %s <%s>\n' "${SMTP_FROM_NAME:-HeyNaija}" "$SMTP_FROM_ADDRESS"
    printf 'To: %s\n' "${ALERT_EMAIL// /}"
    printf 'Subject: %s\n' "$subject"
    printf 'Date: %s\n' "$(date -R)"
    printf 'Message-ID: <health-%s-%s@%s>\n' "$now" "$$" "${SMTP_FROM_ADDRESS#*@}"
    printf 'Auto-Submitted: auto-generated\n'
    printf 'MIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: 8bit\n\n'
    cat "$body"
  } > "$message"
  for name in SMTP_CONNECTION_URI SMTP_BACKUP_CONNECTION_URI; do
    uri=${!name:-}
    [[ -n $uri ]] || continue
    # Kratos-style settings after `?` mean nothing to curl.
    uri=${uri%%\?*}
    tls=()
    [[ $uri == smtp://* ]] && tls=(--ssl)
    # The address with its password goes to curl on its standard input, never on the
    # command line, where other users of the server could read it.
    if printf 'url = "%s"\n' "$uri" | curl --silent --show-error --max-time 60 --config - "${tls[@]}" --crlf \
      --mail-from "$SMTP_FROM_ADDRESS" "${rcpt[@]}" --upload-file "$message" 2> "$state_dir/mail.err"; then
      [[ $name == SMTP_CONNECTION_URI ]] || echo "$(stamp): the main mail account failed; sent through $name"
      return 0
    fi
    echo "$(stamp): sending through $name failed: $(sed -E 's#://[^@/ ]*@#://#g' "$state_dir/mail.err" | tr '\n' ' ')"
  done
  return 1
}

if [[ ($mode == check || $mode == test-email) && -z ${ALERT_EMAIL:-} ]]; then
  echo "$(stamp): ALERT_EMAIL is not set in .env, so health-check.sh cannot email anyone (docs/deployment/staging.md, \"Health checks and alerts\")." >&2
  exit 1
fi

if [[ $mode == test-email ]]; then
  body=$(mktemp)
  trap 'rm -f "$body"' EXIT
  printf 'This is a test from health-check.sh on %s (%s), at %s.\nAlerts for this server go to %s.\n' \
    "$server" "$(hostname)" "$(at "$now")" "$ALERT_EMAIL" > "$body"
  send_mail "HeyNaija $server: test email" "$body" && echo "Sent a test email to $ALERT_EMAIL."
  exit
fi

# Only one check at a time: a check stuck on Docker must not have others pile up behind it.
# The status file has a lock of its own, so writing it never makes a check skip.
if [[ $mode == check ]]; then
  exec 9> "$state_dir/lock"
  flock -n 9 || { echo "$(stamp): the previous check is still running; skipped"; exit 0; }
elif [[ $mode == status ]]; then
  exec 9> "$state_dir/status.lock"
  flock -n 9 || { echo "$(stamp): the previous status file is still being written; skipped"; exit 0; }
fi

# What was remembered: `alert:<key>` is whether it was emailed as a problem, how many
# checks in a row have seen it change since, and when it was emailed as a problem;
# `msg:<key>` what it last said.
declare -A state=() keep=()
if [[ -f $state_file ]]; then
  while read -r key value; do [[ -n $key ]] && state[$key]=$value; done < "$state_file"
fi
for key in "${!state[@]}"; do keep[$key]=${state[$key]}; done

# What this check finds: each key's level (bad: over the limit; warn: between the two
# limits; ok), how many checks in a row it needs, and a sentence for the email. A check
# that could not look (Docker down) reports nothing, and its keys stay as they were.
# `done_family` marks a check that looked at everything it covers, so an alert for
# something no longer there (a service taken out of compose.yml) is forgotten.
declare -A level=() needs=() text=() done_family=() value=()
report() { level[$1]=$2; needs[$1]=$3; text[$1]=$4; }
# For the status file: the number behind a key's sentence, as a JSON object; the lines
# `docker compose ps` gave; and each queue's wait in seconds, or `paused`.
number() { value[$1]=$2; }
epoch_or_null() { if [[ $1 =~ ^[1-9][0-9]*$ ]]; then echo "$1"; else echo null; fi; }
ps_lines='' queue_rows=() signups=null

# --- Docker and the services -----------------------------------------------------------

docker_up=false
if timeout -k 5 20 docker info --format '{{.ServerVersion}}' > /dev/null 2>&1; then
  docker_up=true
  report docker ok 2 "Docker answers."
else
  report docker bad 2 "Docker does not answer, so the services, the database and the queues could not be checked."
fi
done_family[docker]=1

check_services() {
  local services lines svc name state health code found worst sentence
  services=$(timeout -k 5 30 docker compose config --services 2> /dev/null) || return 0
  lines=$(timeout -k 5 30 docker compose ps --all --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}|{{.Name}}|{{.Image}}' 2> /dev/null) || return 0
  ps_lines=$lines
  for svc in $services; do
    [[ " $one_off " == *" $svc "* ]] && continue
    found=false worst=ok sentence="The $svc service is running."
    while IFS='|' read -r name state health code _; do
      [[ $name == "$svc" ]] || continue
      found=true
      case $state in
        running)
          [[ $health == healthy && $worst == ok ]] && sentence="The $svc service is running and healthy."
          if [[ $health == unhealthy ]]; then
            worst=bad sentence="The $svc service is unhealthy: it runs, but its health check keeps failing."
          fi
          ;;
        restarting) worst=bad sentence="The $svc service keeps stopping and starting again. It last stopped with exit code $code." ;;
        *) worst=bad sentence="The $svc service is stopped ($state, exit code $code)." ;;
      esac
    done <<< "$lines"
    $found || worst=bad sentence="The $svc service is not running: it has no container."
    report "service:$svc" "$worst" 2 "$sentence"
  done
  done_family[service]=1
}

# --- Disks ---------------------------------------------------------------------------

check_disks() {
  local paths=(/ "$PWD") root mount pct lvl sentence
  if $docker_up && root=$(timeout -k 5 20 docker info --format '{{.DockerRootDir}}' 2> /dev/null) && [[ -n $root ]]; then
    paths+=("$root")
  fi
  while read -r mount pct; do
    pct=${pct%\%}
    [[ $pct =~ ^[0-9]+$ ]] || continue
    lvl=ok sentence="The disk at $mount is $pct% full."
    if ((pct > 75)); then lvl=bad sentence="The disk at $mount is $pct% full. The limit is 75%."
    elif ((pct > 60)); then lvl=warn sentence="The disk at $mount is $pct% full: under the limit of 75%, but not yet back under 60%."
    fi
    report "disk:$mount" "$lvl" 2 "$sentence"
    number "disk:$mount" "{\"percent\":$pct}"
  done < <(df -P "${paths[@]}" 2> /dev/null | awk 'NR > 1 { print $6, $5 }' | sort -u)
  done_family[disk]=1
}

# --- Postgres: connections and the continuous backup's WAL ---------------------------------

check_postgres() {
  local out total max archived failed lvl sentence limit
  out=$(timeout -k 5 30 docker compose exec -T postgres psql -U heynaija -d heynaija -v ON_ERROR_STOP=1 -qtAX -F ' ' -c \
    "select (select count(*) from pg_stat_activity where backend_type = 'client backend'),
            current_setting('max_connections')::int,
            coalesce(extract(epoch from last_archived_time)::bigint, 0),
            coalesce(extract(epoch from last_failed_time)::bigint, 0)
     from pg_stat_archiver" 2> /dev/null) || return 0
  read -r total max archived failed <<< "$out"
  [[ $total =~ ^[0-9]+$ && $max =~ ^[1-9][0-9]*$ && $archived =~ ^[0-9]+$ && $failed =~ ^[0-9]+$ ]] || return 0

  limit=$((max * 80 / 100))
  lvl=ok sentence="$total of $max database connections are in use."
  if ((total * 100 > max * 80)); then lvl=bad sentence="$total of $max database connections are in use. The limit is $limit."
  elif ((total * 100 > max * 60)); then
    lvl=warn sentence="$total of $max database connections are in use: under the limit of $limit, but not yet back under $((max * 60 / 100))."
  fi
  report db-connections "$lvl" 2 "$sentence"
  number db-connections "{\"inUse\":$total,\"max\":$max}"
  done_family[db-connections]=1

  # Postgres keeps trying to send each WAL file until it is stored, so a failure newer
  # than the last success means it is failing now. Without continuous backup set up, the
  # files are let go and count as sent (infra/postgres/pgbackrest-archive.sh).
  if [[ -n ${CONTINUOUS_BACKUP_BUCKET:-} ]]; then
    if ((failed > archived)); then
      sentence="Postgres cannot send its changes to the continuous backup. Its last try failed at $(at "$failed"), and "
      if ((archived > 0)); then sentence+="the last that worked was at $(at "$archived")."; else sentence+="none has worked since it started."; fi
      report wal bad 2 "$sentence"
    else
      sentence="Postgres is sending its changes to the continuous backup."
      ((archived > 0)) && sentence="Postgres is sending its changes to the continuous backup: the last went at $(at "$archived")."
      report wal ok 2 "$sentence"
    fi
    number wal "{\"lastSentAt\":$(epoch_or_null "$archived"),\"lastFailedAt\":$(epoch_or_null "$failed")}"
  fi
  done_family[wal]=1
}

# --- Sign-ups, for the status file --------------------------------------------------------

# How many members there are, how many joined today (Nigerian time) and in the last 7
# days, and when the last one joined: totals only, never who. The owner's page shows them
# (docs/adr/0042). Automated accounts (Keke, The Arbiter, Promise Book) and erased ones
# are left out. A query of its own, and only for the status file: if it ever fails, the
# page says it does not know, and the checks that send alerts are not touched.
count_signups() {
  local out total today week last
  out=$(timeout -k 5 30 docker compose exec -T postgres psql -U heynaija -d heynaija -v ON_ERROR_STOP=1 -qtAX -F ' ' -c \
    "select count(*),
            count(*) filter (where m.created_at >= date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos'),
            count(*) filter (where m.created_at > now() - interval '7 days'),
            coalesce(extract(epoch from max(m.created_at))::bigint, 0)
     from members m
     where m.deleted_at is null
       and not exists (select 1 from profile_badges b where b.member_id = m.id and b.kind = 'automated')" 2> /dev/null) || return 0
  read -r total today week last <<< "$out"
  [[ $total =~ ^[0-9]+$ && $today =~ ^[0-9]+$ && $week =~ ^[0-9]+$ && $last =~ ^[0-9]+$ ]] || return 0
  signups="{\"total\":$total,\"today\":$today,\"last7Days\":$week,\"lastAt\":$(epoch_or_null "$last")}"
}

# --- Queues: the oldest waiting job ------------------------------------------------------

# Every BullMQ queue in Redis: the job next in line (`wait` is filled on the left and
# taken from the right) and when it was added, the earliest delayed job's due time (a
# delayed job's score is its due time in ms × 4096; jobs past due stay there when no
# worker takes jobs), and whether the queue is paused on purpose.
queue_lua='local out = {}
for _, q in ipairs(ARGV) do
  local p = "bull:" .. q .. ":"
  local head = redis.call("LINDEX", p .. "wait", -1)
  local added = "-"
  if head then added = redis.call("HGET", p .. head, "timestamp") or "-" else head = "-" end
  local first = redis.call("ZRANGE", p .. "delayed", 0, 0, "WITHSCORES")
  local due = "-"
  if first[2] then due = string.format("%.0f", math.floor(tonumber(first[2]) / 4096)) end
  out[#out + 1] = table.concat({q, head, added, due, redis.call("HEXISTS", p .. "meta", "paused")}, " ")
end
return out'

check_queues() {
  local names out queue head added due paused waited seen_id seen_at overdue act look lvl sentence key now_ms=$((now * 1000))
  names=$(timeout -k 5 30 docker compose exec -T redis sh -c \
    'REDISCLI_AUTH="$REDIS_PASSWORD" exec redis-cli --no-auth-warning --scan --pattern "bull:*:meta"' 2> /dev/null) || return 0
  names=$(sed -n 's/^bull:\([^ ]*\):meta$/\1/p' <<< "$names" | sort -u)
  if [[ -n $names ]]; then
    # shellcheck disable=SC2086 # one argument per queue
    out=$(timeout -k 5 30 docker compose exec -T redis sh -c \
      'REDISCLI_AUTH="$REDIS_PASSWORD" exec redis-cli --no-auth-warning EVAL "$0" 0 "$@"' "$queue_lua" $names 2> /dev/null) || return 0
  else
    out=''
  fi
  while read -r queue head added due paused; do
    [[ -n $queue ]] || continue
    # A paused queue's jobs are meant to wait.
    if [[ $paused == 1 ]]; then
      queue_rows+=("$queue paused")
      continue
    fi
    waited=0
    if [[ $head != - ]]; then
      if [[ $queue == sign-in-mail && $added =~ ^[0-9]+$ ]]; then
        # Sign-in codes are queued as they are asked for, never delayed: the time since
        # is how long the member has waited.
        waited=$(((now_ms - added) / 1000))
      else
        # Elsewhere a job may have been delayed first, and its time says when it was
        # made, not when it became due. So: how long these checks have seen this same
        # job next in line, without a worker taking it.
        read -r seen_id seen_at <<< "${state[head:$queue]:-}"
        [[ ${seen_id:-} == "$head" && ${seen_at:-} =~ ^[0-9]+$ ]] || seen_at=$now
        waited=$((now - seen_at))
        keep[head:$queue]="$head $seen_at"
      fi
    fi
    if [[ $head == - ]]; then unset 'keep[head:$queue]'; fi
    if [[ $due =~ ^[0-9]+$ ]] && ((due < now_ms)); then
      overdue=$(((now_ms - due) / 1000))
      ((overdue > waited)) && waited=$overdue
    fi
    if [[ $queue == sign-in-mail ]]; then
      act=60 look=10
      lvl=ok sentence="Sign-in codes are being sent: none has waited more than 10 seconds."
      if ((waited > act)); then lvl=bad sentence="A sign-in code has waited $(took "$waited") to be sent. The limit is 60 seconds."
      elif ((waited > look)); then
        lvl=warn sentence="A sign-in code has waited $(took "$waited") to be sent: under the limit of 60 seconds, but not yet back under 10 seconds."
      fi
    else
      act=600 look=60
      lvl=ok sentence="No job in the $queue queue has waited more than a minute."
      if ((waited > act)); then lvl=bad sentence="A job in the $queue queue has waited $(took "$waited") to start. The limit is 10 minutes."
      elif ((waited > look)); then
        lvl=warn sentence="A job in the $queue queue has waited $(took "$waited") to start: under the limit of 10 minutes, but not yet back under 1 minute."
      fi
    fi
    report "queue:$queue" "$lvl" 2 "$sentence"
    number "queue:$queue" "{\"waitedS\":$waited}"
    queue_rows+=("$queue $waited")
  done <<< "$out"
  # Queues that are gone forget the job they had next in line.
  for key in "${!keep[@]}"; do
    [[ $key == head:* && " $(echo $names) " != *" ${key#head:} "* ]] && unset 'keep[$key]'
  done
  done_family[queue]=1
}

# --- Backups ----------------------------------------------------------------------------

check_backup() { # check_backup <key> <file backup.sh or continuous-backup.sh writes> <what, for the email>
  local key=$1 file=$state_dir/$2 what=$3 last='' age lvl sentence since
  if [[ -s $file ]] && last=$(< "$file") && [[ $last =~ ^[0-9]+$ ]]; then
    age=$((now - last))
    unset 'keep[since:$key]'
    sentence="The last $what finished $(took "$age") ago, at $(at "$last")."
  else
    # Nothing has finished since this server started keeping track: count from when
    # this check first looked.
    since=${state[since:$key]:-$now}
    [[ $since =~ ^[0-9]+$ ]] || since=$now
    keep[since:$key]=$since
    age=$((now - since))
    sentence="No $what has finished in the $(took "$age") since this check started watching."
  fi
  lvl=ok
  if ((age > 30 * 3600)); then lvl=bad sentence+=" The limit is 30 hours."
  elif ((age > 26 * 3600)); then lvl=warn sentence="${sentence%.}: under the limit of 30 hours, but not yet back under 26."
  fi
  report "$key" "$lvl" 1 "$sentence"
  [[ $last =~ ^[0-9]+$ ]] || last=''
  number "$key" "{\"ageS\":$age,\"finishedAt\":$(epoch_or_null "$last")}"
}

check_backups() {
  if [[ -n ${BACKUP_DESTINATION:-} ]]; then check_backup backup-nightly nightly-backup "nightly backup (backup.sh)"; fi
  if [[ -n ${CONTINUOUS_BACKUP_BUCKET:-} ]]; then
    check_backup backup-continuous continuous-backup "nightly backup of the continuous backup (continuous-backup.sh)"
  fi
  done_family[backup-nightly]=1
  done_family[backup-continuous]=1
}

# --- nginx ------------------------------------------------------------------------------

check_nginx() {
  local last result status=0 out
  read -r last result <<< "${state[nginx:checked]:-0 unknown}"
  [[ $last =~ ^[0-9]+$ ]] || last=0
  # It fetches Cloudflare's addresses to render the template, so once an hour is enough.
  # The status file, every minute, says what the last hourly check found.
  if [[ $mode == show ]] || { [[ $mode == check ]] && ((now - last >= 3600)); }; then
    out=$(mktemp)
    bash nginx-check.sh > "$out" 2>&1 || status=$?
    case $status in
      0) result=same ;;
      1) result=differs ;;
      *) result=unknown ;;
    esac
    if [[ $mode == check && $result != unknown ]]; then
      mv "$out" "$state_dir/nginx.diff"
      keep[nginx:checked]="$now $result"
    else
      [[ $mode == show && $result != same ]] && cat "$out"
      rm -f "$out"
    fi
  fi
  case $result in
    same) report nginx ok 1 "The nginx site installed on this server is what nginx/heynaija.conf.template renders." ;;
    differs) report nginx bad 1 "The nginx site installed on this server is not what nginx/heynaija.conf.template renders. Deploys never install it: install it with install-nginx.sh, from an account with sudo. The difference is at the end of this email." ;;
    *) return 0 ;;
  esac
  done_family[nginx]=1
}

if $docker_up; then check_services; fi
check_disks
if ! $worker_only; then
  if $docker_up; then
    check_postgres
    check_queues
    if [[ $mode == status ]]; then count_signups; fi
  fi
  check_backups
  if [[ -n ${SITE_ADDRESS:-} ]]; then check_nginx; fi
fi

mapfile -t keys < <(printf '%s\n' "${!level[@]}" | sort)

# --- The status file (--status) -------------------------------------------------------------

# For the status page (docs/adr/0042): what --show prints, with the numbers behind it, as
# JSON. The status container sends it on (docs/deployment/staging.md, "The status file").
# It holds no value from .env and nothing about any one member: only what Docker, the
# disks, Postgres and Redis say, and the files deploy.sh and the backups write.

# A JSON string. Sentences, names and paths are escaped; other control characters dropped.
json_str() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\t'/\\t}
  [[ $s == *[[:cntrl:]]* ]] && s=$(printf '%s' "$s" | tr -d '\000-\037\177')
  printf '"%s"' "$s"
}

write_status() {
  local tmp=$state_dir/status.json.tmp sep key svc st health code name image rest running=() line
  local cpu mem queue waited at commit alerted streak opened info='null' info_file=$state_dir/continuous-backup.json
  declare -A cpu_of=() mem_of=()
  # CPU (as cores) and memory (MiB) of this project's running containers only: on
  # staging, Docker also runs other projects'. docker stats takes about 2 seconds.
  while IFS='|' read -r svc st health code name image rest; do
    [[ $st == running && -n $name ]] && running+=("$name")
  done <<< "$ps_lines"
  if ((${#running[@]})); then
    while read -r name cpu mem; do
      [[ -n $name ]] || continue
      cpu_of[$name]=$cpu mem_of[$name]=$mem
    done < <(timeout -k 5 20 docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' "${running[@]}" 2> /dev/null |
      awk -F'|' '
        function mib(v,  n, u) {
          n = v + 0; u = v; sub(/^[0-9.]+/, "", u)
          if (v !~ /^[0-9.]+[A-Za-z]+$/) return "null"
          if (u == "B") return sprintf("%d", n / 1048576 + 0.5)
          if (u == "KiB") return sprintf("%d", n / 1024 + 0.5)
          if (u == "kB") return sprintf("%d", n * 1000 / 1048576 + 0.5)
          if (u == "MiB") return sprintf("%d", n + 0.5)
          if (u == "MB") return sprintf("%d", n * 1000000 / 1048576 + 0.5)
          if (u == "GiB") return sprintf("%d", n * 1024 + 0.5)
          if (u == "GB") return sprintf("%d", n * 1000000000 / 1048576 + 0.5)
          return "null"
        }
        {
          cpu = ($2 ~ /^[0-9.]+%$/) ? sprintf("%.2f", ($2 + 0) / 100) : "null"
          split($3, m, " / ")
          print $1, cpu, mib(m[1])
        }' || true)
  fi
  # The continuous backup's summary (`pgbackrest info --output=json`), as
  # continuous-backup.sh keeps it after each nightly run.
  if [[ -s $info_file ]] && (($(wc -c < "$info_file") < 262144)); then
    info=$(< "$info_file")
    [[ $info =~ ^[[:space:]]*\[ && $info =~ \][[:space:]]*$ ]] || info='null'
  fi

  {
    printf '{"version":1,"server":%s,"role":%s,"at":%s,"docker":%s,\n' "$(json_str "$server")" \
      "$(if $worker_only; then json_str video-worker; else json_str app; fi)" "$now" "$docker_up"

    # Every check --show prints: its level (ok, warn or bad), its sentence, its number.
    printf '"checks":['
    sep=''
    for key in "${keys[@]}"; do
      printf '%s\n{"key":%s,"level":%s,"text":%s,"value":%s}' "$sep" "$(json_str "$key")" \
        "$(json_str "${level[$key]}")" "$(json_str "${text[$key]}")" "${value[$key]:-null}"
      sep=','
    done

    printf '],\n"services":['
    sep=''
    while IFS='|' read -r svc st health code name image rest; do
      [[ -n $svc ]] || continue
      [[ $code =~ ^-?[0-9]+$ ]] || code=null
      [[ -n $name ]] || name=-
      printf '%s\n{"service":%s,"state":%s,"health":%s,"exitCode":%s,"image":%s,"cpu":%s,"memMiB":%s}' "$sep" \
        "$(json_str "$svc")" "$(json_str "$st")" "$(json_str "$health")" "$code" "$(json_str "${image##*/}")" \
        "${cpu_of[$name]:-null}" "${mem_of[$name]:-null}"
      sep=','
    done <<< "$ps_lines"

    # Each queue's oldest waiting job, in seconds; a paused queue's jobs are meant to wait.
    printf '],\n"queues":['
    sep=''
    for line in "${queue_rows[@]}"; do
      read -r queue waited <<< "$line"
      if [[ $waited == paused ]]; then
        printf '%s\n{"name":%s,"paused":true,"waitedS":null}' "$sep" "$(json_str "$queue")"
      else
        printf '%s\n{"name":%s,"paused":false,"waitedS":%s}' "$sep" "$(json_str "$queue")" "$waited"
      fi
      sep=','
    done

    # The last five releases deploy.sh wrote, newest last.
    printf '],\n"releases":['
    sep=''
    if [[ -f releases.log ]]; then
      while read -r at commit; do
        [[ $at =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ && $commit =~ ^[0-9a-f]{7,40}$ ]] || continue
        printf '%s\n{"at":"%s","commit":"%s"}' "$sep" "$at" "$commit"
        sep=','
      done < <(tail -n 5 releases.log)
    fi

    # The problems emailed and not over yet, as the last check left them.
    printf '],\n"openProblems":['
    sep=''
    for key in $(printf '%s\n' "${!state[@]}" | sed -n 's/^alert://p' | sort); do
      read -r alerted streak opened <<< "${state[alert:$key]}"
      [[ $alerted == 1 ]] || continue
      printf '%s\n{"key":%s,"since":%s,"text":%s}' "$sep" "$(json_str "$key")" "$(epoch_or_null "${opened:-}")" \
        "$(json_str "${state[msg:$key]:-}")"
      sep=','
    done

    printf '],\n"signups":%s,\n"continuousBackup":%s,\n"tookS":%s}\n' "$signups" "$info" "$SECONDS"
  } > "$tmp"
  mv "$tmp" "$state_dir/status.json"
}

if [[ $mode == status ]]; then
  write_status
  exit 0
fi

if [[ $mode == show ]]; then
  echo "HeyNaija $server ($(hostname)), $(at "$now"):"
  for key in "${keys[@]}"; do printf '%-5s %-24s %s\n' "${level[$key]}" "$key" "${text[$key]}"; done
  open=()
  for key in "${!state[@]}"; do [[ $key == alert:* && ${state[$key]} == 1* ]] && open+=("${key#alert:}"); done
  echo "Emailed as a problem and not yet over: ${open[*]:-none}"
  exit 0
fi

# --- What changed ------------------------------------------------------------------------

started=() ended=() ongoing=()
for key in "${keys[@]}"; do
  # Alerts remembered before the time was kept have none.
  read -r alerted streak opened <<< "${state[alert:$key]:-0 0}"
  [[ $alerted =~ ^[01]$ && $streak =~ ^[0-9]+$ ]] || alerted=0 streak=0
  [[ ${opened:-} =~ ^[0-9]+$ ]] || opened=''
  need=${needs[$key]}
  if ((alerted)); then
    if [[ ${level[$key]} == ok ]]; then streak=$((streak + 1)); else streak=0; fi
    if ((streak >= need)); then ended+=("$key") alerted=0 streak=0 opened=''; else ongoing+=("$key"); fi
  else
    opened=''
    if [[ ${level[$key]} == bad ]]; then streak=$((streak + 1)); else streak=0; fi
    if ((streak >= need)); then started+=("$key") alerted=1 streak=0 opened=$now; fi
  fi
  if ((alerted || streak)); then keep[alert:$key]="$alerted $streak${opened:+ $opened}"; else unset 'keep[alert:$key]'; fi
  if ((alerted)); then keep[msg:$key]=${text[$key]}; else unset 'keep[msg:$key]'; fi
done
# Alerts this check did not measure: forgotten if what they were about is gone, kept
# (and listed as still open) if the check could not look.
for entry in "${!state[@]}"; do
  [[ $entry == alert:* ]] || continue
  key=${entry#alert:}
  [[ -n ${level[$key]:-} ]] && continue
  if [[ -n ${done_family[${key%%:*}]:-} ]]; then
    unset 'keep[alert:$key]' 'keep[msg:$key]'
  elif [[ ${state[$entry]} == 1* ]]; then
    ongoing+=("$key")
  fi
done

save_state() {
  local tmp=$state_file.tmp key
  for key in "${!keep[@]}"; do printf '%s %s\n' "$key" "${keep[$key]}"; done | sort > "$tmp"
  mv "$tmp" "$state_file"
}

status=0
if ((${#started[@]} + ${#ended[@]})); then
  plural() { if (($1 == 1)); then echo "$1 $2"; else echo "$1 $3"; fi; }
  parts=()
  ((${#started[@]})) && parts+=("$(plural ${#started[@]} 'new problem' 'new problems')")
  ((${#ended[@]})) && parts+=("${#ended[@]} cleared")
  subject="HeyNaija $server: $(IFS=,; echo "${parts[*]}" | sed 's/,/, /g')"
  ((${#ongoing[@]})) || ((${#started[@]})) || subject+=", nothing else open"

  body=$(mktemp)
  trap 'rm -f "$body"' EXIT
  {
    echo "HeyNaija's health check on $server ($(hostname)) found this at $(at "$now")."
    if ((${#started[@]})); then
      printf '\nNew problems:\n'
      for key in "${started[@]}"; do echo "- ${text[$key]}"; done
    fi
    if ((${#ended[@]})); then
      printf '\nCleared:\n'
      for key in "${ended[@]}"; do echo "- ${text[$key]}"; done
    fi
    if ((${#ongoing[@]})); then
      printf '\nStill open:\n'
      for key in "${ongoing[@]}"; do echo "- ${text[$key]:-${state[msg:$key]:-$key}}"; done
    fi
    printf '\nWhat to do about each: docs/deployment/staging.md, "Health checks and alerts".\n'
    printf 'To see every number now, on the server: cd /srv/heynaija/infra/deploy && ./health-check.sh --show\n'
    if [[ " ${started[*]} " == *" nginx "* && -s $state_dir/nginx.diff ]]; then
      printf '\nThe difference, installed site first:\n\n'
      head -n 80 "$state_dir/nginx.diff" | sed 's/^/    /'
    fi
  } > "$body"

  sent=0
  send_mail "$subject" "$body" || sent=$?
  rm -f "$state_dir/mail.txt" "$state_dir/mail.err"
  if ((sent == 0)); then
    echo "$(stamp): emailed \"$subject\": ${started[*]} ${ended[*]}"
    save_state
  else
    # Not remembered as sent, so the next check tries again.
    echo "$(stamp): could not email \"$subject\"; the next check tries again"
    for key in "${started[@]}"; do
      keep[alert:$key]=${state[alert:$key]:-0 0}
      unset 'keep[msg:$key]'
    done
    for key in "${ended[@]}"; do
      keep[alert:$key]=${state[alert:$key]}
      keep[msg:$key]=${state[msg:$key]:-}
    done
    save_state
    status=1
  fi
else
  save_state
fi

# Tell a monitoring service this check ran; if the pings stop (the server, cron or the
# email are down), it tells a person. Not after an email that could not be sent.
if ((status == 0)) && [[ -n ${HEALTH_PING_URL:-} ]]; then
  curl -fsS -m 10 --retry 2 -o /dev/null "$HEALTH_PING_URL" || echo "$(stamp): could not ping HEALTH_PING_URL"
fi
exit "$status"
