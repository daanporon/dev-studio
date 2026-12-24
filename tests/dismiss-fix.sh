#!/usr/bin/env bash
# dismiss-fix.sh — the operator's "not now" on a proposed fix squad: status dismissed (with why and
# dismissed_at), its question resolved, one message to the proposing Lead; idempotent; refuses spawned/unknown.
# approve-fix still works afterwards, and reads the proposal from loop.db rather than the JSON file.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export OPEN_DB="$ROOT/tests/lib/open-db.ts"
. "$ROOT/tests/lib/state-root.sh"
LBL="zzdf_$$"; SD="$DS_STATE_ROOT/$LBL/squads"
TMP="$(mktemp -d)"
state_root_on_exit 'rm -rf "$DS_STATE_ROOT/$LBL" "$TMP"'
mkdir -p "$SD"
SF="$SD/manual-testing.json"
SS="$ROOT/bin/role/squad-state.sh"
touch "$DS_STATE_ROOT/.loop-migrated"   # squad docs live in loop.db, the JSON file is a stale copy

printf '{"type":"testing","status":"running","host":"saved:env1","members":[],"units":[],"proposed_squads":[],"waiting_on_you":[]}' > "$SF"
"$SS" "$SF" propose-squad s1 first-bug "path:/repo/acme" "fix the first" >/dev/null
"$SS" "$SF" propose-squad s2 second-bug "path:/repo/acme" "fix the second" >/dev/null
"$SS" "$SF" enqueue-question s1 thinker true "Approve fix squad first-bug?" >/dev/null

cat > "$TMP/fakespawn" <<FAKE
#!/usr/bin/env bash
printf '%s\n' "\$*" > "$TMP/spawn.args"
FAKE
chmod +x "$TMP/fakespawn"

