#!/usr/bin/env bash
# approve-fix.sh — the operator's one-click: read a testing squad's proposed fix squad and SPAWN
# it (prefilled repo/topic/framing), then mark the proposal spawned + clear its approval question.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export OPEN_DB="$ROOT/tests/lib/open-db.ts"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
LBL="zzaf_$$"; SD="$DS_STATE_ROOT/$LBL/squads"
TMP="$(mktemp -d)"
state_root_on_exit 'rm -rf "$DS_STATE_ROOT/$LBL" "$TMP"'
mkdir -p "$SD"
touch "$DS_STATE_ROOT/.loop-migrated"  # squad docs live in loop.db, which keeps the answers
SF="$SD/manual-testing.json"

# A testing squad with one proposed fix squad (an old proposal: no type/start/autonomy) + its approval question queued.
printf '{"type":"testing","status":"running","host":"saved:env1","members":[],"units":[],"proposed_squads":[],"waiting_on_you":[]}' > "$SF"
"$ROOT/bin/role/squad-state.sh" "$SF" propose-squad "fix-1" "escrow-vault-bug" "path:/repo/acme" "U2 _msgSender frozen in registry — fix it" >/dev/null
"$ROOT/bin/role/squad-state.sh" "$SF" enqueue-question "fix-1" thinker true "Approve fix squad escrow-vault-bug?" >/dev/null

# Fake spawn-squad: log its args so we can assert the prefill, and succeed.
cat > "$TMP/fakespawn" <<FAKE
#!/usr/bin/env bash
printf '%s\n' "\$*" > "$TMP/spawn.args"
FAKE
chmod +x "$TMP/fakespawn"

