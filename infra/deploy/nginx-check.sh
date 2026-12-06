#!/usr/bin/env bash
# Says whether the nginx site installed on this server is what install-nginx.sh would
# install now, from nginx/heynaija.conf.template and .env. Deploys never install nginx
# (install-nginx.sh needs sudo), so a release that changes the template leaves the old
# site running until someone installs it: on 3 December 2026 production and staging
# were found without the sign-in limit, a month after it was added (docs/adr/0038).
# deploy.sh runs this after each deploy, and health-check.sh once an hour.
#   ./nginx-check.sh   exits 0 when they are the same; 1 when they are not, printing the
#                      difference; 2 when it cannot tell (the template could not be
#                      rendered, or the installed site could not be read)
# Reads only: nothing is installed or reloaded.
set -euo pipefail
cd "$(dirname "$0")"
set -a; source "${ENV_FILE:-.env}"; set +a

# The site nginx loads, named as install-nginx.sh names it.
name="heynaija-${COMPOSE_PROJECT_NAME#heynaija-}"
installed=${NGINX_SITE_FILE:-/etc/nginx/sites-enabled/$name.conf}

rendered=$(mktemp)
trap 'rm -f "$rendered"' EXIT
if ! bash render-nginx.sh > "$rendered"; then
  echo "Could not render nginx/heynaija.conf.template: render-nginx.sh failed (above)."
  exit 2
fi
if [[ ! -e $installed ]]; then
  echo "No nginx site is installed at $installed. install-nginx.sh installs it."
  exit 1
fi
if [[ ! -r $installed ]]; then
  echo "Cannot read $installed."
  exit 2
fi

status=0
diff -u --label "installed: $installed" --label "rendered: nginx/heynaija.conf.template" "$installed" "$rendered" || status=$?
case $status in
  0) exit 0 ;;
  1) exit 1 ;;
  *) echo "Could not compare $installed with the template."; exit 2 ;;
esac
