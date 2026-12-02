#!/usr/bin/env bash
# squad-state-run.sh — the Run half of squad-state.sh (split by U17c): the squad's Run id in its state file.
# It goes with the Run code in U18 (docs/backends/tests-to-delete.txt).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
TMP="$(mktemp -d)"
state_root_on_exit 'rm -rf "$TMP"'
SS="$ROOT/bin/role/squad-state.sh"
pass=0; fail=0
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }

"$SS" "$TMP/s.json" set-run "run_abc" >/dev/null
eq "set-run round-trips" "$("$SS" "$TMP/s.json" get | jq -r '.run_id')" "run_abc"

echo "squad-state-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
