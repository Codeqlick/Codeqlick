#!/usr/bin/env bash
# What the retired scripts left in /etc/nginx: the Nginx part of setup-cloud.sh (with the
# api-uploads.sh it called), all of setup-storage.sh, and the site and certificate of
# setup-redirect.sh and webapp-site.sh, as they were when the playbook replaced them. Only for
# test.sh, on a throwaway machine: a server those scripts set up must be adopted without a change,
# and the role must write the same bytes. Nothing on a server runs this; don't bring it up to date.
#
#   left-by-scripts.sh hosting <domain>   # after setup-cloud.sh
#   left-by-scripts.sh storage <domain>
#   left-by-scripts.sh redirect <domain>
#   left-by-scripts.sh webapp <app>
set -Eeuo pipefail
trap 'printf "\nError: the step on line %s failed\n" "$LINENO" >&2' ERR

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}
log() { printf '\n==> %s\n' "$*"; }

PART="$1"
DOMAIN="$2"
ROOT=/srv/codeqlick
cd "$ROOT"
setting() { sed -n "s/^$1=//p" .env | tail -n 1; }

if [ "$PART" = storage ]; then
  SITE=/etc/nginx/sites-available/cloud-storage.conf
  sed "s/__DOMAIN__/$DOMAIN/g" deploy/nginx/cloud-storage.conf.template >"$SITE"
  ln -sf "$SITE" /etc/nginx/sites-enabled/cloud-storage.conf
  nginx -t
  systemctl reload nginx
  exit 0
fi

if [ "$PART" = redirect ]; then
  SITE="/etc/nginx/sites-available/redirect-$DOMAIN.conf"
  cat >"$SITE" <<EOF
# Managed by deploy/setup-redirect.sh: $DOMAIN goes to https://codeqlick.com (301, path kept).
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN www.$DOMAIN;
    return 301 https://codeqlick.com\$request_uri;
}
EOF
  ln -sfn "$SITE" "/etc/nginx/sites-enabled/redirect-$DOMAIN.conf"
  nginx -t -q
  systemctl reload nginx
  certbot --nginx -d "$DOMAIN" -d "www.$DOMAIN" --non-interactive --agree-tos \
    --register-unsafely-without-email --keep-until-expiring --no-redirect >/dev/null
  systemctl reload nginx
  exit 0
fi

if [ "$PART" = webapp ]; then
  APP="$2"
  HOST="$APP.codeqlick.com"
  AVAILABLE="/etc/nginx/sites-available/$HOST.conf"
  WEB_PORT="$(setting WEB_PORT)"
  API_PORT="$(setting API_PORT)"
  upgrade="${APP//-/_}_connection_upgrade"
  extra=""
  # The account and status sites have no WebSocket: the website serves every address.
  ws="
    location = /ws {
        proxy_pass http://127.0.0.1:$API_PORT/v1/$APP/ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$$upgrade;
        proxy_set_header Host \$host;
        proxy_set_header Origin \$http_origin;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }
"
  case "$APP" in account | status) ws="" ;; esac
  # HTTP only on purpose: certbot adds the TLS listener and the redirect.
  cat >"$AVAILABLE" <<CONF
# $HOST: one of Codeqlick's web apps (architecture 6.3), written by codeqlick-webapp-site.
# The website serves its pages; /ws is the app's WebSocket in the API (/v1/$APP/ws).

map \$http_upgrade \$$upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    listen [::]:80;
    server_name $HOST;
    http2 on;

    client_max_body_size 1m;
$extra$ws
    location / {
        proxy_pass http://127.0.0.1:$WEB_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    }
}
CONF
  ln -sf "$AVAILABLE" "/etc/nginx/sites-enabled/$HOST.conf"
  nginx -t -q
  systemctl reload nginx
  certbot --nginx -d "$HOST" --non-interactive --redirect
  exit 0
fi

