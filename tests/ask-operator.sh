#!/usr/bin/env bash
# ask-operator.sh — the ONE way a role raises a question to the operator. It must refuse a
# state file it can't find (the silent-skip failure: a wrong path wrote nowhere), put the
# question on the board, ping, and read it back as a receipt. A failed ping is loud.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/stub" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"
case "$1" in
  current) echo wt_me ;;
  ping)    [ -z "${STUB_PING_FAIL:-}" ] || exit 1 ;;
esac
STUB
chmod +x "$TMP/stub"
export STUB_LOG="$TMP/log" BACKEND="$TMP/stub"
A="$ROOT/bin/role/ask-operator.sh"
pass=0; fail=0
eq() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 (want $3, got $2)" >&2; fi; }

"$A" "$TMP/nope.json" q1 thinker true "Q?" "yes" "why" >/dev/null 2>&1; eq "refuses a missing state file" "$?" "1"
eq "never creates a state file at a wrong path" "$([ -e "$TMP/nope.json" ] && echo yes || echo no)" "no"
printf '{"status":"running"}' > "$TMP/norun.json"
"$A" "$TMP/norun.json" q1 thinker true "Q?" "yes" "why" >/dev/null 2>&1; eq "refuses a state file that is no live squad's" "$?" "1"

printf '{"status":"running","waiting_on_you":[]}' > "$TMP/bad.json"
"$A" "$TMP/bad.json" q1 thinker yes "Q?" "yes" "why" >/dev/null 2>&1; eq "rejects a blocking value other than true/false" "$?" "2"
eq "a rejected call leaves the squad status alone" "$(jq -r .status "$TMP/bad.json")" "running"

# Live squads: state files under <root>/<project>/squads, their squads on tmux in that root's loop.db.
. "$ROOT/tests/lib/contract-squad.sh"
LQ="$TMP/live/proj/squads"; mkdir -p "$LQ"
contract_squad "$TMP/live" proj sq10 sq11 sq2 sq3 sq4 sq5 sq5b sq5c sq6 sq7 sq8 sq9 squ sqw unit unit0 unit2

# The state root: <tmp>/state/<label>/squads/<topic>.json with plans beside it.
SR="$TMP/state"; SQD="$SR/proj/squads"; mkdir -p "$SQD" "$SR/proj/archive"
PLAIN='## In plain words

- **What you get:** a thing.
- **Steps:** two changes.
- **Risky or can'"'"'t be undone:** nothing.
- **Cost and time:** a few runs.
- **You are approving:** the thing.
'
contract_squad "$SR" proj topic b c r
# A plan approval ask: <state> plan-<short> <plan file> [question].
PL() { "$A" "$1" "$2" thinker true --title "Approve plan?" --question "${4:-Approve?}" --option approve "builds" --option changes "revise" --recommend 1 --why "tests green" --doc "$3"; }
printf '# X plan\n\n%s\n## Rest\n' "$PLAIN" > "$SQD/topic-x-plan.md"
S="$SQD/topic.json"; printf '{"status":"running","waiting_on_you":[]}' > "$S"; : > "$STUB_LOG"
out="$(PL "$S" plan-x "$SQD/topic-x-plan.md" "Approve plan X?" 2>&1)"; rc=$?
eq "happy path exits 0"                      "$rc" "0"
eq "sets the squad waiting-on-you"           "$(jq -r .status "$S")" "waiting-on-you"
eq "queues the question"                     "$(jq -r '.waiting_on_you[0].question' "$S")" "Approve plan X?"
eq "records which card it pinged"           "$(jq -r '.waiting_on_you[0].card_wt' "$S")" "wt_me"
eq "pings the caller's own worktree"         "$(grep -c '^ping wt_me NEEDS YOU' "$STUB_LOG")" "1"
eq "prints the board receipt"                "$(printf '%s' "$out" | grep -c 'ON BOARD: plan-x')" "1"
eq "tells the agent to offer /ds-q"          "$(printf '%s' "$out" | grep -c '/ds-q')" "1"
eq "a plan ask links its plan by --doc"       "$(jq -r '.waiting_on_you[0].doc_path' "$S")" "proj/squads/topic-x-plan.md"
eq "a plan ask prints the five lines"        "$(printf '%s' "$out" | grep -c -E '^  (What you get|Steps|Risky or can.t be undone|Cost and time|You are approving): ')" "5"

# --doc: stored relative to the real state root, also through a symlinked root.
ln -s "$SR" "$TMP/link"
"$A" "$S" plan-x thinker true --title "t" --question q --option alpha b --option gamma d --recommend 1 --why w --doc "$TMP/link/proj/squads/topic-x-plan.md" >/dev/null 2>&1
eq "--doc through a symlinked root is stored the same" "$(jq -r '.waiting_on_you[0].doc_path' "$S")" "proj/squads/topic-x-plan.md"
"$A" "$TMP/link/proj/squads/topic.json" plan-x thinker true --title "t" --question q --option alpha b --option gamma d --recommend 1 --why w --doc "$SQD/topic-x-plan.md" >/dev/null 2>&1
eq "a symlinked state path resolves the same" "$(jq -r '.waiting_on_you[0].doc_path' "$S")" "proj/squads/topic-x-plan.md"
printf 'x' > "$TMP/outside.md"; printf 'x' > "$SR/proj/archive/old.md"; printf 'x' > "$SQD/notes.txt"
SB="$SQD/b.json"; printf '{"status":"running","waiting_on_you":[]}' > "$SB"
bad_doc() { "$A" "$SB" q9 thinker true --title t --question q --option alpha b --option gamma d --recommend 1 --why w --doc "$1" >/dev/null 2>&1; echo "$?:$(jq -r '.waiting_on_you | length' "$SB"):$(jq -r .status "$SB")"; }
eq "a doc outside squads/ is refused, nothing written" "$(bad_doc "$TMP/outside.md")" "1:0:running"
eq "a missing doc is refused"                "$(bad_doc "$SQD/none.md")" "1:0:running"
eq "a non-.md doc is refused"                "$(bad_doc "$SQD/notes.txt")" "1:0:running"
eq "a doc in archive/ is accepted"           "$(bad_doc "$SR/proj/archive/old.md")" "0:1:waiting-on-you"
eq "..and stored as archive path"            "$(jq -r '.waiting_on_you[0].doc_path' "$SB")" "proj/archive/old.md"

# The id alone makes no plan approval: only a plan-* question with a *-plan.md --doc does.
SC="$SQD/c.json"; printf '{"status":"running","waiting_on_you":[]}' > "$SC"
out="$("$A" "$SC" plan-shape thinker false "Which shape?" "flat" "why" 2>&1)"; rc=$?
eq "an ordinary plan-* question is asked"     "$rc" "0"
eq "..with no linked doc and no approval record" "$(jq -r '.waiting_on_you[0] | has("doc_path") or has("plan_approval")' "$SC")" "false"
eq "..and no hint when no plan matches"       "$(printf '%s' "$out" | grep -c 'for plan approval')" "0"
printf '# P\n' > "$SQD/c-hint-plan.md"
out="$("$A" "$SC" plan-hint thinker false "Which part?" "one" "why" --separate 2>&1)"; rc=$?
eq "a matching plan without --doc is still asked" "$rc" "0"
eq "..saying how to ask for approval"         "$(printf '%s' "$out" | grep -c -- '--doc .*c-hint-plan.md')" "1"
printf '{"status":"running","waiting_on_you":[]}' > "$SC"
printf '# P\n\n**PROBLEM:** p\n' > "$SQD/c-bare-plan.md"
out="$(PL "$SC" plan-bare "$SQD/c-bare-plan.md" 2>&1)"; rc=$?
eq "plan without the section is refused"     "$rc" "1"
eq "..naming the heading"                    "$(printf '%s' "$out" | grep -c 'In plain words')" "1"
eq "..state unchanged"                       "$(jq -c '[.status, (.waiting_on_you|length)]' "$SC")" '["running",0]'
printf '# P\n\n## In plain words\n\n- **What you get:** a\n- **Steps:** b\n' > "$SQD/c-part-plan.md"
out="$(PL "$SC" plan-part "$SQD/c-part-plan.md" 2>&1)"; rc=$?
eq "plan missing labels is refused"          "$rc" "1"
eq "..naming a missing label"                "$(printf '%s' "$out" | grep -c 'Cost and time')" "1"
# A non-plan question with --doc and no section passes.
"$A" "$SC" fu-1 thinker false --title t --question q --option alpha b --option gamma d --recommend 1 --why w --doc "$SQD/c-bare-plan.md" >/dev/null 2>&1
eq "a non-plan question with --doc and no section passes" "$(jq -r '.waiting_on_you[0].doc_path' "$SC")" "proj/squads/c-bare-plan.md"

