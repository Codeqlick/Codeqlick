#!/bin/sh
# The production playbook on a throwaway Ubuntu 24.04 machine with a real Nginx (architecture 8.6,
# part 4): run as root by .github/workflows/production.yml after prepare-vm.sh, or by hand in a
# container. It writes /srv/codeqlick, /etc/nginx, /etc/letsencrypt and /etc/hosts: never run it
# on a machine you care about. certbot and OVH are stand-ins (fake-certbot, fake-ovh.py); the real
# script the role shares the server with is run too, and left-by-scripts.sh holds what the retired
# ones wrote, so "the files the scripts left" are real.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$(cd "$HERE/../../.." && pwd)
ROOT=/srv/codeqlick
IP=127.0.0.1
HOSTING=hosting-example.test
REDIRECT=brand-example.test
REDIRECT2=second-brand-example.test
OTHER=other.example
LOGS=${TEST_LOGS:-/tmp/cq-production-test}

[ "$(id -u)" -eq 0 ] || { echo "Run it as root." >&2; exit 1; }
[ ! -e /etc/codeqlick-runner ] || { echo "This looks like the apps' machine." >&2; exit 1; }
rm -rf "$LOGS"
mkdir -p "$LOGS/web" "$LOGS/api" /opt/cq-fakes
cp "$HERE/fake-certbot" /opt/cq-fakes/certbot
cat >/opt/cq-fakes/nginx <<'WRAP'
#!/bin/sh
# The real Nginx, with its calls logged and, when /tmp/cq-kill-marker holds "t" or "reload", the
# playbook killed instead of running that call once a file under /etc/nginx is newer than the marker:
# a run killed after its first write.
echo "$*" >>/tmp/cq-nginx-calls
if [ -e /tmp/cq-kill-marker ] && [ -n "$(find /etc/nginx -type f -newer /tmp/cq-kill-marker 2>/dev/null | head -n 1)" ]; then
  case "$1 $2:$(cat /tmp/cq-kill-marker)" in
    "-t :t" | "-s reload:reload") pkill -9 -f ansible-playbook; exit 1 ;;
  esac
fi
exec /usr/sbin/nginx "$@"
WRAP
chmod 0755 /opt/cq-fakes/*

say() { printf '\n=== %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
# Under `set -e` a `! command` doesn't stop the script: every refusal is asserted with this.
must_fail() {
  if "$@" >"$LOGS/last.log" 2>&1; then
    cat "$LOGS/last.log" >&2
    fail "it should have failed: $*"
  fi
}
same() { cmp -s "$1" "$2" || { diff "$1" "$2" | head -n 40 >&2 || true; fail "$3"; }; }

# Real certbot's place in the PATH: the stand-ins first.
real_path=$PATH
PATH="/opt/cq-fakes:$PATH"
cp /opt/cq-fakes/certbot /usr/local/bin/certbot
as_scripts() { env PATH="/opt/cq-fakes:$real_path" "$@"; }

# A machine that ran this before (a container, by hand) goes back to what it was first.
if [ -d /tmp/cq-base ]; then
  rm -rf /etc/nginx /etc/letsencrypt /var/cache/nginx/cq-protect /etc/sudoers.d/zz-other-project
  cp -a /tmp/cq-base/nginx /etc/nginx
  cp -a /tmp/cq-base/letsencrypt /etc/letsencrypt
  rm -rf /tmp/cq-base
fi

# ONLY="A G" runs just those scenarios (A to V2; B compares with what A leaves, so with A);
# OLD_ROLE=<checkout> puts its older role, run.sh and installer in place of this checkout's, to see that a scenario fails without its fix.
want() { [ -z "${ONLY:-}" ] && return 0; case " $ONLY " in *" $1 "*) return 0 ;; esac; return 1; }

# --- the machine ------------------------------------------------------------------------------
echo "$IP account.codeqlick.com status.codeqlick.com api.codeqlick.com $OTHER www.$OTHER" >>/etc/hosts
for app in $(sh "$SRC/deploy/webapps.sh"); do echo "$IP $app.codeqlick.com" >>/etc/hosts; done
for d in $REDIRECT $REDIRECT2; do echo "$IP $d www.$d" >>/etc/hosts; done
purelib=$(python3 -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')
: >"$purelib/certbot_dns_ovh.py" # setup-cloud.sh looks for the plugin

printf 'web upstream\n' >"$LOGS/web/index.html"
printf 'api upstream\n' >"$LOGS/api/index.html"
python3 -m http.server --bind 127.0.0.1 --directory "$LOGS/web" 3010 >/dev/null 2>&1 &
web_pid=$!
python3 -m http.server --bind 127.0.0.1 --directory "$LOGS/api" 4010 >/dev/null 2>&1 &
api_pid=$!
# OVH's API, for the playbook.
OVH=http://127.0.0.1:4020/1.0
ZONES=$LOGS/zones.json
python3 "$HERE/fake-ovh.py" 4020 "$ZONES" "$LOGS/ovh-calls" >"$LOGS/fake-ovh.log" 2>&1 &
ovh_pid=$!
trap 'kill $web_pid $api_pid $ovh_pid 2>/dev/null || true' EXIT

# Another project on the same machine: its own site and certificate, and files nobody here knows.
mkdir -p /etc/letsencrypt/live/$OTHER /etc/letsencrypt/renewal /etc/sudoers.d
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$OTHER" \
  -keyout /etc/letsencrypt/live/$OTHER/privkey.pem -out /etc/letsencrypt/live/$OTHER/fullchain.pem 2>/dev/null
printf '# renewal of the other project\n' >/etc/letsencrypt/renewal/$OTHER.conf
cat >/etc/nginx/sites-available/$OTHER.conf <<'CONF'
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name other.example;
    ssl_certificate /etc/letsencrypt/live/other.example/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/other.example/privkey.pem;
    location / {
        default_type text/plain;
        return 200 "other project\n";
    }
}
server {
    listen 80;
    listen [::]:80;
    server_name other.example;
    return 301 https://$host$request_uri;
}
CONF
ln -sf /etc/nginx/sites-available/$OTHER.conf /etc/nginx/sites-enabled/$OTHER.conf
printf '# nobody here owns this\n' >/etc/nginx/sites-available/zz-unrelated.conf
printf '# nor this\n' >/etc/nginx/snippets/zz-unrelated.conf
printf '# nor this\n' >/etc/sudoers.d/zz-other-project
chmod 0440 /etc/sudoers.d/zz-other-project
nginx -t -q && nginx -s reload
{
  sha256sum /etc/nginx/nginx.conf /etc/nginx/mime.types /etc/nginx/sites-available/$OTHER.conf \
    /etc/nginx/sites-available/zz-unrelated.conf /etc/nginx/snippets/zz-unrelated.conf \
    /etc/sudoers.d/zz-other-project /etc/letsencrypt/live/$OTHER/fullchain.pem \
    /etc/letsencrypt/live/$OTHER/privkey.pem /etc/letsencrypt/renewal/$OTHER.conf
} >"$LOGS/other.sha"
# The page `$1` answers (curl's arguments after it), tried a few times: Nginx was just reloaded.
expect() {
  want_page=$1
  shift
  for _ in 1 2 3 4 5; do
    [ "$(curl -sk "$@" 2>/dev/null || true)" = "$want_page" ] && return 0
    sleep 1
  done
  return 1
}
other_stat() { awk '{print $2}' "$LOGS/other.sha" | xargs stat -c '%a %U:%G %n'; }
other_ok() {
  sha256sum -c --quiet "$LOGS/other.sha" >/dev/null 2>&1 || fail "$1: a file of the other project changed"
  other_stat >"$LOGS/other.now"
  same "$LOGS/other.stat" "$LOGS/other.now" "$1: the mode or owner of a file of the other project changed"
  [ "$(readlink /etc/nginx/sites-enabled/$OTHER.conf)" = /etc/nginx/sites-available/$OTHER.conf ] || fail "$1: the other project's link changed"
  expect "other project" --resolve $OTHER:443:$IP https://$OTHER/ || {
    curl -skv -m 5 --resolve $OTHER:443:$IP https://$OTHER/ 2>&1 | tail -n 15 >&2 || true
    ss -ltnp >&2 || true
    tail -n 20 /var/log/nginx/error.log >&2 || true
    fail "$1: the other project's site doesn't answer"
  }
  nginx -t -q 2>/dev/null || fail "$1: nginx -t fails"
}
other_stat >"$LOGS/other.stat"
other_ok "before anything"
rm -rf /tmp/cq-base
mkdir /tmp/cq-base
cp -a /etc/nginx /tmp/cq-base/nginx
cp -a /etc/letsencrypt /tmp/cq-base/letsencrypt

# --- helpers ----------------------------------------------------------------------------------
reset_machine() {
  rm -rf /etc/nginx /etc/letsencrypt /var/cache/nginx/cq-protect /etc/sudoers.d/codeqlick-webapps /usr/local/sbin/codeqlick-webapp-site
  cp -a /tmp/cq-base/nginx /etc/nginx
  cp -a /tmp/cq-base/letsencrypt /etc/letsencrypt
  nginx -t -q && nginx -s reload
  rm -rf "$ROOT"
  mkdir -p "$ROOT"
  (cd "$SRC" && tar --exclude=.git --exclude=node_modules --exclude='*/node_modules' --exclude=.env -cf - .) | (cd "$ROOT" && tar xf -)
  if [ -n "${OLD_ROLE:-}" ]; then
    rm -rf "$ROOT/deploy/production/ansible"
    cp -a "$OLD_ROLE/deploy/production/ansible" "$ROOT/deploy/production/ansible"
    cp "$OLD_ROLE/deploy/production/run.sh" "$ROOT/deploy/production/run.sh"
    cp "$OLD_ROLE/deploy/ansible-install.sh" "$ROOT/deploy/ansible-install.sh"
  fi
  chmod -R go-w "$ROOT"
  [ -f "$LOGS/secret" ] || openssl rand -hex 32 >"$LOGS/secret"
  cat >"$ROOT/.env" <<ENV
