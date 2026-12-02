#!/usr/bin/env bash
# directory-run.sh — the Run half of directory.sh (split by U17): send-role to a Lead asks who holds its Run
# (U61) and sends to the Lead's worktree when no pane holds it. It goes with the Run code in U18
# (docs/backends/tests-to-delete.txt). Stub $BACKEND, temp state root.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
TMP="$(mktemp -d)"
export DS_STATE_ROOT="$TMP/state"
LBL="zzdirr_$$"; SD="$DS_STATE_ROOT/$LBL"
state_root_on_exit 'rm -rf "$TMP"'
PASS=0; FAIL=0
check() { if [ "$2" = "$3" ]; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); printf 'FAIL: %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$3" >&2; fi; }

mkdir -p "$SD/squads"
printf '{"run_id":"run_a","status":"running","members":[{"role":"lead","suffix":"","wt":"wtAL"},{"role":"thinker","suffix":"","wt":"wtAT"}]}' > "$SD/squads/a.json"
printf '{"run_id":"run_b","status":"waiting-on-you","members":[{"role":"lead","suffix":"","wt":"wtBL"},{"role":"thinker","suffix":"","wt":"wtBT"}]}' > "$SD/squads/b.json"

cat > "$TMP/fakeb" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DIR_LOG"
case "$1" in
  current) echo "${FAKE_CURRENT:-}" ;;
  wt-terminals) printf 'wtAL\nwtAT\nwtBT\n' ;;
  run-coordinator) [ "${FAKE_HOLDER-term_lead}" = "?" ] && exit 1; echo "${FAKE_HOLDER-term_lead}" ;;
  send) echo "send: delivered to run:$2" ;;
  agent-handles) exit 1 ;;
  send-worker) echo "send-worker: delivered to $2 (msg_1)" ;;
  send-run-worker) echo "send-run-worker: delivered to term_x (msg_2)" ;;
  *) exit 2 ;;
esac
FAKE
chmod +x "$TMP/fakeb"
export DIR_LOG="$TMP/log"; : > "$DIR_LOG"
SR() { BACKEND="$TMP/fakeb" "$ROOT/bin/role/send-role.sh" "$@"; }

# U61: no pane holds the Lead's Run (nobody reads its Run inbox) -> the Lead's worktree in its Run,
# once; unknown holder -> the Run inbox, as before.
: > "$DIR_LOG"
out="$(FAKE_HOLDER="" SR b lead subj body --project "$LBL" --from a)"
check "send-role lead, no Run holder -> its worktree" "1" "$(grep -c '^send-run-worker run_b wtBL subj body$' "$DIR_LOG")"
check "send-role lead, no Run holder: no Run send" "0" "$(grep -c '^send run_b' "$DIR_LOG")"
check "send-role lead, no Run holder: receipt says worktree-run" "1" "$(printf '%s' "$out" | grep -c 'delivered to b/lead (worktree-run)')"
: > "$DIR_LOG"
FAKE_HOLDER="" SR b lead subj body --project "$LBL" >/dev/null   # the Studio: no --from
check "Studio send-role lead, no Run holder -> once to its worktree" "1" "$(grep -cE '^(send|send-worker|send-run-worker) ' "$DIR_LOG")"
check "Studio send-role lead, no Run holder: the Lead's worktree" "1" "$(grep -c '^send-run-worker run_b wtBL subj body$' "$DIR_LOG")"
: > "$DIR_LOG"
FAKE_HOLDER="?" SR b lead subj body --project "$LBL" --from a >/dev/null
check "send-role lead, holder unknown -> send run" "1" "$(grep -c '^send run_b subj body$' "$DIR_LOG")"

echo "directory-run: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
