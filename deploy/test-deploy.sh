#!/bin/sh
# Test of deploy/deploy.sh against REAL git repositories (a bare "origin", a clone that plays the
# server's checkout) with stand-ins for docker, curl, sudo and sleep in a temporary folder: nothing
# real is touched. CI runs it (.github/workflows/scripts.yml); by hand: sh deploy/test-deploy.sh
#
# Covered: the tag is the last commit that changed an image path (docs and compose commits keep it;
# several commits in one push; a merge commit; a rewritten history); `--commit` releases exactly that
# commit, refuses one that isn't main's and stops when the checkout is already past it; images are
# pulled and nothing is built, or built when the pull fails (and a failed build stops the release);
# a release that doesn't start, doesn't answer or needs a second `up -d`; `--tag` good, bad and a
# commit that changed no image; `--no-pull`; local changes; a shallow clone or a history with no image
# commit; the previous release's images are kept and older ones removed; `.env`'s other lines survive;
# the workflow's path filters equal deploy/image-paths.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT INT TERM
STATE="$T/state"
BIN="$T/bin"
mkdir -p "$STATE" "$BIN"
: > "$STATE/images"
: > "$STATE/calls"

export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.test
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.test
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null

# ---- stand-ins -------------------------------------------------------------------------------

cat > "$BIN/docker" <<'STUB'
#!/bin/sh
# Logs every call with the RELEASE_TAG it saw and keeps a list of the local images.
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
      build)
        [ ! -f "$STATE/build_fails" ] || exit 1
        add_images api web site-builder
        ;;
      up) echo up >> "$STATE/ups" ;;
      ps)
        case "$*" in
          *-q*) ;;
          *'{{.Service}} {{.Health}}'*)
            for last in "$@"; do :; done
            # unhealthy: never; flaky: only after a second `up`.
            if [ -f "$STATE/unhealthy" ] || { [ -f "$STATE/flaky" ] && [ "$(wc -l < "$STATE/ups")" -lt 2 ]; }; then
              echo "$last starting"
            else
              echo "$last healthy"
            fi
            ;;
        esac
        ;;
    esac
    ;;
esac
exit 0
STUB
cat > "$BIN/curl" <<'STUB'
#!/bin/sh
[ ! -f "$STATE/down" ]
STUB
# A release never asks for root.
cat > "$BIN/sudo" <<'STUB'
#!/bin/sh
echo "sudo $*" >> "$STATE/sudo"
exit 1
STUB
printf '#!/bin/sh\nexit 0\n' > "$BIN/sleep"
chmod +x "$BIN/docker" "$BIN/curl" "$BIN/sudo" "$BIN/sleep"

# ---- repositories ----------------------------------------------------------------------------

# make_origin <name>: a bare origin, a work clone (where "developers" commit) and the server's clone.
n=0
make_origin() {
  git init -q --bare -b main "$T/$1.git"
  git clone -q "$T/$1.git" "$T/$1-work" 2> /dev/null
  git -C "$T/$1-work" checkout -q -b main 2> /dev/null || true
  mkdir -p "$T/$1-work/deploy/cloud-pg" "$T/$1-work/docs"
  cp "$here/deploy.sh" "$here/image-paths" "$T/$1-work/deploy/"
  printf '#!/bin/sh\necho zz-new-app\n' > "$T/$1-work/deploy/webapps.sh"
  chmod +x "$T/$1-work/deploy/webapps.sh"
  : > "$T/$1-work/deploy/cloud-pg/entrypoint.sh"
  : > "$T/$1-work/deploy/cloud-pg/pg_hba.conf"
  echo first > "$T/$1-work/docs/readme"
}
# commit <work> <file>: a commit that changes <file>; its sha is in $SHA.
commit() {
  n=$((n + 1))
  mkdir -p "$(dirname "$1/$2")"
  echo "$n" > "$1/$2"
  git -C "$1" add -A
  git -C "$1" commit -qm "change $n"
  SHA="$(git -C "$1" rev-parse HEAD)"
}
img() { commit "$W" "${1:-codeqlick-backend}/file"; }
doc() { commit "$W" docs/readme; }
compose_only() { commit "$W" docker-compose.prod.yml; }
push() { git -C "$W" push -q origin main; }
server_clone() {
  git clone -q "$T/$1.git" "$T/$2" 2> /dev/null
  printf '.env\n.deploy-state\n' >> "$T/$2/.git/info/exclude"
  printf 'WEB_PORT=3010\nCOMPOSE_PROFILES=turn,cloud-data\nSMTP_HOST=smtp.example.test' > "$T/$2/.env"
}

make_origin main
W="$T/main-work"
img
I1="$SHA"
doc
D1="$SHA"
push
REPO="$T/repo"
server_clone main repo