printf 'x' > "$SQD/c-notes.md"
"$A" "$SC" plan-notes thinker false --title t --question q --option alpha b --option gamma d --recommend 1 --why w --doc "$SQD/c-notes.md" --separate >/dev/null 2>&1
eq "a plan-* question with a non-plan --doc is ordinary" "$?" "0"
eq "..without an approval record"             "$(jq -r '.waiting_on_you[] | select(.id=="plan-notes") | has("plan_approval")' "$SC")" "false"
printf '# P\n\n## In plain words\n\n- **What you get:** a\n- **Steps:** b\n- **Risky or can'"'"'t be undone:** c\n- **Cost and time:** d\n- **You are approving:** e\n' > "$SQD/c-good-plan.md"
printf '{"status":"running","waiting_on_you":[]}' > "$SC"
PL "$SC" plan-good "$SQD/c-good-plan.md" >/dev/null 2>&1
eq "a plan approval is recorded on the question" "$(jq -r '.waiting_on_you[] | select(.id=="plan-good") | .plan_approval' "$SC")" "true"

# R5/R6: a plan already approved needs a complete revision note, newer than the saved approved copy's.
export DS_STATE_ROOT="$SR"
SR5="$SQD/r.json"; printf '{"status":"running","waiting_on_you":[],"approved_plans":[]}' > "$SR5"
rev() { # <rev number> <body lines...>: the plan with a revisions section
  printf '# R plan\n\n%s\n## Revisions\n\n%s\n## Rest\n' "$PLAIN" "$1" > "$SQD/r-x-plan.md"
}
FULL=$'### Rev 2 — 2026-11-17 — fix\n- **What changed:** a.\n- **Why:** b.\n- **Steps touched:** c.\n- **Stays as approved:** d.\n'
printf '# R plan\n\n%s\n## Rest\n' "$PLAIN" > "$SQD/r-x-plan.md"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "a first approval is unchanged"           "$rc" "0"
: > /dev/null; printf '{"status":"running","waiting_on_you":[],"approved_plans":[]}' > "$SR5"
"$ROOT/bin/role/squad-state.sh" "$SR5" approve-plan "$SQD/r-x-plan.md" >/dev/null 2>&1
eq "approve-plan wrote the copy"             "$(cmp -s "$SQD/r-x-plan.md" "$SQD/r-x-plan.approved.md" && echo same)" "same"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "re-approval without ## Revisions refused" "$rc" "1"
eq "..says what to add"                      "$(printf '%s' "$out" | grep -c 'Rev 2')" "1"
eq "..state unchanged"                       "$(jq -c '[.status, (.waiting_on_you|length)]' "$SR5")" '["running",0]'
rev $'### Rev 2 — 2026-11-17 — fix\n- **What changed:** a.\n- **Why:** b.\n- **Steps touched:** c.\n'
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "an entry missing a line is refused"      "$rc" "1"
eq "..naming the line"                       "$(printf '%s' "$out" | grep -c 'Stays as approved')" "1"
eq "..showing the exact line form"           "$(printf '%s' "$out" | grep -cF -- '- **Stays as approved:**')" "1"
eq "..and the form of a line to copy"        "$(printf '%s' "$out" | grep -cF -- '- **What changed:** …')" "1"
rev "${FULL//Rev 2/Rev 1}"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "an entry not newer than the copy is refused" "$rc" "1"
rev "$FULL"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "a newer complete entry passes"           "$rc" "0"
eq "..and prints the four lines"             "$(printf '%s' "$out" | grep -c -E '^    (What changed|Why|Steps touched|Stays as approved): ')" "4"
rev "$(printf '%s' "$FULL" | sed 's/^- \*\*/**/')"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "an unbulleted complete entry passes"     "$rc" "0"
rev "${FULL/- **What changed:** a./- **What changed:** a.$'\n'"  **Note:** more"}"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "a bold continuation line passes"         "$rc" "0"
eq "..and prints the full line"              "$(printf '%s' "$out" | grep -cF -- 'a. **Note:** more')" "1"
rev "$FULL"
cp "$SQD/r-x-plan.md" "$SQD/r-x-plan.approved.md"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "a copy with the same Rev refuses it"     "$rc" "1"
rm -f "$SQD/r-x-plan.approved.md"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "approved with no copy: Rev 2 passes"     "$rc" "0"
# hold-cancels-queue-undo-approval U2: revoke-plan takes the approval back, so the plan reads as never
# approved again — a fresh plan-* ask needs no revision note.
printf '# R plan\n\n%s\n## Rest\n' "$PLAIN" > "$SQD/r-x-plan.md"
"$ROOT/bin/role/squad-state.sh" "$SR5" approve-plan "$SQD/r-x-plan.md" >/dev/null 2>&1
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "approved again: no revision note refused" "$rc" "1"
"$ROOT/bin/role/squad-state.sh" "$SR5" revoke-plan "$SQD/r-x-plan.md" --why "approved by mistake" >/dev/null 2>&1
kept=("$SQD"/r-x-plan.revoked-*.md)
eq "revoke-plan moved the copy aside"        "$(test -f "$SQD/r-x-plan.approved.md" || printf '%s\n' "${kept[@]}" | grep -c 'revoked-[0-9]\{8\}-[0-9]\{6\}\.md$')" "1"
out="$(PL "$SR5" plan-x "$SQD/r-x-plan.md" 2>&1)"; rc=$?
eq "after revoke-plan a fresh plan ask passes" "$rc" "0"
unset DS_STATE_ROOT

# A NON-blocking question (e.g. "file this follow-up?") queues + pings but must not turn the
# whole squad red — the squad keeps working while it waits on the board.
S2="$LQ/sq2.json"; printf '{"status":"running","waiting_on_you":[]}' > "$S2"
"$A" "$S2" fu-1 builder-u3 false "[follow-up] file X?" "yes" "small" >/dev/null 2>&1
eq "non-blocking leaves the squad running"   "$(jq -r .status "$S2")" "running"
eq "non-blocking is still queued"            "$(jq -r '.waiting_on_you[0].blocking' "$S2")" "false"

"$A" "$S" plan-x thinker true "Approve plan X v2?" "approve" "v2 fixes it" >/dev/null 2>&1
eq "re-asking an id replaces it (no duplicate)" "$(jq '.waiting_on_you | length' "$S")" "1"
eq "re-ask keeps the newest text"            "$(jq -r '.waiting_on_you[0].question' "$S")" "Approve plan X v2?"

out="$(STUB_PING_FAIL=1 "$A" "$S" q2 thinker false "Test it?" "skip" "docs only" --separate 2>&1)"; rc=$?
eq "a failed ping exits non-zero"            "$([ "$rc" -ne 0 ] && echo yes || echo no)" "yes"
eq "a failed ping still leaves it on the board" "$(jq '[.waiting_on_you[] | select(.id=="q2")] | length' "$S")" "1"
eq "a failed ping says you were NOT pinged"  "$(printf '%s' "$out" | grep -c 'NOT pinged')" "1"

