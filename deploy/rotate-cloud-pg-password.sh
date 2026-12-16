#!/bin/sh
# Rotates the password of `cqadmin`, the administrator of cloud-pg, Codeqlick Cloud's databases
# (architecture 4.13 "Databases", decision 155). Run on the server from /srv/codeqlick as the
# deploy user; the "Ops: rotate cloud-pg password" workflow runs it through deploy/ci-deploy.sh.
#
#   ./deploy/rotate-cloud-pg-password.sh check    prints facts, changes nothing
#   ./deploy/rotate-cloud-pg-password.sh rotate   new password: applied, saved in .env, the
#                                                 services that use it recreated, then verified
#
# The new value is made here and never leaves the server. It lives in a shell variable; it reaches
# psql on its standard input (never a command line, so `ps` never shows it), in a session that
# first turns statement logging off so the PostgreSQL log never gets it; it reaches .env through a
# file made next to it and renamed over it, so no copy is left behind; and it is never printed.
# Only shell built-ins (printf, read, [) ever hold it.
#
# `rotate` runs detached from the terminal or SSH session that started it, in its own session,
# writing to .deploy-state/rotate-cloud-pg-password.log (mode 600, no values); the caller follows
# that log and gets its exit status. A dropped connection therefore never stops a rotation halfway.
#
# cloud-pg itself is not recreated: POSTGRES_PASSWORD only counts when its volume is first made,
# and recreating it drops every team's connections. The API and cloud-pg-backup, which sign in
# with the value, are recreated (a few seconds). Running `rotate` again is always safe: it signs in
# over cloud-pg's local socket, which needs no password, so it also finishes a run that failed.
#
# Exits non-zero when anything fails, saying what state things are in and how to finish. The last
# line of a successful run is `==> cloud-pg password: check ok, ready to rotate` or
# `==> cloud-pg password: rotated and verified`; the workflow requires it.
set -eu
umask 077

cd "$(dirname "$0")/.."
SELF="$(pwd)/deploy/rotate-cloud-pg-password.sh"
unset CLOUD_PG_PASSWORD
COMPOSE="docker compose -f docker-compose.prod.yml"
ENV_FILE=.env
NAME=CLOUD_PG_PASSWORD
# The services whose definition in docker-compose.prod.yml uses the variable. A new one there
# makes `rotate` refuse until it is added here (and to what gets recreated).
EXPECTED_USERS="api cloud-pg cloud-pg-backup"
RECREATE="api cloud-pg-backup"
# The release lock of deploy/ci-deploy.sh: a rotation never runs during a release.
LOCK=/tmp/codeqlick-deploy.lock
RUN_LOG=.deploy-state/rotate-cloud-pg-password.log
# How long a rotation waits for a running backup (pg_dump in cloud-pg-backup) before refusing.
DUMP_WAIT_SECONDS="${ROTATE_DUMP_WAIT_SECONDS:-600}"

mode="${1:-check}"
case "$mode" in
  check | rotate) ;;
  *)
    echo "Usage: $0 check|rotate" >&2
    exit 2
    ;;
esac

# --- rotate: detach from the caller ----------------------------------------------------------

if [ "$mode" = rotate ] && [ "${ROTATE_DETACHED:-}" != 1 ]; then
  mkdir -p "$(dirname "$RUN_LOG")"
  touch "$RUN_LOG"
  chmod 600 "$RUN_LOG"
  start=$(($(wc -c <"$RUN_LOG") + 1))
  ROTATE_DETACHED=1 setsid -w "$SELF" rotate </dev/null >>"$RUN_LOG" 2>&1 &
  pid=$!
  # Shows this run's lines as they come; ends when the rotation does.
  tail -c +"$start" --pid="$pid" -f "$RUN_LOG" || true
  status=0
  wait "$pid" || status=$?
  exit "$status"
fi

say() { printf '%s\n' "$*"; }
log() { printf '\n==> %s\n' "$*"; }
yesno() { if "$@"; then echo yes; else echo no; fi; }

