#!/bin/sh
# Helpers shared by check-runner.sh and vps-tunnel.sh (sourced, never run on its own).
#
# One line per check, PASS or FAIL. A check that could not run is a FAIL, never a PASS: every
# comparison needs a real answer, and a script that stops before its last line (a failed command,
# a missing tool) exits non-zero too.

PASSES=0
FAILS=0
DONE=0

pass() {
  PASSES=$((PASSES + 1))
  printf 'PASS  %s\n' "$1"
}

fail() {
  FAILS=$((FAILS + 1))
  printf 'FAIL  %s\n' "$1"
  [ -z "${2:-}" ] || printf '      %s\n' "$2"
}

# expect NAME WANTED GOT [HINT]
expect() {
  if [ "$2" = "$3" ]; then
    pass "$1 ($3)"
  else
    fail "$1" "wanted $2, got $3${4:+; $4}"
  fi
}

# probe_host ADDRESS PORT: one TCP connection attempt from this machine. Prints one word:
# open, refused (the other side answered with a reset), timeout (nothing came back) or
# error:<errno>. Only "timeout" means something dropped the packets; "refused" means they arrived.
probe_host() {
  python3 -I -c '
import socket, sys
s = socket.socket()
s.settimeout(4)
try:
    s.connect((sys.argv[1], int(sys.argv[2])))
    print("open")
except socket.timeout:
    print("timeout")
except ConnectionRefusedError:
    print("refused")
except OSError as e:
    print("error:%s" % (e.errno,))
' "$1" "$2" 2>/dev/null || echo "error:no-python3"
}

# Runs `cleanup` (defined by the script) on any exit and turns an unfinished run into a failure.
begin_checks() {
  trap 'finish_trap $?' EXIT
}

finish_trap() {
  rc=$1
  trap - EXIT
  if command -v cleanup >/dev/null 2>&1; then cleanup || true; fi
  if [ "$DONE" != 1 ]; then
    printf '\nFAIL  the check stopped before its last line (exit %s): that counts as a failure\n' "$rc" >&2
    exit 1
  fi
  exit "$rc"
}

# finish MINIMUM: prints the totals; fails when fewer checks ran than expected.
finish() {
  printf '\n%s passed, %s failed\n' "$PASSES" "$FAILS"
  if [ "$PASSES" -lt "$1" ]; then
    printf 'FAIL  only %s checks passed and at least %s were expected\n' "$PASSES" "$1"
    FAILS=$((FAILS + 1))
  fi
  DONE=1
  [ "$FAILS" -eq 0 ]
}
