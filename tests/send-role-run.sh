#!/usr/bin/env bash
# send-role-run.sh — the Run half of send-role.sh (split by U17): a send to a squad's Run inbox and its fallback
# to the Lead's worktree through the Run (U210). It goes with the Run code in U18 (docs/backends/tests-to-delete.txt).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
for f in bin conventions roles AGENTS.md; do ln -s "$ROOT/$f" "$TMP/$f"; done
unset ORCA_TERMINAL_HANDLE DS_LOOP_CHILD DS_WHO DS_STATE_ROOT

pass=0; fail=0
ck() { if [ "$2" = "$3" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }

# U210: the Run inbox send is refused -> the same message goes to the Lead's worktree through the Run.
mkdir "$TMP/bare"
cat > "$TMP/fakedir" <<'FAKE'
#!/usr/bin/env bash
printf 'run\tlead\trun1\twtl\n'
FAKE
cat > "$TMP/fakeb2" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$FAKE_LOG2"
case "$1" in
  run-coordinator) echo term_loop ;;
  send) echo "orca adapter: send failed for run run1: run_inbox_refused: no" >&2; exit 1 ;;
  send-run-worker) [ -z "${FAKE_BOTH_FAIL:-}" ] || { echo "orca adapter: send-run-worker failed: worker_gone: x" >&2; exit 1; }; echo ok ;;
esac
FAKE
chmod +x "$TMP/fakedir" "$TMP/fakeb2"
export FAKE_LOG2="$TMP/log2"
runb() { DS_STATE_ROOT="$TMP/bare" BACKEND="$TMP/fakeb2" DIRECTORY="$TMP/fakedir" "$TMP/bin/role/send-role.sh" "$@"; }
rc=0; runb t1 lead hi there --project fx >"$TMP/out" 2>"$TMP/err" || rc=$?
ck "send-role: a refused run send falls back, exit 0" "$rc" "0"
ck "send-role: the output says so" "$(grep -c 'worktree-run, run inbox refused' "$TMP/out")" "1"
ck "send-role: sent to the Lead's worktree" "$(grep -c '^send-run-worker run1 wtl' "$TMP/log2")" "1"
rc=0; FAKE_BOTH_FAIL=1 runb t1 lead hi there --project fx >"$TMP/out" 2>"$TMP/err" || rc=$?
ck "send-role: both sends failing exits 1" "$rc" "1"
ck "send-role: Orca's error text reaches stderr" "$(grep -c 'worker_gone' "$TMP/err")" "1"

echo "send-role-run: $pass passed, $fail failed"
[ "$fail" = 0 ]
