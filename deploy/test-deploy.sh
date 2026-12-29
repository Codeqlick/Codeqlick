#!/bin/sh
# Test of deploy/deploy.sh with stand-ins for docker, git, curl, sudo and sleep in a temporary
# folder: nothing real is touched. CI runs it (.github/workflows/scripts.yml); run it by hand with
#   sh deploy/test-deploy.sh
#
# Covered: a normal release pulls the three images and builds nothing; a pull that fails builds
# here; a release that doesn't serve leaves the tag as it was; `--tag` goes back (and refuses what
# isn't a full commit, or images that exist nowhere); `--no-pull`; a checkout with local changes;
# the previous release's images are kept and older ones removed; `.env`'s other lines survive.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT INT TERM

REPO="$T/repo"
STATE="$T/state"
BIN="$T/bin"
mkdir -p "$REPO/deploy/cloud-pg" "$STATE" "$BIN"
cp "$here/deploy.sh" "$here/image-paths" "$REPO/deploy/"
printf '#!/bin/sh\n' > "$REPO/deploy/webapps.sh"
chmod +x "$REPO/deploy/webapps.sh"
: > "$REPO/deploy/cloud-pg/entrypoint.sh"
: > "$REPO/deploy/cloud-pg/pg_hba.conf"
: > "$STATE/images"
: > "$STATE/calls"

cat > "$BIN/docker" <<'STUB'
#!/bin/sh
# Stand-in: logs every call with the RELEASE_TAG it saw, and keeps a list of the local images.
echo "RELEASE_TAG=${RELEASE_TAG:-} docker $*" >> "$STATE/calls"
reg=ghcr.io/codeqlick/codeqlick
add_images() {
  for svc in "$@"; do
    case "$svc" in
      api | web | site-builder) echo "$reg-$svc:${RELEASE_TAG:-local}" >> "$STATE/images" ;;
    esac
  done
}
case "$1" in
  image)
    case "$2" in
      ls) sed -n "s|^$5:||p" "$STATE/images" ;;
      rm)
        grep -vxF "$3" "$STATE/images" > "$STATE/images.new" || true
        mv "$STATE/images.new" "$STATE/images"
        ;;
      inspect)
        grep -qxF "$3" "$STATE/images"
        exit $?
        ;;
    esac
    ;;
  compose)
    shift 3
    case "$1" in
      pull)
        if [ -f "$STATE/pull_fails" ]; then
          echo "denied: requested access to the resource is denied" >&2
          exit 1
        fi
        shift
        add_images "$@"
        ;;
      build) add_images api web site-builder ;;
      ps)
        case "$*" in
          *-q*) ;;
          *'{{.Service}} {{.Health}}'*)
            for last in "$@"; do :; done
            if [ -f "$STATE/unhealthy" ]; then echo "$last starting"; else echo "$last healthy"; fi
            ;;
        esac
        ;;
    esac
    ;;
esac
exit 0
STUB

cat > "$BIN/git" <<'STUB'
#!/bin/sh
echo "git $*" >> "$STATE/calls"
case "$1" in
  rev-parse)
    case "$2" in
      HEAD) cat "$STATE/head" ;;
      --is-shallow-repository) if [ -f "$STATE/shallow" ]; then echo true; else echo false; fi ;;
      *) echo tree ;;
    esac
    ;;
  log)
    # The last commit that changed the images' paths: what the test says it is, or nothing.
    case "$*" in
      *--format=%H*) [ -f "$STATE/nohistory" ] || cat "$STATE/imagecommit" ;;
      *) echo "abc1234 a commit" ;;
    esac
    ;;
  diff)
    [ ! -f "$STATE/dirty" ]
    exit $?
    ;;
esac
exit 0
STUB

cat > "$BIN/curl" <<'STUB'
#!/bin/sh
[ ! -f "$STATE/down" ]
STUB
printf '#!/bin/sh\nexit 0\n' > "$BIN/sudo"
printf '#!/bin/sh\nexit 0\n' > "$BIN/sleep"
chmod +x "$BIN/docker" "$BIN/git" "$BIN/curl" "$BIN/sudo" "$BIN/sleep"

sha() { printf '%040d' 0 | tr 0 "$1"; }
A="$(sha a)"
B="$(sha b)"
C="$(sha c)"
D="$(sha d)"
E="$(sha e)"
F="$(sha f)"

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}
ok() { echo "ok: $*"; }

