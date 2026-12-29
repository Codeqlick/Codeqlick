#!/bin/sh
# The decision of the Deploy workflow's gate (.github/workflows/deploy.yml), kept apart so that
# deploy/test-gate.sh can run it on recorded JSON.
#
#   deploy/gate.sh <runs.json> <main.txt>
#
# runs.json: the push runs on main of the gated workflows, as `[{name, status, conclusion,
# run_number, head_sha}]` (GitHub's API, a page of each workflow's newest). main.txt: main's commits,
# newest first. Prints `target=<commit>`, `decision=deploy|wait|superseded|fail` and `reason=…`.
#
# The target is the newest commit of main that has any gated run: whatever workflow just finished
# (even one of an older commit), the newest commit is the one judged, so nothing waits for a run
# that never comes again. For each workflow its latest run among the commits up to the target
# decides (a workflow that didn't run on the target, because its paths didn't change, counts with
# its run on an earlier commit). Running: wait (its end triggers Deploy again). Failed, or cancelled
# with no newer run of that workflow: fail. Cancelled with a newer run (another push): superseded,
# the newer commit's Deploy takes over. Nothing is released unless every workflow is green.
set -eu

[ $# -eq 2 ] || { echo "usage: deploy/gate.sh <runs.json> <main.txt>" >&2; exit 2; }

jq -rn --slurpfile runs "$1" --rawfile order "$2" '
  ($order | split("\n") | map(select(length > 0))) as $main
  | $runs[0] as $runs
  | ([range(0; $main | length) | select(. as $k | any($runs[]; .head_sha == $main[$k]))] | first) as $t
  | if $t == null then "target=\ndecision=fail\nreason=no CI run of main'"'"'s recent commits" else
    $main[$t] as $target
    | $main[$t:] as $eligible
    | [$runs[] | select(.head_sha as $s | $eligible | index($s))] as $mine
    | [ $mine | group_by(.name)[]
        | (min_by(.head_sha as $h | [($eligible | index($h)), -.run_number])) as $run
        | ($runs | map(select(.name == $run.name and .run_number > $run.run_number)) | length > 0) as $newer
        | { name: $run.name, sha: $run.head_sha,
            state: (if $run.status != "completed" then "wait"
                    elif $run.conclusion == "success" then "ok"
                    elif $run.conclusion == "cancelled" and $newer then "superseded"
                    else "fail" end) } ] as $states
    | (if any($states[]; .state == "fail") then "fail"
       elif any($states[]; .state == "wait") then "wait"
       elif any($states[]; .state == "superseded") then "superseded"
       else "deploy" end) as $decision
    | "target=\($target)\ndecision=\($decision)\nreason=\([$states[] | select(.state != "ok") | "\(.name) \(.state) at \(.sha[0:8])"] | join(", "))"
    end'
