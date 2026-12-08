#!/usr/bin/env bash
# watch-team-run.sh — the Orca half of watch.sh (split by U17c): a Lead tick on an Orca squad, which needs a Run:
# its backend's worker-states (age, last words, ⏸ sitting, GONE), a failed Run inbox read and the U78 changed-only
# block. It goes with the Run code in U18 (docs/backends/tests-to-delete.txt).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
TMP="$(mktemp -d)"
state_root_on_exit 'rm -rf "$TMP"'

# Fake backend: record which inbox verb + arg was used, so we can assert parsing + --poll routing.
cat > "$TMP/fakeb" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  inbox-wait-self) printf 'wait %s' "$2" > "$GOT"; echo "" ;;
  inbox-peek-self) printf 'peek' > "$GOT"; echo "" ;;
  *) echo "" ;;
esac
FAKE
chmod +x "$TMP/fakeb"
export GOT="$TMP/got"

pass=0; fail=0
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }

# Lead mode WORK ITEMS: every dispatched Builder shows `<state> <age>` + its last words with an
# age; a sitting one shows `since HH:MM`, not epoch ms; missing cols 4-5 print the state only.
LBL="zzwa_$$"; SD="$DS_STATE_ROOT/$LBL/squads"
state_root_on_exit 'rm -rf "$TMP" "$DS_STATE_ROOT/$LBL"'
mkdir -p "$SD"
printf '{"run_id":"r1","units":[{"slug":"u3","status":"dispatched","builder_wt":"wtW"},{"slug":"u4","status":"dispatched","builder_wt":"wtI5"},{"slug":"u5","status":"dispatched","builder_wt":"wtI20"},{"slug":"u6","status":"dispatched","builder_wt":"wtBare"}]}' > "$SD/mt.json"
now=$(date +%s); ago(){ echo $(( (now - $1 * 60) * 1000 )); }
s20="$(ago 20)"; hm20="$(jq -rn --argjson s "$((s20 / 1000))" '$s|strflocaltime("%H:%M")')"
{ printf 'wtW\tworking\tW\t%s\trunning the integration tests…\n' "$(ago 130)"
  printf 'wtI5\tidle\tI5\t%s\tpushed, waiting on CI\n' "$(ago 5)"
  printf 'wtI20\tidle\tI20\t%s\tdone with the refactor\n' "$s20"
  printf 'wtBare\tworking\tBare\n'; } > "$TMP/states"
cat > "$TMP/fakel" <<'FAKE'
#!/usr/bin/env bash
case "$1" in worker-states) cat "$STATES" ;; *) echo "" ;; esac
FAKE
chmod +x "$TMP/fakel"
lout="$(STATES="$TMP/states" BACKEND="$TMP/fakel" "$ROOT/bin/lib/watch.sh" "$LBL" mt 1000 2>&1)" || true
has(){ if grep -qF -- "$3" <<< "$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — missing [$3] in:" >&2; printf '%s\n' "$2" >&2; fi; }
hasnt(){ if grep -qF -- "$3" <<< "$2"; then fail=$((fail+1)); echo "  FAIL: $1 — has [$3]" >&2; else pass=$((pass+1)); fi; }
has   "working 130m -> working 2h10m"        "$lout" $'u3\twtW\tworking 2h10m'
has   "its last words with an age"           "$lout" "last said (≤2h10m ago): running the integration tests…"
has   "idle 5m -> idle 5m"                   "$lout" $'u4\twtI5\tidle 5m'
hasnt "idle 5m is not sitting"               "$lout" $'sitting\tu4'
has   "idle 20m -> sitting since HH:MM"      "$lout" $'⏸ sitting\tu5\twtI20\t20m idle\tnudge it\t(since '"$hm20"')'
hasnt "no raw epoch ms on the sitting line"  "$lout" "$s20"
eq    "missing since/said -> state only"     "$(printf '%s\n' "$lout" | grep $'\tu6\t')" $'  ⟳ dispatched\tu6\twtBare\tworking'

