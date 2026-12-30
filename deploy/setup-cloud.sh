#!/usr/bin/env bash
# One-time setup of the platform's hosting (architecture 8.3, deploy/README.md "Codeqlick:
# hosting"). Run it from /srv/codeqlick as a user with sudo, once the hosting domain is registered
# at OVH with the team's account:
#
#   sudo ./deploy/setup-cloud.sh codeqlick.app
#
#   1. The folders in /srv/codeqlick/cloud and its pages, owned by the API container's user
#      (node, 1000:1000), which writes the deployments; Nginx only reads them.
#   2. A wildcard certificate (<domain> and *.<domain>) through the DNS challenge with OVH's API
#      (certbot-dns-ovh; its credentials from .env in /etc/letsencrypt/ovh-cloud.ini, 600).
#   3. .env: CLOUD_PROTECTION_KEY (created once; password protection, architecture 4.13, decision 50)
#      and CLOUD_HOSTING_DOMAIN.
# It writes nothing of Nginx's and no DNS record: the domain's records, the hosting site, its snippets
# and key file, and what the API's site needs are the production playbook's
# (deploy/production/run.sh), run right after this. Then the
# next release (or `docker compose up -d api`) uses both settings.
# Safe to run again. Reinstall cq-site afterwards if it is older than its `cloud` kind or than
# password protection, and add each custom domain again (README).
set -Eeuo pipefail
trap 'printf "\nError: the step on line %s failed\n" "$LINENO" >&2' ERR

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}
log() { printf '\n==> %s\n' "$*"; }

cd "$(dirname "$0")/.."
[ "$(id -u)" -eq 0 ] || exec sudo "$0" "$@"

DOMAIN="${1:-}"
[[ ${#DOMAIN} -le 253 && "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] ||
  fail "usage: sudo ./deploy/setup-cloud.sh <hosting domain>, e.g. codeqlick.app"
case "$DOMAIN" in
  codeqlick.com | *.codeqlick.com) fail "the hosting domain must not be codeqlick.com (decision 33)" ;;
esac

ROOT="$(pwd)"
OWNER="$(stat -c %U .)"
ENV_FILE="$ROOT/.env"
CLOUD="$ROOT/cloud"
CREDENTIALS=/etc/letsencrypt/ovh-cloud.ini

setting() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }
[ -r "$ENV_FILE" ] || fail "$ENV_FILE not found"
OVH_AK="$(setting OVH_APPLICATION_KEY)"
OVH_AS="$(setting OVH_APPLICATION_SECRET)"
OVH_CK="$(setting OVH_CONSUMER_KEY)"
[ -n "$OVH_AK" ] && [ -n "$OVH_AS" ] && [ -n "$OVH_CK" ] ||
  fail "OVH's keys aren't in .env (they need GET/POST/PUT/DELETE /domain/zone/*)"

# --- 1. Folders and pages -----------------------------------------------------------------------
log "Folders: $CLOUD"
API_USER=1000:1000
# protect/: the password-protection markers, written by the API and only tested by Nginx.
install -d -o "${API_USER%:*}" -g "${API_USER#*:}" -m 0755 "$CLOUD" "$CLOUD/deployments" "$CLOUD/hosts" "$CLOUD/domains" "$CLOUD/pages" "$CLOUD/protect"
cp -R deploy/cloud/pages/. "$CLOUD/pages/"
chown -R "$API_USER" "$CLOUD/pages"
echo "Ready."

# --- 2. Wildcard certificate --------------------------------------------------------------------
log "Certificate for $DOMAIN and *.$DOMAIN"
if ! python3 -c 'import certbot_dns_ovh' 2>/dev/null; then
  apt-get install -y python3-certbot-dns-ovh >/dev/null
fi
umask 077
cat >"$CREDENTIALS" <<EOF
dns_ovh_endpoint = ovh-eu
dns_ovh_application_key = $OVH_AK
dns_ovh_application_secret = $OVH_AS
dns_ovh_consumer_key = $OVH_CK
EOF
chmod 600 "$CREDENTIALS"
umask 022
certbot certonly --non-interactive --agree-tos --keep-until-expiring \
  --register-unsafely-without-email \
  --dns-ovh --dns-ovh-credentials "$CREDENTIALS" --dns-ovh-propagation-seconds 60 \
  --cert-name "$DOMAIN" -d "$DOMAIN" -d "*.$DOMAIN" >/dev/null
echo "Certificate: /etc/letsencrypt/live/$DOMAIN/"

# --- 3. .env ------------------------------------------------------------------------------------
log ".env"
KEY="$(setting CLOUD_PROTECTION_KEY)"
if [ -z "$KEY" ]; then
  KEY="$(openssl rand -hex 32)"
  sed -i '/^CLOUD_PROTECTION_KEY=/d' "$ENV_FILE"
  echo "CLOUD_PROTECTION_KEY=$KEY" >>"$ENV_FILE"
  echo "CLOUD_PROTECTION_KEY created."
fi
[[ "$KEY" =~ ^[0-9a-f]{64}$ ]] ||
  fail "CLOUD_PROTECTION_KEY in .env must be 64 hex characters (openssl rand -hex 32)"
sed -i '/^CLOUD_HOSTING_DOMAIN=/d' "$ENV_FILE"
echo "CLOUD_HOSTING_DOMAIN=$DOMAIN" >>"$ENV_FILE"
echo "CLOUD_HOSTING_DOMAIN=$DOMAIN saved."
echo
echo "Now the DNS records, the Nginx sites and, once they are there (no \"was not looked at\" or \"was left alone\" note about them), the API with the new settings:"
echo "  sudo sh deploy/production/run.sh --check --diff   # what it would change"
echo "  sudo sh deploy/production/run.sh"
echo "  sudo -u $OWNER docker compose -f docker-compose.prod.yml up -d api"
