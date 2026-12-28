#!/usr/bin/env bash
# Lets the build agent upload a built site of up to 50 MB, like the CLI: the API's Nginx site took
# only 2 MB from it, so larger builds from Git failed (architecture 8.4). As root, on the server
# with that site; run by setup-cloud.sh and deploy/builder/update.sh. Safe to run again.
set -euo pipefail

API_SITE="${API_SITE:-/etc/nginx/sites-available/api.codeqlick.com.conf}"
OLD='location ~ ^/v1/cloud/projects/[^/]+/deployments$ {'
NEW='location ~ ^/v1/cloud/(?:projects/[^/]+/deployments|builder/builds/[^/]+/finish)$ {'

# A build server of its own has no API site.
[ -f "$API_SITE" ] || exit 0
if grep -qF "$NEW" "$API_SITE"; then
  echo "API site: builds of up to 50 MB already accepted."
  exit 0
fi
if ! grep -qF "$OLD" "$API_SITE"; then
  echo "Warning: $API_SITE has no uploads block; run deploy/setup-cloud.sh first." >&2
  exit 1
fi

backup="$(mktemp)"
cp "$API_SITE" "$backup"
OLD="$OLD" NEW="$NEW" awk '
  {
    i = index($0, ENVIRON["OLD"])
    if (i) $0 = substr($0, 1, i - 1) ENVIRON["NEW"] substr($0, i + length(ENVIRON["OLD"]))
    print
  }
' "$backup" >"$API_SITE"
if nginx -t -q; then
  rm -f "$backup"
  systemctl reload nginx
  echo "API site: builds of up to 50 MB accepted."
else
  cat "$backup" >"$API_SITE"
  rm -f "$backup"
  echo "Nginx rejected the change; nothing changed." >&2
  exit 1
fi