# the close-out token includes the Run id
fin() { printf '%s' "$2" > "$SD/$1.json"; STATES="$TMP/states" BACKEND="$TMP/fakel" "$ROOT/bin/lib/watch.sh" "$LBL" "$1" "${3:-1000}" 2>&1 || true; }
ftok() { fin "$@" | awk -F'\t' '/★ finished/ {print $3}'; }
T_AB="$(ftok fz '{"run_id":"r","units":[{"slug":"a","status":"done"},{"slug":"b","status":"done"}]}')"
T_RUN="$(ftok fz '{"run_id":"r2","units":[{"slug":"a","status":"done"},{"slug":"b","status":"done"}]}')"
eq "finish token changes with a new run id"           "$([ "$T_AB" != "$T_RUN" ] && echo y)" "y"

# A failed Run inbox read must not hide the squad's request or its check-in.
RQ="$DS_STATE_ROOT/$LBL/requests"; mkdir -p "$RQ/mt" "$RQ/_studio"
echo "restart builder-u3 of mt (hung since 10:00)" > "$RQ/mt/mt.builder-u3-1.txt"
printf '{"run_id":"run9","units":[{"slug":"next","status":"planned"}]}' > "$SD/rd.json"
cat > "$TMP/fakefail" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  inbox-*) echo 'consumer_fenced: inbox unavailable' >&2; exit 1 ;;
  worker-states) cat "$STATES" ;;
esac
FAKE
chmod +x "$TMP/fakefail"
echo 'restart lead of mt (failed read)' > "$RQ/_studio/mt.lead-failed.txt"
rc=0; fout="$(STATES="$TMP/states" BACKEND="$TMP/fakefail" "$ROOT/bin/lib/watch.sh" "$LBL" mt 1000)" || rc=$?
eq    "failed Lead tick exits nonzero" "$rc" 1
has   "failed Lead still shows squad request" "$fout" $'↻ request\t'"restart builder-u3 of mt (hung since 10:00)"
has   "failed Lead still shows team" "$fout" "TEAM:"
has   "failed Lead still shows work" "$fout" "WORK ITEMS:"
eq    "failed Lead ends with error" "$(tail -n1 <<<"$fout")" "INBOX READ FAILED: consumer_fenced: inbox unavailable"
rc=0; pout="$(STATES="$TMP/states" BACKEND="$TMP/fakefail" "$ROOT/bin/lib/watch.sh" "$LBL" rd --poll 2>"$TMP/poll.err")" || rc=$?
eq    "failed Lead poll without request exits nonzero" "$rc" 1
eq    "failed Lead poll without request leaves stdout empty" "$pout" ""
has   "failed Lead poll error stays on stderr" "$(cat "$TMP/poll.err")" "INBOX READ FAILED: consumer_fenced: inbox unavailable"

# A failed inbox read plus unavailable worker states must not tell the Lead to
# re-dispatch healthy members or units. The durable roster still appears.
cat > "$TMP/fakefailstates" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  inbox-*|worker-states) echo 'orca unavailable' >&2; exit 1 ;;
esac
FAKE
chmod +x "$TMP/fakefailstates"
printf '{"run_id":"r1","members":[{"role":"thinker","wt":"wtT"},{"role":"builder","wt":"wtB"}],"units":[{"slug":"u1","status":"dispatched","builder_wt":"wtB"}]}' > "$SD/broken.json"
rc=0; fout="$(BACKEND="$TMP/fakefailstates" "$ROOT/bin/lib/watch.sh" "$LBL" broken 1000)" || rc=$?
eq    "failed Lead tick with no worker states exits nonzero" "$rc" 1
has   "failed Lead tick still shows roster" "$fout" "thinker"
has   "failed Lead tick still shows work" "$fout" "u1"
has   "failed Lead tick labels unavailable worker states" "$fout" "worker state unavailable"
hasnt "failed Lead tick does not invent GONE" "$fout" "GONE"
hasnt "failed Lead tick does not advise re-dispatch" "$fout" "re-dispatch"
eq    "failed Lead tick ends with read error" "$(tail -n1 <<<"$fout")" "INBOX READ FAILED: orca unavailable"

# U78: in a squad the loop runs, the TEAM + WORK ITEMS block lists only what changed since the last
# tick plus one count line; --full lists all; a squad the loop does not run prints as today.
cat > "$TMP/fakeq" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  run-coordinator) [ -n "${HOLDER:-}" ] && echo "$HOLDER" ;;
  worker-states) cat "$STATES" ;;
  inbox-*) echo "" ;;
  *) echo "" ;;
