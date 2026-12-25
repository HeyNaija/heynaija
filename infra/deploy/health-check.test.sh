#!/usr/bin/env bash
# health-check.sh on a pretend server: Docker, df and the clock are stood in for, and
# two small SMTP servers (Python) stand in for the main and the backup mail accounts,
# so the real curl sends real email. The queue script's Lua is tested against real
# BullMQ in apps/api/src/jobs/health-check-queues.test.ts. Needs bash 4+, python3,
# curl, flock, envsubst (gettext-base) and jq: Linux, as on the servers.
set -euo pipefail
# No `| grep -q` in this file. grep -q stops reading at its first match; the command
# before it can then fail on its next write ("Broken pipe"), and under pipefail that
# fails the whole check now and then. `| grep ... > /dev/null` reads everything.
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
test_dir=$(mktemp -d)
pids=()
trap 'kill "${pids[@]}" 2> /dev/null || true; rm -rf "$test_dir"' EXIT
export TEST_DIR=$test_dir EVENTS=$test_dir/events
deploy=$test_dir/deploy
mkdir -p "$test_dir/bin" "$deploy/nginx"
cp "$repo_root/infra/deploy/health-check.sh" "$repo_root/infra/deploy/nginx-check.sh" \
  "$repo_root/infra/deploy/render-nginx.sh" "$deploy/"
cp "$repo_root/infra/deploy/nginx/heynaija.conf.template" "$deploy/nginx/"
: > "$EVENTS"

fail() { echo "FAIL: $*" >&2; exit 1; }

# --- Stand-ins ---------------------------------------------------------------------

# Docker answers from files in the test folder: ps (compose ps lines), pg (the psql
# row), signups (the psql row of the members count), queues (one line per queue, as health-check.sh's Lua script returns them),
# stats (docker stats lines).
# With READS_INPUT set, `compose exec` first reads its input to the end, as the real
# one passes on what is typed.
cat > "$test_dir/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf 'docker %s\n' "$*" >> "$EVENTS"
case "$*" in
  'compose exec '*) [[ -z ${READS_INPUT:-} ]] || cat > /dev/null ;;&
  'info --format {{.ServerVersion}}') [[ -z ${DOCKER_DOWN:-} ]] && echo 27.3.1 ;;
  'info --format {{.DockerRootDir}}') [[ -z ${DOCKER_DOWN:-} ]] && echo /var/lib/docker ;;
  'compose config --services') printf '%s\n' ${SERVICES:-web api kratos postgres redis migrate kratos-migrate} ;;
  'compose ps --all --format '*) cat "$TEST_DIR/ps" ;;
  'compose exec -T postgres psql '*'from members'*) [[ -z ${PG_FAILS:-}${SIGNUPS_FAIL:-} ]] && cat "$TEST_DIR/signups" ;;
  'compose exec -T postgres psql '*) [[ -z ${PG_FAILS:-} ]] && cat "$TEST_DIR/pg" ;;
  'compose exec -T redis sh -c '*--scan*) awk '{ print "bull:" $1 ":meta" }' "$TEST_DIR/queues" ;;
  'compose exec -T redis sh -c '*EVAL*) cat "$TEST_DIR/queues" ;;
  'stats --no-stream --format '*) cat "$TEST_DIR/stats" ;;
  *) echo "Unexpected Docker call: $*" >&2; exit 1 ;;
esac
SH
# df -P: every path is on the disk at /, as full as the file says, or /srv when asked.
cat > "$test_dir/bin/df" <<'SH'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'
cat "$TEST_DIR/df"
SH
# The clock: FAKE_NOW for `date +%s`, the real date for the rest.
real_date=$(command -v date)
printf '#!/usr/bin/env bash\nif [[ $* == +%%s && -n ${FAKE_NOW:-} ]]; then echo "$FAKE_NOW"; else exec %s "$@"; fi\n' "$real_date" > "$test_dir/bin/date"
# curl: the real one for email; Cloudflare's address lists for render-nginx.sh; anything
# else (HEALTH_PING_URL) is written down.
real_curl=$(command -v curl)
cat > "$test_dir/bin/curl" <<SH
#!/usr/bin/env bash
case "\$*" in
  *--mail-from*) exec $real_curl "\$@" ;;
  *cloudflare.com/ips-v4*) echo cloudflare >> "\$EVENTS"; for i in \$(seq 1 12); do echo "10.\$i.0.0/16"; done ;;
  *cloudflare.com/ips-v6*) echo '2400:cb00::/32' ;;
  *) printf 'curl %s\n' "\$*" >> "\$EVENTS" ;;
esac
SH
chmod +x "$test_dir/bin/"*
export PATH="$test_dir/bin:$PATH"

