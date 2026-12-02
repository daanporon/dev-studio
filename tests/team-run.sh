#!/usr/bin/env bash
# team-run.sh — the Run half of team.sh (split by U17): the roster header names the squad's Run, and --reap
# closes a Run's stale terminals (terminal-reap), scoped to this squad or sweeping all. It goes with the Run
# code in U18 (docs/backends/tests-to-delete.txt).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
LBL="zzteamr_$$"; SD="$DS_STATE_ROOT/$LBL"
TMP="$(mktemp -d)"
state_root_on_exit 'rm -rf "$SD" "$TMP"'
mkdir -p "$SD/squads"
printf '{"run_id":"run_9","members":[
  {"role":"lead","wt":"wtLead","owns":[],"for":""},
  {"role":"thinker","wt":"wtTbase","owns":["issue-1-onboarding"],"for":""},
  {"role":"thinker","suffix":"structures","wt":"wtTstr","owns":["plans/structures.md"],"for":""},
  {"role":"builder","suffix":"console","wt":"wtB","owns":["U4"],"for":"structures"},
  {"role":"tester","suffix":"env","wt":"wtDead","owns":["b"],"for":""}]}' > "$SD/squads/mt.json"

# A second squad, so the all-squads vs auto-scoped-to-my-squad distinction is observable.
printf '{"run_id":"run_other","members":[{"role":"lead","wt":"wtOther","owns":[],"for":""}]}' > "$SD/squads/other.json"

cat > "$TMP/fakeb" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${TEAM_LOG:-/dev/null}"
case "$1" in
  current)       echo "${FAKE_CURRENT:-}" ;;   # which worktree THIS terminal is in
  worker-states) printf '%s\n' \
    "wtLead	waiting	ds-x-lead-mt" \
    "wtTbase	waiting	ds-x-thinker-mt" \
    "wtTstr	working	ds-x-thinker-structures-mt" \
    "wtB	working	ds-x-builder-console-mt" ;;
  worker-detail) printf '%s\n' \
    "wtLead	term_lead" \
    "wtTstr	term_str1" \
    "wtTstr	term_str2" \
    "wtB	term_b" ;;   # wtTbase has no live terminal; wtTstr has TWO (duplicate)
  terminal-switch) : ;;
  focus) [ "$2" = wtTbase ] && [ -n "${FAKE_FOCUS:-}" ] ;;   # a live agent terminal outside the run
  terminal-reap)   echo 3 ;;
  *) echo '{}' ;;
esac
FAKE
chmod +x "$TMP/fakeb"

# The phone book stub: the same members + live terminals the roster asserts on (wtTstr has
# TWO, wtTbase none). team.sh resolves both through it, never from backend worker lists.
cat > "$TMP/fakedir" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${DIR_LOG:-/dev/null}"
cat <<'JSON'
[{"squad":"mt","role":"lead","name":"lead","wt":"wtLead","live":true,"terminals":["term_lead"]},
 {"squad":"mt","role":"thinker","name":"thinker","wt":"wtTbase","live":true,"terminals":[]},
 {"squad":"mt","role":"thinker","name":"thinker-structures","wt":"wtTstr","live":true,"terminals":["term_str1","term_str2"]},
 {"squad":"mt","role":"builder","name":"builder-console","wt":"wtB","live":true,"terminals":["term_b"]},
 {"squad":"mt","role":"tester","name":"tester-env","wt":"wtDead","live":false,"terminals":[]},
 {"squad":"other","role":"lead","name":"lead","wt":"wtOther","live":true,"terminals":["term_o"]}]
JSON
FAKE
chmod +x "$TMP/fakedir"
export DIRECTORY="$TMP/fakedir" DIR_LOG="$TMP/dirlog" TEAM_LOG="$TMP/log"
: > "$DIR_LOG"; : > "$TEAM_LOG"

pass=0; fail=0
has(){ if grep -qE -- "$3" <<<"$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — missing /$3/" >&2; fi; }
no(){ if grep -qE -- "$3" <<<"$2"; then fail=$((fail+1)); echo "  FAIL: $1 — unexpected /$3/" >&2; else pass=$((pass+1)); fi; }

out="$(BACKEND="$TMP/fakeb" "$ROOT/bin/commands/team.sh" "$LBL" --topic mt 2>&1)"
has "names the squad + run"              "$out" "TEAM — mt   \(run run_9\)"

# --reap keeps each owner and closes the rest, via terminal-reap, reporting the count.
: > "$TMP/log"; reap="$(TEAM_LOG="$TMP/log" BACKEND="$TMP/fakeb" "$ROOT/bin/commands/team.sh" "$LBL" --topic mt --reap 2>&1)"
has "reap calls terminal-reap for the run"  "$(cat "$TMP/log")" "terminal-reap run_9"
has "reap reports the closed count"         "$reap" "closed 3 stale terminal"
has "reap says it kept the owners"          "$reap" "kept the owners"

# Run from INSIDE squad mt (current worktree wtTstr) with NO --topic -> auto-scope to mt only,
# never the sibling squad 'other'. (A Lead must not reap siblings.)
: > "$TMP/log"; FAKE_CURRENT=wtTstr TEAM_LOG="$TMP/log" BACKEND="$TMP/fakeb" "$ROOT/bin/commands/team.sh" "$LBL" --reap >/dev/null 2>&1
has "bare --reap inside a squad scopes to it"  "$(cat "$TMP/log")" "terminal-reap run_9"
no  "bare --reap inside a squad skips siblings" "$(cat "$TMP/log")" "terminal-reap run_other"

# Run from OUTSIDE any squad (Studio: current matches no roster) with no --topic -> all squads.
: > "$TMP/log"; FAKE_CURRENT=wtStudio TEAM_LOG="$TMP/log" BACKEND="$TMP/fakeb" "$ROOT/bin/commands/team.sh" "$LBL" --reap >/dev/null 2>&1
has "bare --reap from the Studio sweeps mt"     "$(cat "$TMP/log")" "terminal-reap run_9"
has "bare --reap from the Studio sweeps other"  "$(cat "$TMP/log")" "terminal-reap run_other"

echo "team-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