# Every question carries a suggested answer and a reason (KD4): without them, refuse and write nothing.
S3="$LQ/sq3.json"; EMPTY='{"status":"running","waiting_on_you":[]}'; printf '%s' "$EMPTY" > "$S3"
"$A" "$S3" u3 lead true "Use v2 API for u3?" >/dev/null 2>&1; eq "five args (no suggestion) -> exit 2" "$?" "2"
eq "five args writes nothing"                "$(jq -c . "$S3")" "$EMPTY"
"$A" "$S3" u3 lead true "Use v2 API for u3?" "" "why" >/dev/null 2>&1; eq "empty suggestion -> exit 2" "$?" "2"
"$A" "$S3" u3 lead true "Use v2 API for u3?" "yes" "" >/dev/null 2>&1; eq "empty why -> exit 2" "$?" "2"
eq "empty suggestion/why writes nothing"     "$(jq -c . "$S3")" "$EMPTY"
out="$("$A" "$S3" u3 lead true "Use v2 API for u3?" "yes — v1 is deprecated in March" "u3 touches only new endpoints" 2>&1)"; rc=$?
eq "seven args exits 0"                      "$rc" "0"
eq "stores the suggestion"                   "$(jq -r '.waiting_on_you[0].suggestion' "$S3")" "yes — v1 is deprecated in March"
eq "stores the why"                          "$(jq -r '.waiting_on_you[0].why' "$S3")" "u3 touches only new endpoints"
eq "receipt printed"                         "$(printf '%s' "$out" | grep -c 'ON BOARD: u3')" "1"

# An optional 8th arg lists the choices ('A|B|C'); the board shows them as buttons.
S4="$LQ/sq4.json"; printf '%s' "$EMPTY" > "$S4"
"$A" "$S4" db lead true "Which db?" "Postgres" "we run it" "Postgres|SQLite" >/dev/null 2>&1; eq "eight args exits 0" "$?" "0"
eq "stores the options"                      "$(jq -c '.waiting_on_you[0].options' "$S4")" '["Postgres","SQLite"]'
"$A" "$S4" db2 lead true "Q?" "a" "b" "x|y" "extra" >/dev/null 2>&1; eq "nine args -> exit 2" "$?" "2"

# A role with a question open says whether a new one continues it or is separate.
S5="$LQ/sq5.json"; printf '%s' "$EMPTY" > "$S5"
ask() { # <state> <id> <asker> <title> [flags…]
  local st="$1" id="$2" who="$3" t="$4"; shift 4
  "$A" "$st" "$id" "$who" false --title "$t" --question "$t?" --option Alpha a --option Beta b --recommend 1 --why w "$@" 2>&1
}
ids() { jq -r '[.waiting_on_you[].id] | join(" ")' "$1"; }
out="$(ask "$S5" first thinker "Redeploy staging")"; eq "an asker with nothing open passes" "$?" "0"
eq "..with no CONTINUES or SEPARATE line"    "$(printf '%s' "$out" | grep -c -E '^(CONTINUES|SEPARATE)')" "0"
before="$(jq -c . "$S5")"; : > "$STUB_LOG"
out="$(ask "$S5" second thinker "Merge on local run")"; eq "a second question without a flag is refused" "$?" "1"
eq "..listing the open one"                  "$(printf '%s' "$out" | grep -c '^  first: Redeploy staging$')" "1"
eq "..naming the three ways on"              "$(printf '%s' "$out" | grep -F -- '--follows <id> --because' | grep -F 'same <id>' | grep -c -F -- '--separate')" "1"
eq "..with no usage text"                    "$(printf '%s' "$out" | grep -c 'usage:')" "0"
eq "..writing nothing"                       "$(jq -c . "$S5")" "$before"
eq "..and pinging nothing"                   "$(grep -c '^ping' "$STUB_LOG")" "0"
"$A" "$S5" second thinker true "Merge?" "yes" "gate" >/dev/null 2>&1; eq "the old form is refused too" "$?" "1"
ask "$S5" first thinker "Redeploy staging now" >/dev/null; eq "re-asking the open id passes" "$?:$(ids "$S5")" "0:first"
ask "$S5" other lead "Pick a name" >/dev/null; eq "another asker with nothing open passes" "$?" "0"
ask "$S5" pick thinker "Which db" --picker toolu_p /tmp/p.jsonl true >/dev/null; eq "a --picker mirror passes" "$?" "0"
S5b="$LQ/sq5b.json"; printf '%s' "$EMPTY" > "$S5b"
ask "$S5b" pick thinker "Which db" --picker toolu_p /tmp/p.jsonl true >/dev/null
ask "$S5b" next thinker "Next step" >/dev/null; eq "an open picker mirror doesn't count" "$?" "0"

# Bad combinations: exit 2, nothing written.
before="$(jq -c . "$S5")"
bad() { out="$(ask "$S5" second thinker "Merge" "$@")"; echo "$?:$([ "$(jq -c . "$S5")" = "$before" ] && echo same || echo changed)"; }
eq "--follows with --separate -> 2"          "$(bad --follows first --because b --separate)" "2:same"
eq "--follows without --because -> 2"        "$(bad --follows first)" "2:same"
eq "--because without --follows -> 2"        "$(bad --because b)" "2:same"
eq "--follows of its own id -> 2"            "$(bad --follows second --because b)" "2:same"
eq "--follows of an unknown id -> 2"         "$(bad --follows nosuch --because b)" "2:same"
out="$(ask "$S5" second thinker "Merge" --follows nosuch --because b)"
eq "..naming the id"                         "$(printf '%s' "$out" | grep -c -- '--follows nosuch: no open or answered question')" "1"

# --follows closes the open predecessor and carries the thread.
out="$(ask "$S5" second thinker "Merge on local run" --follows first --because "ok, fix the releases")"; eq "--follows exits 0" "$?" "0"
eq "..the old card is gone"                  "$(ids "$S5")" "other pick second"
eq "..prints CONTINUES"                      "$(printf '%s' "$out" | grep -c '^CONTINUES: first (closed)$')" "1"
eq "..stores follows"                        "$(jq -r '.waiting_on_you[-1].follows' "$S5")" "first"
eq "..and a one-step thread"                 "$(jq -c '.waiting_on_you[-1].thread | map([.id,.title,.answer,.because])' "$S5")" '[["first","Redeploy staging now",null,"ok, fix the releases"]]'
eq "..with the old since"                    "$(jq -r '.waiting_on_you[-1].thread[0].since | test("^20")' "$S5")" "true"
ask "$S5" second thinker "Merge on local run, again" >/dev/null
eq "a re-ask keeps the thread"               "$(jq -c '[.waiting_on_you[-1].follows, (.waiting_on_you[-1].thread | length)]' "$S5")" '["first",1]'
ask "$S5" second thinker "Merge, once more" --follows first --because "still the releases" >/dev/null
eq "the same --follows again keeps its steps" "$?:$(jq -c '.waiting_on_you[-1].thread | map([.id,.answer,.because])' "$S5")" '0:[["first",null,"still the releases"]]'
"$A" "$S5" third thinker false "Tag it?" "yes" "why" --follows second --because "now tag" >/dev/null 2>&1; eq "the old form takes the flags" "$?" "0"
eq "..a two-step thread, oldest first"       "$(jq -c '.waiting_on_you[-1].thread | map(.id)' "$S5")" '["first","second"]'
out="$(ask "$S5" fourth thinker "Unrelated" --separate)"; eq "--separate exits 0" "$?" "0"
eq "..keeps both"                            "$(ids "$S5")" "other pick third fourth"
eq "..prints SEPARATE from"                  "$(printf '%s' "$out" | grep -c '^SEPARATE from: third$')" "1"
eq "..with no thread"                        "$(jq -c '.waiting_on_you[-1] | has("thread")' "$S5")" "false"
# The thread holds ten steps at most.
S5c="$LQ/sq5c.json"; printf '%s' "$EMPTY" > "$S5c"; ask "$S5c" s0 thinker S0 >/dev/null
for i in $(seq 1 11); do ask "$S5c" "s$i" thinker "S$i" --follows "s$((i-1))" --because next >/dev/null; done
eq "a long thread drops its oldest steps"    "$(jq -c '.waiting_on_you[0].thread | [length, .[0].id, .[-1].id]' "$S5c")" '[10,"s1","s10"]'

