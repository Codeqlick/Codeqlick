#!/bin/sh
# Releases what is on `main`: run on the server from /srv/codeqlick as the deploy user.
#
#   ./deploy/deploy.sh             pull, build, restart, verify
#   ./deploy/deploy.sh --no-pull   rebuild and restart the current checkout
#
# Images are built while the old containers keep serving, so downtime is limited to the restart.
# Afterwards every service must report healthy and the site and API must answer; if not, the stack
# is started once more (a failed container replacement is the usual cause) and checked again.
# cloud-pg is recreated only when deploy/cloud-pg changed (release_cloud_pg below).
# Exits non-zero when the release is not serving, or when cloud-pg doesn't come back healthy.
set -eu

cd "$(dirname "$0")/.."
COMPOSE="docker compose -f docker-compose.prod.yml"
SERVICES="db api web backup site-builder"

# Ports as configured in .env, with the same defaults as docker-compose.prod.yml.
setting() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1; }
WEB_PORT="$(setting WEB_PORT)"
API_PORT="$(setting API_PORT)"
WEB_PORT="${WEB_PORT:-3010}"
API_PORT="${API_PORT:-4010}"

log() { printf '\n==> %s\n' "$*"; }

all_healthy() {
  for service in $SERVICES; do
    $COMPOSE ps --format '{{.Service}} {{.Health}}' "$service" 2>/dev/null | grep -q "^$service healthy$" ||
      return 1
  done
}

serving() {
  curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$WEB_PORT/en" &&
    curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$API_PORT/v1/health"
}

# Waits up to three minutes for every service to be healthy and both endpoints to answer.
verify() {
  attempts=0
  until all_healthy && serving; do
    attempts=$((attempts + 1))
    [ "$attempts" -ge 36 ] && return 1
    sleep 5
  done
}

# cloud-pg, Cloud's databases (architecture 4.13 "Databases", decision 47), reads its entrypoint and
# pg_hba.conf only when its container starts. They are mounted as single files, and `up -d` doesn't
# recreate it when only they change, so a change to them reached it only by hand (decision 154).
# Here it is recreated when their hash differs from the one of its last release, kept in
# CLOUD_PG_STAMP (none yet: recreated), and only then, because recreating drops every team's
# connections for a few seconds. Skipped while the cloud-data profile is off.
CLOUD_PG_STAMP=.deploy-state/cloud-pg.sha256

cloud_pg_container() { $COMPOSE ps -q cloud-pg 2>/dev/null || true; }

cloud_pg_hash() {
  cat deploy/cloud-pg/entrypoint.sh deploy/cloud-pg/pg_hba.conf | sha256sum | cut -d ' ' -f 1
}

cloud_pg_sql() { $COMPOSE exec -T cloud-pg psql -U cqadmin -d postgres -Atc "$1" 2>/dev/null; }

# Waits up to two minutes for cloud-pg to be healthy.
cloud_pg_healthy() {
  attempts=0
  until $COMPOSE ps --format '{{.Health}}' cloud-pg 2>/dev/null | grep -q '^healthy$'; do
    attempts=$((attempts + 1))
    [ "$attempts" -ge 24 ] && return 1
    sleep 5
  done
}

# $1: cloud-pg's container before `up -d`. If `up -d` replaced it, the new one already started
# with the new files and isn't recreated a second time.
release_cloud_pg() {
  container="$(cloud_pg_container)"
  [ -n "$container" ] || return 0
  hash="$(cloud_pg_hash)"
  if [ "$(cat "$CLOUD_PG_STAMP" 2>/dev/null || true)" = "$hash" ]; then
    echo "cloud-pg: configuration unchanged, left running"
    return 0
  fi
  if [ "$container" != "$1" ]; then
    log "cloud-pg was started by this release with its new configuration"
  else
    log "cloud-pg's configuration changed: recreating it (teams' connections drop for a few seconds)"
    $COMPOSE up -d --force-recreate --no-deps cloud-pg || return 1
  fi
  if ! cloud_pg_healthy; then
    echo "cloud-pg is not healthy" >&2
    $COMPOSE ps -a cloud-pg
    $COMPOSE logs --tail 40 cloud-pg
    return 1
  fi
  timeout="$(cloud_pg_sql 'SHOW authentication_timeout')"
  errors="$(cloud_pg_sql 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL')"
  echo "cloud-pg: authentication_timeout=${timeout:-unknown}, pg_hba.conf errors=${errors:-unknown}"
  if [ "$errors" != 0 ]; then
    echo "cloud-pg's pg_hba.conf has errors, or they couldn't be read" >&2
    return 1
  fi
  mkdir -p "$(dirname "$CLOUD_PG_STAMP")"
  printf '%s\n' "$hash" >"$CLOUD_PG_STAMP"
}