esac
FAKE
chmod +x "$TMP/fakeq"
printf '{"run_id":"rq","members":[{"role":"lead","wt":"wL"},{"role":"thinker","wt":"wT"},{"role":"builder","suffix":"a","wt":"wA"}],"units":[{"slug":"d1","status":"done"},{"slug":"p1","status":"planned","hold":true},{"slug":"w1","status":"dispatched","builder_wt":"wA"}]}' > "$SD/lq.json"
{ printf 'wL\tworking\tL\n'; printf 'wT\tidle\tT\n'; printf 'wA\tworking\tA\n'; } > "$TMP/states"
rm -f "$SD/lq.watch-seen"
lq() { HOLDER=term_loop ORCA_TERMINAL_HANDLE=term_lead STATES="$TMP/states" BACKEND="$TMP/fakeq" "$ROOT/bin/lib/watch.sh" "$LBL" lq 1000 "$@" 2>&1 || true; }
q1="$(lq)"
has   "first tick lists every worker"           "$q1" $'idle\tthinker'
has   "first tick lists every unit"             "$q1" $'✓ done\td1'
hasnt "first tick has no count line"            "$q1" "units unchanged"
q2="$(lq)"
has   "unchanged team: the count line"          "$q2" "(3 workers, 3 units unchanged"
hasnt "unchanged team: no worker rows"          "$q2" $'idle\tthinker'
hasnt "unchanged units: no unit rows"           "$q2" $'✓ done\td1'
lq --poll >/dev/null
lq --ack dlvX >/dev/null
q3="$(lq)"
has   "a --poll peek leaves the snapshot alone" "$q3" "(3 workers, 3 units unchanged"
printf 'wL\tworking\tL\nwT\tidle\tT\n' > "$TMP/states"
q4="$(lq)"
has   "a worker gone is listed"                 "$q4" $'GONE\tbuilder-a'
has   "its unit shows as gone"                  "$q4" $'⚠ dispatched\tw1\twA\tGONE'
has   "the rest is still counted"               "$q4" "(2 workers, 2 units unchanged"
printf '{"run_id":"rq","members":[{"role":"lead","wt":"wL"},{"role":"thinker","wt":"wT"},{"role":"builder","suffix":"a","wt":"wA"}],"units":[{"slug":"d1","status":"done"},{"slug":"p1","status":"planned"},{"slug":"w1","status":"dispatched","builder_wt":"wA"}]}' > "$SD/lq.json"
printf 'wL\tworking\tL\nwT\tidle\tT\nwA\tworking\tA\n' > "$TMP/states"
lq >/dev/null
printf '{"run_id":"rq","members":[{"role":"lead","wt":"wL"},{"role":"thinker","wt":"wT"},{"role":"builder","suffix":"a","wt":"wA"}],"units":[{"slug":"d1","status":"done"},{"slug":"p1","status":"cancelled"},{"slug":"w1","status":"dispatched","builder_wt":"wA"}]}' > "$SD/lq.json"
q6="$(lq)"
has   "a unit that changed status is listed"    "$q6" $'✗ cancelled\tp1'
hasnt "the unchanged units are not"             "$q6" $'✓ done\td1'
q7="$(lq --full)"
has   "--full lists the workers"                "$q7" $'idle\tthinker'
has   "--full lists the units"                  "$q7" $'✓ done\td1'
hasnt "--full has no count line"                "$q7" "units unchanged"
LQR="$TMP/lqrepo"; git init -q "$LQR"; git -C "$LQR" remote add origin https://github.com/acme/lq.git
# a PR line that changes (live gh path: checks go red) re-lists its unit
cat > "$TMP/ghq" <<'FAKE'
#!/usr/bin/env bash
if [ "$GHC" = EMPTY ]; then printf '{"state":"%s","mergeable":"MERGEABLE","statusCheckRollup":[]}' "$GHS"; exit 0; fi
printf '{"state":"%s","mergeable":"MERGEABLE","statusCheckRollup":[{"conclusion":"%s"}]}' "$GHS" "$GHC"
FAKE
chmod +x "$TMP/ghq"
printf '{"run_id":"rq","repo":"path:%s","members":[{"role":"lead","wt":"wL"}],"units":[{"slug":"w1","status":"dispatched","builder_wt":"wA","pr":7}]}' "$LQR" > "$SD/lq.json"
printf 'wL\tworking\tL\nwA\tworking\tA\n' > "$TMP/states"
pq() { GHC="$1" GHS="${2:-OPEN}" DS_GH="$TMP/ghq" HOLDER=term_loop ORCA_TERMINAL_HANDLE=term_lead STATES="$TMP/states" BACKEND="$TMP/fakeq" "$ROOT/bin/lib/watch.sh" "$LBL" lq 1000 2>&1 || true; }
pq SUCCESS >/dev/null
has   "unchanged PR: unit counted, not listed"  "$(pq SUCCESS)" "(1 workers, 1 units unchanged"
has   "checks went red: the unit is listed"     "$(pq FAILURE)" "checks failing"
emptyq="$(pq EMPTY)"
has   "an empty rollup: no checks reported (U3)" "$emptyq" "mergeable MERGEABLE, no checks reported (live)"
hasnt "an empty rollup is not green"            "$emptyq" "checks green"
printf 'wL\tworking\tL\nwA\tidle\tA\t%s\n' "$(( ($(date +%s) - 1200) * 1000 ))" > "$TMP/states"
mergedq="$(pq SUCCESS MERGED)"
has   "live merged PR gets its action row"     "$mergedq" $'‼ merged\tw1\twA\tPR #7 MERGED\tthe loop has not marked it done yet: it does on its next PR read; if this stays after a tick, mark it done (refused until the loop has read the merge), and it retires the Builder'
hasnt "merged PR suppresses sitting nudge"      "$mergedq" "⏸ sitting"
has   "merged action survives quiet mode"       "$(pq SUCCESS MERGED)" $'‼ merged\tw1\twA\tPR #7 MERGED'
printf '{"run_id":"rq","members":[{"role":"lead","wt":"wL"}],"units":[{"slug":"d1","status":"done"}]}' > "$SD/lq.json"
rm -f "$SD/lq.watch-seen"; lq >/dev/null
HOLDER="" STATES="$TMP/states" BACKEND="$TMP/fakeq" "$ROOT/bin/lib/watch.sh" "$LBL" lq 1000 >/dev/null 2>&1 || true
nl="$(HOLDER="" STATES="$TMP/states" BACKEND="$TMP/fakeq" "$ROOT/bin/lib/watch.sh" "$LBL" lq 1000 2>&1 || true)"
has   "a squad the loop does not run prints all" "$nl" $'✓ done\td1'
hasnt "and has no count line"                    "$nl" "units unchanged"

