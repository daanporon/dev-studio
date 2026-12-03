#!/usr/bin/env bash
# approve-fix.sh — the operator's one-click: read a testing squad's proposed fix squad and SPAWN
# it (prefilled repo/topic/framing), then mark the proposal spawned + clear its approval question.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
LBL="zzaf_$$"; SD="$DS_STATE_ROOT/$LBL/squads"
TMP="$(mktemp -d)"
state_root_on_exit 'rm -rf "$DS_STATE_ROOT/$LBL" "$TMP"'
mkdir -p "$SD"
touch "$DS_STATE_ROOT/.loop-migrated"  # squad docs live in loop.db, which keeps the answers
SF="$SD/manual-testing.json"

# The Lead message goes through a stub sender: one line per call.
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "%s/send.log"\n' "$TMP" > "$TMP/fakesend"
chmod +x "$TMP/fakesend"
export DS_SEND_ROLE="$TMP/fakesend"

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
eq "one Lead message" "$(wc -l < "$TMP/send.log" | tr -d ' ')" "1"
has "tells the proposing squad's Lead" "$(cat "$TMP/send.log")" "manual-testing lead proposal fix-1 started proposal fix-1 started as escrow-vault-bug --project $LBL"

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

# A feature proposal's start is passed; the command's --autonomy wins; no live Lead leaves the start standing.
q propose-squad "f-1" "parity-feature" "path:/repo/acme" "build it" --start brainstorm --autonomy lfg
printf '#!/usr/bin/env bash\nexit 1\n' > "$TMP/nolead"; chmod +x "$TMP/nolead"
rc=0; err="$(DS_SEND_ROLE="$TMP/nolead" DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" manual-testing f-1 --autonomy checkpoints 2>&1)" || rc=$?
args="$(cat "$TMP/spawn.args" 2>/dev/null || true)"
has "passes the proposal's start"      "$args" "--start brainstorm"
has "the --autonomy flag wins"         "$args" "--autonomy checkpoints"
eq "no live Lead: still succeeds" "$rc" "0"
has "no live Lead: said on stderr" "$err" "no live Lead for 'manual-testing'"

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
