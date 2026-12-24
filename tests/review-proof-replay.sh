#!/usr/bin/env bash
# review-proof-replay.sh — U250: the replay tool (bin/review/review-proof-replay.ts) over saved run folders:
# the U4 run (artifact_path null) passes with `repaired: artifact_path` and fails without the repair; a
# present-but-different artifact_path, an incomplete report, a stage-log slip without the stage's
# output, and a depth word the skill's gate never writes still fail; no folder passes against a HEAD it does not name.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL: $1 — want [$2] got [$3]" >&2; fi; }
has() { if grep -qF -- "$3" <<<"$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL: $1 — missing [$3] in [$2]" >&2; fi; }
TMP="$(mktemp -d -p "${XDG_RUNTIME_DIR:-/tmp}" proofreplay.XXXXXX)"; trap 'rm -rf "$TMP"' EXIT
FIX="$ROOT/tests/fixtures/review-proof"
replay() { (cd "$ROOT" && bun bin/review/review-proof-replay.ts --root "$1" "${@:2}" 2>/dev/null); }

U4=20261112-221849-f923e8a1
out="$(replay "$FIX")"
has   "U4 run: replayed"                  "$out" "replay of 1 saved runs"
has   "U4 run: repaired by artifact_path" "$out" "repaired      1"
has   "U4 run: the field is named"        "$out" "artifact_path"
check "U4 run: nothing failed"            "failed        0" "$(grep '^failed' <<<"$out")"
out="$(replay "$FIX" --before)"
has   "U4 run: before the repair it failed" "$out" "failed        1"
has   "U4 run: ...on artifact_path"         "$out" "artifact_path is missing or unreadable"
out="$(replay "$FIX" --wrong-head)"
has   "wrong HEAD: nothing passes"          "$out" "passed        0"

R="$TMP/runs"; mkdir -p "$R"
# artifact_path names another existing folder: still a failure
cp -r "$FIX/$U4" "$R/other-path"; mkdir -p "$TMP/elsewhere"
jq --arg d "$TMP/elsewhere" '.artifact_path=$d' "$FIX/$U4/review.json" > "$R/other-path/review.json"
# a report that is not complete
cp -r "$FIX/$U4" "$R/incomplete"; jq '.status="incomplete"' "$FIX/$U4/review.json" > "$R/incomplete/review.json"
# run_id agreeing with the folder name is repaired; a run_id in metadata that is another name is not
cp -r "$FIX/$U4" "$R/no-run-id"; jq 'del(.run_id)' "$FIX/$U4/review.json" > "$R/no-run-id/review.json"
jq '.run_id="no-run-id"' "$FIX/$U4/metadata.json" > "$R/no-run-id/metadata.json"
cp -r "$FIX/$U4" "$R/no-run-id-other"; jq 'del(.run_id)' "$FIX/$U4/review.json" > "$R/no-run-id-other/review.json"
# a lite run whose stage log closes review without a start passes with a note
cp -r "$FIX/$U4" "$R/lite-slip"; jq -c 'select((.stage=="review" and .phase=="start") | not)' "$FIX/$U4/stages.jsonl" > "$R/lite-slip/stages.jsonl"
jq '.artifact_path="/nonexistent"' "$FIX/$U4/review.json" > "$R/lite-slip/review.json"
# A reviewer that ignores the preamble's depth wording still fails: an invented depth word in the
# scope stage (the note-101 run wrote "full-forced-by-invocation"), or in both scope and coverage.
cp -r "$FIX/$U4" "$R/invented-scope-depth"
jq -c 'if .stage=="scope" and .phase=="end" then .facts.depth="lite-forced-by-invocation" else . end' "$FIX/$U4/stages.jsonl" > "$R/invented-scope-depth/stages.jsonl"
cp -r "$FIX/$U4" "$R/invented-depth"
cp "$R/invented-scope-depth/stages.jsonl" "$R/invented-depth/stages.jsonl"
jq '.coverage.depth="lite-forced-by-invocation"' "$FIX/$U4/review.json" > "$R/invented-depth/review.json"
# a refused shell call held the scope stage's end: the summary calls scope dangling, and it is named
cp -r "$FIX/$U4" "$R/open-scope"
jq -c 'select((.stage == "scope" and .phase == "end") | not)' "$FIX/$U4/stages.jsonl" > "$R/open-scope/stages.jsonl"
jq '.cost.status="partial" | .cost.dangling_stages=["scope"]' "$FIX/$U4/metadata.json" > "$R/open-scope/metadata.json"
out="$(replay "$R" --list "artifact_path ")"
has   "eight folders replayed"                        "$out" "replay of 8 saved runs"
has   "an invented scope depth word fails"            "$out" "scope stage depth does not match coverage.depth"
has   "an invented depth word in coverage too fails"  "$out" "coverage.depth is missing or unknown"
has   "an artifact_path naming another folder fails"  "$out" "is not the run folder found"
has   "an incomplete report fails"                    "$out" "review.json is missing or not a complete report"
has   "a missing run_id with a matching folder name is repaired" "$out" "run_id"
has   "a run_id only the folder name could supply fails when metadata disagrees" "$out" "run_id is missing"
has   "a lite stage-log slip is accepted with a note" "$out" "stage log: an end-only stage without supporting artifact"
has   "a stage never ended fails and is named"        "$out" "stage(s) left open in stages.jsonl (started, never ended): scope"
echo "review-proof-replay: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