# <worker-states, printf escapes> <command...>: run it on an Orca backend that reports those states.
states() { printf '%b' "$1" > "$TMP/states"; shift; STATES="$TMP/states" BACKEND="$TMP/fakel" "$@" 2>/dev/null; }
# watch.sh: a Lead/Thinker's coordination tick — all backend, no raw orca. It must
# report a recorded worker that is GONE from worker-states (dead/removed).
printf '{"run_id":"run_w","status":"running","worktrees":["wtOK","wtGONE"]}' > "$SD/_watch.json"
wout="$(states 'wtOK\tworking\tds-dummy-builder-a-_watch\n' "$ROOT/bin/lib/watch.sh" "$LBL" _watch 10 2>/dev/null)"
eq "watch reports a present worker's state" "$(printf '%s' "$wout" | grep -c 'working')" "1"
eq "watch flags a recorded worker that is gone" "$(printf '%s' "$wout" | grep -cE 'GONE[[:space:]]+wtGONE')" "1"
# A Builder that sits (unit dispatched, agent not working) is flagged by how long it has
# sat, from the backend's state-start time (ms) — not from commits. 15m nudge, 45m look/restart.
now_ms=$(( $(date +%s) * 1000 ))
printf '{"run_id":"run_s","status":"running","units":[{"slug":"u1","builder_wt":"wtSit","status":"dispatched"},{"slug":"u2","builder_wt":"wtOld","status":"dispatched"},{"slug":"u3","builder_wt":"wtBusy","status":"dispatched"},{"slug":"u4","builder_wt":"wtFresh","status":"dispatched"},{"slug":"u5","builder_wt":"wtDone","status":"done"}]}' > "$SD/_sit.json"
sws="wtSit\tidle\tb1\t$((now_ms - 20*60000))\tShould I open the PR now?\nwtOld\twaiting\tb2\t$((now_ms - 50*60000))\t\nwtBusy\tworking\tb3\t$((now_ms - 90*60000))\t\nwtFresh\tidle\tb4\t$((now_ms - 5*60000))\t\nwtDone\tidle\tb5\t$((now_ms - 90*60000))\t\n"
sout="$(states "$sws" "$ROOT/bin/lib/watch.sh" "$LBL" _sit 10 2>/dev/null)"
eq "watch flags a Builder sitting 15m+ for a nudge" "$(printf '%s\n' "$sout" | grep '⏸ sitting' | grep -c 'wtSit.*nudge it')" "1"
eq "watch shows what a sitting Builder last said" "$(printf '%s\n' "$sout" | grep -c 'Should I open the PR now?')" "1"
eq "watch escalates a Builder sitting 45m+ to look/restart" "$(printf '%s\n' "$sout" | grep '⏸ sitting' | grep -c 'wtOld.*restart')" "1"
eq "watch never flags a working, fresh, or done Builder" "$(printf '%s\n' "$sout" | grep '⏸ sitting' | grep -cE 'wtBusy|wtFresh|wtDone')" "0"
rm -f "$SD/_sit.json"
# A Thinker that asked something in chat and stopped (idle, last said a question) with nothing
# on the board is flagged ❓ unasked — the silent-skip failure. A queued question clears it.
printf '{"run_id":"run_q","status":"running","members":[{"role":"thinker","suffix":"","wt":"wtTh"},{"role":"builder","suffix":"b","wt":"wtBu"},{"role":"builder","suffix":"c","wt":"wtBi"}],"waiting_on_you":[]}' > "$SD/_unasked.json"
uws="wtTh\tidle\tth\t$now_ms\tShould we drop U14 or defer it?\nwtBu\tworking\tbu\t$now_ms\tShall I go?\nwtBi\tidle\tbi\t$now_ms\tWant me to open a PR too?\n"
uout="$(states "$uws" "$ROOT/bin/lib/watch.sh" "$LBL" _unasked 10 2>/dev/null)"
eq "watch flags an idle Thinker whose question never reached the board" "$(printf '%s\n' "$uout" | grep '❓ unasked' | grep -c 'wtTh')" "1"
eq "watch ignores a Builder's question (it routes to its Thinker, and Builders end turns on '?')" "$(printf '%s\n' "$uout" | grep '❓ unasked' | grep -c 'wtBi')" "0"
eq "watch ignores a WORKING member's question" "$(printf '%s\n' "$uout" | grep '❓ unasked' | grep -c 'wtBu')" "0"
jq '.waiting_on_you=[{"id":"qb","asker":"builder-b","blocking":true,"question":"x","since":"2026-01-01T00:00:00Z"}]' "$SD/_unasked.json" > "$TMP/u.json" && mv "$TMP/u.json" "$SD/_unasked.json"
uout="$(states "$uws" "$ROOT/bin/lib/watch.sh" "$LBL" _unasked 10 2>/dev/null)"
eq "another role's queued question does not hide the Thinker's unasked one" "$(printf '%s\n' "$uout" | grep '❓ unasked' | grep -c 'wtTh')" "1"
jq '.waiting_on_you=[{"id":"q","asker":"thinker","blocking":true,"question":"x","since":"2026-01-01T00:00:00Z"}]' "$SD/_unasked.json" > "$TMP/u.json" && mv "$TMP/u.json" "$SD/_unasked.json"
uout="$(states "$uws" "$ROOT/bin/lib/watch.sh" "$LBL" _unasked 10 2>/dev/null)"
eq "a question already on the board clears the ❓ unasked flag" "$(printf '%s\n' "$uout" | grep -c '❓ unasked')" "0"
rm -f "$SD/_unasked.json"
# No top-level bin script (incl. watch.sh) calls orca directly — covered by check #1 above.
rm -f "$SD/_watch.json"

echo "watch-team-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
