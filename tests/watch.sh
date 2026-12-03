#!/usr/bin/env bash
# watch.sh --worktree — a worker watches its OWN inbox with just an [ms] timeout (no
# <project> <topic>). Regression: the documented-but-wrong form 'watch.sh <project> <topic>
# --worktree <ms>' used to read the project name as the timeout and return immediately.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
. "$ROOT/tests/lib/contract-squad.sh"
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

BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree 280000 >/dev/null 2>&1
eq "correct form keeps the ms timeout"           "$(cat "$GOT")" "wait 280000"

BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" acme manual-testing --worktree 280000 >/dev/null 2>&1
eq "stray project/topic ignored, ms still used"  "$(cat "$GOT")" "wait 280000"

BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree acme >/dev/null 2>&1
eq "non-numeric timeout falls back to default"   "$(cat "$GOT")" "wait 90000"

# --poll routes to the NON-BLOCKING peek (no inbox-wait long-poll held).
BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree --poll >/dev/null 2>&1
eq "--poll uses the non-blocking peek (0 slots)" "$(cat "$GOT")" "peek"

# INSTRUCTIONS line: re-read only when the instruction files changed since THIS worktree
# (cwd) last saw them. The rewake hook's --poll peeks must neither print nor mark it seen.
export DS_INSTR_SEEN="$TMP/seen"
printf 'v1' > "$TMP/role.md"; export DS_INSTR_FILES="$TMP/role.md"
mkdir -p "$TMP/wt1" "$TMP/wt2"
tick(){ (cd "$1" && BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree 1000 ${2:+"$2"} 2>/dev/null | grep '^INSTRUCTIONS' || true); }
eq "poll prints no INSTRUCTIONS line"        "$(tick "$TMP/wt1" --poll)" ""
case "$(tick "$TMP/wt1")" in *changed*re-read*) r=ok ;; *) r=no ;; esac
eq "first real tick says re-read (poll didn't mark seen)" "$r" "ok"
case "$(tick "$TMP/wt1")" in *unchanged*) r=ok ;; *) r=no ;; esac
eq "second tick says unchanged"              "$r" "ok"
case "$(tick "$TMP/wt2")" in *changed*re-read*) r=ok ;; *) r=no ;; esac
eq "another worktree has its own seen mark"  "$r" "ok"
printf 'v2' > "$TMP/role.md"
case "$(tick "$TMP/wt1")" in *changed*re-read*) r=ok ;; *) r=no ;; esac
eq "an edited instruction file says re-read" "$r" "ok"
case "$(tick "$TMP/wt1")" in *unchanged*) r=ok ;; *) r=no ;; esac
eq "and then unchanged again"                "$r" "ok"

# INSTRUCTIONS per role: the hash covers AGENTS.md plus the role's own file, not conventions/*.md.
IR="$TMP/ir"; mkdir -p "$IR/roles" "$IR/conventions" "$IR/studio" "$TMP/wl" "$TMP/wt"
for f in AGENTS.md roles/lead.md roles/thinker.md studio/studio.md conventions/c.md; do printf 'v1' > "$IR/$f"; done
rtick(){ (cd "$2" && env -u DS_INSTR_FILES DS_INSTR_ROOT="$IR" DS_MEMBER="$1" DS_INSTR_SEEN="$TMP/seen-role" BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree 1000 2>/dev/null | grep '^INSTRUCTIONS' || true); }
isc(){ case "$1" in *unchanged*) echo unchanged ;; *changed*re-read*) echo changed ;; *) echo "?$1" ;; esac; }
rtick proj/a/lead "$TMP/wl" >/dev/null; rtick proj/a/thinker "$TMP/wt" >/dev/null
printf 'v2' > "$IR/conventions/c.md"
eq "conventions-only change: Lead unchanged"   "$(isc "$(rtick proj/a/lead "$TMP/wl")")" "unchanged"
printf 'v2' > "$IR/roles/lead.md"
eq "roles/lead.md change: Lead changed"        "$(isc "$(rtick proj/a/lead "$TMP/wl")")" "changed"
eq "roles/lead.md change: Thinker unchanged"   "$(isc "$(rtick proj/a/thinker "$TMP/wt")")" "unchanged"
printf 'v2' > "$IR/AGENTS.md"
eq "AGENTS.md change: Thinker changed"         "$(isc "$(rtick proj/a/thinker "$TMP/wt")")" "changed"

