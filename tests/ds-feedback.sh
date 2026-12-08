#!/usr/bin/env bash
# ds-feedback.sh — the note is one feedback_notes row in loop.db (ds-feedback-github-issues U1), the
# output says plainly that it does not reach the operator (a blocker goes to the Lead, never here), and
# with loop.db unopenable the note is appended to the old file as before.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
TMP="$(mktemp -d)"; state_root_on_exit 'rm -rf "$TMP" "$DS_STATE_PARENT"'
export DS_FEEDBACK_LOG="$TMP/feedback"
unset DS_MEMBER DS_WT ORCA_TERMINAL_HANDLE CLAUDE_PROJECT_DIR
F="$ROOT/bin/role/ds-feedback.sh"
DS="$ROOT/bin/ds"
cd "$TMP"   # outside any role worktree

pass=0; fail=0
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }
has(){ if grep -qF -- "$3" <<<"$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — [$2] missing [$3]" >&2; fi; }
rc(){ set +e; "$@" >/dev/null 2>&1; local r=$?; set -e; echo "$r"; }
rows(){ "$DS" feedback list --json | grep -c '"key"' || true; }

# usage: no note refused, nothing written.
eq "no args refused" "$(rc "$F")" "2"
[ -e "$DS_STATE_ROOT/loop.db" ] && r=written || r=none; eq "refusal opens no loop.db" "$r" "none"

# a flag or a lone word is not a note: the usage line and where to read the notes, no row.
before="$(rows)"
for a in --help -h list --json; do
  out="$("$F" "$a" 2>&1 || true)"
  has "$a prints usage" "$out" "usage: ds-feedback.sh"
  has "$a points at ds feedback list" "$out" "ds feedback list"
done
eq "--help exits 0" "$(rc "$F" --help)" "0"
eq "-h exits 0" "$(rc "$F" -h)" "0"
eq "list refused" "$(rc "$F" list)" "2"
eq "a flag before more words is refused" "$(rc "$F" --note "some text here")" "2"
eq "no row added" "$(rows)" "$before"

# the note is one row, state new, project - outside a member; the file is untouched.
out="$("$F" "builder on zz: retry backoff is in-context, lost on restart")"
eq "note exits 0" "$?" "0"
eq "one row" "$(rows)" "1"
j="$("$DS" feedback list --json)"
has "row state new" "$j" '"state": "new"'
has "row project - outside a member" "$j" '"project": "-"'
has "row text" "$j" '"text": "builder on zz: retry backoff is in-context, lost on restart"'
[ -e "$DS_FEEDBACK_LOG" ] && r=written || r=none; eq "file untouched while loop.db opens" "$r" "none"

# the output warns it reaches no one, and redirects blockers to the Lead.
has "output says it does not reach the operator" "$out" "does not reach the operator"
has "output names the next dev-studio session" "$out" "next dev-studio session"
has "output redirects blockers to the Lead" "$out" "tell your Lead"

# a second note is a second row.
"$F" "thinker on zz: second note" >/dev/null
eq "second note is a second row" "$(rows)" "2"

# loop.db unopenable (a folder in its place): the note is appended to the file, dated, and the command says so.
FB="$TMP/broken"; mkdir -p "$FB/loop.db"
err="$(DS_STATE_ROOT="$FB" "$F" "lead on zz: fallback note" 2>&1 >/dev/null)"
has "fallback says why" "$err" "loop.db could not be opened"
eq "one line appended" "$(grep -c '^- ' "$DS_FEEDBACK_LOG")" "1"
case "$(head -1 "$DS_FEEDBACK_LOG")" in
  "- 20"??"-"??"-"??"T"*" — lead on zz: fallback note") r=ok ;; *) r=no ;; esac
eq "entry format: - DATE — note" "$r" "ok"
eq "default log path unchanged" "$(grep -c 'process.env.DS_FEEDBACK_LOG || join(sr, "dev-studio-feedback")' "$(dirname "$F")/../commands/ds-feedback-ts.ts")" "1"

# ds feedback import reads the fallback's line in and renames the file.
"$DS" feedback import >/dev/null
eq "import adds the fallback note" "$(rows)" "3"
[ -e "$DS_FEEDBACK_LOG" ] && r=still || r=renamed; eq "import renames the file" "$r" "renamed"
eq "renamed copy kept" "$(find "$TMP" -maxdepth 1 -name 'feedback.imported-*' | wc -l | tr -d ' ')" "1"

# ds feedback triage (dev-studio-self-improvement-loop U2): a new note leaves `new` and list shows where it went;
# a note already triaged to fixed is refused with its state, and a refused call writes nothing.
ids="$("$DS" feedback list --json | grep -o '"id": [0-9]*' | grep -o '[0-9]*' | sort -n | tr '\n' ' ')"
read -r n1 n2 n3 <<<"$ids"
out="$("$DS" feedback triage "$n1,$n2" --as planned --why "round 0" --squad sq-next)"
has "triage reports the move" "$out" "2 notes (#$n1, #$n2) → planned in sq-next"
has "list shows planned in <squad>" "$("$DS" feedback list --status planned)" "planned in sq-next"
eq "planned no longer new" "$("$DS" feedback list --status new --json | grep -c '"key"' || true)" "1"
"$DS" feedback triage "$n3" --as fixed --why "shipped" --pr 7 >/dev/null
has "list shows fixed in #<pr>" "$("$DS" feedback list --status fixed)" "fixed in #7"
eq "a fixed note is refused" "$(rc "$DS" feedback triage "$n1,$n3" --as dismissed --why x)" "1"
err="$("$DS" feedback triage "$n1,$n3" --as dismissed --why x 2>&1 >/dev/null || true)"
has "refusal names the state" "$err" "note $n3 is fixed"
eq "refused call leaves the planned note" "$("$DS" feedback list --status planned --json | grep -c '"key"' || true)" "2"
eq "planned needs --squad" "$(rc "$DS" feedback triage "$n1" --as planned --why x)" "2"

echo "ds-feedback: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