SITES_SERVER_IP=$IP
WEB_PORT=3010
API_PORT=4010
OVH_APPLICATION_KEY=ci-application
OVH_APPLICATION_SECRET=ci-secret
OVH_CONSUMER_KEY=ci-consumer
CLOUD_PROTECTION_KEY=$(cat "$LOGS/secret")
CLOUD_HOSTING_DOMAIN=$HOSTING
CLOUD_STORAGE_ENDPOINT=https://s3.$HOSTING
REDIRECT_DOMAINS=$REDIRECT
ENV
  # At OVH every name already points here, unless a scenario says otherwise.
  # shellcheck disable=SC2046 # one word per app
  python3 - "$ZONES" "$IP" "$HOSTING" "$REDIRECT" "$REDIRECT2" $(sh "$SRC/deploy/webapps.sh") <<'PY'
import json, sys
path, ip, hosting, redirect, redirect2, *apps = sys.argv[1:]
def zone(*names):
    return {"records": [{"id": i, "fieldType": "A", "subDomain": n, "target": ip, "ttl": 300} for i, n in enumerate(names, 1)]}
zones = {"codeqlick.com": zone(*apps, "account", "status"), hosting: zone("", "*"), redirect: zone("", "www"), redirect2: zone("", "www")}
json.dump(zones, open(path, "w"))
PY
  : >"$LOGS/ovh-calls"
  rm -rf /var/lib/codeqlick-dns
}

# The API's site as the server has it: the template without what Cloud adds (variant "none"), or with
# the older forms of it (variant "old"), then edited in place by certbot when asked.
api_site() {
  variant=$1 tls=$2
  site=/etc/nginx/sites-available/api.codeqlick.com.conf
  case $variant in
    none)
      awk '/^    location ~ \^\/v1\/cloud\/\(\?:projects/ || /^    location ~\* \^\/v1\/cloud\/\(\?:protection/ { skip = 1 }
           skip { if ($0 ~ /^    }$/) { skip = 0; getline } ; next } { print }' \
        "$SRC/deploy/nginx/api.codeqlick.com.conf" >"$site" ;;
    old)
      sed -e 's#location ~ ^/v1/cloud/(?:projects/\[^/\]+/deployments|builder/builds/\[^/\]+/finish)\$ {#location ~ ^/v1/cloud/projects/[^/]+/deployments$ {#' \
          -e 's#cloud/(?:protection|edge)(?:/|\$)#cloud/protection(?:/|$)#' \
        "$SRC/deploy/nginx/api.codeqlick.com.conf" >"$site"
      grep -q 'cloud/projects/\[^/\]+/deployments\$ {' "$site" || fail "the old fixture was not made" ;;
  esac
  chmod 0640 "$site"
  ln -sf "$site" /etc/nginx/sites-enabled/api.codeqlick.com.conf
  nginx -t -q && nginx -s reload
  if [ "$tls" = tls ]; then certbot --nginx -d api.codeqlick.com --non-interactive --redirect; fi
}

snapshot() {
  {
    find /etc/nginx /etc/letsencrypt /etc/sudoers.d /var/cache/nginx/cq-protect -type f -exec sha256sum {} + 2>/dev/null || true
    find /etc/nginx /etc/letsencrypt /etc/sudoers.d /var/cache/nginx/cq-protect -printf '%p %y %m %u:%g -> %l\n' 2>/dev/null || true
  } | sort >"$1"
}

