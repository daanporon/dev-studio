#!/usr/bin/env bash
# board-run.sh — the Run half of board.sh (split by U17, U17c): a Builder's failed report keyed on its dispatch
# (U267), a Lead whose Run mail relay keeps failing (U88), a rebound-settled Thinker (U100).
# The contract half (no dispatch, found by generation) is board.sh's U12b block. It goes with the Run code in
# U18 (docs/backends/tests-to-delete.txt).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
# shellcheck source=tests/lib/board-setup.sh
. "$ROOT/tests/lib/board-setup.sh"

# U267: a failed report (the Builder's own worker_done, no PR) shows the unit waiting on its Lead while the
# Builder's dispatch is still the one it named; a new dispatch or a PR ends it.
printf '{"run_id":"fr","status":"running","members":[{"role":"lead","wt":"wl"},{"role":"builder","wt":"wtFr"}],"units":[{"slug":"u1","status":"dispatched","builder_wt":"wtFr"}]}' > "$SD/frep.json"
jq '.workers += [["wtFr","idle","ds-fr",null,60,null,"completed"]]' "$SEED" > "$TMP/seed-fr.json"
frep(){ SEED="$TMP/seed-fr.json" mkdb "$LBL"
  dbw "UPDATE observed_workers SET dispatch_id = 'ctx_fr' WHERE wt = 'wtFr'"
  dbw "INSERT INTO episodes (project, subject, kind, squad, started_at, episode_key, state, source, observed_at) VALUES ('$LBL', 'frep.builder.idle', 'idle', 'frep', 1, 'failed|u1|ctx_fr', 'failed_report', 'loop', 1)"
  [ -z "${1:-}" ] || dbw "$1"
  render "$LBL" --json; }
frep > "$TMP/frep.json"
jt "a failed report: the unit waits on the Lead" "$TMP/frep.json" '.squads[] | select(.topic=="frep") | .units[0] | .state=="waiting" and .wait_label=="waiting · Lead · ended with no PR"'
frep "UPDATE observed_workers SET dispatch_id = 'ctx_fr2' WHERE wt = 'wtFr'" > "$TMP/frep2.json"
jt "a failed report for an older dispatch: not waiting" "$TMP/frep2.json" '.squads[] | select(.topic=="frep") | .units[0] | .state!="waiting" and .wait_label==null'
frep "UPDATE episodes SET state = 'cleared', ended_at = 2 WHERE subject = 'frep.builder.idle'" > "$TMP/frep3.json"
jt "a cleared failed report: not waiting" "$TMP/frep3.json" '.squads[] | select(.topic=="frep") | .units[0] | .state!="waiting"'
rm -f "$SD/frep.json"

# U88: a Lead whose Run mail relay keeps failing after its last output shows unreachable.
QD="$DS_STATE_ROOT/zzquiet_$$/squads"; mkdir -p "$QD"
for t in q1 q3 q4 q5; do printf '{"run_id":"%s","status":"running","members":[{"role":"lead","wt":"wtQ%s"}],"units":[]}' "$t" "${t#q}" > "$QD/$t.json"; done
touch -t "$(date -v-12H +%Y%m%d%H%M 2>/dev/null || date -d '-12 hours' +%Y%m%d%H%M)" "$QD/q1.beat"
touch -t "$(date -v-61M +%Y%m%d%H%M 2>/dev/null || date -d '-61 min' +%Y%m%d%H%M)" "$QD/q5.beat"
cat > "$TMP/seed-q.json" <<JSON
{"workers":[["wtQ1","working",null,null,120],["wtQ3","working",null,null,3660],["wtQ4","working",null,null,120],["wtQ5","working"]],
 "worktrees":[["wtQ1",null],["wtQ3",null],["wtQ4",null],["wtQ5",null]], "events":[]}
JSON
relays(){ SEED="$TMP/seed-q.json" mkdb "zzquiet_$$"
  local now; now="$(date +%s)"
  for r in "q1 60 $((now - 60)) NULL" "q3 7200 NULL 'send-run-worker NOT delivered — no live terminal: wtQ3 has no live agent terminal'" \
    "q4 10800 $((now - 60)) 'send-run-worker NOT delivered — no live terminal'" "q5 3700 NULL 'misdelivered to term_x9, not the agent terminal term_a1 of the Lead'"; do
    read -r sq seen fwd err <<<"$r"
    dbw "INSERT INTO relayed (msg_id, project, squad, run_id, seen_at, forwarded_at, error) VALUES ('fx-$sq', 'zzquiet_$$', '$sq', 'run_fx', $((now - seen)), $fwd, $err)"
  done
  render "zzquiet_$$" "${1---json}"; }
relays > "$TMP/q.json"
jt "fresh relay beats a 12h .beat: not silent"            "$TMP/q.json" '.squads[] | select(.topic=="q1") | .lead | .silent==false and .unreachable==false'
jt "relay still failing after later output: unreachable" "$TMP/q.json" '.squads[] | select(.topic=="q3") | .lead | .silent==true and .unreachable==true and .verdict=="unreachable" and .since_s==null and .active_age_s > 1500'
jt "a forwarded mark is not stuck even with an error note" "$TMP/q.json" '.squads[] | select(.topic=="q4") | .lead | .silent==false and .unreachable==false'
jt "a misdelivered relay also reads unreachable"          "$TMP/q.json" '.squads[] | select(.topic=="q5") | .lead | .silent==true and .unreachable==true'
jt "an unreachable relay is no stall"                     "$TMP/q.json" '.stall == null'
relays "" > "$TMP/q.txt"
eq "text board: two unreachable leads" "$(grep -c LEAD-UNREACHABLE "$TMP/q.txt")" "2"

# U100: a rebound-settled Thinker (the loop settled its dispatch after its own rebind) shows waiting, not settled.
printf '{"run_id":"u96","status":"running","members":[{"role":"lead","wt":"wL"},{"role":"thinker","suffix":"r","wt":"wTr"}],"units":[]}' > "$SD/u96.json"
cat > "$TMP/seed96.json" <<'JSON'
{"workers":[["wL","working","ds-lead"],["wTr","done","ds-thinker",null,null,null,"failed",0]],
 "terminals":[],"worktrees":[["wL",null],["wTr",null]],
 "events":[{"squad":"u96","member":"wTr","kind":"member_rebound_settled","payload":{"dispatch":"ctx_r"}}]}
JSON
SEED="$TMP/seed96.json" mkdb "$LBL"
dbw "UPDATE observed_workers SET dispatch_id = 'ctx_r' WHERE wt = 'wTr'"
render "$LBL" --json > "$TMP/u96.json"
jt "rebound-settled thinker shows waiting" "$TMP/u96.json" '.squads[] | select(.topic=="u96") | .members[] | select(.label=="thinker-r") | .state=="waiting"'

echo "board-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