# release <head> [options]: runs deploy.sh in the stand-in world; its output is in $T/out, its exit
# status in $status, and the calls it made are the ones logged after this point.
release() {
  at="$1"
  shift
  release_at "$at" "$at" "$@"
}
# release_at <head> <last commit that changed the images> [options]
release_at() {
  printf '%s\n' "$1" > "$STATE/head"
  printf '%s\n' "$2" > "$STATE/imagecommit"
  shift 2
  : > "$STATE/calls"
  status=0
  (cd "$REPO" && PATH="$BIN:$PATH" STATE="$STATE" sh ./deploy/deploy.sh "$@") > "$T/out" 2>&1 || status=$?
}

expect_status() {
  if [ "$status" = "$1" ]; then
    ok "$2"
  else
    fail "$2 (exit status $status, expected $1)"
    sed 's/^/    /' "$T/out" >&2
  fi
}
check() {
  # check <description> <command...>: ok when the command succeeds.
  description="$1"
  shift
  if "$@"; then ok "$description"; else fail "$description"; fi
}
refute() {
  description="$1"
  shift
  if "$@"; then fail "$description"; else ok "$description"; fi
}
has_call() { grep -q -- "$1" "$STATE/calls"; }
has_output() { grep -q -- "$1" "$T/out"; }
env_tag() { sed -n 's/^RELEASE_TAG=//p' "$REPO/.env"; }
env_is() { [ "$(env_tag)" = "$1" ]; }
has_image() { grep -qxF "ghcr.io/codeqlick/codeqlick-$1:$2" "$STATE/images"; }
expect_call() { check "$2" has_call "$1"; }
expect_no_call() { refute "$2" has_call "$1"; }
expect_output() { check "$2" has_output "$1"; }
expect_env() { check "$2" env_is "$1"; }
expect_image() { check "$3" has_image "$1" "$2"; }
expect_no_image() { refute "$3" has_image "$1" "$2"; }

# .env with other settings, the last one without a final newline.
printf 'WEB_PORT=3010\nCOMPOSE_PROFILES=turn,cloud-data\nSMTP_HOST=smtp.example.test' > "$REPO/.env"

echo "== a normal release pulls the three images and builds nothing"
release "$A"
expect_status 0 "release A serves"
expect_call "docker compose -f docker-compose.prod.yml pull api web site-builder" "pulls api, web and site-builder"
expect_no_call "docker compose -f docker-compose.prod.yml build" "builds nothing"
expect_call "RELEASE_TAG=$A docker compose -f docker-compose.prod.yml up -d" "starts the containers with the commit as tag"
expect_env "$A" "the tag is written to .env once serving"
check ".env keeps WEB_PORT" grep -qx 'WEB_PORT=3010' "$REPO/.env"
check ".env keeps COMPOSE_PROFILES" grep -qx 'COMPOSE_PROFILES=turn,cloud-data' "$REPO/.env"
check ".env keeps its last line, which had no newline" grep -qx 'SMTP_HOST=smtp.example.test' "$REPO/.env"
check "one RELEASE_TAG line" test "$(grep -c '^RELEASE_TAG=' "$REPO/.env")" = 1

echo "== the next release keeps the previous release's images and removes older ones"
release "$B"
expect_status 0 "release B serves"
expect_env "$B" "the tag moves to B"
expect_image api "$A" "A's images stay (to go back)"
expect_output "deploy.sh --tag $A" "says how to go back"
release "$C"
expect_status 0 "release C serves"
expect_image web "$B" "B's images stay"
expect_no_image web "$A" "A's images are removed"
expect_no_image site-builder "$A" "A's site-builder image is removed"
release "$C"
expect_status 0 "the same release again serves"
expect_image api "$B" "the release before it is still kept"

echo "== a commit that changes no image keeps the tag and its images"
G="$(sha 1)"
release_at "$G" "$C"
expect_status 0 "a docs-only commit serves"
expect_call "RELEASE_TAG=$C docker compose -f docker-compose.prod.yml pull api web site-builder" "pulls the images of the last image commit"
expect_no_call "RELEASE_TAG=$G" "never uses the docs commit as tag"
expect_no_call "docker compose -f docker-compose.prod.yml build" "builds nothing"
expect_env "$C" "the tag stays C"
expect_image api "$B" "the previous release's images are still kept"