# Two mail servers. Each writes every email it takes to <dir>/mail-<n>.txt, after
# X-Test- lines with the login and the recipients it was given. A file `mode` in its
# folder makes it refuse: `auth` the login, `all` every message.
cat > "$test_dir/smtp.py" <<'PY'
import base64, os, socketserver, sys
folder = sys.argv[1]
class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        def say(line): self.wfile.write((line + '\r\n').encode())
        mode_file = os.path.join(folder, 'mode')
        mode = open(mode_file).read().strip() if os.path.exists(mode_file) else ''
        say('220 test ESMTP')
        user = password = sender = ''
        rcpts = []
        while True:
            raw = self.rfile.readline()
            if not raw: return
            line = raw.decode().rstrip('\r\n')
            word = line.upper()
            if word.startswith(('EHLO', 'HELO')):
                self.wfile.write(b'250-test\r\n250-AUTH PLAIN\r\n250 OK\r\n')
            elif word.startswith('AUTH PLAIN'):
                parts = line.split(' ')
                if len(parts) < 3:
                    say('334 ')
                    parts.append(self.rfile.readline().decode().strip())
                _, user, password = base64.b64decode(parts[2]).decode().split('\0')
                say('535 5.7.8 Authentication failed' if mode == 'auth' else '235 2.7.0 OK')
            elif word.startswith('MAIL FROM'):
                sender = line[10:]
                say('550 5.7.1 Refused' if mode == 'all' else '250 OK')
            elif word.startswith('RCPT TO'):
                rcpts.append(line[8:]); say('250 OK')
            elif word == 'DATA':
                say('354 Go on')
                body = []
                while True:
                    part = self.rfile.readline().decode()
                    if part in ('.\r\n', '.\n', ''): break
                    body.append(part[1:] if part.startswith('..') else part)
                n = len([f for f in os.listdir(folder) if f.startswith('mail-')]) + 1
                with open(os.path.join(folder, 'mail-%d.txt' % n), 'w') as out:
                    out.write('X-Test-User: %s\nX-Test-Password: %s\nX-Test-From: %s\nX-Test-Rcpt: %s\n' % (user, password, sender, ' '.join(rcpts)))
                    out.write(''.join(body).replace('\r\n', '\n'))
                say('250 OK queued')
            elif word == 'QUIT':
                say('221 Bye'); return
            else:
                say('250 OK')
server = socketserver.ThreadingTCPServer(('127.0.0.1', 0), Handler)
open(os.path.join(folder, 'port'), 'w').write(str(server.server_address[1]))
server.serve_forever()
PY
for account in main backup; do
  mkdir -p "$test_dir/$account"
  python3 "$test_dir/smtp.py" "$test_dir/$account" &
  pids+=($!)
done
for account in main backup; do
  for _ in $(seq 50); do [[ -s $test_dir/$account/port ]] && break; sleep 0.1; done
  [[ -s $test_dir/$account/port ]] || fail "the $account mail server did not start"
done
main_port=$(< "$test_dir/main/port")
backup_port=$(< "$test_dir/backup/port")

# --- Helpers --------------------------------------------------------------------------

t0=1796000000 # a Monday, 30 November 2026
healthy_ps='web|running|healthy|0
api|running|healthy|0
kratos|running|healthy|0
postgres|running|healthy|0
redis|running|healthy|0
migrate|exited||0
kratos-migrate|exited||0'

# A fresh server: everything fine, and the .env given (on top of the usual settings).
server() {
  rm -rf "$deploy/.health-state" "$test_dir"/main/mail-* "$test_dir"/backup/mail-* "$test_dir"/main/mode "$test_dir"/backup/mode
  : > "$EVENTS"
  {
    echo COMPOSE_PROJECT_NAME=heynaija-test
    echo ALERT_EMAIL=owner@example.com
    echo SMTP_FROM_ADDRESS=no-reply@mail.example.com
    echo SMTP_FROM_NAME=HeyNaija
    # A password with characters that must be URL-encoded: / and @.
    echo "SMTP_CONNECTION_URI=smtp://resend:p%2Fss%40word@127.0.0.1:$main_port/?skip_ssl_verify=true"
    echo "SMTP_BACKUP_CONNECTION_URI=smtp://zepto:backup-key@127.0.0.1:$backup_port/"
    echo HEALTH_PING_URL=https://ping.example.com/check
    printf '%s\n' "$@"
  } > "$deploy/.env"
  printf '%s\n' "$healthy_ps" > "$test_dir/ps"
  echo "12 100 $t0 0" > "$test_dir/pg"
  echo "1234 12 80 $((t0 - 300))" > "$test_dir/signups"
  : > "$test_dir/queues"
  echo '/dev/sda1 100 50 50 50% /' > "$test_dir/df"
  unset DOCKER_DOWN PG_FAILS SIGNUPS_FAIL SERVICES
}
# check <minutes after t0> [arguments]: one run of health-check.sh.
check() { FAKE_NOW=$((t0 + $1 * 60)) bash "$deploy/health-check.sh" "${@:2}"; }
mails() { find "$test_dir/$1" -name 'mail-*' | wc -l | tr -d ' '; }
mail() { cat "$test_dir/${2:-main}/mail-$1.txt"; }
expect_mails() { # expect_mails <main> [backup]
  [[ $(mails main) == "$1" ]] || fail "expected $1 emails through the main account, got $(mails main)"
  [[ $(mails backup) == "${2:-0}" ]] || fail "expected ${2:-0} emails through the backup, got $(mails backup)"
}
expect_in() { # expect_in <n> <text>...: email n through the main account says each text
  local n=$1 text
  shift
  for text in "$@"; do mail "$n" | grep -F -- "$text" > /dev/null || { mail "$n" >&2; fail "email $n does not say: $text"; }; done
}

# --- A service stops, and comes back ----------------------------------------------------

server
check 0 > /dev/null
check 5 > /dev/null
expect_mails 0
[[ $(grep -c 'curl -fsS -m 10 --retry 2 -o /dev/null https://ping.example.com/check' "$EVENTS") == 2 ]] || fail "HEALTH_PING_URL was not pinged after each check"
[[ ! -s $deploy/.health-state/alerts ]] || fail "a healthy server left alerts behind: $(cat "$deploy/.health-state/alerts")"

sed -i 's/^web|running|healthy|0$/web|exited||137/' "$test_dir/ps"
check 10 > /dev/null
expect_mails 0 # once is not enough: it may be a deploy
out=$(check 15)
expect_mails 1
[[ $out == *'emailed "HeyNaija test: 1 new problem"'* ]] || fail "the log does not say what was emailed: $out"
expect_in 1 'X-Test-User: resend' 'X-Test-Password: p/ss@word' 'X-Test-Rcpt: <owner@example.com>' \
  'Subject: HeyNaija test: 1 new problem' 'From: HeyNaija <no-reply@mail.example.com>' 'Auto-Submitted: auto-generated' \
  'New problems:' '- The web service is stopped (exited, exit code 137).' '30 November 2026, '