# The project's rules files (state/<project>/rules/) are in the fingerprint: the shared one and the role's own.
RR="$TMP/rules-root"; mkdir -p "$RR/proj/rules"
ptick(){ DS_STATE_ROOT="$RR" rtick "$@"; }
ptick proj/a/lead "$TMP/wl" >/dev/null; ptick proj/a/thinker "$TMP/wt" >/dev/null
eq "no rules files: Lead unchanged"            "$(isc "$(ptick proj/a/lead "$TMP/wl")")" "unchanged"
printf 'v1' > "$RR/proj/rules/lead.md"
out="$(ptick proj/a/lead "$TMP/wl")"
eq "a new rules/lead.md: Lead changed"         "$(isc "$out")" "changed"
case "$out" in *"project's rules (\`$RR/proj/rules/lead.md\`)"*) r=ok ;; *) r="no: $out" ;; esac
eq "and the line names it"                     "$r" "ok"
eq "rules/lead.md: Thinker unchanged"          "$(isc "$(ptick proj/a/thinker "$TMP/wt")")" "unchanged"
printf 'v1' > "$RR/proj/rules/AGENTS.md"
eq "rules/AGENTS.md: Thinker changed"          "$(isc "$(ptick proj/a/thinker "$TMP/wt")")" "changed"
ptick proj/a/lead "$TMP/wl" >/dev/null
printf 'v2' > "$RR/proj/rules/lead.md"
eq "an edited rules file: Lead changed"        "$(isc "$(ptick proj/a/lead "$TMP/wl")")" "changed"
# A forwarded side-host tick carries the side's own verdict: main's rules files are not named to it.
out="$(DS_LINK_FORWARDED=1 DS_LINK_FACTS='{"instr":"changed"}' ptick proj/a/lead "$TMP/wl")"
eq "a side host's tick says changed"           "$(isc "$out")" "changed"
case "$out" in *"project's rules"*) r="named: $out" ;; *) r=ok ;; esac
eq "and names none of main's rules files"      "$r" "ok"