# ---- helpers ---------------------------------------------------------------------------------

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}
ok() { echo "ok: $*"; }
check() {
  description="$1"
  shift
  if "$@"; then ok "$description"; else fail "$description"; fi
}
refute() {
  description="$1"
  shift
  if "$@"; then fail "$description"; else ok "$description"; fi
}

# release [options]: runs deploy.sh in $REPO; its output is in $T/out, its exit status in $status,
# and the calls it made (the ones after this point) in $STATE/calls.
release() {
  : > "$STATE/calls"
  rm -f "$STATE/ups"
  : > "$STATE/ups"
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
has_call() { grep -q -- "$1" "$STATE/calls"; }
has_output() { grep -q -- "$1" "$T/out"; }
env_is() { [ "$(sed -n 's/^RELEASE_TAG=//p' "$REPO/.env")" = "$1" ]; }
has_image() { grep -qxF "ghcr.io/codeqlick/codeqlick-$1:$2" "$STATE/images"; }
head_is() { [ "$(git -C "$REPO" rev-parse HEAD)" = "$1" ]; }
ups_are() { [ "$(wc -l < "$STATE/ups")" -eq "$1" ]; }
expect_call() { check "$2" has_call "$1"; }
expect_no_call() { refute "$2" has_call "$1"; }
expect_output() { check "$2" has_output "$1"; }
expect_env() { check "$2" env_is "$1"; }
expect_head() { check "$2" head_is "$1"; }
C="docker compose -f docker-compose.prod.yml"

echo "== a normal release pulls the three images of the last image commit and builds nothing"
release
expect_status 0 "release serves"
expect_call "RELEASE_TAG=$I1 $C pull api web site-builder" "pulls the images of $I1, not of the docs commit on top"
expect_no_call "$C build" "builds nothing"
expect_call "RELEASE_TAG=$I1 $C up -d --no-build" "starts them without building"
expect_head "$D1" "the checkout is main's head"
expect_env "$I1" "the tag is written to .env once serving"
check ".env keeps WEB_PORT" grep -qx 'WEB_PORT=3010' "$REPO/.env"
check ".env keeps COMPOSE_PROFILES" grep -qx 'COMPOSE_PROFILES=turn,cloud-data' "$REPO/.env"
check ".env keeps its last line, which had no newline" grep -qx 'SMTP_HOST=smtp.example.test' "$REPO/.env"
check "one RELEASE_TAG line" test "$(grep -c '^RELEASE_TAG=' "$REPO/.env")" = 1

echo "== a docs or compose commit keeps the tag"
doc
push
release
expect_status 0 "docs commit serves"
expect_call "RELEASE_TAG=$I1 $C pull" "pulls the same images"
expect_env "$I1" "the tag stays $I1"
compose_only
push
release
expect_env "$I1" "a compose-only commit keeps the tag too"
expect_head "$SHA" "and the checkout moved to it"

echo "== several commits in one push"
img codeqlick-frontend
I2="$SHA"
doc
doc
push
release
expect_env "$I2" "the tag is the last image commit of the push, not its head"

echo "== a merge commit"
git -C "$W" checkout -q -b feature
img codeqlick-sites
img codeqlick-sites
FB="$SHA"
git -C "$W" checkout -q main
git -C "$W" merge -q --no-ff -m merge feature
doc
push
release
tag="$(sed -n 's/^RELEASE_TAG=//p' "$REPO/.env")"
check "the tag is an image commit of the merge" git -C "$REPO" diff --quiet "$tag" HEAD -- codeqlick-backend codeqlick-frontend codeqlick-sites
refute "and not the docs commit on top" test "$tag" = "$(git -C "$REPO" rev-parse HEAD)"
check "and it is the branch's last commit" test "$tag" = "$FB"

echo "== a squash"
git -C "$W" checkout -q -b squashed
img
img
git -C "$W" checkout -q main
git -C "$W" merge -q --squash squashed > /dev/null
git -C "$W" commit -qm squash
S="$(git -C "$W" rev-parse HEAD)"
push
release
expect_env "$S" "the tag is the squash commit"
I4="$S"

echo "== --commit releases exactly that commit"
doc
D3="$SHA"
img
I5="$SHA"
doc
D4="$SHA"
push
release --commit "$D3"
expect_status 0 "releases D3"
expect_head "$D3" "the checkout stops at D3, not main's head"
expect_env "$I4" "the tag is the last image commit up to D3"
release --commit "$I4"
expect_status 0 "an older commit than the checkout"
expect_output "already past" "says a newer release is in"
expect_head "$D3" "touches nothing"
expect_no_call "docker" "calls no docker"
release --commit "$D3"
expect_status 0 "the same commit again releases it again"
expect_call "$C up -d" "restarts"
release --commit "$D4"
expect_head "$D4" "a newer commit moves forward"
expect_env "$I5" "to its tag"
git -C "$W" checkout -q -b side
commit "$W" docs/side
SIDE="$SHA"
git -C "$W" push -q origin side
git -C "$W" checkout -q main
# The server knows the commit (it fetched that branch), so only the check keeps it out.
git -C "$REPO" fetch -q origin side
release --commit "$SIDE"
expect_status 1 "a commit that isn't in main is refused"
expect_no_call "docker" "calls no docker"
release --commit abc
expect_status 2 "a short commit is refused"
release --commit "$D4" --no-pull
expect_status 2 "--commit with --no-pull is refused"

echo "== a rewritten history is followed"
git -C "$W" commit -q --amend -m "reworded"
NEW="$(git -C "$W" rev-parse HEAD)"
git -C "$W" push -q -f origin main
release
expect_status 0 "serves"
expect_head "$NEW" "the checkout follows the new main"
expect_env "$I5" "the tag is still the image commit"

echo "== the previous release's images stay, older ones go"
release
check "the previous release's images stay" has_image api "$I4"
refute "images of two releases back are removed" has_image web "$I1"
expect_output "deploy.sh --tag $I4" "says how to go back"
release
check "the same release again keeps the one before" has_image api "$I4"

echo "== a pull that fails but images are here: used, nothing built"
: > "$STATE/pull_fails"
release --no-pull
expect_status 0 "serves"
expect_no_call "$C build" "builds nothing"
rm -f "$STATE/pull_fails"

echo "== a pull that fails builds here; a failed build stops the release"
img
I6="$SHA"
push
: > "$STATE/pull_fails"
release
expect_status 0 "serves"
expect_output "Building the images here" "says it builds"
expect_call "RELEASE_TAG=$I6 $C build" "builds with the commit as tag"
expect_env "$I6" "the tag is written"
img
I7="$SHA"
push
: > "$STATE/build_fails"
release
expect_status 1 "a failed build fails the release"
expect_no_call " up -d" "starts nothing"
expect_env "$I6" "the tag stays"
rm -f "$STATE/pull_fails" "$STATE/build_fails"

echo "== a release that doesn't serve leaves the tag as it was"
: > "$STATE/unhealthy"
release
expect_status 1 "unhealthy services fail it"
expect_output "RELEASE FAILED" "says so"
expect_env "$I6" "the tag stays"
rm -f "$STATE/unhealthy"
: > "$STATE/down"
release
expect_status 1 "a site that doesn't answer fails it, though every service is healthy"
expect_env "$I6" "the tag stays"
rm -f "$STATE/down"
: > "$STATE/flaky"
release
expect_status 0 "a start that needs a second up -d serves"
check "it started the stack twice" ups_are 2
rm -f "$STATE/flaky"
expect_env "$I7" "and writes the tag"

echo "== --commit behind the checkout, but what serves isn't the checkout's"
sed -i "s/^RELEASE_TAG=.*/RELEASE_TAG=$I6/" "$REPO/.env"
release --commit "$I6"
expect_status 1 "an error, not 'a newer release is in'"
expect_output "Not releasing" "says so"
expect_no_call "docker" "calls no docker"
sed -i "s/^RELEASE_TAG=.*/RELEASE_TAG=$I7/" "$REPO/.env"

echo "== --tag goes back"
release --tag "$I4"
expect_status 0 "going back serves"
expect_call "RELEASE_TAG=$I4 $C up -d" "starts the images of $I4"
expect_output "NOT" "warns the migrations aren't undone"
expect_env "$I4" "the tag is $I4"
echo "== --tag of a commit that changed no image uses the image commit before it"
release --tag "$D3"
expect_status 0 "serves"
expect_output "changed no image" "says so"
expect_env "$I4" "the tag is the last image commit up to D3"
echo "== --tag of a release that exists nowhere"
F="$(printf '%040d' 0 | tr 0 f)"
: > "$STATE/pull_fails"
release --tag "$F"
expect_status 1 "refuses"
expect_no_call " up -d" "starts nothing"
expect_env "$I4" "the tag stays"
rm -f "$STATE/pull_fails"
echo "== --tag is strict"
for bad in abc "${I1}0" "$(printf '%s' "$I1" | tr a-f A-F)" "$(printf '%s' "$I1" | cut -c2-)" "g$(printf '%s' "$I1" | cut -c2-)" "$I1;touch x" ""; do
  release --tag "$bad"
  expect_status 2 "refuses --tag '$bad'"
  expect_no_call "docker" "touches no container"
done
release --tag
expect_status 2 "refuses --tag without a value"
release --bogus
expect_status 2 "refuses an unknown option"

echo "== --no-pull releases the current checkout without fetching"
doc
push
before="$(git -C "$REPO" rev-parse HEAD)"
release --no-pull
expect_status 0 "serves"
expect_head "$before" "doesn't move to main's new commit"

echo "== a checkout with local changes is built here, never pulled"
echo changed >> "$REPO/docs/readme"
release --no-pull
expect_status 0 "serves"
expect_no_call "$C pull" "doesn't pull"
expect_call "RELEASE_TAG=local $C build" "builds as local"
expect_output " M docs/readme" "shows git status"
expect_env "local" "the tag is local"
git -C "$REPO" checkout -q -- docs/readme

echo "== local changes in a file that main changed too are never erased"
release
echo mine >> "$REPO/docs/readme"
doc
push
release
expect_status 1 "refuses to release"
expect_output "local changes" "says why"
check "the change is still there" grep -qx mine "$REPO/docs/readme"
expect_no_call "docker" "calls no docker"
git -C "$REPO" checkout -q -- docs/readme

echo "== ci-deploy.sh hands the checked commit to deploy.sh, and only that"
CI="$T/ci"
mkdir -p "$CI/deploy"
cp "$here/ci-deploy.sh" "$CI/deploy/"
# shellcheck disable=SC2016 # expanded by the stand-in, not here
printf '#!/bin/sh\necho "deploy.sh $*"\n' > "$CI/deploy/deploy.sh"
printf '#!/bin/sh\nshift 3\nexec "$@"\n' > "$BIN/flock"
chmod +x "$CI/deploy/ci-deploy.sh" "$CI/deploy/deploy.sh" "$BIN/flock"
echo 'A=1' > "$CI/.env"
# ci <command> <exit status> <output's last line, or empty>
ci() {
  got=0
  out="$(printf 'STRIPE_MENU_PRICE_ID=price_1\nOTHER=x\n' |
    PATH="$BIN:$PATH" SSH_ORIGINAL_COMMAND="$1" "$CI/deploy/ci-deploy.sh" 2> /dev/null)" || got=$?
  check "'$1' exits $2 and runs '$3'" test "$got $(printf '%s\n' "$out" | tail -n 1)" = "$2 $3"
}
ci "deploy $I7" 0 "deploy.sh --commit $I7"
ci "deploy" 0 "deploy.sh "
ci "" 0 "deploy.sh "
ci "deploy abc" 2 ""
ci "deploy $I7 extra" 2 ""
ci "deploy --tag" 2 ""
ci "sh" 2 ""
check "the allowed setting is written, the other isn't" test "$(tr '\n' ' ' < "$CI/.env")" = "A=1 STRIPE_MENU_PRICE_ID=price_1 "

