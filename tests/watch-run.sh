#!/usr/bin/env bash
# watch-run.sh — the Run half of watch.sh (split by U17): a Lead's watch on a squad with a Run (who holds the
# Run, U61) and the dispatch word in the team block (U96/U100). It goes with the Run code in U18
# (docs/backends/tests-to-delete.txt).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
TMP="$(mktemp -d)"
LBL="zzwr_$$"; SD="$DS_STATE_ROOT/$LBL/squads"
state_root_on_exit 'rm -rf "$TMP" "$DS_STATE_ROOT/$LBL"'
mkdir -p "$SD"
export GOT="$TMP/got"

pass=0; fail=0
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }
has(){ if grep -qF -- "$3" <<< "$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — missing [$3] in:" >&2; printf '%s\n' "$2" >&2; fi; }
hasnt(){ if grep -qF -- "$3" <<< "$2"; then fail=$((fail+1)); echo "  FAIL: $1 — has [$3]" >&2; else pass=$((pass+1)); fi; }

printf '{"run_id":"r1","units":[]}' > "$SD/mt.json"
: > "$TMP/states"
cat > "$TMP/fakel" <<'FAKE'
#!/usr/bin/env bash
case "$1" in worker-states) cat "$STATES" ;; *) echo "" ;; esac
FAKE
chmod +x "$TMP/fakel"

# U61: while the loop's pane holds the Run, Lead mode reads the Lead's OWN worktree inbox, where the
# loop relays the Run's mail; the Run inbox (fenced to that pane) is never read. A relayed question
# names the `ds reply` that answers it. Orca can't say who holds the Run -> the Run inbox, as before.
cat > "$TMP/fakeh" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  run-coordinator) [ -n "${HOLDER:-}" ] || exit 1; echo "$HOLDER" ;;
  inbox-peek-self|inbox-wait-self|inbox-all-self) echo "$1" >> "$GOT"; cat "$MSGS" ;;
  inbox-peek|inbox-wait|inbox-all) echo "$1" >> "$GOT"; echo "error: consumer_fenced: This caller is not bound to Run $2." >&2; exit 1 ;;
  *) echo "" ;;
esac
FAKE
chmod +x "$TMP/fakeh"
jq -n '{result:{deliveryId:"dlv9",messages:[{id:"msg_fwd",type:"status",from_handle:"term_loop",subject:"Question",
  body:"[run mail · question from dispatch:ctx_b · id msg_q1 · task task_1]\nWhich base branch?\nanswer: ds reply msg_q1 \"<answer>\""}]}}' > "$TMP/msgs3"
: > "$GOT"
hout="$(HOLDER=term_loop ORCA_TERMINAL_HANDLE=term_lead MSGS="$TMP/msgs3" STATES="$TMP/states" BACKEND="$TMP/fakeh" "$ROOT/bin/lib/watch.sh" "$LBL" mt --poll 2>&1)" || true
eq    "loop holds the Run -> the Lead's own inbox" "$(cat "$GOT")" "inbox-peek-self"
has   "the relayed question is shown"          "$hout" "Which base branch?"
has   "it names the ds reply with the question id" "$hout" "you MUST answer: ~/.dev-studio/bin/ds reply msg_q1"
has   "the header says the loop relays"        "$hout" "the loop holds run=r1"
hasnt "no fenced error"                        "$hout" "consumer_fenced"
: > "$GOT"
HOLDER=term_lead ORCA_TERMINAL_HANDLE=term_lead MSGS="$TMP/msgs3" STATES="$TMP/states" BACKEND="$TMP/fakeh" "$ROOT/bin/lib/watch.sh" "$LBL" mt --poll >/dev/null 2>&1 || true
eq    "the Lead holds the Run -> the Run inbox" "$(cat "$GOT")" "inbox-peek"
: > "$GOT"
MSGS="$TMP/msgs3" STATES="$TMP/states" BACKEND="$TMP/fakeh" "$ROOT/bin/lib/watch.sh" "$LBL" mt --poll >/dev/null 2>&1 || true
eq    "holder unknown -> the Run inbox"        "$(cat "$GOT")" "inbox-peek"