# The DNS role runs in the scenarios that are about a whole server or about it (A, B, U, V, V2); the
# others are about the sites role alone, and skip it.
no_dns="--skip-tags dns"
role() { # role <log name> [ansible options]
  name=$1
  shift
  # shellcheck disable=SC2086 # two words, or none
  if ! sh "$ROOT/deploy/production/run.sh" -e "dns_ovh_api=$OVH dns_wait_seconds=1" $no_dns "$@" >"$LOGS/$name.log" 2>&1; then
    tail -n 60 "$LOGS/$name.log" >&2
    fail "$name: the playbook failed"
  fi
}
role_fails() {
  name=$1
  shift
  # shellcheck disable=SC2086 # two words, or none
  if sh "$ROOT/deploy/production/run.sh" -e "dns_ovh_api=$OVH dns_wait_seconds=1" $no_dns "$@" >"$LOGS/$name.log" 2>&1; then
    tail -n 40 "$LOGS/$name.log" >&2
    fail "$name: the playbook should have failed"
  fi
}
changed() { sed -n 's/^production .*: ok=[0-9]* *changed=\([0-9]*\) .*/\1/p' "$LOGS/$1.log" | tail -n 1; }
assert_changed() { # name, "zero" or "some"
  n=$(changed "$1")
  [ -n "$n" ] || { tail -n 30 "$LOGS/$1.log" >&2; fail "$1: no recap in the log"; }
  case $2 in
    zero) [ "$n" -eq 0 ] || { grep -B2 -A12 'changed:' "$LOGS/$1.log" | head -n 60 >&2; fail "$1: changed=$n, expected 0"; } ;;
    some) [ "$n" -gt 0 ] || fail "$1: changed=0, expected some" ;;
  esac
}
serving() {
  for h in account.codeqlick.com status.codeqlick.com; do
    expect "web upstream" --resolve "$h:443:$IP" "https://$h/" || fail "$1: $h doesn't serve"
  done
  for app in $(sh "$SRC/deploy/webapps.sh"); do
    expect "web upstream" --resolve "$app.codeqlick.com:443:$IP" "https://$app.codeqlick.com/" || fail "$1: $app doesn't serve"
  done
  [ "$(curl -s --resolve $REDIRECT:80:$IP -o /dev/null -w '%{http_code} %{redirect_url}' "http://$REDIRECT/x?y=1")" = "301 https://codeqlick.com/x?y=1" ] || fail "$1: the redirect doesn't redirect"
  expect "api upstream" --resolve api.codeqlick.com:443:$IP https://api.codeqlick.com/ || fail "$1: the API's site doesn't serve"
  other_ok "$1"
}
api_has_blocks() {
  f=/etc/nginx/sites-available/api.codeqlick.com.conf
  grep -qF 'location ~ ^/v1/cloud/(?:projects/[^/]+/deployments|builder/builds/[^/]+/finish)$ {' "$f" || fail "$1: no uploads block"
  grep -qF 'location ~* ^/v1/cloud/(?:protection|edge)(?:/|$) {' "$f" || fail "$1: no 404 block"
  [ "$(grep -cF 'location ~ ^/v1/cloud/' "$f")" -eq 1 ] || fail "$1: the uploads block is there twice"
  [ "$(grep -cF 'cloud/(?:protection|edge)' "$f")" -eq 1 ] || fail "$1: the 404 block is there twice"
}

# Nothing of the journal (the folder, or its renamed twin) exists; an empty parent may.
no_journal() { [ -z "$(find /var/lib/codeqlick-sites -mindepth 1 2>/dev/null | head -n 1)" ] || fail "$1"; }

# --- 0. the entry refuses what it should ---------------------------------------------------------
say "run.sh refuses on the apps' machine and without the checkout's .env"
reset_machine
mkdir /etc/codeqlick-runner
must_fail sh "$ROOT/deploy/production/run.sh"
grep -q "apps' machine" "$LOGS/last.log" || fail "the refusal doesn't say why"
rmdir /etc/codeqlick-runner
mv "$ROOT/.env" "$ROOT/.env.away"
must_fail sh "$ROOT/deploy/production/run.sh"
mv "$ROOT/.env.away" "$ROOT/.env"
[ ! -d /opt/codeqlick-ansible/bin ] || [ -x /opt/codeqlick-ansible/bin/ansible-playbook ] || fail "a refusal left a broken Ansible"

if want A; then
# --- A. a server the role sets up alone: check mode, the real run, the second run ---------------------
say "A. a fresh server: check mode changes nothing, then the real run, then a second one"
reset_machine
no_dns=""
api_site old tls
# The wildcard certificate is setup-cloud.sh's (certbot certonly); the role only needs it to exist.
certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
snapshot "$LOGS/a0.snap"
{ stat -c '%a %U:%G' /var/cache/nginx 2>/dev/null || echo none; } >"$LOGS/a.cache.before"
role a-check --check --diff
assert_changed a-check some
no_journal "A: check mode made the journal folder"
snapshot "$LOGS/a1.snap"
same "$LOGS/a0.snap" "$LOGS/a1.snap" "A: check mode changed the machine"
grep -q 'Check mode: nothing is written' "$LOGS/a-check.log" || fail "A: check mode doesn't say what it can't know"
if grep -q "$(cat "$LOGS/secret")" "$LOGS/a-check.log"; then fail "A: the secret is in the check log"; fi
role a-real
assert_changed a-real some
stat -c '%a %U:%G' /var/cache/nginx >"$LOGS/a.cache.after"
# Present before: untouched. Missing before (26.04's package makes none): made as root, 0755.
if [ "$(cat "$LOGS/a.cache.before")" = none ]; then echo "755 root:root" >"$LOGS/a.cache.before"; fi
same "$LOGS/a.cache.before" "$LOGS/a.cache.after" "A: the cache's parent folder changed or wasn't made as root"
no_journal "A: the journal folder was left"
serving "A"
api_has_blocks "A"
[ "$(stat -c %a /etc/nginx/sites-available/api.codeqlick.com.conf)" = 640 ] || fail "A: the API site's mode changed"
grep -q 'managed by Certbot' /etc/nginx/sites-available/api.codeqlick.com.conf || fail "A: certbot's lines in the API site were lost"
[ "$(stat -c %a /etc/nginx/cq-cloud-protection-key.conf)" = 600 ] || fail "A: the secret file isn't 0600"
grep -q "$(cat "$LOGS/secret")" /etc/nginx/cq-cloud-protection-key.conf || fail "A: the secret isn't in its file"
if grep -q "$(cat "$LOGS/secret")" "$LOGS/a-real.log"; then fail "A: the secret is in the log"; fi
for h in account status meetings; do [ -d /etc/letsencrypt/live/$h.codeqlick.com ] || fail "A: no certificate for $h"; done
[ -d /etc/letsencrypt/live/$REDIRECT ] || fail "A: no certificate for the redirect domain"
[ ! -e /etc/sudoers.d/codeqlick-webapps ] || fail "A: there is a sudo rule for releases"
[ -z "$(find /etc/nginx -name '*~')" ] || fail "A: a kept-aside file was left behind"
snapshot "$LOGS/a2.snap"
role a-second
assert_changed a-second zero
snapshot "$LOGS/a3.snap"
same "$LOGS/a2.snap" "$LOGS/a3.snap" "A: a second run changed the machine"
role a-second-check --check --diff
assert_changed a-second-check zero
rm -rf /tmp/cq-role
mkdir /tmp/cq-role
cp -a /etc/nginx /tmp/cq-role/nginx
no_dns="--skip-tags dns"

fi
if want B; then
# --- B. the same server set up by the scripts, then adopted -----------------------------------
say "B. what the scripts left is adopted: nothing to change, and the same files"
reset_machine
no_dns=""
api_site old tls
as_scripts "$ROOT/deploy/setup-cloud.sh" $HOSTING >"$LOGS/b-cloud.log" 2>&1 || { tail -n 30 "$LOGS/b-cloud.log" >&2; fail "B: setup-cloud.sh"; }
as_scripts "$HERE/left-by-scripts.sh" hosting $HOSTING >"$LOGS/b-hosting.log" 2>&1 || { tail -n 30 "$LOGS/b-hosting.log" >&2; fail "B: the hosting site as the script left it"; }
as_scripts "$HERE/left-by-scripts.sh" storage $HOSTING >"$LOGS/b-storage.log" 2>&1 || { tail -n 30 "$LOGS/b-storage.log" >&2; fail "B: the S3 site as the script left it"; }
as_scripts "$HERE/left-by-scripts.sh" redirect $REDIRECT >"$LOGS/b-redirect.log" 2>&1 || { tail -n 30 "$LOGS/b-redirect.log" >&2; fail "B: the redirect as the script left it"; }
for app in $(sh "$ROOT/deploy/webapps.sh") account status; do
  as_scripts "$HERE/left-by-scripts.sh" webapp "$app" >>"$LOGS/b-webapps.log" 2>&1 || { tail -n 30 "$LOGS/b-webapps.log" >&2; fail "B: the site of $app as the script left it"; }
done
serving "B (scripts)"
api_has_blocks "B (scripts)"
# The role's files are the scripts' files (only the comment line of a new site says who wrote it).
set -- -x 'redirect-*.conf' -x account.codeqlick.com.conf -x status.codeqlick.com.conf
apps=$(sh "$ROOT/deploy/webapps.sh")
for a in $apps; do set -- "$@" -x "$a.codeqlick.com.conf"; done
diff -r "$@" /tmp/cq-role/nginx /etc/nginx >"$LOGS/b-diff.log" 2>&1 || { head -n 60 "$LOGS/b-diff.log" >&2; fail "B: the role and the scripts write different files"; }
files="redirect-$REDIRECT.conf account.codeqlick.com.conf status.codeqlick.com.conf"
for a in $apps; do files="$files $a.codeqlick.com.conf"; done
for f in $files; do
  tail -n +2 "/tmp/cq-role/nginx/sites-available/$f" >"$LOGS/x1"
  tail -n +2 "/etc/nginx/sites-available/$f" >"$LOGS/x2"
  same "$LOGS/x1" "$LOGS/x2" "B: $f differs between the role and the script"
done
snapshot "$LOGS/b0.snap"
role b-check --check --diff
assert_changed b-check zero
snapshot "$LOGS/b1.snap"
same "$LOGS/b0.snap" "$LOGS/b1.snap" "B: check mode changed the machine"
role b-real
assert_changed b-real zero
snapshot "$LOGS/b2.snap"
same "$LOGS/b0.snap" "$LOGS/b2.snap" "B: adopting changed the machine"
serving "B (adopted)"
no_dns="--skip-tags dns"

fi
if want C; then
# --- C. the API's site with nothing of Cloud's: the same result as the retired script's --------------
say "C. an API site without the uploads and 404 blocks gets what setup-cloud.sh added"
reset_machine
api_site none plain
printf 'ssl_session_timeout 1d;\n' >/etc/letsencrypt/options-ssl-nginx.conf # what certbot's nginx plugin made for the first site
certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
role c-real
assert_changed c-real some
api_has_blocks "C (role)"
[ "$(stat -c %a /etc/nginx/sites-available/api.codeqlick.com.conf)" = 640 ] || fail "C: the API site's mode changed"
cp /etc/nginx/sites-available/api.codeqlick.com.conf "$LOGS/c-role.conf"
reset_machine
api_site none plain
printf 'ssl_session_timeout 1d;\n' >/etc/letsencrypt/options-ssl-nginx.conf
as_scripts "$ROOT/deploy/setup-cloud.sh" $HOSTING >"$LOGS/c-cloud.log" 2>&1 || { tail -n 30 "$LOGS/c-cloud.log" >&2; fail "C: setup-cloud.sh"; }
as_scripts "$HERE/left-by-scripts.sh" hosting $HOSTING >"$LOGS/c-hosting.log" 2>&1 || { tail -n 30 "$LOGS/c-hosting.log" >&2; fail "C: the API site as the script left it"; }
same /etc/nginx/sites-available/api.codeqlick.com.conf "$LOGS/c-role.conf" "C: the role and the retired script edit the API site differently"

fi
if want D; then
# --- D. a broken template: the previous configuration keeps serving -------------------------------
say "D. a template Nginx rejects: everything is put back, the sites keep answering"
reset_machine
api_site old tls
certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
role d-first
serving "D (before)"
snapshot "$LOGS/d0.snap"
printf 'this_is_not_a_directive on;\n' >>"$ROOT/deploy/nginx/cloud-hosting.conf.template"
sed -i "s/^REDIRECT_DOMAINS=.*/REDIRECT_DOMAINS=$REDIRECT $REDIRECT2/" "$ROOT/.env"
role_fails d-broken
grep -q 'unknown directive' "$LOGS/d-broken.log" || fail "D: the failure doesn't say what Nginx said"
grep -q 'back as it was' "$LOGS/d-broken.log" || fail "D: the failure doesn't say it put the files back"
snapshot "$LOGS/d1.snap"
same "$LOGS/d0.snap" "$LOGS/d1.snap" "D: the failed run left something changed"
nginx -t -q || fail "D: Nginx's configuration is invalid after the failed run"
serving "D (after the failed run)"
cp "$SRC/deploy/nginx/cloud-hosting.conf.template" "$ROOT/deploy/nginx/cloud-hosting.conf.template"
role d-fixed
[ -f /etc/nginx/sites-available/redirect-$REDIRECT2.conf ] || fail "D: the second redirect wasn't made once fixed"
role d-again
assert_changed d-again zero
serving "D (fixed)"

fi
if want E; then
# --- E. a file changed by hand: check mode shows it, the real run restores it ------------------------
say "E. a hand-edited file: shown by check mode, put back by the real run"
printf '# edited by hand\n' >>/etc/nginx/sites-available/cloud-hosting.conf
cp /etc/nginx/sites-available/cloud-hosting.conf "$LOGS/hand.conf"
role e-check --check --diff
assert_changed e-check some
grep -q 'edited by hand' "$LOGS/e-check.log" || fail "E: the diff doesn't show the hand edit"
same /etc/nginx/sites-available/cloud-hosting.conf "$LOGS/hand.conf" "E: check mode rewrote the file"
role e-real
if grep -q 'edited by hand' /etc/nginx/sites-available/cloud-hosting.conf; then fail "E: the hand edit stayed"; fi
assert_changed e-real some
role e-again
assert_changed e-again zero

fi
if want F; then
# --- F. a name that doesn't point here yet gets no certificate, and the run says so -------------------
say "F. a domain whose DNS isn't ready is left for later, not failed"
sed -i "s/^REDIRECT_DOMAINS=.*/REDIRECT_DOMAINS=$REDIRECT $REDIRECT2 not-pointing-example.test/" "$ROOT/.env"
role f-real
grep -q 'not-pointing-example.test' "$LOGS/f-real.log" || fail "F: no note about the name that doesn't point here"
[ ! -d /etc/letsencrypt/live/not-pointing-example.test ] || fail "F: a certificate for a name that doesn't point here"
[ -f /etc/nginx/sites-available/redirect-not-pointing-example.test.conf ] || fail "F: its site wasn't made"
serving "F"

fi

# A fresh server with everything applied once: the starting point of G to L.
applied() {
  reset_machine
  api_site "${1:-old}" tls
  certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
  role "$2-first"
  serving "$2 (applied)"
}
# What the machine looks like to anyone but the role: files, modes, owners, links.
nothing_left_over() { [ ! -e /var/lib/codeqlick-sites/journal ] || fail "$1: the journal was left"; [ -z "$(find /etc/nginx -name '*~')" ] || fail "$1: a kept-aside file was left"; }

# --- G. a mode that drifted, and a file Nginx rejects, in the same run -------------------------------
if want G; then
  say "G. a file whose mode drifted, with another that Nginx rejects: the first must still exist, as it was"
  applied old G
  chmod 0600 /etc/nginx/sites-available/cloud-hosting.conf
  chgrp daemon /etc/nginx/sites-available/cloud-hosting.conf
  stat -c '%a %U:%G' /etc/nginx/sites-available/cloud-hosting.conf >"$LOGS/g.before"
  snapshot "$LOGS/g0.snap"
  printf 'this_is_not_a_directive on;\n' >>"$ROOT/deploy/nginx/cloud-rule-headers.conf"
  role_fails g-broken
  [ -f /etc/nginx/sites-available/cloud-hosting.conf ] || fail "G: the rollback deleted a file that existed"
  [ -L /etc/nginx/sites-enabled/cloud-hosting.conf ] && [ -e /etc/nginx/sites-enabled/cloud-hosting.conf ] || fail "G: its link dangles"
  stat -c '%a %U:%G' /etc/nginx/sites-available/cloud-hosting.conf >"$LOGS/g.after"
  same "$LOGS/g.before" "$LOGS/g.after" "G: the file's mode or owner was not put back"
  snapshot "$LOGS/g1.snap"
  same "$LOGS/g0.snap" "$LOGS/g1.snap" "G: the failed run left something changed"
  grep -q 'nginx -t. passes' "$LOGS/g-broken.log" || fail "G: the failure doesn't say that nginx -t passes"
  nothing_left_over G
  serving "G (after the failed run)"
  cp "$SRC/deploy/nginx/cloud-rule-headers.conf" "$ROOT/deploy/nginx/cloud-rule-headers.conf"
  role g-fixed
  [ "$(stat -c '%a %U:%G' /etc/nginx/sites-available/cloud-hosting.conf)" = "644 root:root" ] || fail "G: the mode wasn't normalised once fixed"
fi

# What a killed run had started can outlive it for a moment and still hold the lock, and the next run
# then rightly refuses to start: wait for it to be gone.
killed_run_gone() {
  flock -w 60 /run/codeqlick-production.lock true || fail "a process of the killed run still holds the lock after a minute"
}

# --- H. a run killed after its first write -------------------------------------------------------------
if want H; then
  say "H. killed before the reload, files valid: the next run completes it, and reloads"
  applied old H
  printf '# a change\n' >>"$ROOT/deploy/nginx/cloud-hosting.conf.template"
  snapshot "$LOGS/h0.snap"
  printf reload >/tmp/cq-kill-marker
  sleep 1
  role_fails h-killed
  rm -f /tmp/cq-kill-marker
  killed_run_gone
  grep -q '# a change' /etc/nginx/sites-available/cloud-hosting.conf || fail "H: nothing was written before the kill: nothing to prove"
  : >/tmp/cq-nginx-calls
  role h-next
  grep -qx -e '-s reload' /tmp/cq-nginx-calls || fail "H: the run after the kill didn't reload Nginx"
  grep -q '# a change' /etc/nginx/sites-available/cloud-hosting.conf || fail "H: the change is not in the file"
  nothing_left_over H
  serving "H (completed)"
  role h-again
  assert_changed h-again zero
fi

if want H2; then
  say "H2. killed after a write that Nginx would reject: the next run puts it back and stops, truthfully"
  applied old H2
  snapshot "$LOGS/h2a.snap"
  printf 'this_is_not_a_directive on;\n' >>"$ROOT/deploy/nginx/cloud-hosting.conf.template"
  printf t >/tmp/cq-kill-marker
  sleep 1
  role_fails h2-killed
  rm -f /tmp/cq-kill-marker
  killed_run_gone
  if nginx -t -q 2>/dev/null; then fail "H2: the kill left nothing invalid on disk: nothing to prove"; fi
  role_fails h2-next
  grep -q 'nginx -t. passes' "$LOGS/h2-next.log" || fail "H2: the failure doesn't say that nginx -t passes (or says it wrongly)"
  nginx -t -q 2>/dev/null || fail "H2: nginx -t still fails after the next run"
  snapshot "$LOGS/h2b.snap"
  same "$LOGS/h2a.snap" "$LOGS/h2b.snap" "H2: the next run didn't put the files back"
  nothing_left_over H2
  serving "H2 (after the next run)"
  cp "$SRC/deploy/nginx/cloud-hosting.conf.template" "$ROOT/deploy/nginx/cloud-hosting.conf.template"
  role h2-fixed
  assert_changed h2-fixed zero
fi

# --- I. another project's configuration already broken --------------------------------------------------
if want I; then
  say "I. Nginx's configuration broken by someone else: nothing is written, and it says so"
  applied old I
  cp -a /etc/nginx/sites-available/$OTHER.conf "$LOGS/other.conf.keep"
  printf 'this_is_not_a_directive on;\n' >>/etc/nginx/sites-available/$OTHER.conf
  sed -i "s/^REDIRECT_DOMAINS=.*/REDIRECT_DOMAINS=$REDIRECT $REDIRECT2/" "$ROOT/.env"
  snapshot "$LOGS/i0.snap"
  role_fails i-broken
  grep -q 'already broken before this run' "$LOGS/i-broken.log" || fail "I: it doesn't say the configuration was already broken"
  role_fails i-check --check --diff
  grep -q 'already broken before this run' "$LOGS/i-check.log" || fail "I: check mode doesn't say it either"
  snapshot "$LOGS/i1.snap"
  same "$LOGS/i0.snap" "$LOGS/i1.snap" "I: something was written although Nginx was already broken"
  no_journal "I: a journal folder was made"
  cp -a "$LOGS/other.conf.keep" /etc/nginx/sites-available/$OTHER.conf
  other_ok "I (repaired)"
  role i-fixed
  [ -f /etc/nginx/sites-available/redirect-$REDIRECT2.conf ] || fail "I: the run after the repair didn't apply"
fi

# --- J. an API site whose first server block is on port 80 and has its own `location /` ----------------
if want J; then
  say "J. the HTTPS block gets the uploads and 404 blocks even when a port 80 block comes first"
  reset_machine
  api_site none tls
  site=/etc/nginx/sites-available/api.codeqlick.com.conf
  # shellcheck disable=SC2016 # `$request_uri` is Nginx's
  {
    printf '%s\n' 'server {' '    listen 80;' '    server_name www.api.codeqlick.com;' '    location / {' '        return 301 https://api.codeqlick.com$request_uri;' '    }' '}' ''
    cat "$site"
  } >"$LOGS/api.j"
  cat "$LOGS/api.j" >"$site"
  nginx -t -q && nginx -s reload
  certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
  role j-real
  awk '/^server \{/ { block = "" } { block = block $0 "\n" } /^\}/ { if (block ~ /listen 443/) printf "%s", block }' "$site" >"$LOGS/api.https"
  grep -qF 'builder/builds/[^/]+/finish' "$LOGS/api.https" || fail "J: the HTTPS block has no uploads block"
  grep -qF 'cloud/(?:protection|edge)' "$LOGS/api.https" || fail "J: the HTTPS block has no 404 block"
  nginx -t -q 2>/dev/null || fail "J: nginx -t fails"
  role j-again
  assert_changed j-again zero
  # A mention in a comment is not the directive.
  cat "$LOGS/api.j" >"$site"
  sed -i '1i # location ~ ^/v1/cloud/(?:projects/x) and cloud/(?:protection|edge) are not here' "$site"
  nginx -t -q
  role j-comment
  [ "$(grep -c '^    location ~ ^/v1/cloud/(?:projects' "$site")" -ge 1 ] || fail "J: a commented mention was taken for the directive"
fi

# --- K. a certificate adopted under another name ---------------------------------------------------------
if want K; then
  say "K. a site that already has a certificate (whatever its folder is called) is not certified again"
  applied old K
  mv /etc/letsencrypt/live/account.codeqlick.com /etc/letsencrypt/live/account.codeqlick.com-0001
  sed -i 's#/live/account.codeqlick.com/#/live/account.codeqlick.com-0001/#' /etc/nginx/sites-available/account.codeqlick.com.conf
  nginx -t -q && nginx -s reload
  : >/tmp/cq-certbot-calls
  role k-second
  assert_changed k-second zero
  if grep -q 'account.codeqlick.com' /tmp/cq-certbot-calls; then fail "K: certbot was asked again for a certified site"; fi
  [ ! -d /etc/letsencrypt/live/account.codeqlick.com ] || fail "K: a second certificate was made"
  serving "K"
fi

# --- L. a redirect for a name another project serves -------------------------------------------------------
if want L; then
  say "L. a domain another project already serves gets no site and no certificate from here"
  reset_machine
  api_site old tls
  certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
  sed -i "s/^REDIRECT_DOMAINS=.*/REDIRECT_DOMAINS=$REDIRECT $OTHER/" "$ROOT/.env"
  : >/tmp/cq-certbot-calls
  role l-real
  [ ! -e /etc/nginx/sites-available/redirect-$OTHER.conf ] || fail "L: a site was made for a name another project serves"
  if grep -q "$OTHER" /tmp/cq-certbot-calls; then fail "L: certbot was asked for a name another project serves"; fi
  grep -q "already served by" "$LOGS/l-real.log" || fail "L: no note about it"
  [ -f /etc/nginx/sites-available/redirect-$REDIRECT.conf ] || fail "L: the other redirect was not made"
  serving "L"
fi

# A run killed at its reload (every file written, Nginx not told), for a fresh redirect domain.
kill_at_reload() { # kill_at_reload <log name>
  printf reload >/tmp/cq-kill-marker
  sleep 1
  role_fails "$1"
  rm -f /tmp/cq-kill-marker
  killed_run_gone
}

# --- M. killed, then certbot certifies the site the killed run made, then another run -----------------
if want M; then
  say "M. a site made by a killed run and certified since keeps its TLS in the next run"
  applied old M
  sed -i "s/^REDIRECT_DOMAINS=.*/REDIRECT_DOMAINS=$REDIRECT $REDIRECT2/" "$ROOT/.env"
  kill_at_reload m-killed
  [ -f /etc/nginx/sites-available/redirect-$REDIRECT2.conf ] || fail "M: the killed run wrote nothing: nothing to prove"
  certbot --nginx -d $REDIRECT2 -d www.$REDIRECT2 --non-interactive --no-redirect
  role m-next
  grep -q '^[[:space:]]*ssl_certificate[[:space:]]' /etc/nginx/sites-available/redirect-$REDIRECT2.conf || fail "M: the certified site lost its TLS"
  [ -e /etc/nginx/sites-enabled/redirect-$REDIRECT2.conf ] || fail "M: the certified site lost its link"
  [ -d /etc/letsencrypt/live/$REDIRECT2 ] || fail "M: the certificate is gone"
  [ "$(curl -sk --resolve "$REDIRECT2:443:$IP" -o /dev/null -w '%{http_code}' "https://$REDIRECT2/")" = 301 ] || fail "M: the certified site doesn't answer over HTTPS"
  nothing_left_over M
  role m-again
  assert_changed m-again zero
  serving M
fi

# --- N. killed, then a hand edit of the API's site, then another run -----------------------------------------
if want N; then
  say "N. a hand edit made after a killed run stays, and the run says which file it left alone"
  reset_machine
  api_site old tls
  certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
  kill_at_reload n-killed
  grep -qF 'builder/builds/[^/]+/finish' /etc/nginx/sites-available/api.codeqlick.com.conf || fail "N: the killed run didn't edit the API's site: nothing to prove"
  printf '# edited by hand after the kill\n' >>/etc/nginx/sites-available/api.codeqlick.com.conf
  role n-next
  grep -q 'edited by hand after the kill' /etc/nginx/sites-available/api.codeqlick.com.conf || fail "N: the hand edit was lost"
  grep -q 'api.codeqlick.com.conf changed after an interrupted' "$LOGS/n-next.log" || fail "N: no note naming the file left alone"
  api_has_blocks N
  nothing_left_over N
  serving N
fi

# --- O. a journal half deleted --------------------------------------------------------------------------------
if want O; then
  say "O. a journal that was being deleted when the run was killed doesn't block the next run"
  applied old O
  mkdir -p /var/lib/codeqlick-sites/journal.gone
  printf '{"dest": "/etc/nginx/nginx.conf", "existed": false, "link": "", "link_existed": true, "secret": false, "skip": false, "mode": "", "uid": "", "gid": "", "old_sum": "", "new_sum": "x"}' \
    >/var/lib/codeqlick-sites/journal.gone/000.meta
  role o-next
  [ ! -e /var/lib/codeqlick-sites/journal.gone ] || fail "O: the half-deleted journal was left"
  [ -s /etc/nginx/nginx.conf ] || fail "O: nginx.conf was touched"
  nothing_left_over O
  other_ok O
fi

# --- P. two runs at once ---------------------------------------------------------------------------------------------
if want P; then
  say "P. a second run while one is going is refused and touches nothing"
  applied old P
  snapshot "$LOGS/p0.snap"
  # The holder is the `sleep` the lock is held by (killing `flock` alone would leave it running).
  trap 'pkill -f "sleep 61" || true; kill $web_pid $api_pid $ovh_pid 2>/dev/null || true' EXIT
  flock /run/codeqlick-production.lock sleep 61 &
  sleep 1
  must_fail sh "$ROOT/deploy/production/run.sh"
  grep -q 'Another run' "$LOGS/last.log" || fail "P: the refusal doesn't say why"
  must_fail sh "$ROOT/deploy/production/run.sh" --check --diff
  pkill -f "sleep 61" || true
  sleep 1
  snapshot "$LOGS/p1.snap"
  same "$LOGS/p0.snap" "$LOGS/p1.snap" "P: the refused run changed something"
  [ ! -e /var/lib/codeqlick-sites/journal ] || fail "P: the refused run made a journal"
  role p-after
  assert_changed p-after zero
fi

# --- Q. every way another file can serve a name ------------------------------------------------------------------
if want Q; then
  say "Q. a name served another way (one line, leading dot, wildcard, next line, included from elsewhere) is left alone"
  reset_machine
  api_site old tls
  certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
  mkdir -p /etc/nginx/zz-extra
  e=/etc/nginx/sites-available
  printf '%s\n' 'server { listen 80; server_name one-line.example; return 204; }' >$e/zz-q1.conf
  printf '%s\n' 'server { listen 80; server_name .dotted.example; return 204; }' >$e/zz-q2.conf
  printf '%s\n' 'server { listen 80; server_name *.wild.example; return 204; }' >$e/zz-q3.conf
  printf '%s\n' 'server {' '  listen 80;' '  server_name' '    next-line.example;' '  return 204;' '}' >$e/zz-q4.conf
  printf '%s\n' 'include /etc/nginx/zz-extra/*.conf;' >$e/zz-q5.conf
  printf '%s\n' 'server { listen 80; server_name included.example; return 204; }' >/etc/nginx/zz-extra/q5.conf
  printf '%s\n' '# server_name only-a-comment.example;  SECRETMARK-never-in-a-log' 'server { listen 80; server_name elsewhere-q.example; return 204; }' >$e/zz-q6.conf
  printf '# caf\351: a comment in an old encoding, not UTF-8\n' >>$e/zz-q6.conf
  for n in 1 2 3 4 5 6; do ln -sf $e/zz-q$n.conf /etc/nginx/sites-enabled/zz-q$n.conf; done
  ln -sf /nonexistent /etc/nginx/conf.d/zz-dangling.bak
  nginx -t -q && nginx -s reload
  names="one-line.example sub.dotted.example dotted.example x.wild.example next-line.example included.example only-a-comment.example"
  for n in $names; do echo "$IP $n www.$n" >>/etc/hosts; done
  sed -i "s/^REDIRECT_DOMAINS=.*/REDIRECT_DOMAINS=$REDIRECT $names/" "$ROOT/.env"
  : >/tmp/cq-certbot-calls
  role q-real
  for n in one-line.example sub.dotted.example dotted.example x.wild.example next-line.example included.example; do
    [ ! -e /etc/nginx/sites-available/redirect-$n.conf ] || fail "Q: a site was made for $n, which another file serves"
    if grep -q "$n" /tmp/cq-certbot-calls; then fail "Q: certbot was asked for $n"; fi
    grep -q "$n.*already served by" "$LOGS/q-real.log" || fail "Q: no note for $n"
  done
  [ -f /etc/nginx/sites-available/redirect-only-a-comment.example.conf ] || fail "Q: a name that is only in a comment was taken as served"
  if grep -q 'SECRETMARK\|elsewhere-q' "$LOGS/q-real.log"; then fail "Q: the log holds another project's configuration"; fi
  rm -f /etc/nginx/conf.d/zz-dangling.bak
  serving Q
fi

# --- I2. a warning before the real error ------------------------------------------------------------------------------
if want I2; then
  say "I2. the message about an already broken configuration names the error, not a warning"
  reset_machine
  api_site old tls
  certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
  printf '%s\n' 'server { listen 8081 http2; server_name warn.example; return 204; }' >/etc/nginx/sites-available/0-warn.conf
  ln -sf /etc/nginx/sites-available/0-warn.conf /etc/nginx/sites-enabled/0-warn.conf
  nginx -t 2>&1 | grep -q '\[warn\]' || fail "I2: the fixture makes no warning: nothing to prove"
  printf 'this_is_not_a_directive on;\n' >>/etc/nginx/sites-available/$OTHER.conf
  role_fails i2-broken
  grep -q 'this_is_not_a_directive' "$LOGS/i2-broken.log" || fail "I2: the message doesn't name the real error"
  if grep -q 'broken before this run.*0-warn.conf' "$LOGS/i2-broken.log"; then fail "I2: the message names a healthy file"; fi
  rm -f /etc/nginx/sites-enabled/0-warn.conf /etc/nginx/sites-available/0-warn.conf
  cp -a /tmp/cq-base/nginx/sites-available/$OTHER.conf /etc/nginx/sites-available/$OTHER.conf
fi

# --- S. a certificate whose site doesn't use it ---------------------------------------------------------------------
if want S; then
  say "S. a certificate folder with a site that has no ssl_certificate line is said, never silent"
  applied old S
  certbot certonly --cert-name $REDIRECT2 -d $REDIRECT2 -d www.$REDIRECT2
  sed -i "s/^REDIRECT_DOMAINS=.*/REDIRECT_DOMAINS=$REDIRECT $REDIRECT2/" "$ROOT/.env"
  role s-real
  grep -q "$REDIRECT2 has a certificate.*serves plain HTTP" "$LOGS/s-real.log" || fail "S: nothing said about the site without TLS"
fi

if want T; then
  say "T. sites that were there but not enabled, in a run that Nginx rejects: they stay not enabled"
  applied old T
  rm /etc/nginx/sites-enabled/cloud-hosting.conf /etc/nginx/sites-enabled/redirect-$REDIRECT.conf
  snapshot "$LOGS/t0.snap"
  printf 'this_is_not_a_directive on;\n' >>"$ROOT/deploy/nginx/cloud-hosting.conf.template"
  role_fails t-broken
  grep -q 'nginx -t. passes' "$LOGS/t-broken.log" || fail "T: the failure doesn't say that nginx -t passes"
  snapshot "$LOGS/t1.snap"
  same "$LOGS/t0.snap" "$LOGS/t1.snap" "T: the failed run left a site enabled"
  no_journal "T: the journal was left"
  cp "$SRC/deploy/nginx/cloud-hosting.conf.template" "$ROOT/deploy/nginx/cloud-hosting.conf.template"
  role t-fixed
  serving "T (once fixed)"
fi

# --- U. a new server: setup-cloud.sh, then the playbook --------------------------------------------
if want U; then
  say "U. a new hosting domain: setup-cloud.sh leaves Nginx alone, then the playbook makes its sites"
  reset_machine
  no_dns=""
  api_site none tls
  sed -i '/^CLOUD_PROTECTION_KEY=/d; /^CLOUD_HOSTING_DOMAIN=/d' "$ROOT/.env"
  nginx_files() { find /etc/nginx /var/cache/nginx -printf '%p %y %m %u:%g -> %l\n' | sort; find /etc/nginx -type f -exec sha256sum {} + | sort; }
  nginx_files >"$LOGS/u0.nginx"
  as_scripts "$ROOT/deploy/setup-cloud.sh" $HOSTING >"$LOGS/u-cloud.log" 2>&1 || { tail -n 30 "$LOGS/u-cloud.log" >&2; fail "U: setup-cloud.sh"; }
  nginx_files >"$LOGS/u1.nginx"
  same "$LOGS/u0.nginx" "$LOGS/u1.nginx" "U: setup-cloud.sh changed Nginx's files"
  grep -q 'deploy/production/run.sh' "$LOGS/u-cloud.log" || fail "U: setup-cloud.sh doesn't say what to run next"
  grep -qx "CLOUD_HOSTING_DOMAIN=$HOSTING" "$ROOT/.env" || fail "U: the hosting domain isn't in .env"
  key=$(sed -n 's/^CLOUD_PROTECTION_KEY=//p' "$ROOT/.env")
  printf '%s\n' "$key" | grep -qxE '[0-9a-f]{64}' || fail "U: no protection key in .env"
  if grep -qE '^A |^==> DNS' "$LOGS/u-cloud.log"; then fail "U: setup-cloud.sh still changes DNS records"; fi
  if grep -q "$key" "$LOGS/u-cloud.log"; then fail "U: the key is in the log"; fi
  role u-real
  if grep -q "$key" "$LOGS/u-real.log"; then fail "U: the key is in the playbook's log"; fi
  grep -q "$key" /etc/nginx/cq-cloud-protection-key.conf || fail "U: Nginx didn't get the key"
  for f in cloud-hosting cloud-storage; do [ -e "/etc/nginx/sites-enabled/$f.conf" ] || fail "U: no $f site"; done
  api_has_blocks U
  serving U
  as_scripts "$ROOT/deploy/setup-cloud.sh" $HOSTING >"$LOGS/u-cloud2.log" 2>&1 || { tail -n 30 "$LOGS/u-cloud2.log" >&2; fail "U: setup-cloud.sh again"; }
  [ "$(sed -n 's/^CLOUD_PROTECTION_KEY=//p' "$ROOT/.env")" = "$key" ] || fail "U: a second setup-cloud.sh changed the key"
  role u-again
  assert_changed u-again zero
  no_dns="--skip-tags dns"
fi

# --- W. what let a release run as root -------------------------------------------------------------
if want W; then
  say "W. the release's sudo rule and its program go; a rule somebody added to stays"
  reset_machine
  api_site none tls
  rule=/etc/sudoers.d/codeqlick-webapps
  helper=/usr/local/sbin/codeqlick-webapp-site
  left() {
    printf '%s\n' "$@" >$rule
    chmod 0440 $rule
    printf '#!/bin/sh\n' >$helper
    chmod 0755 $helper
  }
  left "cqadmin ALL=(root) NOPASSWD: $helper"
  printf '#!/bin/sh\n' >/usr/local/sbin/zz-other-helper
  role w-check --check --diff
  assert_changed w-check some
  { [ -e $rule ] && [ -e $helper ]; } || fail "W: check mode removed something"
  role w-real
  { [ ! -e $rule ] && [ ! -e $helper ]; } || fail "W: the rule or its program is still there"
  [ -e /usr/local/sbin/zz-other-helper ] || fail "W: another program was removed"
  serving W
  role w-again
  assert_changed w-again zero
  # A half-done removal is finished; a rule with something else in it isn't ours to delete.
  left "cqadmin ALL=(root) NOPASSWD: $helper"
  rm $rule
  role w-half
  [ ! -e $helper ] || fail "W: the program stayed without its rule"
  # `#1000` is a user in sudoers, not a comment.
  for extra in "other ALL=(root) NOPASSWD: /usr/bin/true" "cqadmin ALL=(root) NOPASSWD: $helper, /usr/bin/true" "#1000 ALL=(root) NOPASSWD: /usr/bin/true"; do
    left "cqadmin ALL=(root) NOPASSWD: $helper" "$extra"
    role w-foreign
    assert_changed w-foreign zero
    { grep -qF "$extra" $rule && [ -e $helper ]; } || fail "W: a rule with '$extra' was removed"
    grep -q "is not as Codeqlick wrote it" "$LOGS/w-foreign.log" || fail "W: no note about '$extra'"
  done
  rm -f $rule
  ln -s /etc/zz-not-there $rule
  role w-link
  { [ -L $rule ] && [ -e $helper ]; } || fail "W: a rule that is a link was removed"
  grep -q "is not as Codeqlick wrote it" "$LOGS/w-link.log" || fail "W: no note about the link"
  rm -f $rule $helper /usr/local/sbin/zz-other-helper
fi

# --- V. the DNS records --------------------------------------------------------------------------------
# zones '<python on z, the zones>': changes them, or asserts something of them.
zones() {
  python3 - "$ZONES" "$1" <<'PY'
import json, sys
z = json.load(open(sys.argv[1]))
def rec(zone, name, kind="A"):
    return [r["target"] for r in z[zone]["records"] if r["subDomain"] == name and r["fieldType"] == kind]
def put(zone, name, target, kind="A"):
    records = z[zone]["records"]
    records.append({"id": max([r["id"] for r in records], default=0) + 1, "fieldType": kind, "subDomain": name, "target": target, "ttl": 3600})
def drop(zone, *names):
    z[zone]["records"] = [r for r in z[zone]["records"] if r["subDomain"] not in names]
exec(sys.argv[2])
json.dump(z, open(sys.argv[1], "w"))
PY
}
ovh_writes() { grep -v '^GET ' "$LOGS/ovh-calls" || true; }
if want V; then
  say "V. DNS: creates what is missing, points here what OVH parked, leaves the rest alone"
  reset_machine
  no_dns=""
  api_site old tls
  certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
  zones "
drop('codeqlick.com', 'meetings', 'citas', 'account'); put('codeqlick.com', 'citas', '203.0.113.9')
put('codeqlick.com', 'account', 'elsewhere.example.', 'CNAME'); put('codeqlick.com', '', '203.0.113.7'); put('codeqlick.com', '', 'mail.example.', 'MX')
drop('$REDIRECT', '', 'www'); put('$REDIRECT', '', '213.186.33.5'); put('$REDIRECT', 'www', '$REDIRECT.', 'CNAME'); put('$REDIRECT', '', 'mx1.example.', 'MX')
put('$REDIRECT', 'shop', '213.186.33.5'); put('$REDIRECT', 'vpn', '203.0.113.8'); put('$REDIRECT', 'docs', 'elsewhere.example.', 'CNAME')
drop('$REDIRECT2', '', 'www'); put('$REDIRECT2', '', '203.0.113.9'); put('$REDIRECT2', '', '$IP'); put('$REDIRECT2', 'www', '$REDIRECT2.', 'CNAME')
drop('codeqlick.com', 'status'); put('codeqlick.com', 'status', '2001:db8::1', 'AAAA')
drop('$HOSTING', '', '*'); put('$HOSTING', 'www', '213.186.33.5')"
  sed -i "s/^REDIRECT_DOMAINS=.*/REDIRECT_DOMAINS=$REDIRECT $REDIRECT2 not-ours-example.test/" "$ROOT/.env"
  cp "$ZONES" "$LOGS/v0.json"
  role v-check --check --diff
  assert_changed v-check some
  [ -z "$(ovh_writes)" ] || { ovh_writes >&2; fail "V: check mode wrote to OVH"; }
  zones "assert z == json.load(open('$LOGS/v0.json')), 'check mode changed a zone'"
  [ ! -e /var/lib/codeqlick-dns ] || fail "V: check mode left a file"
  grep -q "would be: meetings.codeqlick.com A $IP (new)" "$LOGS/v-check.log" || fail "V: check mode doesn't show the new record"
  grep -q "would be: $REDIRECT A 213.186.33.5 (OVH parking) -> $IP" "$LOGS/v-check.log" || fail "V: check mode doesn't show the parked record"
  role v-real
  zones "
ip = '$IP'
assert rec('codeqlick.com', 'meetings') == [ip], 'meetings'
assert rec('codeqlick.com', 'citas') == ['203.0.113.9'], 'citas was changed'
assert rec('codeqlick.com', 'account') == [] and rec('codeqlick.com', 'account', 'CNAME') == ['elsewhere.example.'], 'account was changed'
assert rec('codeqlick.com', '') == ['203.0.113.7'] and rec('codeqlick.com', '', 'MX') == ['mail.example.'], 'a name that is not the role\'s'
assert rec('$REDIRECT', '') == [ip] and rec('$REDIRECT', 'www') == [ip] and rec('$REDIRECT', 'www', 'CNAME') == [], 'the parked domain'
assert rec('$REDIRECT', '', 'MX') == ['mx1.example.'], 'the MX'
assert rec('$REDIRECT', 'shop') == ['213.186.33.5'] and rec('$REDIRECT', 'vpn') == ['203.0.113.8'] and rec('$REDIRECT', 'docs', 'CNAME') == ['elsewhere.example.'], 'a name of the zone nobody listed'
assert rec('codeqlick.com', 'status') == [], 'a name with only IPv6 elsewhere'
assert sorted(rec('$REDIRECT2', '')) == sorted(['203.0.113.9', ip]) and rec('$REDIRECT2', 'www') == [] and rec('$REDIRECT2', 'www', 'CNAME') == ['$REDIRECT2.'], 'the domain kept elsewhere'
assert rec('$HOSTING', '') == [ip] and rec('$HOSTING', '*') == [ip] and rec('$HOSTING', 'www') == [ip], 'the hosting domain'
assert [z[n].get('refreshed') for n in ('codeqlick.com', '$REDIRECT', '$REDIRECT2', '$HOSTING')] == [1, 1, None, 1], 'one refresh per changed zone'"
  for n in citas.codeqlick.com account.codeqlick.com status.codeqlick.com $REDIRECT2 www.$REDIRECT2; do grep -qE "(\"|- |^ *)$n was left alone" "$LOGS/v-real.log" || fail "V: no note about $n"; done
  grep -q 'no DNS zone not-ours-example.test' "$LOGS/v-real.log" || fail "V: no note about the zone OVH doesn't have"
  for f in v-check v-real; do if grep -q 'ci-secret\|ci-consumer\|ci-application' "$LOGS/$f.log"; then fail "V: a key is in $f.log"; fi; done
  serving V
  : >"$LOGS/ovh-calls"
  role v-again
  assert_changed v-again zero
  [ -z "$(ovh_writes)" ] || { ovh_writes >&2; fail "V: a second run wrote to OVH"; }
  no_dns="--skip-tags dns"
fi

if want V2; then
  say "V2. OVH fails: the run stops before Nginx's files, and the next one completes it"
  reset_machine
  api_site old tls
  certbot certonly --cert-name $HOSTING -d $HOSTING -d "*.$HOSTING"
  role v2-first
  no_dns=""
  zones "drop('codeqlick.com', 'meetings'); z['codeqlick.com']['broken'] = True"
  printf '# a change\n' >>"$ROOT/deploy/nginx/cloud-hosting.conf.template"
  snapshot "$LOGS/v2a.snap"
  role_fails v2-broken
  grep -q "OVH's API answered 500" "$LOGS/v2-broken.log" || fail "V2: the failure doesn't say OVH failed"
  if grep -q 'ci-secret\|ci-consumer\|ci-application' "$LOGS/v2-broken.log"; then fail "V2: a key is in the failure"; fi
  snapshot "$LOGS/v2b.snap"
  same "$LOGS/v2a.snap" "$LOGS/v2b.snap" "V2: something of Nginx's was written although OVH failed"
  role v2-skip --skip-tags dns
  grep -q '# a change' /etc/nginx/sites-available/cloud-hosting.conf || fail "V2: --skip-tags dns didn't run the rest"
  zones "z['codeqlick.com']['broken'] = 'refresh'"
  role_fails v2-unpublished
  zones "assert rec('codeqlick.com', 'meetings') == ['$IP'], 'the record'; z['codeqlick.com']['refreshed'] = 0; del z['codeqlick.com']['broken']"
  role v2-check --check --diff
  grep -q 'codeqlick.com: would publish what an earlier run' "$LOGS/v2-check.log" || fail "V2: check mode doesn't mention the unpublished change"
  role v2-published
  zones "assert z['codeqlick.com']['refreshed'] == 1, 'the change stayed unpublished'"
  [ -z "$(find /var/lib/codeqlick-dns -mindepth 1)" ] || fail "V2: the mark of the unpublished zone stayed"

  say "V2. a hosting domain kept elsewhere stays whole; an IPv6 address left on a moved name is said"
  zones "
drop('$HOSTING', '', '*'); put('$HOSTING', '', '203.0.113.9'); put('$HOSTING', 'www', '213.186.33.5')
drop('$REDIRECT', ''); put('$REDIRECT', '', '213.186.33.5'); put('$REDIRECT', '', '2001:db8::2', 'AAAA')"
  role v2-elsewhere
  zones "
assert rec('$HOSTING', '') == ['203.0.113.9'] and rec('$HOSTING', '*') == [] and rec('$HOSTING', 'www') == ['213.186.33.5'], 'the hosting domain kept elsewhere'
assert rec('$REDIRECT', '') == ['$IP'] and rec('$REDIRECT', '', 'AAAA') == ['2001:db8::2'], 'the moved name'
drop('$HOSTING', '', 'www'); put('$HOSTING', '', '$IP'); put('$HOSTING', '*', '$IP'); drop('$REDIRECT', ''); put('$REDIRECT', '', '$IP'); z['$REDIRECT']['refreshed'] = 0"
  grep -q "$REDIRECT still has an IPv6 address (2001:db8::2)" "$LOGS/v2-elsewhere.log" || fail "V2: no note about the IPv6 address"

  say "V2. a run killed with a file Nginx rejects: with the DNS role on, the next one still recovers"
  cp "$ROOT/deploy/nginx/cloud-hosting.conf.template" "$LOGS/template.keep"
  printf 'this_is_not_a_directive on;\n' >>"$ROOT/deploy/nginx/cloud-hosting.conf.template"
  printf t >/tmp/cq-kill-marker
  sleep 1
  role_fails v2-killed
  rm -f /tmp/cq-kill-marker
  killed_run_gone
  if nginx -t -q 2>/dev/null; then fail "V2: the kill left nothing invalid on disk: nothing to prove"; fi
  cp "$LOGS/template.keep" "$ROOT/deploy/nginx/cloud-hosting.conf.template"
  role v2-recovered
  no_journal "V2: the journal was left"

  say "V2. OVH deletes a CNAME and then fails: the next run makes the A record; a CNAME of the hosting domain stays"
  zones "
drop('$REDIRECT', 'www'); put('$REDIRECT', 'www', '$REDIRECT.', 'CNAME'); z['$REDIRECT']['broken'] = 'POST'
put('$HOSTING', 'www', '$HOSTING.', 'CNAME')"
  role_fails v2-swap
  zones "assert rec('$REDIRECT', 'www', 'CNAME') == [] and rec('$REDIRECT', 'www') == [], 'the failure point'; del z['$REDIRECT']['broken']"
  role v2-swapped
  zones "
assert rec('$REDIRECT', 'www') == ['$IP'] and z['$REDIRECT']['refreshed'] == 1, 'the interrupted swap'
assert rec('$HOSTING', 'www', 'CNAME') == ['$HOSTING.'], 'the hosting domain\\'s CNAME'"

  say "V2. keys OVH refuses stop the run; Nginx broken by someone else stops it before any record"
  sed -i 's/^OVH_APPLICATION_KEY=.*/OVH_APPLICATION_KEY=wrong/' "$ROOT/.env"
  role_fails v2-refused
  grep -q "OVH's API answered 403" "$LOGS/v2-refused.log" || fail "V2: refused keys are not said"
  sed -i 's/^OVH_APPLICATION_KEY=.*/OVH_APPLICATION_KEY=ci-application/' "$ROOT/.env"
  zones "drop('codeqlick.com', 'meetings')"
  cp -a /etc/nginx/sites-available/$OTHER.conf "$LOGS/other.conf.keep"
  printf 'this_is_not_a_directive on;\n' >>/etc/nginx/sites-available/$OTHER.conf
  : >"$LOGS/ovh-calls"
  role_fails v2-nginx
  [ -z "$(ovh_writes)" ] || fail "V2: a record was changed although Nginx was already broken"
  cp -a "$LOGS/other.conf.keep" /etc/nginx/sites-available/$OTHER.conf

  say "V2. without OVH's keys nothing is asked, and the rest runs"
  sed -i '/^OVH_CONSUMER_KEY=/d' "$ROOT/.env"
  : >"$LOGS/ovh-calls"
  role v2-nokeys
  [ ! -s "$LOGS/ovh-calls" ] || fail "V2: OVH was asked without keys"
  grep -q 'no DNS record was looked at' "$LOGS/v2-nokeys.log" || fail "V2: nothing said about the missing keys"
  serving "V2 (without keys)"
  no_dns="--skip-tags dns"
fi

# --- R. what the installer does when installing would touch other packages -----------------------------------------
say "R. the installer stops when python3-venv would upgrade or remove an installed package"
reset_machine
mkdir -p "$LOGS/aptfake"
cat >"$LOGS/aptfake/dpkg" <<'FAKE'
#!/bin/sh
exit 1
FAKE
cat >"$LOGS/aptfake/apt-get" <<'FAKE'
#!/bin/sh
case " $* " in
  *" -s "*) cat "$FAKE_PLAN" ;;
  *" install "*) echo installed >"$FAKE_DONE" ;;