# For tests only (deploy/README.md): makes the run fail at the named step.
fail_point() {
  if [ "${ROTATE_TEST_FAIL_AT:-}" = "$1" ]; then
    echo "Injected failure at step '$1' (ROTATE_TEST_FAIL_AT)" >&2
    return 1
  fi
}

# --- Facts ------------------------------------------------------------------------------------

setting() { sed -n "s/^$1=//p" "$ENV_FILE" 2>/dev/null | tail -n 1; }

profile_on() {
  case ",$(setting COMPOSE_PROFILES)," in *,cloud-data,*) return 0 ;; *) return 1 ;; esac
}

# "<state> <health>" of a service's container, or "absent".
service_state() {
  line="$($COMPOSE ps -a --format '{{.State}} {{.Health}}' "$1" 2>/dev/null | head -n 1)"
  printf '%s\n' "${line:-absent}"
}

cloud_pg_healthy() { [ "$(service_state cloud-pg)" = "running healthy" ]; }

running() { case "$(service_state "$1")" in running*) return 0 ;; *) return 1 ;; esac; }

# Whether a backup (pg_dump) is running in cloud-pg-backup, seen from the host.
dump_running() { $COMPOSE top cloud-pg-backup 2>/dev/null | grep -q '[p]g_dump'; }