# Lead mode, on a squad off Orca: its own loop root, so the tick reads loop.db rows and the squad needs no Run.
# The worker-state, changed-only and failed Run inbox cases are in watch-team-run.sh.
LBL="zzwa_$$"; LR="$TMP/lead-root"; SD="$LR/$LBL/squads"
state_root_on_exit 'rm -rf "$TMP" "$DS_STATE_ROOT/$LBL"'
mkdir -p "$SD"; touch "$LR/.loop-migrated"
contract_squad "$LR" "$LBL" mt cx rd fz fy
printf '{"units":[]}' > "$SD/mt.json"
lead(){ DS_STATE_ROOT="$LR" BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" "$LBL" "$@" 2>&1 || true; }
has(){ if grep -qF -- "$3" <<< "$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — missing [$3] in:" >&2; printf '%s\n' "$2" >&2; fi; }
hasnt(){ if grep -qF -- "$3" <<< "$2"; then fail=$((fail+1)); echo "  FAIL: $1 — has [$3]" >&2; else pass=$((pass+1)); fi; }

# Cancelled units (retire-builder U3): an ✗ row naming the into target (an empty
# builder_wt must not shift it into the wrong field), never a `?` row.
printf '{"units":[{"slug":"u2","status":"cancelled","superseded_by":"PR#19717"},{"slug":"u3","status":"cancelled"}]}' > "$SD/cx.json"
cout="$(lead cx 1000)"
has   "cancelled row names its into target"  "$cout" $'✗ cancelled\tu2\t(folded into PR#19717)'
has   "cancelled without into shows plain"   "$cout" $'✗ cancelled\tu3'
hasnt "no ? row for a cancelled unit"        "$cout" $'?\tu2'

# The loop delivers ready-unit messages; a tick must not synthesize a rewake-ready line.
printf '{"units":[{"slug":"next","status":"planned"}]}' > "$SD/rd.json"
rout="$(lead rd --poll)"
hasnt "ready units belong to the loop" "$rout" '▶ ready'

# ★ finished: a running feature squad with every unit done or cancelled prints the close-out line (with
# the exact /ds-close-squad <topic> text); not while a unit is dispatched, planned or held,
# not for a testing squad, an empty squad, or one already marked done. Shows on --poll too.
fin() { printf '%s' "$2" > "$SD/$1.json"; lead "$1" "${3:-1000}"; }
FL=$'★ finished\tfz\t'
ftok() { fin "$@" | awk -F'\t' '/★ finished/ {print $3}'; }
has   "finished feature squad prints the close-out line" "$(fin fz '{"units":[{"slug":"a","status":"done"},{"slug":"b","status":"cancelled"}]}')" "$FL"
has   "the close-out line says the squad is wrapping up" "$(fin fz '{"units":[{"slug":"a","status":"done"}]}')" "wrapping up"
# squad-done-definition U1: a held unit is open work, whatever its hold kind — no line.
for hk in '"hold":true' '"hold":true,"hold_by":"plan"' '"hold":true,"hold_by":"parked"' '"hold":true,"hold_reason":"freeze"'; do
  hasnt "a held unit ($hk) holds the line back" "$(fin fy "{\"units\":[{\"slug\":\"a\",\"status\":\"done\"},{\"slug\":\"h\",\"status\":\"planned\",$hk}]}")" '★ finished'
done
has   "the close-out line also shows on --poll"         "$(fin fz '{"units":[{"slug":"a","status":"done"}]}' --poll)" "$FL"
has   "the close-out line names the close command"      "$(fin fz '{"units":[{"slug":"a","status":"done"}]}')" "/ds-close-squad fz"
CO="$(fin fz '{"units":[{"slug":"a","status":"done"}]}')"
has   "the close-out line asks for no debrief"  "$CO" "check the Try it page is current, then set-status done"
hasnt "the close-out line has no set-debrief"  "$CO" "set-debrief"
hasnt "the line no longer skips the testability handoff" "$(fin fz '{"units":[{"slug":"a","status":"done"}]}')" "skip it for docs-only"
hasnt "a tester member holds the line back"             "$(fin fy '{"members":[{"role":"lead"},{"role":"tester"}],"units":[{"slug":"a","status":"done"}]}')" '★ finished'
T_AB="$(ftok fz '{"units":[{"slug":"a","status":"done"},{"slug":"b","status":"done"}]}')"
T_BA="$(ftok fz '{"units":[{"slug":"b","status":"done"},{"slug":"a","status":"done"}]}')"
T_ABC="$(ftok fz '{"units":[{"slug":"a","status":"done"},{"slug":"b","status":"done"},{"slug":"c","status":"done"}]}')"
T_MEM="$(ftok fz '{"members":[{"role":"lead"}],"units":[{"slug":"a","status":"done"},{"slug":"b","status":"done"}]}')"
eq "finish token is set"                              "$([ -n "$T_AB" ] && echo y)" "y"
eq "finish token ignores unit order"                  "$T_AB" "$T_BA"
eq "finish token changes when a unit is added"        "$([ "$T_AB" != "$T_ABC" ] && echo y)" "y"
eq "finish token changes when member roles differ"    "$([ "$T_AB" != "$T_MEM" ] && echo y)" "y"
hasnt "a dispatched unit holds the line back"           "$(fin fy '{"units":[{"slug":"a","status":"done"},{"slug":"b","status":"dispatched"}]}')" '★ finished'
hasnt "a planned unheld unit holds the line back"       "$(fin fy '{"units":[{"slug":"a","status":"done"},{"slug":"b","status":"planned","deps":["a"]}]}')" '★ finished'
hasnt "a testing squad never gets the line"             "$(fin fy '{"type":"testing","units":[{"slug":"a","status":"done"}]}')" '★ finished'
hasnt "an empty squad gets no line"                     "$(fin fy '{"units":[]}')" '★ finished'
hasnt "a squad already done gets no line"               "$(fin fy '{"status":"done","units":[{"slug":"a","status":"done"}]}')" '★ finished'

# REQUESTS: restart requests the removed sweep filed. A Lead sees its squad's (requests/<topic>/);
# the Studio sees requests/_studio/ via --worktree --requests <label>, also on a --poll peek.
RQ="$DS_STATE_ROOT/$LBL/requests"; LRQ="$LR/$LBL/requests"; mkdir -p "$LRQ/mt" "$RQ/_studio"
echo "restart builder-u3 of mt (hung since 10:00)" > "$LRQ/mt/mt.builder-u3-1.txt"
mkdir -p "$LRQ/_studio"; echo "restart lead of mt (dead since 03:00)" > "$LRQ/_studio/mt.lead-1.txt"
echo "restart lead of mt (dead since 03:00)" > "$RQ/_studio/mt.lead-1.txt"
lout="$(lead mt 1000)"
has   "Lead tick lists its squad's request"  "$lout" "↻ request"$'\t'"restart builder-u3 of mt (hung since 10:00)"
has   "and says to clear it with done-request.sh" "$lout" "bin/role/done-request.sh $LRQ/mt/mt.builder-u3-1.txt"
hasnt "and never a bare rm"                  "$lout" "then: rm "
hasnt "Lead tick does not show the Studio's" "$lout" "restart lead of mt"
sout="$(BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree --requests "$LBL" --poll 2>&1)" || true
has   "Studio peek lists _studio requests"   "$sout" "↻ request"$'\t'"restart lead of mt (dead since 03:00)"
hasnt "Studio peek skips squad requests"     "$sout" "restart builder-u3 of mt"
# A request the operator filed from the board names the command to run, not a restart.
echo "board: the operator asks you to run: /ds-close-squad mt" > "$RQ/_studio/board-close-mt-1.txt"
sout="$(BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree --requests "$LBL" --poll 2>&1)" || true
has   "board request listed"                 "$sout" "↻ request"$'\t'"board: the operator asks you to run: /ds-close-squad mt"
has   "board request: run it, then done-request" "$sout" "run that command (the operator asked from the board), then: $ROOT/bin/role/done-request.sh $RQ/_studio/board-close-mt-1.txt"
hasnt "board request: no restart hint"       "$(printf '%s' "$sout" | grep -A1 'ds-close-squad')" "restart-role.sh"
rm -f "$RQ/_studio/board-close-mt-1.txt"
# The loop's morning brief (U3) asks the Studio to write it, not to restart anything.
echo 'briefing: write the morning brief for mt, 2027-01-11 (since Sun 09:00) — studio/studio.md "Morning brief"; facts: bin/ds briefing-input mt --date 2027-01-11' > "$RQ/_studio/briefing-7.txt"
sout="$(BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree --requests "$LBL" --poll 2>&1)" || true
has   "briefing request listed"              "$sout" "↻ request"$'\t'"briefing: write the morning brief for mt"
has   "briefing request: write it, then done-request" "$sout" "write the morning brief (studio/studio.md, \"Morning brief\"), then clear it with done-request.sh: $ROOT/bin/role/done-request.sh $RQ/_studio/briefing-7.txt"
hasnt "briefing request: no restart hint"    "$(printf '%s' "$sout" | grep -A1 'facts: bin/ds briefing-input')" "restart-role.sh"
rm -f "$RQ/_studio/briefing-7.txt"
# The sweep's usage-limit switch names the exact restart to run (a plain restart keeps the exhausted account).
echo "switch: restart lead of mt (usage limit on a: x) on the next pick — run: bin/commands/restart-role.sh mt mt lead --resume --agent claude --model sonnet --account b" > "$RQ/_studio/mt.lead-1.txt"
sout="$(BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree --requests "$LBL" --poll 2>&1)" || true
has   "switch request: run that exact command" "$sout" "usage limit: run that exact command"
rm -f "$RQ/_studio/mt.lead-1.txt"
wout="$(BACKEND="$TMP/fakeb" "$ROOT/bin/lib/watch.sh" --worktree --poll 2>&1)" || true
hasnt "a plain worker has no REQUESTS"       "$wout" "REQUESTS"

# A failed read must not hide independent requests or a Lead's check-in. A failed poll
# gives the hook only a real request to wake on, never a partial team report.
cat > "$TMP/fakefail" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  inbox-*) echo 'consumer_fenced: inbox unavailable' >&2; exit 1 ;;
esac
FAKE
chmod +x "$TMP/fakefail"
echo 'restart lead of mt (failed read)' > "$RQ/_studio/mt.lead-failed.txt"
rc=0; fout="$(BACKEND="$TMP/fakefail" "$ROOT/bin/lib/watch.sh" --worktree --requests "$LBL" 1000)" || rc=$?
eq    "failed foreground request tick exits nonzero" "$rc" 1
has   "failed foreground still shows request" "$fout" $'↻ request\t'"restart lead of mt (failed read)"
eq    "failed foreground ends with error" "$(tail -n1 <<<"$fout")" "INBOX READ FAILED: consumer_fenced: inbox unavailable"
hasnt "failed foreground never claims empty inbox" "$fout" "do a check-in and re-arm"
hasnt "failed foreground gives no ACK-ID" "$fout" "ACK-ID:"
rc=0; pout="$(BACKEND="$TMP/fakefail" "$ROOT/bin/lib/watch.sh" --worktree --requests "$LBL" --poll 2>"$TMP/poll.err")" || rc=$?
eq    "failed poll with request exits nonzero" "$rc" 1
has   "failed poll still wakes for request" "$pout" $'↻ request\t'"restart lead of mt (failed read)"
eq    "failed poll starts with REQUESTS" "$(head -n1 <<<"$pout")" "REQUESTS:"
hasnt "failed poll has no inbox header" "$pout" "=== "
hasnt "failed poll has no team" "$pout" "TEAM:"
hasnt "failed poll has no work sections" "$pout" "WORK ITEMS:"
hasnt "failed poll has no messages section" "$pout" "MESSAGES:"
hasnt "failed poll has no ACK-ID" "$pout" "ACK-ID:"
hasnt "failed poll has no empty inbox" "$pout" "do a check-in and re-arm"
has   "failed poll puts error on stderr" "$(cat "$TMP/poll.err")" "INBOX READ FAILED: consumer_fenced: inbox unavailable"
rm -f "$RQ/_studio/mt.lead-failed.txt"