# An answered predecessor (loop.db) keeps its answer in the step.
SRT="$TMP/st"; mkdir -p "$SRT/proj/squads"; : > "$SRT/.loop-migrated"
contract_squad "$SRT" proj t
ST="$SRT/proj/squads/t.json"; printf '%s' "$EMPTY" > "$ST"
DS_STATE_ROOT="$SRT" ask "$ST" one thinker "Which release" >/dev/null
DS_STATE_ROOT="$SRT" "$ROOT/bin/role/squad-state.sh" "$ST" resolve-question one --answer "the March one" --via terminal >/dev/null 2>&1
eq "question prints an answered asking"      "$(DS_STATE_ROOT="$SRT" "$ROOT/bin/role/squad-state.sh" "$ST" question one | jq -c '[.id,.status,.answer]')" '["one","answered","the March one"]'
out="$(DS_STATE_ROOT="$SRT" ask "$ST" two thinker "Cut it now" --follows one --because "said cut it")"; eq "--follows an answered question passes" "$?" "0"
eq "..keeps its answer in the step"          "$(jq -c '.waiting_on_you[0].thread[0] | [.id,.answer,.because]' "$ST")" '["one","the March one","said cut it"]'
DS_STATE_ROOT="$SRT" ask "$ST" three thinker "Announce it" --follows two --because "then announce" >/dev/null
eq "..the open predecessor reads continued in" "$(DS_STATE_ROOT="$SRT" "$ROOT/bin/role/squad-state.sh" "$ST" question two | jq -r .answer)" "continued in three: then announce"
eq "..and the chain has both steps"          "$(jq -c '.waiting_on_you[0].thread | map(.answer)' "$ST")" '["the March one",null]'
DS_STATE_ROOT="$SRT" "$ROOT/bin/role/squad-state.sh" "$ST" question nosuch >/dev/null 2>&1; eq "question of an unknown id exits 1" "$?" "1"

# The structured form: a short title (the board's one-line row), the question, 2+ options each with
# what happens, and which option is recommended + why. Old positional calls keep working (above).
S6="$LQ/sq6.json"; printf '%s' "$EMPTY" > "$S6"; : > "$STUB_LOG"
out="$("$A" "$S6" wal thinker true --title "Let readers see multisig wallets?" --question "Issuer gets 404 on the Wallets tab." \
  --option "Fix now as U32" "readers already see member wallets" --option "Drop + Low ticket" "close the squad on the seat half" \
  --recommend 1 --why "a 404 for a wallet that exists is wrong" 2>&1)"; rc=$?
eq "structured form exits 0"                 "$rc" "0"
eq "stores the title"                        "$(jq -r '.waiting_on_you[0].title' "$S6")" "Let readers see multisig wallets?"
eq "stores the question"                     "$(jq -r '.waiting_on_you[0].question' "$S6")" "Issuer gets 404 on the Wallets tab."
eq "stores choices with what happens"        "$(jq -c '.waiting_on_you[0].choices[1]' "$S6")" '{"label":"Drop + Low ticket","does":"close the squad on the seat half"}'
eq "options stay the labels (old readers)"   "$(jq -c '.waiting_on_you[0].options' "$S6")" '["Fix now as U32","Drop + Low ticket"]'
eq "suggestion is the recommended label"     "$(jq -r '.waiting_on_you[0].suggestion' "$S6")" "Fix now as U32"
eq "stores the why"                          "$(jq -r '.waiting_on_you[0].why' "$S6")" "a 404 for a wallet that exists is wrong"
eq "pings with the title"                    "$(grep -c '^ping wt_me NEEDS YOU: Let readers see multisig wallets?$' "$STUB_LOG")" "1"
eq "receipt names the title"                 "$(printf '%s' "$out" | grep -c 'ON BOARD: wal (blocking) — Let readers see multisig wallets?')" "1"
eq "a structured call gets no old-form nudge" "$(printf '%s' "$out" | grep -c 'old form')" "0"

# Unit links are routing metadata, not a PR gate: an upstream question can block a Builder
# while its own PR is conflicting. A typo must never silently leave that Builder unblocked.
SU="$LQ/unit.json"; printf '{"status":"running","units":[{"slug":"u29"}],"waiting_on_you":[]}' > "$SU"
"$A" "$SU" routing lead true --unit u29 --title "Who owns the upstream fix?" --question "Route the source fix." \
  --option Assign "assign an owner" --option Defer "defer the work" --recommend 1 --why "outside this unit" >/dev/null 2>&1
eq "a Lead question can name its blocked unit" "$?" "0"
eq "the board entry keeps the unit link" "$(jq -r '.waiting_on_you[0].unit' "$SU")" "u29"
before="$(jq -c . "$SU")"
"$A" "$SU" typo lead true --unit missing --title T --question Q --option Alpha a --option Beta b --recommend 1 --why w >/dev/null 2>&1
eq "an unknown unit is refused" "$?" "2"
eq "an unknown unit changes nothing" "$(jq -c . "$SU")" "$before"
out="$("$A" "$SU" typo lead true --unit U2 --title T --question Q --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"
eq "an unknown unit names itself and lists the slugs" "$(printf '%s' "$out" | grep -c "^ask-operator: unknown unit 'U2' in $SU — this squad's units: u29$")" "1"
eq "... with no usage line" "$(printf '%s' "$out" | grep -c 'usage:')" "0"
SU2="$LQ/unit2.json"; printf '{"status":"running","units":[{"slug":"u1-a","plan_unit":"U1","status":"dispatched","pr":"31"},{"slug":"u2-b","plan_unit":"U2","status":"planned"}],"waiting_on_you":[]}' > "$SU2"
out="$("$A" "$SU2" typo lead true --unit nosuch --title "About #31" --question Q --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"; rc=$?
eq "an unknown unit plus a PR mention reports the unit" "$rc" "2"
eq "... listing both units with their plan ids" "$(printf '%s' "$out" | grep -c "this squad's units: u1-a (U1), u2-b (U2)$")" "1"
eq "... and no PR refusal" "$(printf '%s' "$out" | grep -c 'loop asks')" "0"
eq "... nothing written" "$(jq '.waiting_on_you | length' "$SU2")" "0"
SU0="$LQ/unit0.json"; printf '{"status":"running","waiting_on_you":[]}' > "$SU0"
out="$("$A" "$SU0" typo lead true --unit u1 --title T --question Q --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"; rc=$?
eq "a squad with no units says so" "$rc" "2"
eq "... and what to do" "$(printf '%s' "$out" | grep -c 'has no units yet — register the plan first, or leave out --unit$')" "1"
out="$("$A" "$S6" old lead false "Q?" "a" "b" 2>&1)"
eq "an old positional call is nudged"        "$(printf '%s' "$out" | grep -c 'old form')" "1"

S7="$LQ/sq7.json"; printf '%s' "$EMPTY" > "$S7"
ok() { "$A" "$S7" x lead true "$@" >/dev/null 2>&1; echo $?; }
O2=(--option Alpha "a" --option Beta "b")
eq "no title -> 2"          "$(ok --question Q "${O2[@]}" --recommend 1 --why w)" "2"
eq "long title -> 2"        "$(ok --title "$(printf 'x%.0s' {1..81})" --question Q "${O2[@]}" --recommend 1 --why w)" "2"
eq "no question -> 2"       "$(ok --title T "${O2[@]}" --recommend 1 --why w)" "2"
eq "one option -> 2"        "$(ok --title T --question Q --option Alpha a --recommend 1 --why w)" "2"
eq "option without what -> 2" "$(ok --title T --question Q --option Alpha "" --option Beta b --recommend 1 --why w)" "2"
eq "recommend out of range -> 2" "$(ok --title T --question Q "${O2[@]}" --recommend 3 --why w)" "2"
eq "recommend by label works" "$(ok --title T --question Q "${O2[@]}" --recommend Beta --why w)" "0"
eq "recommend unknown label -> 2" "$(ok --title T --question Q "${O2[@]}" --recommend Gamma --why w)" "2"
eq "no why -> 2"            "$(ok --title T --question Q "${O2[@]}" --recommend 1)" "2"
eq "unknown flag -> 2"      "$(ok --title T --question Q "${O2[@]}" --recommend 1 --why w --nope)" "2"
eq "label with | -> 2"      "$(ok --title T --question Q --option "Alpha|Beta" a --option Gamma c --recommend 1 --why w)" "2"
eq "rejected calls wrote only the valid one" "$(jq '.waiting_on_you | length' "$S7")" "1"