check 20 > /dev/null
check 25 > /dev/null
expect_mails 1 # nothing new while it stays stopped

printf '%s\n' "$healthy_ps" > "$test_dir/ps"
check 30 > /dev/null
expect_mails 1 # back once is not enough either
check 35 > /dev/null
expect_mails 2
expect_in 2 'Subject: HeyNaija test: 1 cleared, nothing else open' 'Cleared:' '- The web service is running and healthy.'
[[ ! -s $deploy/.health-state/alerts ]] || fail "alerts left after everything cleared: $(cat "$deploy/.health-state/alerts")"
echo "PASS: a stopped service, emailed once when it stops and once when it is back"

# A blip (one check) sends nothing.
sed -i 's/^api|running|healthy|0$/api|running|unhealthy|0/' "$test_dir/ps"
check 40 > /dev/null
printf '%s\n' "$healthy_ps" > "$test_dir/ps"
check 45 > /dev/null
check 50 > /dev/null
expect_mails 2
echo "PASS: one bad check sends nothing"

# --- Unhealthy, restarting, missing; several problems in one email ------------------------

server
export SERVICES='web api kratos postgres redis video-worker migrate kratos-migrate'
sed -i 's/^kratos|running|healthy|0$/kratos|running|unhealthy|0/; s/^redis|running|healthy|0$/redis|restarting||1/' "$test_dir/ps"
check 0 > /dev/null
check 5 > /dev/null
expect_mails 1
expect_in 1 'Subject: HeyNaija test: 3 new problems' \
  '- The kratos service is unhealthy: it runs, but its health check keeps failing.' \
  '- The redis service keeps stopping and starting again. It last stopped with exit code 1.' \
  '- The video-worker service is not running: it has no container.'
# One comes back: the others are listed as still open.
sed -i 's/^kratos|running|unhealthy|0$/kratos|running|healthy|0/' "$test_dir/ps"
check 10 > /dev/null
check 15 > /dev/null
expect_mails 2
expect_in 2 'Subject: HeyNaija test: 1 cleared' 'Still open:' '- The redis service keeps stopping' '- The video-worker service is not running'
mail 2 | grep 'nothing else open' > /dev/null && fail "the subject says nothing else is open while two are"
# The video worker is taken out of compose.yml (its profile turned off): forgotten, no email.
export SERVICES='web api kratos postgres redis migrate kratos-migrate'
check 20 > /dev/null
check 25 > /dev/null
expect_mails 2
grep -q 'video-worker' "$deploy/.health-state/alerts" && fail "a service no longer in compose.yml is still remembered"
echo "PASS: unhealthy, restarting and missing services in one email; a removed service is forgotten"

# --- Docker does not answer -----------------------------------------------------------------

server
sed -i 's/^web|running|healthy|0$/web|exited||137/' "$test_dir/ps"
check 0 > /dev/null
check 5 > /dev/null
export DOCKER_DOWN=1
check 10 > /dev/null
: > "$EVENTS"
check 15 > /dev/null
expect_mails 2
expect_in 2 '- Docker does not answer, so the services, the database and the queues could not be checked.' \
  'Still open:' '- The web service is stopped (exited, exit code 137).'
grep -q 'compose' "$EVENTS" && fail "it asked compose while Docker was down"
echo "PASS: Docker down: emailed, and what it could not check stays open"

# --- Disks: over 75%, fine again only under 60% ---------------------------------------------

server
printf '/dev/sda1 100 80 20 80%% /\n/dev/sdb1 100 40 60 40%% /srv\n' > "$test_dir/df"
check 0 > /dev/null
check 5 > /dev/null
expect_mails 1
expect_in 1 '- The disk at / is 80% full. The limit is 75%.'
mail 1 | grep 'disk at /srv' > /dev/null && fail "a disk under its limit was emailed"
printf '/dev/sda1 100 70 30 70%% /\n' > "$test_dir/df"
for minute in 10 15 20; do check "$minute" > /dev/null; done
expect_mails 1 # 70% is under the limit but not yet back under 60%
FAKE_NOW=$((t0 + 20 * 60)) bash "$deploy/health-check.sh" --show | grep -F 'The disk at / is 70% full: under the limit of 75%, but not yet back under 60%.' > /dev/null \
  || fail "--show does not explain a disk between its two limits"
printf '/dev/sda1 100 55 45 55%% /\n' > "$test_dir/df"
check 25 > /dev/null
check 30 > /dev/null
expect_mails 2
expect_in 2 '- The disk at / is 55% full.'
echo "PASS: a disk over 75% is emailed, and cleared only under 60%"

# --- Database connections and the continuous backup's WAL -----------------------------------

server CONTINUOUS_BACKUP_BUCKET=heynaija-backups
echo "85 100 $((t0 - 600)) $((t0 - 60))" > "$test_dir/pg"
mkdir -p "$deploy/.health-state" && echo "$t0" > "$deploy/.health-state/continuous-backup"
check 0 > /dev/null
check 5 > /dev/null
expect_mails 1
expect_in 1 'Subject: HeyNaija test: 2 new problems' '- 85 of 100 database connections are in use. The limit is 80.' \
  '- Postgres cannot send its changes to the continuous backup. Its last try failed at 30 November 2026,'