if [ "${1:-}" != "--no-pull" ]; then
  log "Pulling main"
  git fetch origin main
  if ! git merge --ff-only FETCH_HEAD; then
    # main's history was rewritten (only commit messages changed): find the new main's commit with
    # exactly the files checked out, move onto it and fast-forward from there. Refuse anything else.
    tree="$(git rev-parse 'HEAD^{tree}')"
    same="$(git log --format='%H %T' FETCH_HEAD | awk -v t="$tree" '$2 == t { print $1; exit }')"
    if [ -n "$same" ]; then
      log "main's history was rewritten: following it from $(git log --oneline -1 "$same")"
      git reset --hard "$same"
      git merge --ff-only FETCH_HEAD
    else
      log "main can't be fast-forwarded and no commit of it has these files: not releasing"
      exit 1
    fi
  fi
fi
log "Releasing $(git log --oneline -1)"

log "Building images (the running containers keep serving)"
$COMPOSE build

# COMPOSE_PROFILES is kept as one line with each profile once. Compose reads only the last line,
# so a second line added for a new profile silently turned the others off (coturn stopped being
# released this way): the lines are joined, in order. coturn's profile was called `videochat`
# while the video chat existed and is `turn` now (it serves Meetings only): renamed so it keeps
# running. Rewritten only when something changes.
if grep -q '^COMPOSE_PROFILES=' .env 2>/dev/null; then
  current="$(sed -n 's/^COMPOSE_PROFILES=//p' .env)"
  profiles="$(printf '%s\n' "$current" | tr ',' '\n' | sed 's/^videochat$/turn/' |
    awk 'NF && !seen[$0]++' | paste -sd, -)"
  if [ "$current" != "$profiles" ]; then
    log "COMPOSE_PROFILES in .env becomes one line: $profiles"
    sed -i '/^COMPOSE_PROFILES=/d' .env
    printf 'COMPOSE_PROFILES=%s\n' "$profiles" >>.env
  fi
fi

cloud_pg_before="$(cloud_pg_container)"

log "Starting the new containers"
$COMPOSE up -d || true

log "Waiting for every service to be healthy and the site and API to answer"
if ! verify; then
  log "Not serving yet: starting the stack again"
  $COMPOSE up -d || true
  if ! verify; then
    log "RELEASE FAILED: the site is not serving"
    $COMPOSE ps -a
    $COMPOSE logs --tail 40 api web
    exit 1
  fi
fi

log "Serving"
$COMPOSE ps --format 'table {{.Service}}\t{{.Status}}'
docker image prune -f > /dev/null

cloud_pg_failed=
release_cloud_pg "$cloud_pg_before" || cloud_pg_failed=1

# Web apps whose subdomain isn't published yet (their Nginx site has no certificate), and the
# account site (account.codeqlick.com, decision 108) and status site (status.codeqlick.com,
# decision 151): the helper that deploy/setup-webapps.sh
# installs adds the DNS record, the site and the certificate. It never fails the release; the next
# one tries again.
for app in $(./deploy/webapps.sh) account status; do
  grep -qs ssl_certificate "/etc/nginx/sites-enabled/$app.codeqlick.com.conf" && continue
  # An installed helper that predates the status site would write it with an /ws of its own, and
  # never rewrites a site: leave it to deploy/setup-status-site.sh, which installs the new helper.
  if [ "$app" = status ] && ! grep -qs '^ *# serves: status' /usr/local/sbin/codeqlick-webapp-site; then
    echo "status.codeqlick.com waits for: sudo ./deploy/setup-status-site.sh"
    continue
  fi
  log "Publishing $app.codeqlick.com"
  sudo -n /usr/local/sbin/codeqlick-webapp-site "$app" ||
    echo "Warning: $app.codeqlick.com isn't published yet (if the error is about sudo, run sudo ./deploy/setup-webapps.sh once)."
done

if [ -n "$cloud_pg_failed" ]; then
  log "RELEASE FAILED: the site is serving, but cloud-pg isn't healthy with its new configuration"
  exit 1
fi