echo "== a shallow clone builds here, tagged local"
git clone -q --depth 1 "file://$T/main.git" "$T/shallow" 2> /dev/null
printf '.env\n.deploy-state\n' >> "$T/shallow/.git/info/exclude"
: > "$T/shallow/.env"
REPO="$T/shallow"
release --no-pull
expect_status 0 "serves"
expect_output "shallow" "says why"
expect_no_call "$C pull" "doesn't pull"
expect_call "RELEASE_TAG=local $C build" "builds as local"

echo "== a history with no image commit builds here, tagged local"
make_origin bare
W="$T/bare-work"
doc
push
server_clone bare bare-repo
REPO="$T/bare-repo"
release
expect_status 0 "serves"
expect_output "no commit of its history" "says why"
expect_call "RELEASE_TAG=local $C build" "builds as local"

echo "== an app without its site: the release serves, says what to run and never asks for root"
expect_output "zz-new-app.codeqlick.com" "names the app"
expect_output "sudo sh deploy/production/run.sh" "says what to run"
mkdir -p "$T/nginx"
for site in zz-new-app account; do echo "    ssl_certificate /x;" > "$T/nginx/$site.codeqlick.com.conf"; done
NGINX_SITES="$T/nginx"
export NGINX_SITES
release
expect_status 0 "serves"
expect_output "Not published yet: status.codeqlick.com" "names only the one with no certificate"
unset NGINX_SITES
check "no release ran sudo" test ! -e "$STATE/sudo"

echo "== the image paths are the same in the workflow and in deploy/image-paths"
workflow="$here/../.github/workflows/images.yml"
want="$(sort "$here/image-paths")"
for event in push pull_request; do
  got="$(awk -v e="  $event:" '$0 == e { on = 1; next } /^  [a-z_]+:/ { on = 0 } on && /^      - / { print }' "$workflow" |
    sed "s/^      - '//; s/'\$//; s|/\\*\\*\$||" | sort)"
  check "$event paths of images.yml equal deploy/image-paths" test "$got" = "$want"
done

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "All checks passed."
