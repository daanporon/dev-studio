#!/usr/bin/env bash
# board-run.sh — the Run half of board.sh (split by U17): a Builder's failed report keyed on its dispatch (U267).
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
jq '.workers += [["wtFr","idle","ds-fr",null,60,null,"completed",null,"ctx_fr"]]' "$SEED" > "$TMP/seed-fr.json"
frep(){ SEED="$TMP/seed-fr.json" mkdb "$LBL"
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

echo "board-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