echo "30 100 $((t0 + 600)) $((t0 - 60))" > "$test_dir/pg"
check 10 > /dev/null
check 15 > /dev/null
expect_mails 2
expect_in 2 '- 30 of 100 database connections are in use.' '- Postgres is sending its changes to the continuous backup: the last went at'
# Postgres does not answer: nothing changes, nothing is emailed.
export PG_FAILS=1
check 20 > /dev/null
check 25 > /dev/null
expect_mails 2
unset PG_FAILS
# Without continuous backup set up, WAL is let go and is not checked.
server
echo "12 100 0 $t0" > "$test_dir/pg"
check 0 > /dev/null
check 5 > /dev/null
expect_mails 0
echo "PASS: database connections over 80%, and WAL that cannot be sent"

# --- Queues -------------------------------------------------------------------------------

server
now_ms() { echo $(((t0 + $1 * 60) * 1000)); }
# What Redis says at a given minute: the email queue's next job is the one given (`-`
# for none), sign-in codes flow, the highlights job is due later, and the paused keke
# queue has an old job waiting.
queues_at() { # queues_at <minutes> <the email queue's next job>
  {
    if [[ $2 == - ]]; then echo "email - - - 0"; else echo "email $2 $(($(now_ms 0) - 5000)) - 0"; fi
    echo "sign-in-mail 31 $(($(now_ms "$1") - 2000)) - 0"
    echo "highlights - - $(($(now_ms "$1") + 3600000)) 0"
    echo "keke 4 1 - 1"
  } > "$test_dir/queues"
}
for minute in 0 5 10 15; do queues_at "$minute" 7; check "$minute" > /dev/null; done
expect_mails 0 # seen for 15 minutes: over the limit once
queues_at 20 7
check 20 > /dev/null
expect_mails 1
expect_in 1 'Subject: HeyNaija test: 1 new problem' '- A job in the email queue has waited 20 minutes to start. The limit is 10 minutes.'
mail 1 | grep keke > /dev/null && fail "a paused queue was emailed"
# A worker takes it, and the next one straight after: nothing waits.
queues_at 25 -
check 25 > /dev/null
queues_at 30 -
check 30 > /dev/null
expect_mails 2
expect_in 2 '- No job in the email queue has waited more than a minute.'
grep -q 'head:email' "$deploy/.health-state/alerts" && fail "a job no longer in line is still remembered"

# Sign-in codes: the time since a code was asked for, from the job itself.
server
echo "sign-in-mail 40 $(($(now_ms 0) - 90000)) - 0" > "$test_dir/queues"
check 0 > /dev/null
echo "sign-in-mail 40 $(($(now_ms 0) - 90000)) - 0" > "$test_dir/queues"
check 1 > /dev/null
expect_mails 1
expect_in 1 '- A sign-in code has waited 2 minutes to be sent. The limit is 60 seconds.'

# A delayed job past its time, with no worker to start it.
server
echo "account - - $(($(now_ms 0) - 11 * 60000)) 0" > "$test_dir/queues"
check 0 > /dev/null
check 5 > /dev/null
expect_mails 1
expect_in 1 '- A job in the account queue has waited 16 minutes to start. The limit is 10 minutes.'
# The queue is gone (obliterated): forgotten without an email.
: > "$test_dir/queues"
check 10 > /dev/null
check 15 > /dev/null
expect_mails 1
grep -q 'account' "$deploy/.health-state/alerts" && fail "a queue no longer in Redis is still remembered"
echo "PASS: queues: a job stuck in line, slow sign-in codes, an overdue delayed job; paused queues left alone"

# --- Backups -------------------------------------------------------------------------------

server BACKUP_DESTINATION=r2backup:heynaija-backups/test
mkdir -p "$deploy/.health-state"
echo $((t0 - 29 * 3600)) > "$deploy/.health-state/nightly-backup"
check 0 > /dev/null
expect_mails 0
check 120 > /dev/null # 31 hours old
expect_mails 1
expect_in 1 '- The last nightly backup (backup.sh) finished 31 hours ago, at 28 November 2026, 20:53 WAT. The limit is 30 hours.'
echo $((t0 + 125 * 60)) > "$deploy/.health-state/nightly-backup"
check 130 > /dev/null
expect_mails 2
expect_in 2 '- The last nightly backup (backup.sh) finished 5 minutes ago' 'nothing else open'
# None has ever finished here: counted from when the check first looked.
server BACKUP_DESTINATION=r2backup:heynaija-backups/test CONTINUOUS_BACKUP_BUCKET=heynaija-backups
mkdir -p "$deploy/.health-state" && echo "$t0" > "$deploy/.health-state/nightly-backup"
check 0 > /dev/null
echo "$((t0 + 30 * 3600))" > "$deploy/.health-state/nightly-backup"
check $((31 * 60)) > /dev/null
expect_mails 1
expect_in 1 '- No nightly backup of the continuous backup (continuous-backup.sh) has finished in the 31 hours since this check started watching. The limit is 30 hours.'
mail 1 | grep 'backup.sh) finished' > /dev/null && fail "a recent nightly backup was emailed"
echo "PASS: backups over 30 hours old, or never seen to finish"

# --- nginx ------------------------------------------------------------------------------

server SITE_ADDRESS=test.heynaija.ng MEDIA_ORIGIN=https://media-test.heynaija.ng NGINX_CERT=/c.pem \
  NGINX_CERT_KEY=/k.pem NGINX_CLIENT_CA=/ca.pem "NGINX_SITE_FILE=$test_dir/installed.conf"
