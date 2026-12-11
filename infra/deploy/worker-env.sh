#!/usr/bin/env bash
# Prints the .env for production's video worker on its own server (compose.worker.yml),
# made from this server's (production's) infra/deploy/.env: the settings the worker's
# compose file reads, copied as they are, plus what that server needs of its own.
# Nothing is written here. Send it straight to the other server, so the secrets in it
# never show on a screen (docs/deployment/production.md, section 7):
#   ssh heynaija@<production> /srv/heynaija/infra/deploy/worker-env.sh \
#     | ssh heynaija@<worker> 'umask 077 && cat > /srv/heynaija/infra/deploy/.env'
# An argument gives the worker's server's cores: 4 (an RS 1000) unless told otherwise,
# `worker-env.sh 8` on an RS 2000.
set -euo pipefail
cores=${1:-4}
[[ $cores =~ ^[1-9][0-9]?$ ]] || { echo "usage: worker-env.sh [cores]" >&2; exit 2; }
cd "$(dirname "$0")"
env_file=${WORKER_ENV_SOURCE:-.env}
[[ -r $env_file ]] || { echo "No $env_file here: run this on the production server." >&2; exit 1; }

# Set below for the worker's server, whatever production's .env says.
own=(COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES DEPLOY_ROLE DATABASE_TUNNEL_ADDRESS VIDEO_WORKER_CPUS VIDEO_WORKER_MEMORY HEALTH_PING_URL
  STATUS_KEY STATUS_ACCESS_CLIENT_ID STATUS_ACCESS_CLIENT_SECRET)

tunnel=$(sed -n 's/^DATABASE_TUNNEL_ADDRESS=//p' "$env_file" | tail -n 1)
ping=$(sed -n 's/^VIDEO_WORKER_HEALTH_PING_URL=//p' "$env_file" | tail -n 1)
# The status container's key and Access token (docs/adr/0042): the worker's server's
# own, kept on production under these names, as its health ping is.
status_key=$(sed -n 's/^VIDEO_WORKER_STATUS_KEY=//p' "$env_file" | tail -n 1)
status_id=$(sed -n 's/^VIDEO_WORKER_STATUS_ACCESS_CLIENT_ID=//p' "$env_file" | tail -n 1)
status_secret=$(sed -n 's/^VIDEO_WORKER_STATUS_ACCESS_CLIENT_SECRET=//p' "$env_file" | tail -n 1)
[[ -n $tunnel ]] || { echo "DATABASE_TUNNEL_ADDRESS is not set in $env_file: set up the tunnel first (production.md, section 7)." >&2; exit 1; }

cat <<HEAD
# Production's video worker on its own server (docs/deployment/production.md,
# section 7). Written by worker-env.sh from production's .env on $(date -u +%F).
# To change a shared setting (a password, a key, a limit), change it on production
# and run worker-env.sh again.
COMPOSE_PROJECT_NAME=heynaija-video-worker
COMPOSE_FILE=compose.worker.yml
DEPLOY_ROLE=video-worker
DATABASE_TUNNEL_ADDRESS=$tunnel
# The server's cores and the worker's memory (ADR 0021 section 5).
VIDEO_WORKER_CPUS=$cores
VIDEO_WORKER_MEMORY=1.5g
# health-check.sh's ping: this server's own check, VIDEO_WORKER_HEALTH_PING_URL on production.
HEALTH_PING_URL=$ping
HEAD

# The status container runs where production keeps a key for this server.
if [[ -n $status_key ]]; then
  cat <<STATUS
# The status page's agent (docs/adr/0042): this server's own key and Access token,
# VIDEO_WORKER_STATUS_KEY and VIDEO_WORKER_STATUS_ACCESS_CLIENT_ID/SECRET on production.
COMPOSE_PROFILES=status
STATUS_KEY=$status_key
STATUS_ACCESS_CLIENT_ID=$status_id
STATUS_ACCESS_CLIENT_SECRET=$status_secret
STATUS
fi

printf '\n# Copied from production.\n'

# What the deploy scripts read, who health-check.sh emails, and every variable the
# worker's compose file uses (RELEASE and STATUS_AGENT_INPUTS come from deploy.sh).
# A setting production leaves unset stays unset. Production's HEALTH_PING_URL and
# STATUS_KEY are not copied: each server has its own (above).
{ printf '%s\n' DEPLOY_BRANCH IMAGE_PREFIX ALERT_EMAIL; grep -o '\${[A-Z0-9_]*' compose.worker.yml | cut -c3-; } | sort -u \
  | while read -r name; do
      [[ " ${own[*]} RELEASE STATUS_AGENT_INPUTS " == *" $name "* ]] && continue
      grep -E "^$name=" "$env_file" | tail -n 1 || true
    done