SITE=/etc/nginx/sites-available/cloud-hosting.conf
SNIPPET=/etc/nginx/snippets/cq-cloud-protection.conf
RULE_HEADERS=/etc/nginx/snippets/cq-cloud-rule-headers.conf
KEY_FILE=/etc/nginx/cq-cloud-protection-key.conf
PROTECT_CACHE=/var/cache/nginx/cq-protect
API_PORT="$(setting API_PORT)"
API_PORT="${API_PORT:-4010}"

log "Password protection: key, snippet and cache"
case "$(nginx -V 2>&1)" in
  *--with-http_auth_request_module*) ;;
  *) fail "this Nginx has no ngx_http_auth_request_module (Debian's and Ubuntu's packages do)" ;;
esac
KEY="$(setting CLOUD_PROTECTION_KEY)"
[[ "$KEY" =~ ^[0-9a-f]{64}$ ]] ||
  fail "CLOUD_PROTECTION_KEY in .env must be 64 hex characters (openssl rand -hex 32)"
umask 077
printf 'proxy_set_header X-Cq-Protection-Key "%s";\n' "$KEY" >"$KEY_FILE.new"
chown root:root "$KEY_FILE.new"
chmod 600 "$KEY_FILE.new"
mv "$KEY_FILE.new" "$KEY_FILE"
umask 022
install -d -m 0755 /etc/nginx/snippets
sed -e "s|/srv/codeqlick|$ROOT|g" -e "s|127\.0\.0\.1:4010|127.0.0.1:$API_PORT|g" \
  deploy/nginx/cloud-protection.conf >"$SNIPPET.new"
chmod 644 "$SNIPPET.new"
[ -f "$SNIPPET" ] && cp "$SNIPPET" "$SNIPPET.bak"
mv "$SNIPPET.new" "$SNIPPET"
cp deploy/nginx/cloud-rule-headers.conf "$RULE_HEADERS.new"
chmod 644 "$RULE_HEADERS.new"
[ -f "$RULE_HEADERS" ] && cp "$RULE_HEADERS" "$RULE_HEADERS.bak"
mv "$RULE_HEADERS.new" "$RULE_HEADERS"
# The cache of the API's answers belongs to Nginx's workers (Nginx would create it too).
NGINX_USER="$(sed -n 's/^[[:space:]]*user[[:space:]]\{1,\}\([^[:space:];]*\).*/\1/p' /etc/nginx/nginx.conf | head -n 1)"
NGINX_USER="${NGINX_USER:-www-data}"
install -d -o "$NGINX_USER" -g "$(id -gn "$NGINX_USER")" -m 0700 "$PROTECT_CACHE"
echo "Key: $KEY_FILE. Snippets: $SNIPPET, $RULE_HEADERS. Cache: $PROTECT_CACHE."

log "Nginx site: $SITE"
regex="$(printf '%s' "$DOMAIN" | sed 's/\./\\\\./g')"
sed -e "s/__DOMAIN_RE__/$regex/g" -e "s/__DOMAIN__/$DOMAIN/g" -e "s|/srv/codeqlick|$ROOT|g" \
  deploy/nginx/cloud-hosting.conf.template >"$SITE.new"
[ -f "$SITE" ] && cp "$SITE" "$SITE.bak"
mv "$SITE.new" "$SITE"
ln -sfn "$SITE" /etc/nginx/sites-enabled/cloud-hosting.conf
if ! nginx -t -q; then
  if [ -f "$SITE.bak" ]; then mv "$SITE.bak" "$SITE"; else rm -f "$SITE" /etc/nginx/sites-enabled/cloud-hosting.conf; fi
  if [ -f "$SNIPPET.bak" ]; then mv "$SNIPPET.bak" "$SNIPPET"; else rm -f "$SNIPPET"; fi
  if [ -f "$RULE_HEADERS.bak" ]; then mv "$RULE_HEADERS.bak" "$RULE_HEADERS"; else rm -f "$RULE_HEADERS"; fi
  fail "Nginx rejected the site; nothing changed"
fi
rm -f "$SITE.bak" "$SNIPPET.bak" "$RULE_HEADERS.bak"
systemctl reload nginx
echo "Serving *.$DOMAIN."