esac
exit 0
FAKE
chmod 0755 "$LOGS/aptfake/dpkg" "$LOGS/aptfake/apt-get"
printf '%s\n' 'Inst libc6 [2.39-0ubuntu8.1] (2.39-0ubuntu8.2 Ubuntu:24.04/noble-updates [amd64])' \
  'Inst python3-venv (3.12.3-0ubuntu2 Ubuntu:24.04/noble [amd64])' >"$LOGS/plan-upgrade"
printf '%s\n' 'Inst python3-venv (3.12.3-0ubuntu2 Ubuntu:24.04/noble [amd64])' >"$LOGS/plan-clean"
rm -f "$LOGS/apt-done"
if PATH="$LOGS/aptfake:$PATH" FAKE_PLAN="$LOGS/plan-upgrade" FAKE_DONE="$LOGS/apt-done" \
  sh -c ". '$ROOT/deploy/ansible-install.sh'; install_ansible '$ROOT/deploy/runner/ansible/requirements.txt'" >"$LOGS/apt-upgrade.log" 2>&1; then
  fail "R: the installer went on although it would upgrade a package"
fi
grep -q 'would upgrade or remove' "$LOGS/apt-upgrade.log" || fail "R: the refusal doesn't say why"
[ ! -e "$LOGS/apt-done" ] || fail "R: it installed anyway"
PATH="$LOGS/aptfake:$PATH" FAKE_PLAN="$LOGS/plan-clean" FAKE_DONE="$LOGS/apt-done" \
  sh -c ". '$ROOT/deploy/ansible-install.sh'; install_ansible '$ROOT/deploy/runner/ansible/requirements.txt'" >"$LOGS/apt-clean.log" 2>&1 \
  || { cat "$LOGS/apt-clean.log" >&2; fail "R: a plain install of the package was refused"; }
[ -e "$LOGS/apt-done" ] || fail "R: a plain install wasn't done"


other_ok "the end"
say "All good."