# The services of docker-compose.prod.yml whose definition mentions the variable.
compose_users() {
  awk -v name="$NAME" '
    /^[^ #]/ { in_services = ($0 ~ /^services:/) }
    in_services && /^  [A-Za-z0-9_.-]+:/ { service = $1; sub(/:$/, "", service) }
    in_services && index($0, "${" name) && service != "" && !seen[service]++ { print service }
  ' docker-compose.prod.yml | sort | paste -sd ' ' -
}

env_lines() { grep -c "^$NAME=" "$ENV_FILE" 2>/dev/null || true; }

# The value .env holds now, without the quotes Compose would strip. Built-ins only.
env_value() {
  value=
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in "$NAME="*) value="${line#"$NAME="}" ;; esac
  done <"$ENV_FILE"
  case "$value" in
    \"*\") value="${value#\"}" value="${value%\"}" ;;
    \'*\') value="${value#\'}" value="${value%\'}" ;;
  esac
  printf '%s' "$value"
}

# SQL as cqadmin over cloud-pg's local socket (trusted inside the container: no password).
cloud_pg_sql() { $COMPOSE exec -T cloud-pg psql -X -U cqadmin -d postgres -Atc "$1" 2>/dev/null; }

# Whether a value signs in as cqadmin the way the API and the backup do: from cloud-pg-backup, over
# the internal cloud-pg-admin network, with SCRAM. The value goes on psql's standard input inside
# that container, never on a command line, and nothing it prints is shown.
signs_in() {
  [ -n "$1" ] || return 1
  printf '%s\n' "$1" | $COMPOSE exec -T cloud-pg-backup sh -c \
    'IFS= read -r PGPASSWORD && export PGPASSWORD && exec psql -X -d postgres -Atc "SELECT 1"' \
    2>/dev/null | grep -qx 1
}

# Whether a container's variable equals what is expected. $1 service, $2 variable, $3 expected.
container_has() {
  [ "$($COMPOSE exec -T "$1" printenv "$2" 2>/dev/null || true)" = "$3" ]
}

admin_url() { printf 'postgresql://cqadmin:%s@cloud-pg-admin:5432/postgres' "$1"; }

# --- Checks shared by both modes ---------------------------------------------------------------

problems=
problem() {
  problems=1
  say "  BLOCKS ROTATION: $*"
}

report() {
  # The workflow's log is public (the repository is): facts only, never a value or a host name.
  log "cloud-pg password: $mode in $(pwd), $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [ ! -f "$ENV_FILE" ]; then
    problem "$ENV_FILE is missing"
    return 0
  fi
  say "cloud-data profile on: $(yesno profile_on)"
  profile_on || problem "the cloud-data profile is off (COMPOSE_PROFILES in $ENV_FILE)"

  for service in cloud-pg api cloud-pg-backup; do
    say "$service: $(service_state "$service")"
  done
  cloud_pg_healthy || problem "cloud-pg is not running and healthy"
  running cloud-pg-backup ||
    problem "cloud-pg-backup isn't running (sign-ins are checked through it): $COMPOSE up -d cloud-pg-backup"
  say "a backup (pg_dump) running in cloud-pg-backup: $(yesno dump_running)"

  users="$(compose_users)"
  say "services whose definition uses $NAME: ${users:-none}"
  say "recreated by a rotation: $RECREATE (cloud-pg only reads it when its volume is first made)"
  [ "$users" = "$EXPECTED_USERS" ] ||
    problem "docker-compose.prod.yml's users of $NAME changed (expected: $EXPECTED_USERS); update this script"

  lines="$(env_lines)"
  say "$NAME in $ENV_FILE: $([ "$lines" -ge 1 ] && echo present || echo absent) ($lines line(s)), value set: $([ -n "$(env_value)" ] && echo yes || echo no)"
  [ "$lines" = 1 ] || problem "$ENV_FILE must have exactly one $NAME= line"
  say "$ENV_FILE: mode $(stat -c %a "$ENV_FILE"), owner $(stat -c %U:%G "$ENV_FILE"), symbolic link: $(yesno test -L "$ENV_FILE")"
  [ ! -L "$ENV_FILE" ] || problem "$ENV_FILE is a symbolic link"
  [ "$(stat -c %u "$ENV_FILE")" = "$(id -u)" ] || problem "$ENV_FILE doesn't belong to $(id -un)"
  [ -w . ] || problem "$(pwd) is not writable by $(id -un)"
  others=0
  for file in "$ENV_FILE".*; do
    if [ -e "$file" ] && [ "$file" != "$ENV_FILE.example" ]; then
      others=$((others + 1))
    fi
  done
  say "other $ENV_FILE.* files here (they may hold old secrets; \`ls -A\` on the server names them): $others"

  if cloud_pg_healthy; then
    superuser="$(cloud_pg_sql "SELECT rolsuper FROM pg_roles WHERE rolname = current_user" || true)"
    say "cqadmin over the local socket: $([ -n "$superuser" ] && echo reachable || echo UNREACHABLE), superuser: ${superuser:-unknown}"
    [ "$superuser" = t ] || problem "cqadmin can't sign in over cloud-pg's local socket as a superuser"
    say "cloud-pg logging: log_statement=$(cloud_pg_sql 'SHOW log_statement' || echo '?'), log_min_duration_statement=$(cloud_pg_sql 'SHOW log_min_duration_statement' || echo '?'), log_min_error_statement=$(cloud_pg_sql 'SHOW log_min_error_statement' || echo '?') (a rotation turns all three off for its own session)"
  fi

  value="$(env_value)"
  if running cloud-pg-backup && cloud_pg_healthy; then
    say "the value in $ENV_FILE signs in from cloud-pg-backup: $(yesno signs_in "$value")"
    say "cloud-pg-backup's container holds the value in $ENV_FILE: $(yesno container_has cloud-pg-backup PGPASSWORD "$value")"
  fi
  if running api; then
    say "the API's container holds the value in $ENV_FILE: $(yesno container_has api CLOUD_PG_ADMIN_URL "$(admin_url "$value")")"
  fi
  if running cloud-pg; then
    say "cloud-pg's container holds the value in $ENV_FILE (unused once its volume exists; when it doesn't, the next deploy recreates cloud-pg): $(yesno container_has cloud-pg POSTGRES_PASSWORD "$value")"
  fi
  if command -v openssl >/dev/null 2>&1; then
    say "random source: openssl"
  else
    say "random source: /dev/urandom"
  fi
}

# --- check -----------------------------------------------------------------------------------

if [ "$mode" = check ]; then
  report
  if [ -n "$problems" ]; then
    log "cloud-pg password: not ready to rotate (see BLOCKS ROTATION above)"
    exit 1
  fi
  log "cloud-pg password: check ok, ready to rotate"
  exit 0
fi

# --- rotate (detached) -----------------------------------------------------------------------

# Nobody is attached any more, but a hang-up or a closed pipe must never stop it halfway.
trap '' HUP PIPE

tmp=
in_window=
# Always removes the prepared file; if the run ends between ALTER ROLE and saving .env for any
# reason, puts .env's value back on the role first (roll_back), so they never disagree.
cleanup() {
  [ -z "$tmp" ] || rm -f "$tmp"
  tmp=
  if [ -n "$in_window" ]; then
    roll_back
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

exec 9>>"$LOCK"
if ! flock --wait 1200 9; then
  echo "Another release or operation has held $LOCK for 20 minutes: nothing changed." >&2
  exit 1
fi

report
if [ -n "$problems" ]; then
  log "ROTATION REFUSED: nothing changed (see BLOCKS ROTATION above)"
  exit 1
fi

# cloud-pg-backup is recreated below: never in the middle of a dump.
waited=0
while dump_running; do
  if [ "$waited" -ge "$DUMP_WAIT_SECONDS" ]; then
    log "ROTATION REFUSED: a backup (pg_dump) is still running in cloud-pg-backup after ${waited}s; nothing changed, try again later"
    exit 1
  fi
  [ "$waited" -gt 0 ] || say "a backup is running in cloud-pg-backup: waiting for it (up to ${DUMP_WAIT_SECONDS}s)"
  sleep 5
  waited=$((waited + 5))
done

finish_by_hand() {
  cat >&2 <<EOF

How to finish, as $(id -un) in $(pwd) (no value is ever typed or shown):
  1. ./deploy/rotate-cloud-pg-password.sh rotate
     It makes a new value, applies it over the local socket (no password needed), saves it in
     $ENV_FILE and recreates $RECREATE, so it finishes from any of the states above.
     (Actions: "Ops: rotate cloud-pg password" with mode rotate runs the same.)
  2. ./deploy/rotate-cloud-pg-password.sh check
     Every "holds the value" and "signs in" line must say yes.
EOF
  cat >&2 <<'EOF'
If the script itself can't run, the same by hand: deploy/README.md, "Rotating the administrator's
password", the block that starts with new=$(openssl rand -hex 32).
EOF
}

# A fingerprint of cqadmin's stored SCRAM verifier: it changes when the password does, so whether
# ALTER ROLE took effect is known without signing in. Not secret, and never printed anyway.
altered=
verifier() {
  if [ -n "$altered" ] && ! fail_point verifier-after-alter; then
    return 1
  fi
  cloud_pg_sql "SELECT md5(rolpassword) FROM pg_authid WHERE rolname = 'cqadmin'"
}

# A value as an SQL string literal's content: every ' doubled (standard_conforming_strings is set
# on in the session, so backslashes are literal). Built-ins only.
sql_quote() {
  rest="$1"
  quoted=
  while :; do
    case "$rest" in
      *\'*)
        quoted="$quoted${rest%%\'*}''"
        rest="${rest#*\'}"
        ;;
      *)
        quoted="$quoted$rest"
        break
        ;;
    esac
  done
  printf '%s' "$quoted"
}

# Sets cqadmin's password over the local socket. Statement logging is off for this session only,
# so neither the statement nor an error quoting it reaches the PostgreSQL log. psql's messages are
# never shown: they can quote the statement.
apply_password() {
  if printf "SET standard_conforming_strings = on;\nSET log_statement = 'none';\nSET log_min_duration_statement = -1;\nSET log_min_error_statement = panic;\nALTER ROLE cqadmin PASSWORD '%s';\n" "$(sql_quote "$1")" |
    $COMPOSE exec -T cloud-pg psql -X -q -v ON_ERROR_STOP=1 -U cqadmin -d postgres >/dev/null 2>&1; then
    return 0
  fi
  echo "psql failed to set the password (its messages aren't shown: they can quote the statement)" >&2
  return 1
}

# Puts .env's value back on cqadmin when the new one can't be saved, so the role and .env agree
# again and the platform keeps working.
roll_back() {
  in_window=
  after="$(verifier || true)"
  if [ -n "$old" ] && apply_password "$old" && [ "$(verifier || true)" != "$after" ]; then
    if [ -n "$old_signs_in" ]; then
      log "ROTATION FAILED and was rolled back: cqadmin's password is $ENV_FILE's again, which still holds the previous value; nothing to do"
    else
      log "ROTATION FAILED and was rolled back: cqadmin's password is $ENV_FILE's again (which didn't sign in before the rotation either)"
      finish_by_hand
    fi
  else
    log "ROTATION FAILED: cqadmin may have a NEW password that is saved NOWHERE; $ENV_FILE still holds the previous one"
    say "  The API's open connections keep working; new ones from the API and cloud-pg-backup fail until it is finished."
    finish_by_hand
  fi
  exit 1
}

old="$(env_value)"
old_signs_in=
signs_in "$old" && old_signs_in=1
before="$(verifier || true)"
if [ -z "$before" ]; then
  echo "Couldn't read cqadmin's stored verifier: nothing changed." >&2
  exit 1
fi

log "Making the new value on this server"
new=
if command -v openssl >/dev/null 2>&1; then
  new="$(openssl rand -hex 32 || true)"
else
  new="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n' || true)"
fi
case "$new" in
  *[!0-9a-f]* | "")
    echo "The new value couldn't be made, or isn't hexadecimal: nothing changed." >&2
    exit 1
    ;;
