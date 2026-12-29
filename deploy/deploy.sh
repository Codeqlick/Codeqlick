#!/bin/sh
# Releases what is on `main`: run on the server from /srv/codeqlick as the deploy user.
#
#   ./deploy/deploy.sh                  pull main, get its images, restart, verify
#   ./deploy/deploy.sh --commit <sha>   the same, but exactly that commit of main (what the Deploy
#                                       workflow's gate checked); if the checkout is already ahead of
#                                       it a newer release is in and nothing is touched
#   ./deploy/deploy.sh --no-pull        release the current checkout, without fetching main
#   ./deploy/deploy.sh --tag <sha>      go back to an earlier release's images (40 hex characters)
#
# The images are built by GitHub Actions (.github/workflows/images.yml) and tagged with the full
# commit that last changed what goes into them (the paths in deploy/image-paths, which the workflow
# uses too), so a commit that changes no image keeps the tag and recreates no container; this script
# pulls the three of that commit (api, web, site-builder) and starts them. When they can't be pulled
# (not published yet, registry down, package private, or the image build of that commit failed) it
# says so and builds them here from the same checkout, as it always did. The old containers keep
# serving until the restart, so downtime is limited to it.
# Afterwards every service must report healthy and the site and API must answer; if not, the stack
# is started once more (a failed container replacement is the usual cause) and checked again.
# Only once the release serves is its tag written to RELEASE_TAG in .env, so that every later
# `docker compose` command in this folder (monitor, backup, by hand) uses the same images; a failed
# release leaves the previous tag in place. The images of the previous release are kept to go back.
# cloud-pg is recreated only when deploy/cloud-pg changed (release_cloud_pg below).
# Exits non-zero when the release is not serving, or when cloud-pg doesn't come back healthy.
set -eu

cd "$(dirname "$0")/.."
COMPOSE="docker compose -f docker-compose.prod.yml"
SERVICES="db api web backup site-builder"
# The services whose images GitHub builds (the `pull` below names the same three), and the
# registry's names (docker-compose.prod.yml).
IMAGE_SERVICES="api web site-builder"
REGISTRY=ghcr.io/codeqlick/codeqlick
# Where the release before the current one is remembered, to keep its images.
PREVIOUS_STAMP=.deploy-state/previous-release

usage() {
  echo "Usage: ./deploy/deploy.sh [--no-pull | --commit <40-character commit> | --tag <40-character commit>]" >&2
  exit 2
}

pull=1
tag=
go_back=
commit=
no_history=
while [ $# -gt 0 ]; do
  case "$1" in
    --no-pull) pull=0 ;;
    --commit)
      [ $# -ge 2 ] || usage
      commit="$2"
      shift
      ;;
    --tag)
      [ $# -ge 2 ] || usage
      go_back=1
      tag="$2"
      shift
      ;;
    *) usage ;;
  esac
  shift
done
if [ -n "$go_back" ] && ! printf '%s\n' "$tag" | grep -Eq '^[0-9a-f]{40}$'; then
  echo "--tag takes the full commit of a release: 40 lowercase hexadecimal characters" >&2
  exit 2
fi
if [ -n "$commit" ] && { [ -n "$go_back" ] || [ "$pull" = 0 ] || ! printf '%s\n' "$commit" | grep -Eq '^[0-9a-f]{40}$'; }; then
  echo "--commit takes a full commit (40 lowercase hexadecimal characters) and no other option" >&2
  exit 2
fi

# Ports as configured in .env, with the same defaults as docker-compose.prod.yml.
setting() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1; }
WEB_PORT="$(setting WEB_PORT)"
API_PORT="$(setting API_PORT)"
WEB_PORT="${WEB_PORT:-3010}"
API_PORT="${API_PORT:-4010}"

log() { printf '\n==> %s\n' "$*"; }