(cd "$deploy" && bash render-nginx.sh > "$test_dir/installed.conf")
(cd "$deploy" && bash nginx-check.sh) || fail "nginx-check.sh says a freshly installed site differs"
check 0 > /dev/null
[[ $(grep -c cloudflare "$EVENTS") == 3 ]] || fail "the check did not render the template"
# Someone changes the template; the check is hourly.
sed -i 's/^limit_req_zone /limit_req_zone  /' "$deploy/nginx/heynaija.conf.template"
check 30 > /dev/null
expect_mails 0
[[ $(grep -c cloudflare "$EVENTS") == 3 ]] || fail "nginx-check.sh ran again within the hour"
check 60 > /dev/null
expect_mails 1
expect_in 1 '- The nginx site installed on this server is not what nginx/heynaija.conf.template renders.' \
  'The difference, installed site first:' '    +limit_req_zone  $heynaija_kratos_submit_key'
# Installed: cleared at the next hourly look.
(cd "$deploy" && bash render-nginx.sh > "$test_dir/installed.conf")
check 120 > /dev/null
expect_mails 2
expect_in 2 '- The nginx site installed on this server is what nginx/heynaija.conf.template renders.'
# Not installed at all.
rm "$test_dir/installed.conf"
set +e
(cd "$deploy" && bash nginx-check.sh) > "$test_dir/nginx.out"
status=$?
set -e
[[ $status == 1 ]] && grep -q "No nginx site is installed at $test_dir/installed.conf" "$test_dir/nginx.out" \
  || fail "nginx-check.sh with nothing installed: $status, $(cat "$test_dir/nginx.out")"
# The template cannot be rendered (Cloudflare unreachable): it cannot tell.
sed -i '/ips-v4/s/echo cloudflare >> "$EVENTS";/exit 7;/' "$test_dir/bin/curl"
set +e
(cd "$deploy" && bash nginx-check.sh) > /dev/null 2>&1
status=$?
set -e
[[ $status == 2 ]] || fail "nginx-check.sh without Cloudflare's addresses exited $status, not 2"
check 180 > /dev/null
expect_mails 2 # it cannot tell: nothing changes
cp "$repo_root/infra/deploy/nginx/heynaija.conf.template" "$deploy/nginx/"
sed -i 's/exit 7;/echo cloudflare >> "$EVENTS";/' "$test_dir/bin/curl"
echo "PASS: nginx: a site that is not the template's is emailed with the difference, hourly"

# --- Mail: the backup account, failures, the test email -------------------------------------

server
echo auth > "$test_dir/main/mode"
sed -i 's/^web|running|healthy|0$/web|exited||0/' "$test_dir/ps"
check 0 > /dev/null
out=$(check 5)
expect_mails 0 1
[[ $out == *'sending through SMTP_CONNECTION_URI failed'* && $out == *'the main mail account failed; sent through SMTP_BACKUP_CONNECTION_URI'* ]] \
  || fail "the log does not say the backup sent it: $out"
grep -q 'p%2Fss\|p/ss' <<< "$out" && fail "the log shows the main account's password: $out"
grep -Fq 'X-Test-User: zepto' "$test_dir/backup/mail-1.txt" || fail "the backup account did not log in"

# Neither account works: not remembered as sent, no ping, and the next check tries again.
server
echo all > "$test_dir/main/mode"
echo all > "$test_dir/backup/mode"
sed -i 's/^web|running|healthy|0$/web|exited||0/' "$test_dir/ps"
check 0 > /dev/null
: > "$EVENTS"
set +e
out=$(check 5)
status=$?
set -e
[[ $status == 1 && $out == *'could not email "HeyNaija test: 1 new problem"; the next check tries again'* ]] || fail "a failed email: $status, $out"
grep -q 'ping.example.com' "$EVENTS" && fail "pinged HEALTH_PING_URL although the email failed"
rm "$test_dir/main/mode" "$test_dir/backup/mode"
check 10 > /dev/null
expect_mails 1
expect_in 1 'Subject: HeyNaija test: 1 new problem'
check 15 > /dev/null
expect_mails 1

# Several addresses.
server ALERT_EMAIL=owner@example.com,second@example.com
out=$(check 0 --test-email)
[[ $out == 'Sent a test email to owner@example.com,second@example.com.' ]] || fail "--test-email said: $out"
expect_in 1 'X-Test-Rcpt: <owner@example.com> <second@example.com>' 'Subject: HeyNaija test: test email' 'This is a test from health-check.sh on test'

# No ALERT_EMAIL: it refuses to check, but --show works.
server
sed -i '/^ALERT_EMAIL=/d' "$deploy/.env"
if check 0 > /dev/null 2>&1; then fail "it checked with no ALERT_EMAIL"; fi
check 0 --show | grep '^ok    service:web' > /dev/null || fail "--show without ALERT_EMAIL"
echo "PASS: mail goes through the backup when the main account fails, and is tried again when both fail"

# --- --show, the lock, the video worker's server ---------------------------------------------

server
sed -i 's/^web|running|healthy|0$/web|exited||0/' "$test_dir/ps"
out=$(check 0 --show)
[[ $out == *'bad   service:web '* && $out == *'ok    disk:/ '* && $out == *'ok    db-connections '* ]] || fail "--show printed: $out"
[[ ! -e $deploy/.health-state/alerts ]] || fail "--show remembered something"
expect_mails 0

server
mkdir -p "$deploy/.health-state"
exec 8> "$deploy/.health-state/lock"
flock 8
[[ $(check 0) == *'the previous check is still running; skipped' ]] || fail "a second check ran alongside the first"
exec 8>&-

server DEPLOY_ROLE=video-worker COMPOSE_FILE=compose.worker.yml
export SERVICES=video-worker
echo 'video-worker|running|unhealthy|0' > "$test_dir/ps"
check 0 > /dev/null
check 5 > /dev/null
expect_mails 1
expect_in 1 '- The video-worker service is unhealthy'
grep -q 'postgres\|redis' "$EVENTS" && fail "the worker's server asked for Postgres or Redis"
unset SERVICES
echo "PASS: --show, one check at a time, and the video worker's own server"

