#!/bin/sh
# For the CI: makes a throwaway Ubuntu 24.04 machine look like the production server's Nginx. As
# root, only on a machine you can throw away. The sites use `http2 on;` (Nginx 1.25.1 or later):
# Ubuntu 26.04's own Nginx (1.28) has it; 24.04's (1.24) doesn't, so there Nginx 1.28 comes from
# nginx.org (its signing key checked against its fingerprint), laid out like Debian's package:
# sites-available, sites-enabled and snippets.
set -eu

[ "$(id -u)" -eq 0 ] || { echo "Run it as root." >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg openssl python3 >/dev/null
systemctl stop nginx 2>/dev/null || true
apt-get purge -y -qq nginx nginx-common nginx-core nginx-light nginx-full nginx-extras >/dev/null 2>&1 || true

# Ubuntu's own Nginx when it is new enough (26.04 has 1.28, laid out as the server's is); else
# nginx.org's 1.28 (24.04's 1.24 doesn't know `http2 on;`).
candidate=$(apt-cache policy nginx | awk '/Candidate:/ { print $2 }')
if [ -n "$candidate" ] && [ "$candidate" != "(none)" ] && dpkg --compare-versions "$candidate" ge 1.25.1; then
  apt-get install -y -qq nginx >/dev/null
else
  mkdir -p /usr/share/keyrings
  curl -fsS https://nginx.org/keys/nginx_signing.key -o /tmp/nginx_signing.key
  gpg --show-keys --with-colons /tmp/nginx_signing.key | grep -q '^fpr:::::::::8540A6F18833A80E9C1653A42FD21310B49F6B46:$' ||
    { echo "nginx.org's signing key is not the one expected." >&2; exit 1; }
  gpg --dearmor --yes -o /usr/share/keyrings/nginx-archive-keyring.gpg /tmp/nginx_signing.key
  echo "deb [signed-by=/usr/share/keyrings/nginx-archive-keyring.gpg] http://nginx.org/packages/ubuntu noble nginx" >/etc/apt/sources.list.d/nginx.list
  apt-get update -qq
  apt-get install -y -qq nginx=1.28.3-1~noble >/dev/null
fi

mkdir -p /etc/nginx/sites-available /etc/nginx/sites-enabled /etc/nginx/snippets
rm -f /etc/nginx/conf.d/default.conf
if ! grep -q 'sites-enabled' /etc/nginx/nginx.conf; then
  sed -i 's|^\(\s*\)include /etc/nginx/conf.d/\*.conf;|&\n\1include /etc/nginx/sites-enabled/*;|' /etc/nginx/nginx.conf
fi
grep -q 'sites-enabled' /etc/nginx/nginx.conf

if [ -d /run/systemd/system ]; then
  systemctl enable --now nginx
else
  # A container has no systemd: the scripts' `systemctl reload nginx` becomes a signal.
  cat >/usr/local/bin/systemctl <<'SHIM'
#!/bin/sh
[ "$1 $2" = "reload nginx" ] && exec nginx -s reload
echo "systemctl $*: not in this stand-in" >&2
exit 1
SHIM
  chmod 0755 /usr/local/bin/systemctl
  pgrep -x nginx >/dev/null || nginx
fi
nginx -v