# The last commit that changed what goes into the images (deploy/image-paths), found in this
# checkout's history; fails, saying why, when the history can't tell (shallow clone, none found).
image_commit() {
  [ -f deploy/image-paths ] || { echo "deploy/image-paths is missing" >&2; return 1; }
  if [ "$(git rev-parse --is-shallow-repository 2> /dev/null)" != false ]; then
    echo "this checkout has no full history (shallow)" >&2
    return 1
  fi
  found="$(xargs git log -1 --format=%H -- < deploy/image-paths 2> /dev/null || true)"
  if ! printf '%s\n' "$found" | grep -Eq '^[0-9a-f]{40}$'; then
    echo "no commit of its history changed them" >&2
    return 1
  fi
  printf '%s\n' "$found"
}

# The three images of $RELEASE_TAG are all in the local Docker.
images_here() {
  for name in $IMAGE_SERVICES; do
    docker image inspect "$REGISTRY-$name:$RELEASE_TAG" > /dev/null 2>&1 || return 1
  done
}

# Writes RELEASE_TAG to .env (one line, the others untouched); sed -i replaces the file in one step.
persist_tag() {
  [ -f .env ] || : > .env
  if grep -q '^RELEASE_TAG=' .env; then
    sed -i "s/^RELEASE_TAG=.*/RELEASE_TAG=$1/" .env
  else
    [ -z "$(tail -c 1 .env)" ] || echo >> .env
    printf 'RELEASE_TAG=%s\n' "$1" >> .env
  fi
}

# Removes the images of the other releases, keeping this one and the one before it (to go back).
# What a container uses can't be removed, and isn't.
prune_images() {
  keep_previous="$PREVIOUS_TAG"
  if [ "$PREVIOUS_TAG" = "$RELEASE_TAG" ]; then
    # The same release again: the one before it is the one remembered.
    keep_previous="$(cat "$PREVIOUS_STAMP" 2> /dev/null || true)"
  elif [ -n "$PREVIOUS_TAG" ]; then
    mkdir -p "$(dirname "$PREVIOUS_STAMP")"
    printf '%s\n' "$PREVIOUS_TAG" > "$PREVIOUS_STAMP"
  fi
  for name in $IMAGE_SERVICES; do
    docker image ls --format '{{.Tag}}' "$REGISTRY-$name" 2> /dev/null | while IFS= read -r old; do
      case "$old" in "$RELEASE_TAG" | "$keep_previous" | '<none>' | '') continue ;; esac
      docker image rm "$REGISTRY-$name:$old" > /dev/null 2>&1 || true
    done
  done
  docker image prune -f > /dev/null
  if printf '%s\n' "$keep_previous" | grep -Eq '^[0-9a-f]{40}$'; then
    echo "To go back to the previous release: ./deploy/deploy.sh --tag $keep_previous"
  fi
}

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

# With --commit: the checkout is already past that commit. Stops the whole script, touching nothing:
# fine when a newer release is in, an error when what serves isn't this checkout's (a newer release
# failed, or someone went back with --tag). The same commit is released again.
already_ahead() {
  [ -n "$commit" ] || return 1
  [ "$(git rev-parse HEAD)" != "$commit" ] || return 1
  git merge-base --is-ancestor "$commit" HEAD || return 1
  if [ "$PREVIOUS_TAG" != "$(image_commit)" ]; then
    log "This checkout ($(git log --oneline -1)) is already past $commit, but what serves is '$PREVIOUS_TAG', not its images: a newer release failed or was undone. Not releasing; ./deploy/deploy.sh releases main."
    exit 1
  fi
  log "This checkout ($(git log --oneline -1)) is already past $commit: a newer release is in. Nothing to do."
  exit 0
}

# The tag now in .env: the release this one replaces. Read before anything changes it.
PREVIOUS_TAG="$(setting RELEASE_TAG)"

if [ -n "$go_back" ]; then
  # A commit that changed no image has no images of its own: the last one before it that did.
  if git cat-file -e "$tag^{commit}" 2> /dev/null; then
    resolved="$(xargs git log -1 --format=%H "$tag" -- < deploy/image-paths 2> /dev/null || true)"
    if printf '%s\n' "$resolved" | grep -Eq '^[0-9a-f]{40}$' && [ "$resolved" != "$tag" ]; then
      echo "$tag changed no image: its images are those of $resolved"
      tag="$resolved"
    fi
  fi
  RELEASE_TAG="$tag"
  log "Going back to the release $tag"
  echo "Only the images of api, web and site-builder go back. This checkout, the compose file and"
  echo "the scripts stay as they are, and the database migrations a later release applied are NOT"
  echo "undone: an older API may not work with the newer schema. Restore a backup if it doesn't."