# --- The status file (--status) ---------------------------------------------------------------

status_json=$deploy/.health-state/status.json
status_has() { # status_has <jq expression that must be true>
  jq -e "$1" "$status_json" > /dev/null || { cat "$status_json" >&2; fail "status.json is not right: $1"; }
}
# What compose ps gives with the container's name and image, as --status asks for them.
ps6() {
  cat << PS
web|${1:-running}|${2:-healthy}|${3:-0}|heynaija-test-web-1|ghcr.io/heynaija/heynaija-web:abc1234
api|running|healthy|0|heynaija-test-api-1|ghcr.io/heynaija/heynaija-api:abc1234
kratos|running|healthy|0|heynaija-test-kratos-1|ghcr.io/heynaija/heynaija-kratos:def5678
postgres|running|healthy|0|heynaija-test-postgres-1|ghcr.io/heynaija/heynaija-postgres:aaa1111
redis|running|healthy|0|heynaija-test-redis-1|redis:7-alpine
migrate|exited||0|heynaija-test-migrate-1|ghcr.io/heynaija/heynaija-api:abc1234
kratos-migrate|exited||0|heynaija-test-kratos-migrate-1|oryd/kratos:v26.2.0
PS
}

# Every secret in .env holds a marker; none may reach the status file.
markers=(POSTGRES_PASSWORD REDIS_PASSWORD KRATOS_SECRET_COOKIE KRATOS_SECRET_CIPHER CONTINUOUS_BACKUP_KEY_ID
  CONTINUOUS_BACKUP_SECRET CONTINUOUS_BACKUP_PASSPHRASE BACKUP_AGE_RECIPIENT STATUS_KEY STATUS_ACCESS_CLIENT_SECRET)
marker_env=()
for name in "${markers[@]}"; do marker_env+=("$name=marker-$name-7f3a"); done
server BACKUP_DESTINATION=r2backup:marker-destination-7f3a CONTINUOUS_BACKUP_BUCKET=marker-bucket-7f3a "${marker_env[@]}"
ps6 exited '' 137 > "$test_dir/ps"
cat > "$test_dir/stats" << 'STATS'
heynaija-test-api-1|101.00%|1.5GiB / 15.62GiB
heynaija-test-kratos-1|0.20%|40MiB / 15.62GiB
heynaija-test-postgres-1|3.00%|512000KiB / 15.62GiB
heynaija-test-redis-1|--|-- / --
STATS
# A disk whose path needs escaping in JSON.
printf '/dev/sda1 100 50 50 50%% /\n/dev/sdc1 100 10 90 10%% /mnt/we"ird\\path\n' > "$test_dir/df"
printf 'sign-in-mail 31 %s - 0\nkeke 4 1 - 1\n' $(((t0 + 6 * 60) * 1000 - 2000)) > "$test_dir/queues"
mkdir -p "$deploy/.health-state"
echo $((t0 - 3600)) > "$deploy/.health-state/nightly-backup"
echo $((t0 - 7200)) > "$deploy/.health-state/continuous-backup"
echo '[{"backup":[{"type":"full","timestamp":{"start":1796000000,"stop":1796000900}}],"name":"heynaija"}]' \
  > "$deploy/.health-state/continuous-backup.json"
c=0123456789abcdef0123456789abcdef0123456
{
  for n in 1 2 3; do echo "2026-12-0${n}T10:00:00Z ${c}${n}"; done
  echo "2026-12-04T10:00:00Z not-a-commit"
  for n in 5 6; do echo "2026-12-0${n}T10:00:00Z ${c}${n}"; done
} > "$deploy/releases.log"
# The web service stops and is emailed; it is still stopped when the status file is written.
check 0 > /dev/null
check 5 > /dev/null
expect_mails 1
grep -qx "alert:service:web 1 0 $((t0 + 300))" "$deploy/.health-state/alerts" \
  || fail "the alert does not remember when it was emailed: $(cat "$deploy/.health-state/alerts")"
cp "$deploy/.health-state/alerts" "$test_dir/alerts-before"
: > "$EVENTS"
out=$(check 6 --status)
[[ -z $out ]] || fail "--status printed: $out"
jq -e . "$status_json" > /dev/null || fail "status.json is not JSON: $(cat "$status_json")"
[[ ! -e $status_json.tmp ]] || fail "status.json.tmp was left behind"
expect_mails 1
cmp -s "$test_dir/alerts-before" "$deploy/.health-state/alerts" || fail "--status changed what the checks remember"
grep -q 'ping.example.com' "$EVENTS" && fail "--status pinged HEALTH_PING_URL"
for value in "${marker_env[@]#*=}" marker-destination-7f3a marker-bucket-7f3a 'p%2Fss%40word' backup-key ping.example.com; do
  grep -F -- "$value" "$status_json" > /dev/null && fail "status.json holds a value from .env: $value"
done
# Every check --show prints, at the same level.
diff <(check 6 --show | awk '$1 ~ /^(ok|warn|bad)$/ { print $1, $2 }' | sort) \
  <(jq -r '.checks[] | "\(.level) \(.key)"' "$status_json" | sort) || fail "--status and --show disagree"
