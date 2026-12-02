#!/usr/bin/env bash
# reassert-roles-run.sh — the Run half of reassert-roles.sh (split by U17): a Lead's brief names the Run it
# adopts, and says not to adopt where the loop holds the seat (U59). It goes with the Run code in U18
# (docs/backends/tests-to-delete.txt). Fake $BACKEND ps and real git worktrees.
set -euo pipefail
# shellcheck source=tests/lib/hook-tree.sh
. "$(dirname "$0")/lib/hook-tree.sh"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
LABEL="zzroler_$$"
SD="$DS_STATE_ROOT/$LABEL"
TMP="$(mktemp -d)"
state_root_on_exit 'rm -rf "$SD" "$TMP"'

mkdir -p "$SD/squads" "$TMP/wtStudio" "$TMP/wtLead"
for w in wtStudio wtLead; do ( cd "$TMP/$w" && git init -q && git config user.email t@t && git config user.name t ); done
printf '{"studio_wt":"wtS","label":"%s"}' "$LABEL" > "$SD/dispatcher.json"
printf '{"run_id":"run_9","members":[{"role":"lead","suffix":"","wt":"wtL"},{"role":"thinker","suffix":"","wt":"wtT"}]}' > "$SD/squads/mt.json"
cat > "$TMP/fakeps" <<FAKE
#!/usr/bin/env bash
[ "\$1" = "ps" ] && printf '{"result":{"worktrees":[{"worktreeId":"wtS","path":"$TMP/wtStudio"},{"worktreeId":"wtL","path":"$TMP/wtLead"}]}}'
FAKE
chmod +x "$TMP/fakeps"

BACKEND="$TMP/fakeps" "$ROOT/bin/hooks/reassert-roles.sh" "$LABEL" >/dev/null

pass=0; fail=0
ok(){ if eval "$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1" >&2; fi; }

ok "lead carries its adopt line"    "grep -q 'backend/orca.sh adopt run_9' '$TMP/wtLead/CLAUDE.local.md'"
# Where the loop runs, it holds the Run's seat: the Lead's brief says not to adopt (U59).
mkdir -p "$TMP/loop"; : > "$TMP/loop/.loop-migrated"
DS_STATE_ROOT="$TMP/loop" bun "$ROOT/tests/lib/twins.ts" ds_role_brief lead "$LABEL" mt run_9 > "$TMP/loop/brief"   # roleBrief (bin/lib/lib.ts)
ok "a loop's Lead brief says not to adopt"  "grep -q 'do not adopt it' '$TMP/loop/brief'"
ok "a loop's Lead brief has no adopt line"  "! grep -q 'orch.sh adopt' '$TMP/loop/brief'"
echo "reassert-roles-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