# Full bodies: no 500-char cut, newlines kept (indented); --all re-reads via inbox-all-self.
cat > "$TMP/fakem" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  inbox-peek-self|inbox-wait-self) echo "$1" > "$GOT"; cat "$MSGS" ;;
  inbox-all-self) echo "$1" > "$GOT"; cat "$MSGS" ;;
  *) echo "" ;;
esac
FAKE
chmod +x "$TMP/fakem"
long="$(head -c 1200 /dev/zero | tr '\0' 'x')TAIL-END-MARKER-0123456789-0123456789-0123456789"
jq -n --arg b "$long" '{result:{deliveryId:"dlv1",messages:[{id:"m1",type:"msg",from_handle:"a",subject:"s",body:$b}]}}' > "$TMP/msgs1"
mout="$(MSGS="$TMP/msgs1" BACKEND="$TMP/fakem" "$ROOT/bin/lib/watch.sh" --worktree --poll 2>&1)"
has   "a 1200-char body is printed to the end" "$mout" "TAIL-END-MARKER-0123456789-0123456789-0123456789"
hasnt "no truncation marker"                   "$mout" " …"
has   "poll prints the ACK-ID"                 "$mout" "ACK-ID: dlv1"
jq -n '{result:{messages:[{id:"m2",type:"msg",from_handle:"a",subject:"s",body:"line one\nline two\nline three"}]}}' > "$TMP/msgs2"
mout="$(MSGS="$TMP/msgs2" BACKEND="$TMP/fakem" "$ROOT/bin/lib/watch.sh" --worktree --poll 2>&1)"
eq    "three body lines, indented"             "$(printf '%s\n' "$mout" | grep -c '^      line ')" "3"
mout="$(MSGS="$TMP/msgs1" BACKEND="$TMP/fakem" "$ROOT/bin/lib/watch.sh" --worktree --all 2>&1)"
eq    "--all uses inbox-all-self"              "$(cat "$GOT")" "inbox-all-self"
has   "--all prints the body"                  "$mout" "TAIL-END-MARKER"
hasnt "--all prints no ACK-ID"                 "$mout" "ACK-ID"