esac
if [ "${#new}" -ne 64 ] || [ "$new" = "$old" ]; then
  echo "The new value isn't 64 new hexadecimal characters: nothing changed." >&2
  exit 1
fi
say "made (64 hexadecimal characters, not shown)"

log "Preparing the new $ENV_FILE next to the current one"
# Its mode stays .env's, unless that was more open than 640: then 600.
env_mode="$(stat -c %a "$ENV_FILE")"
new_mode="$env_mode"
if [ $((0$env_mode & ~0640)) -ne 0 ]; then
  new_mode=600
  say "$ENV_FILE was mode $env_mode, more open than 640: it is saved as 600"
fi
tmp="$(mktemp "./$ENV_FILE.rotate.XXXXXX")"
# Same lines, only the variable's value changed; a last line without a newline stays without one.
while :; do
  if IFS= read -r line; then
    newline=1
  elif [ -n "$line" ]; then
    newline=
  else
    break
  fi
  case "$line" in
    "$NAME="*) printf '%s=%s' "$NAME" "$new" ;;
    *) printf '%s' "$line" ;;
  esac
  [ -n "$newline" ] || break
  printf '\n'
done <"$ENV_FILE" >"$tmp"
chmod "$new_mode" "$tmp"
chgrp "$(stat -c %g "$ENV_FILE")" "$tmp" 2>/dev/null || true
if [ "$(grep -c "^$NAME=" "$tmp")" != 1 ] ||
  [ "$(grep -vc "^$NAME=" "$tmp")" != "$(grep -vc "^$NAME=" "$ENV_FILE")" ]; then
  echo "The new $ENV_FILE didn't come out as expected: nothing changed." >&2
  exit 1