status_has '.version == 1 and .server == "test" and .role == "app" and .docker == true'
status_has ".at == $((t0 + 360)) and (.tookS | type) == \"number\""
status_has '.checks[] | select(.key == "service:web") | .level == "bad" and .text == "The web service is stopped (exited, exit code 137)." and .value == null'
status_has '.checks[] | select(.key == "disk:/") | .value == {"percent": 50}'
status_has '.checks[] | select(.key == "disk:/mnt/we\"ird\\path") | .text == "The disk at /mnt/we\"ird\\path is 10% full."'
status_has '.checks[] | select(.key == "db-connections") | .value == {"inUse": 12, "max": 100}'
status_has ".checks[] | select(.key == \"wal\") | .value == {\"lastSentAt\": $t0, \"lastFailedAt\": null}"
status_has '.checks[] | select(.key == "queue:sign-in-mail") | .value == {"waitedS": 2}'
status_has ".checks[] | select(.key == \"backup-nightly\") | .value == {\"ageS\": $((3600 + 360)), \"finishedAt\": $((t0 - 3600))}"
status_has '.queues == [{"name": "sign-in-mail", "paused": false, "waitedS": 2}, {"name": "keke", "paused": true, "waitedS": null}]'
status_has '[.services[].service] == ["web", "api", "kratos", "postgres", "redis", "migrate", "kratos-migrate"]'
status_has '.services[] | select(.service == "web") | .state == "exited" and .exitCode == 137 and .image == "heynaija-web:abc1234" and .cpu == null'
status_has '.services[] | select(.service == "api") | .cpu == 1.01 and .memMiB == 1536 and .health == "healthy"'
status_has '.services[] | select(.service == "postgres") | .cpu == 0.03 and .memMiB == 500'
status_has '.services[] | select(.service == "redis") | .cpu == null and .memMiB == null and .image == "redis:7-alpine"'
status_has '.services[] | select(.service == "kratos-migrate") | .image == "kratos:v26.2.0"'
status_has "[.releases[].commit] == [\"${c}2\", \"${c}3\", \"${c}5\", \"${c}6\"] and .releases[-1].at == \"2026-12-06T10:00:00Z\""
status_has ".openProblems == [{\"key\": \"service:web\", \"since\": $((t0 + 300)), \"text\": \"The web service is stopped (exited, exit code 137).\"}]"
status_has '.continuousBackup[0].backup[0].type == "full"'
status_has ".signups == {\"total\": 1234, \"today\": 12, \"last7Days\": 80, \"lastAt\": $((t0 - 300))}"
# docker stats was asked about this project's running containers only.
grep '^docker stats ' "$EVENTS" | grep 'heynaija-test-api-1' | grep -v 'migrate\|heynaija-test-web-1' > /dev/null \
  || fail "docker stats was not asked about the running containers alone: $(grep '^docker stats' "$EVENTS")"
echo "PASS: --status writes every check, the services, queues, releases, open problems and backups as JSON, and nothing from .env"

# A summary that is not JSON is left out; no ALERT_EMAIL is needed; alerts from before
# the time was kept have none.
echo 'pgbackrest: error' > "$deploy/.health-state/continuous-backup.json"
sed -i '/^ALERT_EMAIL=/d' "$deploy/.env"
sed -i "s/^alert:service:web 1 0 .*/alert:service:web 1 0/" "$deploy/.health-state/alerts"
check 7 --status > /dev/null || fail "--status needs ALERT_EMAIL"
status_has '.continuousBackup == null'
status_has '.openProblems[0].since == null and .openProblems[0].key == "service:web"'
echo "ALERT_EMAIL=owner@example.com" >> "$deploy/.env"
ps6 > "$test_dir/ps"
: > "$test_dir/queues"
check 10 > /dev/null
check 15 > /dev/null
expect_mails 2
expect_in 2 'Subject: HeyNaija test: 1 cleared, nothing else open'
echo "PASS: --status without a summary or ALERT_EMAIL; an alert from before still clears"

# Sign-ups: only the status file counts them, and a count that fails or makes no sense is
# null, with every check still there.
server
ps6 > "$test_dir/ps"
: > "$test_dir/stats"
check 0 > /dev/null
check 0 --show > /dev/null
grep -q 'from members' "$EVENTS" && fail "a check counted the sign-ups"
echo '0 0 0 0' > "$test_dir/signups"
check 1 --status > /dev/null
status_has '.signups == {"total": 0, "today": 0, "last7Days": 0, "lastAt": null}'
export SIGNUPS_FAIL=1
check 2 --status > /dev/null || fail "--status failed because the sign-ups could not be counted"
unset SIGNUPS_FAIL
status_has '.signups == null and (.checks[] | select(.key == "db-connections") | .level == "ok")'
echo 'ERROR: relation' > "$test_dir/signups"
check 3 --status > /dev/null
status_has '.signups == null'
expect_mails 0
echo "PASS: --status counts the sign-ups, and does without when it cannot"

# One status file at a time, apart from the checks: a check running does not stop it.
server
ps6 > "$test_dir/ps"
: > "$test_dir/stats"
mkdir -p "$deploy/.health-state"
exec 8> "$deploy/.health-state/status.lock"
flock 8
[[ $(check 0 --status) == *'the previous status file is still being written; skipped' ]] || fail "two status runs ran together"
[[ ! -e $status_json ]] || fail "a skipped run wrote the status file"
exec 8>&-
exec 8> "$deploy/.health-state/lock"
flock 8
check 0 --status > /dev/null
[[ -s $status_json ]] || fail "a check running stopped the status file"
exec 8>&-
echo "PASS: --status runs one at a time, and alongside a check"

# nginx: the status file says what the hourly check found, without checking again.
server SITE_ADDRESS=test.heynaija.ng
mkdir -p "$deploy/.health-state"
echo "nginx:checked $t0 differs" > "$deploy/.health-state/alerts"
check 1 --status > /dev/null
grep -q cloudflare "$EVENTS" && fail "--status rendered the nginx template"
status_has '.checks[] | select(.key == "nginx") | .level == "bad"'
echo "nginx:checked $t0 same" > "$deploy/.health-state/alerts"
check 2 --status > /dev/null
status_has '.checks[] | select(.key == "nginx") | .level == "ok"'
echo "PASS: --status repeats the hourly nginx check's answer"