# The picker's --picker flag (bin/hooks/picker-hook.sh): stores source + tool_use_id +
# transcript_path + picker_answerable on the entry. Only the structured form takes it.
S8="$LQ/sq8.json"; printf '%s' "$EMPTY" > "$S8"
out="$("$A" "$S8" picker-34567890 thinker true --title "Style: Which color?" --question "Which color for the banner?" \
  --option "Red (warm)" "bold look" --option "Blue" "calm look" \
  --recommend 1 --why "raised from thinker's terminal picker" \
  --picker toolu_abc1234567890 /tmp/ses.jsonl true 2>&1)"; rc=$?
eq "--picker exits 0"                       "$rc" "0"
eq "--picker stores source"                 "$(jq -r '.waiting_on_you[0].source' "$S8")" "picker"
eq "--picker stores tool_use_id"            "$(jq -r '.waiting_on_you[0].tool_use_id' "$S8")" "toolu_abc1234567890"
eq "--picker stores transcript_path"       "$(jq -r '.waiting_on_you[0].transcript_path' "$S8")" "/tmp/ses.jsonl"
eq "--picker stores picker_answerable"     "$(jq -r '.waiting_on_you[0].picker_answerable' "$S8")" "true"
eq "--picker keeps the receipt"             "$(printf '%s' "$out" | grep -c 'ON BOARD: picker-34567890')" "1"
"$A" "$S8" m2 thinker true --title "T?" --question "Q" --option Alpha a --option Beta b --recommend 1 --why w \
  --picker toolu_x /tmp/x.jsonl false >/dev/null 2>&1
eq "--picker false stays boolean false"     "$(jq -r '.waiting_on_you[1].picker_answerable' "$S8")" "false"
S9="$LQ/sq9.json"; printf '%s' "$EMPTY" > "$S9"
"$A" "$S9" x lead true --title T --question Q --option Alpha a --option Beta b --recommend 1 --why w \
  --picker toolu_x /tmp/x.jsonl maybe >/dev/null 2>&1; eq "--picker bad answerable -> 2" "$?" "2"
"$A" "$S9" x lead true --title T --question Q --option Alpha a --option Beta b --recommend 1 --why w \
  --picker toolu_x >/dev/null 2>&1; eq "--picker missing values -> 2" "$?" "2"
eq "--picker rejections write nothing"      "$(jq '.waiting_on_you | length' "$S9")" "0"
eq "no --picker means no source field"      "$(jq -r '.waiting_on_you[0] | has("source")' "$S6")" "false"