# CROSS-SQUAD: lines naming this squad, last 24h only; (none) when the log is absent.
lout="$(lead mt 1000)"
has   "no log -> CROSS-SQUAD (none)"           "$(printf '%s\n' "$lout" | sed -n '/^CROSS-SQUAD:/,$p')" "(none)"
nowiso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; oldiso="$(date -u -d '30 hours ago' +%Y-%m-%dT%H:%M:%SZ)"
{ echo "- $nowiso mt/thinker → other/thinker [fresh-ping] m1"
  echo "- $oldiso mt/thinker → other/lead [stale-ping] m2"
  echo "- $nowiso x/thinker → y/thinker [unrelated-ping] m3"; } > "$LR/$LBL/cross-squad.md"
lout="$(lead mt 1000)"
has   "recent exchange shown"                  "$lout" "[fresh-ping]"
hasnt "older than 24h hidden"                  "$lout" "[stale-ping]"
hasnt "other squads' exchanges hidden"         "$lout" "[unrelated-ping]"

# CREW CHAT: the operator's board chats to this squad's crew (fulfil/chat.ts), last 24h, at most 10;
# (none) when the log is absent. A log line, never mail.
crew() { printf '%s\n' "$lout" | sed -n '/^CREW CHAT:/,$p'; }
eq    "no crew log -> CREW CHAT (none)"        "$(crew)" "$(printf 'CREW CHAT:\n  (none)')"
{ echo "- $oldiso operator → mt/builder-u1: [stale-chat]"
  for i in 1 2 3 4 5 6 7 8 9 10 11; do echo "- $nowiso operator → mt/builder-u$i: [chat-$i]"; done
  echo "- $nowiso operator → mtx/builder-u1: [prefix-chat]"
  echo "- $nowiso operator → other/tester: [other-chat]"; } > "$LR/$LBL/crew-chat.md"
lout="$(lead mt 1000)"
has   "recent crew chat shown"                 "$(crew)" "[chat-11]"
eq    "at most 10 crew chats"                  "$(crew | grep -c 'operator →')" "10"
hasnt "the oldest of 11 dropped"               "$(crew)" "[chat-1]"
hasnt "crew chat older than 24h hidden"        "$(crew)" "[stale-chat]"
hasnt "another squad's crew chat hidden"       "$(crew)" "[other-chat]"
hasnt "a squad sharing the prefix hidden"      "$(crew)" "[prefix-chat]"
has   "CREW CHAT comes after CROSS-SQUAD"      "$(printf '%s\n' "$lout" | sed -n '/^CROSS-SQUAD:/,$p')" "CREW CHAT:"

echo "watch: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
