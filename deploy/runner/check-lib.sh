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

# valid_ipv4 VALUE: four decimal octets, 0 to 255, no leading zeros, nothing else. A line break
# or a space makes it fail: root later sources the files these values are written to.
valid_ipv4() {
  case "$1" in
    '' | *[!0-9.]*) return 1 ;;
  esac
  printf '%s\n' "$1" | awk -F. '
    { ok = (NF == 4) }
    { for (i = 1; i <= 4; i++) if ($i !~ /^(0|[1-9][0-9]{0,2})$/ || $i + 0 > 255) ok = 0 }
    END { exit !ok }'
}

# Runs `cleanup` (defined by the script) on any exit and turns an unfinished run into a failure.
begin_checks() {
  trap 'finish_trap $?' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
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

# rules_above_guard CMD CHAIN IF: the rules of CHAIN above our first CQ-WG0 jump that could let
# a packet of IF skip the guard or through it: a rule whose interface matches don't exclude IF
# and whose target isn't DROP or REJECT. Only those two end the packet's journey above the guard:
# RETURN leaves the chain without reaching it, ACCEPT lets the packet in, and a jump to another
# chain might do either. Rules of other interfaces (`-i lo`, `-i docker0 ... -j DROP`) are ignored.
# Prints nothing when it's safe.
rules_above_guard() {
  "$1" -w -S "$2" 2>/dev/null | awk -v ifc="$3" -v chain="$2" '
    function hit(v, neg,   base) {
      if (v == "") return 1
      base = (v == ifc) || (substr(v, length(v)) == "+" && index(ifc, substr(v, 1, length(v) - 1)) == 1)
      return neg ? !base : base
    }
    /^-A/ {
      if (index($0, "CQ-WG0")) exit
      i = ""; o = ""; j = ""; ineg = 0; oneg = 0; bang = 0
      n = split($0, t, " ")
      for (k = 1; k <= n; k++) {
        if (t[k] == "!") { bang = 1; continue }
        if (t[k] == "-i") { i = t[k + 1]; ineg = bang }
        else if (t[k] == "-o") { o = t[k + 1]; oneg = bang }
        else if (t[k] == "-j" || t[k] == "-g") { j = t[k + 1] }
        bang = 0
      }
      # In INPUT only the input interface counts; DOCKER-USER guards both directions, so a rule
      # that can match the interface as input or as output skips part of the guard.
      if (j != "" && j != "DROP" && j != "REJECT" && (hit(i, ineg) || (chain != "INPUT" && hit(o, oneg)))) print $0
    }'
}