else
  if [ "$pull" = 1 ]; then
    log "Pulling main"
    git fetch origin main
    target=FETCH_HEAD
    if [ -n "$commit" ]; then
      # Exactly the commit that was checked: only if it is main's, and never past it.
      if ! git merge-base --is-ancestor "$commit" FETCH_HEAD 2> /dev/null; then
        echo "$commit is not in main's history: not releasing" >&2
        exit 1
      fi
      target="$commit"
    fi
    if ! already_ahead && ! git merge --ff-only "$target"; then
      if ! git diff --quiet HEAD --; then
        log "This checkout has local changes that main also touches: not releasing, nothing was changed"
        git status --short
        exit 1
      fi
      # main's history was rewritten (only commit messages changed): find the new main's commit with
      # exactly the files checked out, move onto it and fast-forward from there. Refuse anything else.
      tree="$(git rev-parse 'HEAD^{tree}')"
      same="$(git log --format='%H %T' FETCH_HEAD | awk -v t="$tree" '$2 == t { print $1; exit }')"
      if [ -n "$same" ]; then
        log "main's history was rewritten: following it from $(git log --oneline -1 "$same")"
        git reset --hard "$same"
        already_ahead || git merge --ff-only "$target"
      else
        log "main can't be fast-forwarded and no commit of it has these files: not releasing"
        exit 1
      fi
    fi
  fi
  log "Releasing $(git log --oneline -1)"
  if RELEASE_TAG="$(image_commit)"; then
    echo "Its images are those of $RELEASE_TAG, the last commit that changed them"
  else
    RELEASE_TAG=local
    no_history=1
  fi
fi
# Every docker compose command below, and the ones of other scripts until .env has the tag, take it
# from here. `local` is what the compose file uses when nothing sets it.
export RELEASE_TAG

built_here=
if [ -n "$no_history" ]; then
  log "Can't tell which published images belong to this checkout (see above): building them here, tagged local"
  built_here=1
elif [ -z "$go_back" ] && ! git diff --quiet HEAD --; then
  # Files changed on the server: the published images don't have those changes.
  log "This checkout has local changes: building the images here, not pulling"
  git status --short
  RELEASE_TAG=local
  built_here=1
else
  # Pull, then look at what is here: pulled now or already on the server, either serves.
  $COMPOSE pull api web site-builder ||
    echo "The images of $RELEASE_TAG couldn't be pulled (not published yet, registry down, the packages are private, or that commit's image build failed)."
  if images_here; then
    log "The images of $RELEASE_TAG are here: nothing is built"
  elif [ -n "$go_back" ]; then
    echo "The images of $tag are neither published nor here: nothing to go back to." >&2
    echo "Use the commit of an earlier release that changed an image (the last one before the one you want)." >&2
    exit 1
  else
    log "Building the images here (the running containers keep serving)"
    built_here=1
  fi
fi
if [ -n "$built_here" ]; then
  $COMPOSE build
fi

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
$COMPOSE up -d --no-build || true

log "Waiting for every service to be healthy and the site and API to answer"
if ! verify; then
  log "Not serving yet: starting the stack again"
  $COMPOSE up -d --no-build || true
  if ! verify; then
    log "RELEASE FAILED: the site is not serving"
    $COMPOSE ps -a
    $COMPOSE logs --tail 40 api web
    exit 1
  fi
fi

log "Serving"
$COMPOSE ps --format 'table {{.Service}}\t{{.Status}}'
persist_tag "$RELEASE_TAG"
prune_images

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
  # never rewrites a site: leave it to deploy/setup-webapps.sh, which installs the new helper.
  if [ "$app" = status ] && ! grep -qs '^ *# serves: status' /usr/local/sbin/codeqlick-webapp-site; then
    echo "status.codeqlick.com waits for: sudo ./deploy/setup-webapps.sh"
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