pass=0; fail=0
has(){ if grep -qF -- "$3" <<<"$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — [$2] missing [$3]" >&2; fi; }
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }
dismiss(){ "$ROOT/bin/commands/dismiss-fix.sh" "$LBL" manual-testing "$@"; }
# mail <squad>: the loop.db message rows to its Lead, `from|subject|body`, one line each.
mail(){ bun -e 'const { openDb } = require(process.env.OPEN_DB); const [db, p, q] = process.argv.slice(1); const d = openDb(db);
for (const r of d.query("SELECT from_role, subject, body FROM messages WHERE project = ? AND squad = ? AND to_role = ? ORDER BY id").all(p, q, "lead")) console.log(`${r.from_role}|${r.subject}|${r.body}`);' "$DS_STATE_ROOT/loop.db" "$LBL" "$1"; }
# refuse_mail on|off: make every new message row fail, so a command's warning path runs.
refuse_mail(){ bun -e 'const { openDb } = require(process.env.OPEN_DB); const [db, on] = process.argv.slice(1); openDb(db).run(on === "on"
  ? "CREATE TRIGGER refuse_mail BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, \x27mail refused\x27); END" : "DROP TRIGGER refuse_mail");' "$DS_STATE_ROOT/loop.db" "$1"; }

dismiss s1 --why "later" >/dev/null 2>&1
st="$("$SS" "$SF" get)"
eq "s1 dismissed"           "$(jq -r '.proposed_squads[0].status' <<<"$st")" "dismissed"
eq "s1 keeps the why"       "$(jq -r '.proposed_squads[0].why' <<<"$st")" "later"
eq "s1 has dismissed_at"    "$(jq -r '.proposed_squads[0].dismissed_at != null' <<<"$st")" "true"
eq "s2 untouched"           "$(jq -r '.proposed_squads[1].status' <<<"$st")" "proposed"
eq "s1 question resolved"   "$(jq '.waiting_on_you | length' <<<"$st")" "0"
told="operator|proposal s1 dismissed|operator dismissed proposal s1 (first-bug): later. Don't propose it again unless asked; journal it."
eq "a running squad's Lead gets one row, from the operator" "$(mail manual-testing)" "$told"

out="$(dismiss s1 2>&1)"; rc=$?
eq "second dismiss exits 0" "$rc" "0"
has "second dismiss says already dismissed" "$out" "already dismissed"
eq "second dismiss sends nothing" "$(mail manual-testing)" "$told"

rc=0; dismiss nope >/dev/null 2>&1 || rc=$?
eq "unknown id exits 1" "$rc" "1"

"$SS" "$SF" set-proposal-status s2 spawned >/dev/null
rc=0; out="$(dismiss s2 2>&1)" || rc=$?
eq "spawned proposal exits 1" "$rc" "1"
has "spawned proposal refusal" "$out" "already spawned"

# Default reason, and a row that cannot be written: still dismissed, still exit 0.
"$SS" "$SF" propose-squad s3 third-bug "path:/repo/acme" "fix the third" >/dev/null
refuse_mail on
rc=0; err="$(dismiss s3 2>&1 >/dev/null)" || rc=$?
refuse_mail off
eq "no row: still exits 0" "$rc" "0"
has "no row: said on stderr, with why" "$err" "could not tell the Lead of 'manual-testing' (dismissal recorded): mail refused"
eq "default why" "$("$SS" "$SF" get | jq -r '.proposed_squads[] | select(.id=="s3") | .why')" "not now"

# A restored proposal dismissed again is a new message, not swallowed by the first one's key.
"$SS" "$SF" set-proposal-status s3 proposed >/dev/null
dismiss s3 >/dev/null 2>&1
eq "dismissed again: told again" "$(mail manual-testing | grep -c 'proposal s3 dismissed')" "1"
"$SS" "$SF" set-proposal-status s3 proposed >/dev/null
dismiss s3 >/dev/null 2>&1
eq "and once more" "$(mail manual-testing | grep -c 'proposal s3 dismissed')" "2"

# A suspended squad's Lead is told too: it reads the row on resume.
printf '{"type":"testing","status":"suspended","members":[],"units":[],"proposed_squads":[],"waiting_on_you":[]}' > "$SD/asleep.json"
"$SS" "$SD/asleep.json" propose-squad z1 sleeping-bug "path:/repo/acme" "later" >/dev/null
rc=0; "$ROOT/bin/commands/dismiss-fix.sh" "$LBL" asleep z1 --why "no" >/dev/null 2>&1 || rc=$?
eq "suspended squad: the dismiss succeeds" "$rc" "0"
eq "suspended squad: one row to its Lead" "$(mail asleep)" "operator|proposal z1 dismissed|operator dismissed proposal z1 (sleeping-bug): no. Don't propose it again unless asked; journal it."

# Approving a dismissed proposal still spawns it, and reads loop.db when the JSON file has drifted.
"$SS" "$SF" set-proposal-status s1 proposed >/dev/null
eq "restore to proposed" "$("$SS" "$SF" get | jq -r '.proposed_squads[0].status')" "proposed"
"$SS" "$SF" propose-squad s4 fourth-bug "path:/repo/acme" "fix the fourth" >/dev/null
dismiss s4 >/dev/null 2>&1
printf '{"type":"testing","status":"running","members":[],"units":[],"proposed_squads":[],"waiting_on_you":[]}' > "$SF"
DS_SPAWN="$TMP/fakespawn" "$ROOT/bin/commands/approve-fix.sh" "$LBL" manual-testing s4  >/dev/null 2>&1 || true
has "approve of a dismissed proposal spawns it (JSON file drifted)" "$(cat "$TMP/spawn.args" 2>/dev/null || true)" "--topic fourth-bug"

# A wrong name says which, and a write that fails is a failed command.
rc=0; out="$("$ROOT/bin/commands/dismiss-fix.sh" "$LBL" no-squad s1 2>&1)" || rc=$?
eq "unknown squad exits 1" "$rc" "1"; has "unknown squad is named" "$out" "no squad 'no-squad'"
# refuse_cmd <squad-state command>|off: the event that command's write logs cannot be written.
refuse_cmd(){ bun -e 'const { openDb } = require(process.env.OPEN_DB); const [db, c] = process.argv.slice(1); openDb(db).run(c === "off"
  ? "DROP TRIGGER refuse_cmd" : `CREATE TRIGGER refuse_cmd BEFORE INSERT ON events WHEN NEW.payload LIKE \x27%${c}%\x27 BEGIN SELECT RAISE(ABORT, \x27write refused\x27); END`);' "$DS_STATE_ROOT/loop.db" "$1"; }
"$SS" "$SF" propose-squad s5 fifth-bug "path:/repo/acme" "fix the fifth" >/dev/null
"$SS" "$SF" enqueue-question s5 thinker true "Approve fix squad fifth-bug?" >/dev/null
s5(){ "$SS" "$SF" get | jq -r '.proposed_squads[] | select(.id=="s5") | .status'; }
open5(){ "$SS" "$SF" get | jq '[.waiting_on_you[] | select(.id=="s5")] | length'; }
refuse_cmd set-proposal-status
rc=0; out="$(dismiss s5 2>&1)" || rc=$?
refuse_cmd off
eq "status not written: exits 1" "$rc" "1"; has "status not written: names it" "$out" "could not dismiss proposal 's5'"
eq "status not written: still proposed" "$(s5)" "proposed"
refuse_cmd resolve-question
rc=0; out="$(dismiss s5 --why "nah" 2>&1)" || rc=$?
refuse_cmd off
eq "question not closed: exits 1" "$rc" "1"; has "question not closed: names it" "$out" "proposal 's5' is dismissed, but its question could not be closed"
eq "question not closed: it stays open" "$(open5)" "1"
rc=0; out="$(dismiss s5 2>&1)" || rc=$?
eq "run again: exits 0" "$rc" "0"; has "run again: says so" "$out" "closed its question"
eq "run again: question closed" "$(open5)" "0"

echo "dismiss-fix: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
