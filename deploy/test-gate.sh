#!/bin/sh
# Test of deploy/gate.sh (the Deploy workflow's gate) on recorded JSON. CI runs it
# (.github/workflows/scripts.yml); by hand: sh deploy/test-gate.sh (needs jq).
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT INT TERM
failures=0

# main's commits, newest first: c5 c4 c3 c2 c1
printf '%s\n' c5 c4 c3 c2 c1 > "$T/main.txt"

# run <name> <commit> <status> <conclusion> <run number>: adds one run to the recorded list.
echo '[]' > "$T/runs.json"
run() {
  jq --arg n "$1" --arg s "$2" --arg st "$3" --arg c "$4" --argjson r "$5" \
    '. + [{name: $n, head_sha: $s, status: $st, conclusion: (if $c == "" then null else $c end), run_number: $r}]' \
    "$T/runs.json" > "$T/runs.new"
  mv "$T/runs.new" "$T/runs.json"
}
reset() { echo '[]' > "$T/runs.json"; }

# expect <description> <decision> <target>
expect() {
  out="$(sh "$here/gate.sh" "$T/runs.json" "$T/main.txt")"
  got="$(printf '%s\n' "$out" | sed -n 's/^decision=//p') $(printf '%s\n' "$out" | sed -n 's/^target=//p')"
  if [ "$got" = "$2 $3" ]; then
    echo "ok: $1"
  else
    echo "FAIL: $1 (got '$got', expected '$2 $3')" >&2
    printf '%s\n' "$out" >&2
    failures=$((failures + 1))
  fi
}

reset
run Backend c3 completed success 10
run Frontend c3 completed success 10
run Security c3 completed success 10
run Images c3 completed success 10
expect "everything green releases the newest commit with runs" deploy c3

reset
run Backend c4 completed cancelled 10
run Images c4 completed success 10
run Backend c5 completed success 11
run Security c5 completed success 11
expect "two merges in a row: the cancelled run of c4 is replaced by c5's" deploy c5

reset
run Backend c4 in_progress "" 11
run Security c4 completed success 11
run Backend c3 completed success 10
expect "a run still going on the newest commit waits" wait c4

reset
run Images c3 completed failure 10
run Backend c3 completed success 10
run Security c4 completed success 11
expect "Images failed on c3, then a compose-only commit passes Security: c3's code isn't released" fail c4

reset
run Images c2 in_progress "" 10
run Security c3 completed success 11
run Backend c2 completed success 9
expect "a workflow still running on an older commit waits" wait c3

reset
run Images c2 completed success 10
run Security c3 completed success 11
run Backend c2 completed success 9
expect "when it finishes, the newest commit is the one released" deploy c3

reset
run Backend c3 completed cancelled 5
run Backend cX completed success 6
run Security c3 completed success 7
expect "cancelled and a newer run exists elsewhere: superseded" superseded c3

reset
run Backend c3 completed cancelled 5
run Security c3 completed success 7
expect "cancelled with no newer run: fail" fail c3

reset
run Images c3 completed failure 7
run Images c3 completed success 8
run Security c3 completed success 7
expect "a rerun that passed counts, not the failed one" deploy c3

reset
expect "no run at all: fail" fail ""

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "All checks passed."