fi
say "ready (mode $new_mode, same lines, only $NAME's value differs)"

log "Applying it to cqadmin in cloud-pg (local socket, statement logging off for this session)"
# From here until .env is saved, an interruption must not leave the role and .env disagreeing:
# INT and TERM are ignored, and any other exit rolls back (cleanup).
trap '' INT TERM
in_window=1
apply_password "$new" || true
altered=1
applied="$(verifier || true)"
if [ -z "$applied" ]; then
  in_window=
  log "ROTATION FAILED: cloud-pg's stored verifier can't be read after ALTER ROLE, so whether cqadmin's password changed is unknown"
  if [ -n "$old" ] && apply_password "$old"; then
    say "  $ENV_FILE's value (unchanged) was set on cqadmin again, and psql accepted it."
  else
    say "  Setting $ENV_FILE's value on cqadmin again failed too: cqadmin may have a NEW password that is saved NOWHERE."
  fi
  finish_by_hand
  exit 1
fi
if [ "$applied" = "$before" ]; then
  in_window=
  log "ROTATION FAILED before anything changed: cqadmin's password and $ENV_FILE are as before"
  exit 1
fi
say "applied: cqadmin's stored verifier changed"
fail_point after-alter || roll_back

log "Saving it in $ENV_FILE (rename in place, no copy left)"
if ! fail_point after-env-prepared || ! mv -f "$tmp" "$ENV_FILE"; then
  echo "Couldn't replace $ENV_FILE." >&2
  roll_back