echo "== no usable history builds here, tagged local"
touch "$STATE/shallow"
release_at "$G" "$C"
expect_status 0 "a shallow checkout serves"
expect_output "shallow" "says why"
expect_no_call "docker compose -f docker-compose.prod.yml pull" "doesn't pull"
expect_call "RELEASE_TAG=local docker compose -f docker-compose.prod.yml build" "builds as local"
rm -f "$STATE/shallow"
touch "$STATE/nohistory"
release_at "$G" "$C"
expect_status 0 "a history with no image commit serves"
expect_output "no commit of its history" "says why"
expect_call "RELEASE_TAG=local docker compose -f docker-compose.prod.yml build" "builds as local"
rm -f "$STATE/nohistory"
release "$C"
expect_env "$C" "the next release goes back to a real tag"

echo "== the image paths are the same in the workflow and in deploy/image-paths"
workflow="$here/../.github/workflows/images.yml"
want="$(sort "$here/image-paths")"
for event in push pull_request; do
  got="$(awk -v e="  $event:" '$0 == e { on = 1; next } /^  [a-z_]+:/ { on = 0 } on && /^      - / { print }' "$workflow" |
    sed "s/^      - '//; s/'\$//; s|/\*\*\$||" | sort)"
  check "$event paths of images.yml equal deploy/image-paths" test "$got" = "$want"
done

echo "== a pull that fails builds here"
: > "$STATE/pull_fails"
release "$D"
expect_status 0 "release D serves"
expect_output "building them here" "says the images couldn't be pulled and are built here"
expect_call "RELEASE_TAG=$D docker compose -f docker-compose.prod.yml build" "builds with the commit as tag"
expect_env "$D" "the tag is written"
rm -f "$STATE/pull_fails"

echo "== a release that doesn't serve leaves the tag as it was"
touch "$STATE/unhealthy"
release "$E"
expect_status 1 "release E fails"
expect_output "RELEASE FAILED" "says so"
expect_env "$D" "the tag stays D"
rm -f "$STATE/unhealthy"

echo "== --tag goes back"
release "$E" --tag "$C"
expect_status 0 "going back to C serves"
expect_no_call "^git fetch" "doesn't fetch main"
expect_no_call "docker compose -f docker-compose.prod.yml build" "builds nothing"
expect_call "RELEASE_TAG=$C docker compose -f docker-compose.prod.yml up -d" "starts the images of C"
expect_output "NOT" "warns the migrations aren't undone"
expect_env "$C" "the tag is C"

echo "== --tag of a release that exists nowhere"
: > "$STATE/pull_fails"
release "$E" --tag "$F"
expect_status 1 "refuses"
expect_no_call " up -d" "starts nothing"
expect_env "$C" "the tag stays C"
rm -f "$STATE/pull_fails"

echo "== --tag whose images can be pulled"
release "$E" --tag "$F"
expect_status 0 "goes back to a release that has to be pulled"
expect_call "docker compose -f docker-compose.prod.yml pull api web site-builder" "pulls it"
expect_env "$F" "the tag is F"

echo "== --tag is strict"
for bad in abc "${A}0" "$(printf '%s' "$A" | tr a A)" "$(printf '%s' "$A" | cut -c2-)" "g$(printf '%s' "$A" | cut -c2-)" "$A;touch x" ""; do
  release "$E" --tag "$bad"
  expect_status 2 "refuses --tag '$bad'"
  expect_no_call "docker" "touches no container"
done
release "$E" --tag
expect_status 2 "refuses --tag without a value"
release "$E" --bogus
expect_status 2 "refuses an unknown option"
expect_env "$F" "the tag is still F"

echo "== --no-pull releases the current checkout without fetching"
release "$A" --no-pull
expect_status 0 "serves"
expect_no_call "^git fetch" "doesn't fetch main"
expect_call "RELEASE_TAG=$A docker compose -f docker-compose.prod.yml pull" "takes the commit's images"
expect_env "$A" "the tag is the checkout's commit"

echo "== a checkout with local changes is built here, never pulled"
touch "$STATE/dirty"
release "$B" --no-pull
expect_status 0 "serves"
expect_no_call "docker compose -f docker-compose.prod.yml pull" "doesn't pull"
expect_call "RELEASE_TAG=local docker compose -f docker-compose.prod.yml build" "builds as local"
expect_env "local" "the tag is local"
rm -f "$STATE/dirty"

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "All checks passed."
