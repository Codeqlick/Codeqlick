#!/usr/bin/env bash
# Publishes the status site, status.codeqlick.com (architecture 6.5.1, decision 151): the public
# status page of the Codeqlick team. Run it once from /srv/codeqlick, as a user with sudo, after
# pulling the release that brings it (deploy/README.md, "Status site"):
#
#   sudo ./deploy/setup-status-site.sh
#
#   1. Reinstalls deploy/webapp-site.sh as root's helper (/usr/local/sbin/codeqlick-webapp-site),
#      which writes the account and status sites without the apps' /ws, and keeps the deploy user's sudo
#      rule for it (deploy/setup-webapps.sh does both).
#   2. Runs the helper for `status`: the DNS record (through OVH's API, unless it already points
#      here), the Nginx site (checked with `nginx -t`, removed again if Nginx refuses it; an existing
#      site is never changed) and the Let's Encrypt certificate.
#   3. Safety net: a status site written by a helper older than this release carries a
#      `location = /ws { ... /v1/status/ws ... }` block the status site must not have; it is
#      removed (the unused map is harmless and stays), checked with `nginx -t` (the backup is
#      put back if Nginx refuses it) and Nginx is reloaded.
# Safe to run again: every step checks first. Releases also publish it by themselves
# (deploy/deploy.sh) while the site has no certificate.
set -Eeuo pipefail
trap 'printf "\nError: the step on line %s failed\n" "$LINENO" >&2' ERR

cd "$(dirname "$0")/.."
[ "$(id -u)" -eq 0 ] || exec sudo "$0" "$@"
HELPER=/usr/local/sbin/codeqlick-webapp-site
SITE=/etc/nginx/sites-available/status.codeqlick.com.conf

log() { printf '\n==> %s\n' "$*"; }

if [ -e "$SITE" ]; then
  backup="$SITE.bak-$(date +%Y%m%d%H%M%S)"
  cp -p "$SITE" "$backup"
  log "Existing site kept; a copy is in $backup"
fi

log "Helper and sudo rule"
install -o root -g root -m 0755 deploy/webapp-site.sh "$HELPER"
owner="$(stat -c %U .)"
rule=/etc/sudoers.d/codeqlick-webapps
if [ ! -e "$rule" ]; then
  tmp="$(mktemp)"
  printf '%s ALL=(root) NOPASSWD: %s\n' "$owner" "$HELPER" >"$tmp"
  visudo -cf "$tmp" >/dev/null
  install -o root -g root -m 0440 "$tmp" "$rule"
  rm -f "$tmp"
fi
echo "Installed."

log "status.codeqlick.com"
"$HELPER" status
# Leftover /ws of an older helper (certbot keeps location blocks as written, so the block is
# found by its own lines, whatever the indentation and whatever it added around it).
if [ -e "$SITE" ] && grep -q '/v1/status/ws' "$SITE"; then
  log "Removing the leftover /ws block"
  before="$SITE.bak-ws-$(date +%Y%m%d%H%M%S)"
  cp -p "$SITE" "$before"
  tmp="$(mktemp)"
  awk '
    skip { if ($0 ~ /^[[:space:]]*}[[:space:]]*$/) skip = 0; next }
    $0 ~ /^[[:space:]]*location = \/ws[[:space:]]*\{/ { skip = 1; next }
    { print }
  ' "$SITE" >"$tmp"
  cat "$tmp" >"$SITE"
  rm -f "$tmp"
  if nginx -t; then
    systemctl reload nginx
  else
    cp -p "$before" "$SITE"
    echo "Error: Nginx refused the cleaned site; it was put back as it was ($before)" >&2
    exit 1
  fi
fi
nginx -t
echo
echo "Done: https://status.codeqlick.com serves the status site."
