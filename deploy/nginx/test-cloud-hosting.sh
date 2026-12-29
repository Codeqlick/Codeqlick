#!/bin/sh
# Serves the platform's hosting site (cloud-hosting.conf.template and the snippets it includes) with a
# real Nginx in a temporary folder, and checks what a visitor receives. Needs nginx, openssl and
# curl; runs as a normal user and touches nothing outside its folder.
#   sh deploy/nginx/test-cloud-hosting.sh
set -eu

cd "$(dirname "$0")"
PATH="$PATH:/usr/sbin"
if [ "$(id -u)" = 0 ]; then
  echo "Run it as a normal user: as root, Nginx's workers can't read the temporary folder." >&2
  exit 1
fi
T="$(mktemp -d)"
PORT="${TEST_HTTPS_PORT:-18443}"
HTTP_PORT="${TEST_HTTP_PORT:-18080}"
stop() {
  if [ -f "$T/nginx.pid" ]; then kill "$(cat "$T/nginx.pid")" 2>/dev/null || true; fi
  rm -rf "$T"
}
trap stop EXIT
trap 'exit 1' INT TERM HUP

# --- The site, rendered like setup-cloud.sh does, with the server's paths moved to the folder -----
render() {
  sed -e 's/__DOMAIN_RE__/example\\.test/g' -e 's/__DOMAIN__/example.test/g' \
    -e "s|/srv/codeqlick|$T/srv|g" -e "s|/etc/nginx/|$T/etc/|g" \
    -e "s|/etc/letsencrypt/live/example.test|$T/cert|g" \
    -e "s|/etc/letsencrypt/options-ssl-nginx.conf|$T/etc/ssl.conf|g" \
    -e "s|/var/cache/nginx|$T/cache|g" \
    -e '/listen \[::\]/d' -e "s/listen 80;/listen 127.0.0.1:$HTTP_PORT;/" \
    -e "s/listen 443 ssl;/listen 127.0.0.1:$PORT ssl;/" "$1"
}
mkdir -p "$T/etc/snippets" "$T/cert" "$T/cache" "$T/tmp" "$T/srv/cloud/hosts" "$T/srv/cloud/protect"
render cloud-hosting.conf.template >"$T/etc/site.conf"
render cloud-protection.conf >"$T/etc/snippets/cq-cloud-protection.conf"
render cloud-rule-headers.conf >"$T/etc/snippets/cq-cloud-rule-headers.conf"
: >"$T/etc/ssl.conf"
: >"$T/etc/cq-cloud-protection-key.conf"
cp -R ../cloud/pages "$T/srv/cloud/pages"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=example.test' \
  -keyout "$T/cert/privkey.pem" -out "$T/cert/fullchain.pem" 2>/dev/null
cat >"$T/nginx.conf" <<EOF
pid $T/nginx.pid;
error_log $T/error.log;
events {}
http {
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  access_log off;
  client_body_temp_path $T/tmp/body;
  proxy_temp_path $T/tmp/proxy;
  fastcgi_temp_path $T/tmp/fastcgi;
  uwsgi_temp_path $T/tmp/uwsgi;
  scgi_temp_path $T/tmp/scgi;
  include $T/etc/site.conf;
  # A custom domain's site, in the shape that deploy/sites/cq-site gives it (kind "cloud").
  server {
    listen 127.0.0.1:$PORT ssl;
    server_name custom.test;
    ssl_certificate $T/cert/fullchain.pem;
    ssl_certificate_key $T/cert/privkey.pem;
    root $T/srv/cloud/hosts/my-site;
    index index.html;
    set \$cq_slug "my-site";
    set \$cq_kind "production";
    include $T/etc/snippets/cq-cloud-protection.conf;
    location / {
      try_files \$cq_path \$cq_path.html \$cq_path/ =404;
    }
  }
}
EOF

# --- A deployment whose page doesn't say its encoding ---------------------------------------------
DEPLOYMENT="$T/srv/cloud/deployments/0a1b2c3d-0000-4000-8000-000000000000"
mkdir -p "$DEPLOYMENT/_astro"
printf '<!doctype html><p>¿Tenéis un hueco el sábado?</p>' >"$DEPLOYMENT/index.html"
printf 'p::after { content: "é"; }' >"$DEPLOYMENT/style.css"
printf 'console.log("é");' >"$DEPLOYMENT/_astro/app.js"
printf 'é' >"$DEPLOYMENT/notes.txt"
printf '{"a":"é"}' >"$DEPLOYMENT/data.json"
printf 'not really a picture' >"$DEPLOYMENT/photo.png"
ln -s "$DEPLOYMENT" "$T/srv/cloud/hosts/my-site"

nginx -e "$T/error.log" -c "$T/nginx.conf" || {
  cat "$T/error.log" >&2
  exit 1
}

failed=0
# check <host> <path> <status> <content type>
check() {
  got="$(curl -sk --max-time 10 --retry 5 --retry-connrefused --resolve "$1:$PORT:127.0.0.1" \
    -o "$T/body" -w '%{http_code} %{content_type}' "https://$1:$PORT$2" || true)"
  if [ "$got" = "$3 $4" ]; then
    echo "ok    $1$2: $got"
  else
    echo "FAIL  $1$2: expected '$3 $4', got '$got'" >&2
    failed=1
  fi
}

check my-site.example.test / 200 'text/html; charset=utf-8'
cmp "$T/body" "$DEPLOYMENT/index.html" || failed=1 # served as it is, never converted
check my-site.example.test /style.css 200 'text/css; charset=utf-8'
check my-site.example.test /notes.txt 200 'text/plain; charset=utf-8'
check my-site.example.test /_astro/app.js 200 "$(sed -n 's/^ *\([a-z]*\/javascript\) .*/\1/p' /etc/nginx/mime.types | head -n 1); charset=utf-8"
check my-site.example.test /data.json 200 'application/json'
check my-site.example.test /photo.png 200 'image/png'
check my-site.example.test /nothing 404 'text/html; charset=utf-8'
check no-site.example.test / 404 'text/html; charset=utf-8'
check custom.test / 200 'text/html; charset=utf-8'
check custom.test /style.css 200 'text/css; charset=utf-8'

if [ "$failed" != 0 ]; then
  cat "$T/error.log" >&2
  exit 1
fi
echo "Hosted sites: all good."