# U96/U100: an idle standing role is not read as settled. A Thinker reading `done`
# with an open dispatch prints `waiting` (the word an idle role already gets); with a
# settled dispatch it prints `⚠ settled`; a rebound-settled one (the loop settled it
# after its own rebind) prints `waiting`; a Thinker whose dispatch read is stale and one
# with no dispatch on record keep `done`; a Builder reading `done` still prints `done`.
# The word is the loop's own verdict via `bin/ds members`, never a new Orca call.
printf '{"run_id":"r96","members":[{"role":"lead","wt":"wL"},{"role":"thinker","suffix":"open","wt":"wTopen"},{"role":"thinker","suffix":"shut","wt":"wTshut"},{"role":"thinker","suffix":"reb","wt":"wTreb"},{"role":"thinker","suffix":"stale","wt":"wTstale"},{"role":"builder","suffix":"b","wt":"wB"},{"role":"thinker","suffix":"unk","wt":"wTunk"},{"role":"thinker","suffix":"alive","wt":"wTalive"}],"units":[]}' > "$SD/u96.json"
{ printf 'wL\tworking\tL\n'
  printf 'wTopen\tdone\tT\n'
  printf 'wTshut\tdone\tT\n'
  printf 'wTreb\tdone\tT\n'
  printf 'wTstale\tdone\tT\n'
  printf 'wB\tdone\tB\n'
  printf 'wTunk\tdone\tT\n'
  printf 'wTalive\tdone\tT\n'; } > "$TMP/states96"
ST96="$TMP/ds96"; rm -rf "$ST96"; mkdir -p "$ST96/$LBL/squads"
cp "$SD/u96.json" "$ST96/$LBL/squads/u96.json"
DS_STATE_ROOT="$ST96" "$ROOT/bin/ds" import >/dev/null
cat > "$TMP/seed96.ts" <<TS
import { open, now } from "$ROOT/bin/loop/core/store.ts";
const s = open(); const at = now();
for (const [wt, d] of [["wTopen", "dispatched"], ["wTshut", "succeeded"], ["wTreb", "failed"]] as const)
  s.upsert("observed_workers", { project: "$LBL", wt }, { state: "done", dispatch: d, dispatch_seen_at: at, observed_at: at });
s.upsert("observed_workers", { project: "$LBL", wt: "wTreb" }, { dispatch_id: "ctx_r" });
s.upsert("observed_workers", { project: "$LBL", wt: "wTstale" }, { state: "done", dispatch: "succeeded", dispatch_seen_at: at - 3600, observed_at: at });
// A dispatch that is over while the process walk still finds the agent: it has not exited.
s.upsert("observed_workers", { project: "$LBL", wt: "wTalive" }, { state: "done", dispatch: "failed", walk: "running", dispatch_seen_at: at, observed_at: at });
s.db.run("INSERT INTO events (at, project, squad, member, kind, payload) VALUES (?, ?, ?, ?, ?, ?)",
  [at, "$LBL", "u96", "wTreb", "member_rebound_settled", JSON.stringify({ dispatch: "ctx_r" })]);
s.close();
TS
DS_STATE_ROOT="$ST96" bun "$TMP/seed96.ts"
cp "$SD/u96.json" "$ST96/$LBL/squads/u96.json"   # watch.sh reads the squad file from the same root now: put the hand-written one back after import
t96="$(STATES="$TMP/states96" BACKEND="$TMP/fakel" DS_STATE_ROOT="$ST96" "$ROOT/bin/lib/watch.sh" "$LBL" u96 1000  2>&1)" || true
has   "open dispatch reads waiting, not done" "$t96" $'waiting\tthinker-open'
hasnt "the idle thinker keeps no done row"    "$t96" $'done\tthinker-open'
has   "settled dispatch reads settled"        "$t96" $'⚠ settled\tthinker-shut'
has   "the settled row names the verdict"     "$t96" "(dispatch settled"
has   "a live agent with a closed dispatch reads waiting" "$t96" $'waiting\tthinker-alive'
has   "rebound-settled reads waiting"         "$t96" $'waiting\tthinker-reb'
has   "stale dispatch read keeps done"        "$t96" $'done\tthinker-stale'
has   "a done Builder still reads done"       "$t96" $'done\tbuilder-b'
has   "no dispatch on record keeps done"      "$t96" $'done\tthinker-unk'
mkdir -p "$TMP/empty96/$LBL/squads"; cp "$SD/u96.json" "$TMP/empty96/$LBL/squads/u96.json"
e96="$(STATES="$TMP/states96" BACKEND="$TMP/fakel" DS_STATE_ROOT="$TMP/empty96" "$ROOT/bin/lib/watch.sh" "$LBL" u96 1000 2>&1)" || true
has   "loop down keeps today's word"          "$e96" $'done\tthinker-open'
rm -f "$SD/u96.json"

echo "watch-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