# The API's site (copied once from deploy/nginx/, then changed by certbot) needs the larger body
# size for deployments: the same location block is added before each `location / {`.
API_SITE=/etc/nginx/sites-available/api.codeqlick.com.conf
if [ -f "$API_SITE" ] && ! grep -qE 'v1/cloud/(\(\?:)?projects' "$API_SITE"; then
  log "API site: uploads of up to 50 MB for deployments"
  cp "$API_SITE" "$API_SITE.bak"
  awk -v port="$API_PORT" '
    /^[[:space:]]*location \/ \{/ {
      print "    location ~ ^/v1/cloud/(?:projects/[^/]+/deployments|builder/builds/[^/]+/finish)$ {"
      print "        client_max_body_size 55m;"
      print "        proxy_request_buffering off;"
      print "        proxy_read_timeout 300s;"
      print "        proxy_pass http://127.0.0.1:" port ";"
      print "        proxy_http_version 1.1;"
      print "        proxy_set_header Host $host;"
      print "        proxy_set_header X-Forwarded-Proto $scheme;"
      print "        proxy_set_header X-Real-IP $remote_addr;"
      print "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;"
      print "    }"
      print ""
    }
    { print }
  ' "$API_SITE.bak" >"$API_SITE"
  if nginx -t -q; then
    rm -f "$API_SITE.bak"
    systemctl reload nginx
    echo "Done."
  else
    mv "$API_SITE.bak" "$API_SITE"
    echo "Warning: Nginx rejected the change; add the block from deploy/nginx/api.codeqlick.com.conf by hand."
  fi
fi
# A site set up before builds from Git takes 50 MB only from the CLI.
# (api-uploads.sh, called from here, changed the older form of the block in place.)
OLD='location ~ ^/v1/cloud/projects/[^/]+/deployments$ {'
NEW='location ~ ^/v1/cloud/(?:projects/[^/]+/deployments|builder/builds/[^/]+/finish)$ {'
if [ -f "$API_SITE" ] && ! grep -qF "$NEW" "$API_SITE"; then
  grep -qF "$OLD" "$API_SITE" || fail "the API site has no uploads block"
  cp "$API_SITE" "$API_SITE.bak"
  OLD="$OLD" NEW="$NEW" awk '
    {
      i = index($0, ENVIRON["OLD"])
      if (i) $0 = substr($0, 1, i - 1) ENVIRON["NEW"] substr($0, i + length(ENVIRON["OLD"]))
      print
    }
  ' "$API_SITE.bak" >"$API_SITE"
  rm -f "$API_SITE.bak"
  nginx -t -q
  systemctl reload nginx
fi
# The password-protection and edge-check routes are for the hosting sites' Nginx only (on
# 127.0.0.1). A site that already blocks /v1/cloud/protection/ gets /v1/cloud/edge/ added to it.
if [ -f "$API_SITE" ] && ! grep -qF 'cloud/(?:protection|edge)' "$API_SITE"; then
  log "API site: 404 for /v1/cloud/protection/ and /v1/cloud/edge/"
  cp "$API_SITE" "$API_SITE.bak"
  has_old="$(grep -cF 'cloud/protection(?:/|$)' "$API_SITE.bak" || true)"
  awk -v has_old="$has_old" '
    BEGIN {
      old = "^/v1/cloud/protection(?:/|$)"
      new = "^/v1/cloud/(?:protection|edge)(?:/|$)"
    }
    index($0, old) {
      i = index($0, old)
      print substr($0, 1, i - 1) new substr($0, i + length(old))
      next
    }
    /^[[:space:]]*location \/ \{/ && has_old == 0 {
      print "    location ~* " new " {"
      print "        return 404;"
      print "    }"
      print ""
    }
    { print }
  ' "$API_SITE.bak" >"$API_SITE"
  if nginx -t -q; then
    rm -f "$API_SITE.bak"
    systemctl reload nginx
    echo "Done."
  else
    mv "$API_SITE.bak" "$API_SITE"
    echo "Warning: Nginx rejected the change; add the block from deploy/nginx/api.codeqlick.com.conf by hand."
  fi
fi