# Docker down, and the video worker's own server.
server
export DOCKER_DOWN=1
check 0 --status > /dev/null
unset DOCKER_DOWN
status_has '.docker == false and .services == [] and .queues == [] and .signups == null'
status_has '.checks[] | select(.key == "docker") | .level == "bad"'
server DEPLOY_ROLE=video-worker COMPOSE_FILE=compose.worker.yml
export SERVICES=video-worker
echo 'video-worker|running|healthy|0|heynaija-test-video-worker-1|ghcr.io/heynaija/heynaija-video-worker:abc1234' > "$test_dir/ps"
echo 'heynaija-test-video-worker-1|50.00%|300MiB / 3.8GiB' > "$test_dir/stats"
check 0 --status > /dev/null
unset SERVICES
status_has '.role == "video-worker" and ([.checks[].key] == ["disk:/", "docker", "service:video-worker"])'
status_has '.services == [{"service": "video-worker", "state": "running", "health": "healthy", "exitCode": 0, "image": "heynaija-video-worker:abc1234", "cpu": 0.5, "memMiB": 300}]'
grep -q 'postgres\|redis' "$EVENTS" && fail "--status on the worker's server asked for Postgres or Redis"
echo "PASS: --status with Docker down, and on the video worker's server"

# --- By hand, in a terminal ------------------------------------------------------------------

# On staging (6 December 2026), --show typed in a terminal never finished, and Ctrl-C did
# nothing. docker compose exec reads its input; under timeout, in a process group of its
# own, reading the terminal got it stopped by the system, for good. Here Docker's stand-in
# reads its input as the real one does, in a terminal (script) that stays open. At most
# 40 seconds: without the fix, this hangs until then.
server
echo 'email - - - 0' > "$test_dir/queues"
export READS_INPUT=1
start=$SECONDS
out=$(timeout -k 2 40 bash -c 'tail -f /dev/null | script -qec "$0" /dev/null' \
  "FAKE_NOW=$t0 bash $deploy/health-check.sh --show" < /dev/null | tr -d '\r') || true
unset READS_INPUT
((SECONDS - start < 20)) || fail "--show in a terminal did not finish within 20 seconds: $out"
[[ $out == *'ok    db-connections '* && $out == *'ok    queue:email '* ]] \
  || fail "--show in a terminal skipped the database or the queues: $out"
echo "PASS: by hand, in a terminal, it finishes and checks everything"

# --- The compose files ---------------------------------------------------------------------

# health-check.sh takes migrate and kratos-migrate as the only services that run once;
# every other one must be one that runs all the time.
for file in compose.yml compose.worker.yml; do
  awk '
    /^services:/ { in_services = 1; next }
    in_services && /^[a-z]/ { in_services = 0 }
    in_services && /^  [a-z][a-z-]*:$/ { service = $1; sub(/:$/, "", service) }
    in_services && /^    restart:/ { print service, $2 }
  ' "$repo_root/infra/deploy/$file"
done | sort -u > "$test_dir/restart"
grep -v -e '^migrate ' -e '^kratos-migrate ' "$test_dir/restart" | grep -v ' unless-stopped$' > /dev/null \
  && fail "a service that runs all the time is not restart: unless-stopped: $(cat "$test_dir/restart")"
grep -qx 'migrate "no"' "$test_dir/restart" && grep -qx 'kratos-migrate on-failure' "$test_dir/restart" \
  || fail "migrate and kratos-migrate are no longer the services that run once: $(cat "$test_dir/restart")"
# Every service that runs all the time has a health check.
for file in compose.yml compose.worker.yml; do
  awk '
    /^services:/ { in_services = 1; next }
    in_services && /^[a-z]/ { in_services = 0 }
    in_services && /^  [a-z][a-z-]*:$/ { service = $1; sub(/:$/, "", service); print service, "service" }
    in_services && /^    healthcheck:/ { print service, "healthcheck" }
  ' "$repo_root/infra/deploy/$file"
done | sort -u > "$test_dir/checks"
for service in $(awk '$2 == "service" { print $1 }' "$test_dir/checks"); do
  [[ $service == migrate || $service == kratos-migrate ]] && continue
  grep -qx "$service healthcheck" "$test_dir/checks" || fail "$service has no health check"
done
# The video worker's check is the same in both files.
worker_check() {
  awk '/^  video-worker:$/ { s = 1; next } s && /^  [a-z]/ { exit }
       s && /^    healthcheck:$/ { h = 1; next } h && /^      / { print; next } h { exit }' "$1"
}
[[ -n $(worker_check "$repo_root/infra/deploy/compose.worker.yml") ]] || fail "no video worker health check found"
diff <(worker_check "$repo_root/infra/deploy/compose.yml") <(worker_check "$repo_root/infra/deploy/compose.worker.yml") \
  || fail "the video worker's health check differs between compose.yml and compose.worker.yml"
# The status container (docs/adr/0042) is the same in both files, but for the proxy's
# volume: the video worker's server has no proxy.
status_service() {
  awk '/^  status:$/ { s = 1; print; next } s && /^ {0,2}[a-z#]/ { exit } s' "$1" | grep -v -e '^ *#' -e proxy-state
}
[[ $(status_service "$repo_root/infra/deploy/compose.yml" | wc -l) -gt 20 ]] || fail "no status service found in compose.yml"
diff <(status_service "$repo_root/infra/deploy/compose.yml") <(status_service "$repo_root/infra/deploy/compose.worker.yml") \
  || fail "the status service differs between compose.yml and compose.worker.yml"
echo "PASS: every service that runs all the time restarts and has a health check"

echo "All health-check tests passed."