fi
tmp=
in_window=
trap 'exit 130' INT
trap 'exit 143' TERM
say "saved: $ENV_FILE is mode $(stat -c %a "$ENV_FILE"), owner $(stat -c %U:%G "$ENV_FILE")"

failed() {
  log "ROTATION FAILED after the new value was applied AND saved: $*"
  say "  State: cqadmin's password and $ENV_FILE agree (the new value)."
  for service in $RECREATE; do
    say "  $service: $(service_state "$service")"
  done
  say "  What may be left: $RECREATE may still run with the previous value, or be stopped."
  finish_by_hand
  exit 1
}

log "Recreating $RECREATE so they read it"
fail_point after-env || failed "the services weren't recreated"
# $RECREATE is a fixed list of service names, and it must split into words.
# shellcheck disable=SC2086
$COMPOSE up -d --no-deps --no-build --force-recreate $RECREATE ||
  failed "docker compose couldn't recreate $RECREATE"

API_PORT="$(setting API_PORT)"
API_PORT="${API_PORT:-4010}"
attempts=0
until [ "$(service_state api)" = "running healthy" ] && running cloud-pg-backup &&
  curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$API_PORT/v1/health"; do
  attempts=$((attempts + 1))
  [ "$attempts" -ge 36 ] && failed "the API isn't healthy and answering, or cloud-pg-backup isn't running, after 3 minutes"
  sleep 5
done
say "api: $(service_state api), /v1/health answers; cloud-pg-backup: $(service_state cloud-pg-backup)"

log "Verifying"
bad=
# $1 what is checked; the rest, the command that must succeed.
expect() {
  label="$1"
  shift
  result="$(yesno "$@")"
  say "$label: $result"
  [ "$result" = yes ] || bad=1
}
backup_own_env() {
  [ "$($COMPOSE exec -T cloud-pg-backup psql -X -d postgres -Atc 'SELECT 1' 2>/dev/null || true)" = 1 ]
}
old_refused() { ! signs_in "$old"; }
expect "cloud-pg-backup signs in with its own environment (SELECT 1)" backup_own_env
expect "the new value signs in over cloud-pg-admin" signs_in "$new"
expect "cloud-pg-backup's container holds the new value" container_has cloud-pg-backup PGPASSWORD "$new"
expect "the API's container holds the new value" container_has api CLOUD_PG_ADMIN_URL "$(admin_url "$new")"
if [ -n "$old_signs_in" ]; then
  expect "the previous value is refused" old_refused
else
  say "the previous value is refused: not tested (it didn't sign in before the rotation either)"
fi
[ -z "$bad" ] || failed "a verification above said no"

say "cloud-pg kept running (teams' connections untouched). Its container still carries the previous value"
say "in POSTGRES_PASSWORD, which PostgreSQL ignores once its volume exists; the next deploy's"
say "\`up -d\` recreates it with the new one (teams' connections drop for a few seconds then)."
log "cloud-pg password: rotated and verified"