pass=0; fail=0
has(){ if grep -qF -- "$3" <<<"$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — [$2] missing [$3]" >&2; fi; }
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }
# mail <squad>: the loop.db message rows to its Lead, `from|subject|body`, one line each.
mail(){ bun -e 'const { openDb } = require(process.env.OPEN_DB); const [db, p, q] = process.argv.slice(1); const d = openDb(db);
for (const r of d.query("SELECT from_role, subject, body FROM messages WHERE project = ? AND squad = ? AND to_role = ? ORDER BY id").all(p, q, "lead")) console.log(`${r.from_role}|${r.subject}|${r.body}`);' "$DS_STATE_ROOT/loop.db" "$LBL" "$1"; }
# refuse_mail on|off: make every new message row fail, so a command's warning path runs.
refuse_mail(){ bun -e 'const { openDb } = require(process.env.OPEN_DB); const [db, on] = process.argv.slice(1); openDb(db).run(on === "on"
  ? "CREATE TRIGGER refuse_mail BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, \x27mail refused\x27); END" : "DROP TRIGGER refuse_mail");' "$DS_STATE_ROOT/loop.db" "$1"; }

DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" manual-testing fix-1 >/dev/null 2>&1
args="$(cat "$TMP/spawn.args" 2>/dev/null || true)"
has "spawns with the proposal's repo"    "$args" "--repo path:/repo/acme"
has "spawns with the proposal's topic"   "$args" "--topic escrow-vault-bug"
has "spawns a feature (fix) squad"        "$args" "--type feature"
has "carries the framing through"         "$args" "U2 _msgSender frozen"
has "inherits the testing squad's host"   "$args" "--host saved:env1"
has "an old proposal runs to checkpoints" "$args" "--autonomy checkpoints"
if grep -qF -- "--start" <<<"$args"; then fail=$((fail+1)); echo "  FAIL: an old proposal passes no --start" >&2; else pass=$((pass+1)); fi

st="$("$ROOT/bin/role/squad-state.sh" "$SF" get)"
eq "proposal marked spawned"  "$(printf '%s' "$st" | jq -r '.proposed_squads[0].status')" "spawned"
eq "approval question cleared" "$(printf '%s' "$st" | jq '.waiting_on_you | length')" "0"
eq "spawned_as set" "$(printf '%s' "$st" | jq -r '.proposed_squads[0].spawned_as')" "escrow-vault-bug"
eq "a running squad's Lead gets one row, from the operator" "$(mail manual-testing)" "operator|proposal fix-1 started|proposal fix-1 started as escrow-vault-bug"

# Re-approving an already-spawned proposal is a no-op (doesn't spawn twice).
rm -f "$TMP/spawn.args"
DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" manual-testing fix-1 >/dev/null 2>&1 || true
if [ -e "$TMP/spawn.args" ]; then fail=$((fail+1)); echo "  FAIL: re-approve should not spawn again" >&2; else pass=$((pass+1)); fi

# A testing proposal with its own autonomy and an `answers` question.
q(){ "$ROOT/bin/role/squad-state.sh" "$SF" "$@" >/dev/null; }
q enqueue-question "parity-q" thinker true "Check parity?"
q enqueue-question "other-q" thinker true "Unrelated?"
q propose-squad "t-1" "parity-testing" "path:/repo/acme" "test parity" --type testing --autonomy lfg --answers parity-q
DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" manual-testing t-1 >/dev/null 2>&1
args="$(cat "$TMP/spawn.args" 2>/dev/null || true)"
has "a testing proposal starts a testing squad" "$args" "--type testing"
has "passes the proposal's autonomy"            "$args" "--autonomy lfg"
st="$("$ROOT/bin/role/squad-state.sh" "$SF" get)"
eq "the answers question resolved, others stay" "$(printf '%s' "$st" | jq -r '[.waiting_on_you[].id] | join(",")')" "other-q"
eq "answered with the started squad" "$("$ROOT/bin/role/squad-state.sh" "$SF" question parity-q | jq -r '.answer')" "started squad parity-testing"

# A feature proposal's start is passed; the command's --autonomy wins; a row that cannot be written leaves the start standing.
q propose-squad "f-1" "parity-feature" "path:/repo/acme" "build it" --start brainstorm --autonomy lfg
refuse_mail on
rc=0; err="$(DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" manual-testing f-1 --autonomy checkpoints 2>&1)" || rc=$?
args="$(cat "$TMP/spawn.args" 2>/dev/null || true)"
has "passes the proposal's start"      "$args" "--start brainstorm"
has "the --autonomy flag wins"         "$args" "--autonomy checkpoints"
refuse_mail off
eq "no row: still succeeds" "$rc" "0"
has "no row: said on stderr, with why" "$err" "could not tell the Lead of 'manual-testing' (the start stands): mail refused"

# A suspended squad's Lead is told too: it reads the row on resume.
printf '{"type":"testing","status":"suspended","members":[],"units":[],"proposed_squads":[],"waiting_on_you":[]}' > "$SD/asleep.json"
"$ROOT/bin/role/squad-state.sh" "$SD/asleep.json" propose-squad z-1 woken-squad "path:/repo/acme" "later" >/dev/null
rc=0; DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" asleep z-1 >/dev/null 2>&1 || rc=$?
eq "suspended squad: the start succeeds" "$rc" "0"
eq "suspended squad: one row to its Lead" "$(mail asleep)" "operator|proposal z-1 started|proposal z-1 started as woken-squad"

# A dismissed proposal can still be started.
q propose-squad "d-1" "later-squad" "path:/repo/acme" "later"
q set-proposal-status d-1 dismissed --why "not now"
DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" manual-testing d-1 >/dev/null 2>&1
eq "a dismissed proposal starts" "$("$ROOT/bin/role/squad-state.sh" "$SF" get | jq -r '.proposed_squads[] | select(.id=="d-1") | "\(.status) \(.spawned_as) \(.why)"')" "spawned later-squad null"
rc=0; "$ROOT/bin/role/squad-state.sh" "$SF" set-proposal-status d-1 dismissed --spawned-as x >/dev/null 2>&1 || rc=$?
eq "--spawned-as only with spawned" "$rc" "2"

# An unknown proposal id errors, doesn't spawn.
rc=0; DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" manual-testing nope >/dev/null 2>&1 || rc=$?
eq "unknown proposal id fails" "$rc" "1"

echo "approve-fix: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