# U70: --pr <n> — one PR per question, and the PR must be ready for a human (only human gates left).
R="$TMP/root"; mkdir -p "$R/proj/squads"; SP="$R/proj/squads/sq.json"
contract_squad "$R" proj sq sq-refusals
printf '{"status":"running","waiting_on_you":[]}' > "$SP"
(cd "$ROOT" && DS_STATE_ROOT="$R" bun -e '
  import { open } from "./bin/loop/core/store.ts";
  const s = open(process.env.DS_STATE_ROOT!);
  const pr = (n: number, set: object) => s.upsert("observed_prs", { project: "proj", ref: `o/r#${n}` }, { pr: n, repo: "o/r", state: "OPEN", observed_at: 1, ...set });
  pr(1, { verdict: "blocked", reasons: JSON.stringify("conflicting,checks-failing") });
  pr(2, { verdict: "waiting", reasons: JSON.stringify("required:signoff,checks-running") });
  pr(3, { verdict: "ready", reasons: JSON.stringify("") });
  pr(4, { verdict: "waiting", reasons: JSON.stringify("required:deploy-preview") });
  s.upsert("squads", { project: "proj", topic: "sq" }, { repo: "path:/x", observed_at: 1, updated_at: 1 });
  s.upsert("config", { project: "proj", file: "github", key: "repo:path:/x" }, { value: "o/r", observed_at: 1 });
  s.close();') || echo "  FAIL: seeding loop.db" >&2
PA() { "$A" "$SP" "$@" --title T --question Q --option Alpha a --option Beta b --recommend 1 --why w --separate; }
out="$(PA pq1 lead true --pr 1 2>&1)"; rc=$?
eq "--pr from a Lead is refused (the loop asks)" "$rc" "1"
eq "... with the loop message"                "$(printf '%s' "$out" | grep -c 'the loop asks PR questions; #')" "1"
out="$(PA pq1 thinker true --pr 1 2>&1)"; rc=$?
eq "--pr on a conflicting PR is refused"      "$rc" "1"
eq "... naming PR and reasons"                "$(printf '%s' "$out" | grep -c 'PR #1 is not ready (conflicting,checks-failing): send its Builder to fix it first')" "1"
eq "... and writes nothing"                   "$(jq '.waiting_on_you | length' "$SP")" "0"
eq "... nor changes the status"               "$(jq -r .status "$SP")" "running"
PA pq2 thinker true --pr 2 >/dev/null 2>&1;   eq "--pr on a PR blocked only by a human gate is enqueued" "$?" "0"
eq "... with the PR on the entry"             "$(jq -r '.waiting_on_you[0].pr' "$SP")" "2"
out="$(PA pq3b thinker true --pr 4 2>&1)"; eq "a missing non-human check (deploy-preview) is refused" "$?" "1"
PA pq3 thinker false --pr 3 >/dev/null 2>&1;  eq "--pr on a ready PR is enqueued" "$?" "0"
out="$(PA pq4 lead true --pr 2 --pr 3 2>&1)"; rc=$?
eq "two --pr flags are refused"               "$rc" "2"
eq "... saying one question per PR"           "$(printf '%s' "$out" | grep -c 'one question per PR')" "1"
eq "... and write nothing"                    "$(jq '[.waiting_on_you[] | select(.id=="pq4")] | length' "$SP")" "0"
# no observed row: one gh read decides
cat > "$TMP/gh" <<'GH'
#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG.gh"
cat <<'JSON'
{"data":{"repository":{"pullRequest":{"state":"OPEN","isDraft":false,"mergeable":"CONFLICTING","mergeStateStatus":"DIRTY","reviewDecision":null,"reviewThreads":{"nodes":[]},"baseRef":{"rules":{"nodes":[]},"refUpdateRule":null},"commits":{"nodes":[]}}}}}
JSON
GH
chmod +x "$TMP/gh"
out="$(GH="$TMP/gh" PA pq5 thinker true --pr 9 2>&1)"; rc=$?
eq "an unseen PR is read once with gh and refused" "$rc" "1"
eq "... gh asked once"                        "$(wc -l < "$STUB_LOG.gh" | tr -d ' ')" "1"
eq "... with its reasons"                     "$(printf '%s' "$out" | grep -c 'PR #9 is not ready (conflicting)')" "1"

# U86: no --pr — a PR reference in the title or question names the PR anyway, and one
# PR keeps one open question (a second question about it closes the first).
(cd "$ROOT" && DS_STATE_ROOT="$R" bun -e '
  import { open } from "./bin/loop/core/store.ts";
  const s = open(process.env.DS_STATE_ROOT!);
  const pr = (n: number, set: object) => s.upsert("observed_prs", { project: "proj", ref: `o/r#${n}` }, { pr: n, repo: "o/r", state: "OPEN", observed_at: 1, ...set });
  pr(21223, { verdict: "waiting", reasons: JSON.stringify("draft") });
  pr(21196, { verdict: "waiting", reasons: JSON.stringify("required:signoff") });
  pr(21197, { verdict: "waiting", reasons: JSON.stringify("required:signoff") });
  s.close();') || echo "  FAIL: seeding loop.db (U86)" >&2
Q86() { "$A" "$SP" "${@/lead/thinker}" --option Alpha a --option Beta b --recommend 1 --why w --separate; }
out="$(Q86 draft-q lead true --title "Approve #21223" --question "Please approve #21223." 2>&1)"; rc=$?
eq "a title naming a draft PR is refused with no --pr" "$rc" "1"
eq "... naming the PR and reason"          "$(printf '%s' "$out" | grep -c 'PR #21223 is not ready (draft): send its Builder to fix it first')" "1"
eq "... and writes nothing"                "$(jq '[.waiting_on_you[] | select(.id=="draft-q")] | length' "$SP")" "0"
out="$("$A" "$SP" lead-q lead true --title "Approve #21223" --question "Please approve #21223." --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"; rc=$?
eq "a Lead question merely mentioning a non-unit PR enqueues" "$rc" "0"
eq "... with no pr stored (not a loop PR question)" "$(jq -r '.waiting_on_you[] | select(.id=="lead-q") | has("pr")' "$SP")" "false"
(cd "$ROOT" && DS_STATE_ROOT="$R" bun -e '
  import { open } from "./bin/loop/core/store.ts";
  const s = open(process.env.DS_STATE_ROOT!);
  s.upsert("observed_prs", { project: "proj", ref: "o/r#21223" }, { reasons: JSON.stringify("required:signoff") });
  s.close();') || echo "  FAIL: updating loop.db (U86)" >&2
out="$(Q86 ship-q lead true --title "Approve #21223" --question "Please approve #21223." 2>&1)"; rc=$?
eq "the same PR enqueues once only human gates remain" "$rc" "0"
eq "... stored with pr"                    "$(jq -r '.waiting_on_you[] | select(.id=="ship-q") | .pr' "$SP")" "21223"
out="$(Q86 two-q lead true --title "Approve #20350 and #20473" --question "Which?" 2>&1)"; rc=$?
eq "two distinct PRs in one question are refused" "$rc" "2"
eq "... saying one question per PR"        "$(printf '%s' "$out" | grep -c 'one question per PR')" "1"
eq "... naming both PRs"                  "$(printf '%s' "$out" | grep -c '#20350 #20473')" "1"
eq "... and write nothing"                 "$(jq '[.waiting_on_you[] | select(.id=="two-q")] | length' "$SP")" "0"
Q86 body-q lead true --title "Pick one" --question "The flake hit #21223 (see https://github.com/o/r/pull/51); also #13." >/dev/null 2>&1
eq "PRs named only in the question enqueue" "$?" "0"
eq "... tied to no PR"                     "$(jq -r '.waiting_on_you[] | select(.id=="body-q") | has("pr")' "$SP")" "false"
eq "... closing no open question on that PR" "$(jq '[.waiting_on_you[] | select(.id=="ship-q")] | length' "$SP")" "1"
Q86 nopr-q lead true --title "Retry after #21223" --question "Q" --no-pr >/dev/null 2>&1
eq "--no-pr unties a title that names a PR" "$?" "0"
eq "... with no pr stored"                 "$(jq -r '.waiting_on_you[] | select(.id=="nopr-q") | has("pr")' "$SP")" "false"
out="$(Q86 both-q lead true --title T --question Q --pr 5 --no-pr 2>&1)"; rc=$?
eq "--pr with --no-pr is refused"          "$rc" "2"
SPU="$LQ/squ.json"; printf '{"status":"running","waiting_on_you":[],"units":[{"slug":"u1","status":"dispatched","pr":"21223"}]}' > "$SPU"
out="$("$A" "$SPU" unit-q lead true --title "Approve #21223" --question "Please approve #21223." --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"; rc=$?
eq "a Lead naming its unit PR is refused (the loop asks)" "$rc" "1"
eq "... with the loop message"             "$(printf '%s' "$out" | grep -c 'the loop asks PR questions; #')" "1"
out="$("$A" "$SPU" old-q lead true "Please approve #21223?" approve why 2>&1)"; rc=$?
eq "the old form naming a unit PR is still refused" "$rc" "1"
eq "... with the loop message"             "$(printf '%s' "$out" | grep -c 'the loop asks PR questions; #')" "1"
out="$("$A" "$SPU" unit2-q builder-u1 true --title "Approve #21223 and #13" --question "Which?" --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"; rc=$?
eq "a Builder naming its unit PR plus another is refused" "$rc" "1"
eq "... with the loop message"             "$(printf '%s' "$out" | grep -c 'the loop asks PR questions; #')" "1"
# the refusal names its poster: (a) an open loop question, (b) only human gates, (c) not ready, (d) unread.
(cd "$ROOT" && DS_STATE_ROOT="$R" bun -e '
  import { open } from "./bin/loop/core/store.ts";
  const s = open(process.env.DS_STATE_ROOT!);
  const pr = (n: number, set: object) => s.upsert("observed_prs", { project: "proj", ref: `o/r#${n}` }, { pr: n, repo: "o/r", state: "OPEN", observed_at: 1, ...set });
  pr(51, { verdict: "waiting", reasons: JSON.stringify("required:signoff") });
  pr(52, { verdict: "blocked", reasons: JSON.stringify("conflicting,checks-failing") });
  pr(53, { verdict: "waiting", reasons: JSON.stringify("required:signoff") });
  pr(55, { verdict: "blocked", reasons: JSON.stringify("answered:2"), threads: 2 });
  pr(56, { verdict: "blocked", reasons: JSON.stringify("threads:1,answered:1"), threads: 2 });
  s.close();') || echo "  FAIL: seeding loop.db (refusals)" >&2
SPR="$R/proj/squads/sq-refusals.json"
printf '%s' '{"status":"running","units":[{"slug":"u1-a","status":"dispatched","pr":"51"},{"slug":"u2-b","status":"dispatched","pr":"52"},{"slug":"u3-c","status":"dispatched","pr":"53"},{"slug":"u4-d","status":"dispatched","pr":"54"},{"slug":"u5-e","status":"dispatched","pr":"55"},{"slug":"u6-f","status":"dispatched","pr":"56"}],"waiting_on_you":[{"id":"loop-pr-53","asker":"loop","pr":"53","blocking":false,"question":"q"}]}' > "$SPR"
rf() { out="$("$A" "$SPR" "$1" "$2" true --title "About #$3" --question Q --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"; rc=$?; }
cnt() { printf '%s' "$out" | grep -c -- "$1"; }
nw() { jq '.waiting_on_you | length' "$SPR"; }
rf r1 lead 53
eq "(a) open loop question: exit 1" "$rc" "1"
eq "(a) ... names the question id and that nothing is to post" "$(cnt "#53 already has its question on the board as loop-pr-53 — nothing to post")" "1"
rf r2 lead 51
eq "(b) human gates only: exit 1" "$rc" "1"
eq "(b) ... the loop posts it once the Builder finished" "$(cnt "#51 has only human gates left (review threads its Builder answered included), so the loop posts it once its Builder has finished — nothing to post")" "1"
# review-comment-escalation-gap U2: threads the Builder answered are a human gate: the loop posts it.
rf r2a lead 55
eq "(b) answered threads only: exit 1" "$rc" "1"
eq "(b) ... the loop posts it" "$(cnt "#55 has only human gates left (review threads its Builder answered included), so the loop posts it")" "1"
rf r2b lead 56
eq "(c) an unanswered thread next to an answered one: not ready" "$(cnt "#56 is not ready (threads:1), so nobody asks yet")" "1"
rf r3 lead 52
eq "(c) not ready, Lead: exit 1" "$rc" "1"
eq "(c) ... gives the reasons" "$(cnt "#52 is not ready (conflicting,checks-failing), so nobody asks yet")" "1"
eq "(c) ... sends the Lead to the Builder" "$(cnt 'send-role.sh sq-refusals builder-u2-b ')" "1"
eq "(c) ... and to --unit for a decision" "$(cnt 'ask about the unit with --unit u2-b and no PR number')" "1"
rf r4 builder-u2-b 52
eq "(c) not ready, Builder: exit 1" "$rc" "1"
eq "(c) ... fix it in its unit, Lead via send-role" "$(cnt 'fix it in your unit, and if the cause is outside your unit tell your Lead: ~/.dev-studio/bin/role/send-role.sh sq-refusals lead')" "1"
rf r5 lead 54
eq "(d) unread PR state, Lead: exit 1" "$rc" "1"
eq "(d) ... says the loop has not read it, with the Lead step" "$(cnt '#54 is in a state the loop has not read yet')" "1"
out="$("$A" "$SPR" r6 lead true --pr 77 --title T --question Q --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"; rc=$?
eq "an explicit --pr that is no unit's: exit 1 with the general rule" "$rc" "1"
eq "... starts with the loop rule" "$(cnt '^ask-operator: the loop asks PR questions; #77 is not one of this squad')" "1"
eq "every refusal writes nothing" "$(nw)" "1"
eq "... nor changes the status" "$(jq -r .status "$SPR")" "running"
out="$("$A" "$SP" two-mention lead true --title "Close #12 and #13" --question "Which?" --option Alpha a --option Beta b --recommend 1 --why w --separate 2>&1)"; rc=$?
eq "a Lead mentioning two non-unit numbers enqueues" "$rc" "0"
Q86 issu-q lead true --title "T" --question "PRD-18424 for U6?" >/dev/null 2>&1
eq "an issue key and a unit enqueue without a PR check" "$?" "0"
eq "... with no pr on the entry"           "$(jq -r '.waiting_on_you[] | select(.id=="issu-q") | has("pr")' "$SP")" "false"
Q86 glued-q lead true --title "Migrate C#2 like acme#45" --question "Q" >/dev/null 2>&1
eq "a # glued to an identifier is not a PR ref" "$?" "0"
eq "... with no pr on the entry"           "$(jq -r '.waiting_on_you[] | select(.id=="glued-q") | has("pr")' "$SP")" "false"
Q86 paren-q lead true --title "Approve (#21197)" --question "Please sign off." >/dev/null 2>&1
eq "a parenthesised ref still names the PR" "$?" "0"
eq "... stored with pr"                    "$(jq -r '.waiting_on_you[] | select(.id=="paren-q") | .pr' "$SP")" "21197"
out="$(Q86 slash-q lead true --title "Ship #1/#2 together" --question "Q" 2>&1)"; rc=$?
eq "'#1/#2' still reads as two PRs"        "$rc" "2"
eq "... saying one question per PR"        "$(printf '%s' "$out" | grep -c 'one question per PR: the title names #1 #2')" "1"
Q86 first-21196 lead true --title "Review #21196" --question "Please review #21196." >/dev/null 2>&1
eq "a first question on #21196 enqueues"   "$?" "0"
out="$(Q86 second-21196 lead true --title "Sign off https://github.com/o/r/pull/21196" --question "Q" 2>&1)"
eq "a second question on #21196 enqueues"  "$?" "0"
eq "... with pr stored"                    "$(jq -r '.waiting_on_you[] | select(.id=="second-21196") | .pr' "$SP")" "21196"
eq "... not calling the closed one separate" "$(printf '%s' "$out" | grep '^SEPARATE from:' | grep -c 'first-21196')" "0"
eq "... closing the first open one"        "$(jq '[.waiting_on_you[] | select(.id=="first-21196")] | length' "$SP")" "0"
eq "... while unrelated entries stay"      "$(jq '[.waiting_on_you[] | select(.id=="ship-q" or .id=="issu-q")] | length' "$SP")" "2"

# A mirrored picker question naming a PR is not refused (the picker is already open).
S10="$LQ/sq10.json"; printf '%s' "$EMPTY" > "$S10"
"$A" "$S10" picker-1 builder-u1 true --title "Approve #21223" --question "Approve #21223?" --option Alpha a --option Beta b --recommend 1 --why w --picker toolu_x /tmp/x.jsonl true >/dev/null 2>&1
eq "a mirrored picker question naming a PR enqueues" "$?" "0"
eq "... with no pr stored"                 "$(jq -r '.waiting_on_you[0] | has("pr")' "$S10")" "false"

# Off Orca (U11b): a member of a squad on a contract backend, with no BACKEND set, asks through
# bin/backend/contract.sh: on the board with its local:: worktree, exit 0, and nothing reaches Orca (an `orca`
# stub on PATH and as the Orca CLI dir logs every call). tests/loop/role-scripts-contract.test.ts covers the rest.
mkdir -p "$TMP/obin" "$TMP/owt"; : > "$TMP/olog"
printf '#!/usr/bin/env bash\necho "$*" >> "%s/olog"; exit 1\n' "$TMP" > "$TMP/obin/orca"; chmod +x "$TMP/obin/orca"
S11="$LQ/sq11.json"; printf '%s' "$EMPTY" > "$S11"
out="$(cd "$TMP/owt" && env -u BACKEND PATH="$TMP/obin:$PATH" DS_ORCA_CLI_BIN_DIR="$TMP/obin" DS_BACKEND=tmux DS_WT="$TMP/owt" \
  "$A" "$S11" off-1 thinker true --title "Ship it" --question "Ship u1?" --option Alpha a --option Beta b --recommend 1 --why w 2>&1)"
eq "off Orca: asks through the contract adapter"  "$?" "0"
eq "... is on the board"                   "$(printf '%s' "$out" | grep -c '^ON BOARD: off-1 (blocking)')" "1"
eq "... and pinged (nothing to ping)"      "$(printf '%s' "$out" | grep -c 'NOT pinged')" "0"
eq "... with its local:: worktree"         "$(jq -r '.waiting_on_you[0].card_wt' "$S11")" "local::$TMP/owt"
eq "... and no Orca call"                  "$(wc -c < "$TMP/olog" | tr -d ' ')" "0"

# Markdown questions: an option named with one letter or digit is refused, except a picker mirror
# (its labels are the terminal picker's); a long one-line question warns; newlines are stored.
SW="$LQ/sqw.json"; printf '%s' "$EMPTY" > "$SW"
NAMED=(--option "Keep it" "no change" --option "Raise limit" "one line")
for bad in A b 2 " C " É; do
  out="$("$A" "$SW" w1 thinker true --title T --question Q --option "$bad" x --option "Raise limit" y --recommend 2 --why w 2>&1)"; rc=$?
  eq "one-character label '$bad' -> 2"        "$rc" "2"
done
eq "..says to name the option"               "$(printf '%s' "$out" | grep -c 'name the option: `É` says nothing on the card — use 1–3 words')" "1"
eq "..and writes nothing"                    "$(jq -c . "$SW")" "$EMPTY"
"$A" "$SW" picker-w thinker true --title T --question Q --option A x --option 2 y --recommend 1 --why w --picker toolu_w /tmp/w.jsonl true >/dev/null 2>&1
eq "a --picker mirror keeps its labels -> 0" "$?" "0"
eq "..and is queued with them"               "$(jq -c '.waiting_on_you[] | select(.id=="picker-w") | .options' "$SW")" '["A","2"]'
LONG="$(printf 'word %.0s' {1..80})"
err="$("$A" "$SW" w-long thinker true --title T --question "$LONG" "${NAMED[@]}" --recommend 1 --why w 2>&1 >/dev/null)"; rc=$?
eq "a long one-line question is queued"      "$rc:$(jq '[.waiting_on_you[] | select(.id=="w-long")] | length' "$SW")" "0:1"
eq "..with the markdown warning"             "$(printf '%s' "$err" | grep -c 'write it as markdown: a plain lead, bullets, the ask last (conventions/escalation.md)')" "1"
MD="$(printf 'Start: fix — cause: x\n\nThe export fails.\n\n- it times out\n- %s\n\n**Raise the limit?**' "$LONG")"
err="$("$A" "$SW" w-md thinker true --title T --question "$MD" "${NAMED[@]}" --recommend 1 --why w --separate 2>&1 >/dev/null)"; rc=$?
eq "named labels are accepted"               "$rc" "0"
eq "a long multi-line question does not warn" "$(printf '%s' "$err" | grep -c 'write it as markdown')" "0"
eq "newlines reach the state file intact"    "$(jq -r '.waiting_on_you[] | select(.id=="w-md") | .question' "$SW")" "$MD"

# afk-decide (conventions/afk.md): with the project's AFK on, a Lead's or Thinker's ask is rated first; a Thinker's
# low or medium one is decided at once via afk and never reaches the board. AFK is a loop.db spell (a loop root).
SRA="$TMP/afk"; mkdir -p "$SRA/proj/squads"; : > "$SRA/.loop-migrated"
contract_squad "$SRA" proj a
SA="$SRA/proj/squads/a.json"; printf '%s' "$EMPTY" > "$SA"
err="$(DS_STATE_ROOT="$SRA" ask "$SA" k1 lead "Pick a port" --afk-risk high --risk-why "x" 2>&1)"; rc=$?
eq "AFK off: --afk-risk is refused"          "$rc:$(printf '%s' "$err" | grep -c 'AFK is off')" "2:1"
DS_STATE_ROOT="$SRA" bun -e 'const { open } = await import(process.argv[1]); const s = open(process.env.DS_STATE_ROOT); s.upsert("projects", { label: "proj" }, { observed_at: 1 }); s.close();' "$ROOT/bin/loop/core/store.ts"
DS_STATE_ROOT="$SRA" "$ROOT/bin/ds" afk proj on --note "only the release waits" >/dev/null
: > "$STUB_LOG"
err="$(DS_STATE_ROOT="$SRA" ask "$SA" k1 lead "Pick a port")"; rc=$?
eq "AFK on: a Lead's plain ask is refused"   "$rc" "1"
eq "..showing the note and the flag"         "$(printf '%s' "$err" | grep -c -e 'note: only the release waits' -e '--afk-risk <low|medium|high>')" "2"
eq "..and nothing is on the board"           "$(ids "$SA"):$(wc -l < "$STUB_LOG" | tr -d ' ')" ":0"
medium="$(printf '%s\n' "$err" | grep -e '^  medium —')"; high="$(printf '%s\n' "$err" | grep -e '^  high —')"
eq "..its medium line names a follow-up"     "$(printf '%s' "$medium" | grep -c -F 'a follow-up (fix it, file it or drop it)')" "1"
eq "..and a plan change of about one unit"   "$(printf '%s' "$medium" | grep -c -F 'a plan change of about one unit')" "1"
eq "..its high line names a colleague's ticket" "$(printf '%s' "$high" | grep -c -F "colleague's ticket")" "1"
eq "..and roles"                             "$(printf '%s' "$high" | grep -c -F 'roles and signing rules')" "1"
eq "..and a plan change over one unit"       "$(printf '%s' "$high" | grep -c -F 'a plan change larger than about one unit')" "1"
DS_STATE_ROOT="$SRA" DS_MEMBER=proj/a/thinker ask "$SA" k1 thinker "Pick a port" --afk-risk low --risk-why "a technical question" >/dev/null; rc=$?
eq "a Thinker's low is decided"              "$rc:$(ids "$SA")" "0:"
eq "..answered via afk with its suggestion"  "$(DS_STATE_ROOT="$SRA" "$ROOT/bin/role/squad-state.sh" "$SA" question k1 | jq -c '[.status,.answer]')" '["answered","Alpha"]'
DS_STATE_ROOT="$SRA" DS_MEMBER=proj/a/thinker "$A" "$SA" k4 thinker true --title "When to fix" --question q --option "Wait" x --option "Now" y --recommend 1 --why w --blocked-by "u2 first" --afk-risk low --risk-why "order" --separate >/dev/null 2>&1
eq "a decided card keeps why not now" "$(DS_STATE_ROOT="$SRA" "$ROOT/bin/role/squad-state.sh" "$SA" question k4 | jq -r '.why_not_now')" "u2 first"
DS_STATE_ROOT="$SRA" ask "$SA" k2 lead "Pick a port" --afk-risk low --risk-why "x" >/dev/null 2>&1; eq "a Lead's low is refused" "$?" "1"
DS_STATE_ROOT="$SRA" DS_MEMBER=proj/a/lead ask "$SA" k2 thinker "Pick a port" --afk-risk low --risk-why "x" >/dev/null 2>&1; eq "a Lead naming the Thinker as asker is refused" "$?:$(ids "$SA")" "1:"
DS_STATE_ROOT="$SRA" ask "$SA" k3 lead "Drop their ticket" --afk-risk high --risk-why "another team's ticket" >/dev/null; rc=$?
eq "high goes on the board"                  "$rc:$(ids "$SA"):$(jq -r '.waiting_on_you[0].risk_why' "$SA")" "0:k3:another team's ticket"

# advise-now: a recommended option that waits, parks or files work names what stops it now.
SN="$SQD/c.json"
# WA <recommended label> [extra flags]: an ordinary ask on a fresh state.
WA() { local rec="$1"; shift; printf '{"status":"running","waiting_on_you":[]}' > "$SN"
  "$A" "$SN" n1 thinker true --title "The small fix" --question "When?" --option "$rec" "x" --option "Do it now" "y" --recommend 1 --why w "$@" 2>&1; }
for label in "File it" "File a follow-up" "Park it" "Wait for u2" "Do it later" "Hold the release" "Defer to the next plan" "Postpone" "Keep waiting" "Waiting for u2" "Keep it parked" "Keep holding it" "Leave it deferred"; do
  out="$(WA "$label")"; rc=$?
  eq "'$label' is refused without --blocked-by" "$rc:$(jq '.waiting_on_you | length' "$SN"):$(jq -r .status "$SN")" "1:0:running"
done
eq "..saying what to do" "$(printf '%s' "$out" | grep -c -e 'recommend doing it now, or name what stops it now with --blocked-by')" "1"
eq "..and which form takes the flag" "$(printf '%s' "$out" | grep -c -e '--blocked-by goes with the --title/--option form')" "1"
"$A" "$SN" n1 thinker true "When?" "wait" "w" >/dev/null 2>&1; eq "the old form's waiting suggestion is refused too" "$?" "1"
WA "Wait for u2" --blocked-by "  " >/dev/null; eq "an empty --blocked-by is refused" "$?" "2"
WA "Wait for u2" --blocked-by "u2 rewrites the same file" >/dev/null; rc=$?
eq "a named blocker is accepted and kept" "$rc:$(jq -r '.waiting_on_you[0].why_not_now' "$SN")" "0:u2 rewrites the same file"
for label in "Do it now" "Fix now, don't wait" "Lift the hold" "Keep the file" "Use the latest" "Drop it" "Fix it now, not later" "Keep the file as is" "Delete the file for good"; do
  WA "$label" >/dev/null; rc=$?
  eq "'$label' needs no blocker" "$rc:$(jq -r '.waiting_on_you[0] | has("why_not_now")' "$SN")" "0:false"
done
printf '{"status":"running","waiting_on_you":[]}' > "$SN"
"$A" "$SN" n2 thinker true --title t --question q --option "Wait" x --option "Do it now" y --recommend 2 --why w >/dev/null 2>&1; eq "a waiting option that is not recommended is fine" "$?" "0"
"$A" "$SN" n3 loop false --title t2 --question q --option "Wait" x --option "Stop" y --recommend 1 --why w --separate >/dev/null 2>&1; eq "a card the loop raises needs no blocker" "$?" "0"
S="$SQD/topic.json"; printf '{"status":"running","waiting_on_you":[]}' > "$S"
"$A" "$S" plan-x thinker true --title "Approve plan?" --question "Approve?" --option "wait" "x" --option approve "y" --recommend 1 --why w --doc "$SQD/topic-x-plan.md" >/dev/null 2>&1
eq "a plan approval needs no blocker" "$?" "0"
printf '{"status":"running","waiting_on_you":[],"units":[{"slug":"u2","pr":2}]}' > "$SP"
"$A" "$SP" pq9 thinker true --title T --question Q --option "Wait" a --option Beta b --recommend 1 --why w --pr 2 >/dev/null 2>&1
eq "a PR question needs no blocker" "$?" "0"

echo "ask-operator: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
