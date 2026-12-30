#!/usr/bin/env bash
# Lets the build agent upload a built site of up to 50 MB, like the CLI: the API's Nginx site took
# only 2 MB from it, so larger builds from Git failed (architecture 8.4). As root, on the server
# with that site; run by deploy/builder/update.sh. The production playbook makes the same change.
# Safe to run again.
set -euo pipefail

API_SITE="${API_SITE:-/etc/nginx/sites-available/api.codeqlick.com.conf}"
OLD='location ~ ^/v1/cloud/projects/[^/]+/deployments$ {'
NEW='location ~ ^/v1/cloud/(?:projects/[^/]+/deployments|builder/builds/[^/]+/finish)$ {'

# A build server of its own has no API site.
[ -f "$API_SITE" ] || exit 0
if grep -qF "$NEW" "$API_SITE"; then
  # Reloaded too: an earlier run may have stopped between the change and the reload.
  nginx -t -q || { echo "Nginx's configuration has errors; not reloaded." >&2; exit 1; }
  systemctl reload nginx
  echo "API site: builds of up to 50 MB already accepted."
  exit 0
fi
if ! grep -qF "$OLD" "$API_SITE"; then
  echo "Warning: $API_SITE has no uploads block; run cd /srv/codeqlick && sudo sh deploy/production/run.sh first." >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp "$API_SITE" "$work/before"
OLD="$OLD" NEW="$NEW" awk '
  {
    i = index($0, ENVIRON["OLD"])
    if (i) $0 = substr($0, 1, i - 1) ENVIRON["NEW"] substr($0, i + length(ENVIRON["OLD"]))
    print
  }
' "$work/before" >"$work/after"
# `cat` keeps the file's owner and mode.
if cat "$work/after" >"$API_SITE" && nginx -t -q; then
  systemctl reload nginx
  echo "API site: builds of up to 50 MB accepted."
else
  cat "$work/before" >"$API_SITE"
  echo "Nginx rejected the change; nothing changed." >&2
  exit 1
fi
