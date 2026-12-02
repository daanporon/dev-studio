#!/usr/bin/env bash
# directory-run.sh — the Run half of directory.sh (split by U17): send-role to a Lead asks who holds its Run
# (U61) and sends to the Lead's worktree when no pane holds it; directory.sh's Run addresses and handles, and
# send-role's sends into a Run (U267). It goes with the Run code in U18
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
printf '{"run_id":"run_e","status":"running","members":[{"role":"lead","suffix":"","wt":"wtEL"},{"role":"thinker","suffix":"","wt":"wtET"}]}' > "$SD/squads/e.json"

cat > "$TMP/fakeb" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DIR_LOG"
case "$1" in
  current) echo "${FAKE_CURRENT:-}" ;;
  wt-terminals) printf 'wtAL\nwtAT\nwtBT\n' ;;
  worker-detail)
    case "$2" in
      run_a) printf 'wtAL\tterm_al\nwtAT\tterm_at1\nwtAT\tterm_at2\n' ;;
      run_b) printf 'wtBT\tterm_b\n' ;;
      *) exit 2 ;;
    esac ;;
  run-coordinator) [ "${FAKE_HOLDER-term_lead}" = "?" ] && exit 1; echo "${FAKE_HOLDER-term_lead}" ;;
  send) echo "send: delivered to run:$2" ;;
  agent-handles) [ -n "${FAKE_AGENTS:-}" ] || exit 1; printf '%b' "$FAKE_AGENTS" ;;
  send-worker) echo "send-worker: delivered to $2 (msg_1)" ;;
  send-run-worker) echo "send-run-worker: delivered to term_x (msg_2)" ;;
  *) exit 2 ;;
esac
FAKE
chmod +x "$TMP/fakeb"
export DIR_LOG="$TMP/log"; : > "$DIR_LOG"
SR() { BACKEND="$TMP/fakeb" "$ROOT/bin/role/send-role.sh" "$@"; }

D() { BACKEND="$TMP/fakeb" "$ROOT/bin/lib/directory.sh" "$@"; }
# the phone book's Run answers: a Lead is reached through its Run, a member's handles come from worker-detail.
check "reach carries run + worktree" "worktree-run	wtBT	run_b	wtBT" "$(D reach b thinker --project "$LBL" --from a)"
check "a Lead -> its run" "run	run_b" "$(D reach b lead --project "$LBL" --from a | cut -f1,2)"
check "own Lead -> run too" "run	run_a" "$(D reach a lead --project "$LBL" --from a | cut -f1,2)"
check "wt-terminals failed: a Lead is still reachable" "run	run_e" "$(FAKE_BLIND=1 D reach e lead --project "$LBL" | cut -f1,2)"
: > "$DIR_LOG"
j="$(D list --project "$LBL" --from a --json)"
check "list asks worker-detail once per open run" "1 1 1" "$(for r in run_a run_b run_e; do grep -c "^worker-detail $r\$" "$DIR_LOG"; done | paste -sd' ')"
check "list --json: in-squad Lead send command" 'orch.sh send run_a "<subject>" "<body>"' "$(printf '%s' "$j" | jq -r '.[] | select(.wt=="wtAL") | .send')"
check "list --json: terminals newest-first" '["term_at1","term_at2"]' "$(printf '%s' "$j" | jq -c '.[] | select(.wt=="wtAT") | .terminals')"
check "list --json: single terminal" '["term_b"]' "$(printf '%s' "$j" | jq -c '.[] | select(.wt=="wtBT") | .terminals')"

# U267 (4): with the member's agent terminal listed, send-role sends to that handle in the squad's Run,
# never to `@worktree:` (which can land in a plain shell or the Setup tab the agent never reads).
: > "$DIR_LOG"
out="$(FAKE_AGENTS='wtBT\tterm_b\tclaude\nwtAT\tterm_rev\tclaude -p review\nwtAT\tterm_at2\tclaude\nwtAT\tterm_at1\tclaude\n' SR a thinker subj body --project "$LBL" --from a)"
check "send-role same squad, agent listed -> its newest agent terminal, not a claude -p child" "1" "$(grep -c '^send-run-worker --to term_at2 run_a wtAT subj body$' "$DIR_LOG")"
check "send-role same squad, agent listed -> no @worktree send" "0" "$(grep -c '^send-worker' "$DIR_LOG")"
check "send-role same squad, agent listed -> receipt" "1" "$(printf '%s' "$out" | grep -c 'send-role: delivered to a/thinker (worktree)')"
: > "$DIR_LOG"
FAKE_AGENTS='wtBT\tterm_b\tclaude\n' SR a thinker subj body --project "$LBL" --from a >/dev/null
check "send-role same squad, no agent of that worktree -> send-worker" "1" "$(grep -c '^send-worker wtAT subj body$' "$DIR_LOG")"
: > "$DIR_LOG"
out="$(SR b lead subj body --project "$LBL" --from a)"
check "send-role other squad's lead -> send run" "1" "$(grep -c '^send run_b subj body$' "$DIR_LOG")"
: > "$DIR_LOG"
out="$(SR b thinker subj body --project "$LBL" --from a)"
check "send-role other squad's thinker -> send-run-worker" "1" "$(grep -c '^send-run-worker run_b wtBT subj body$' "$DIR_LOG")"
check "send-role receipt names the worktree-run kind" "1" "$(printf '%s' "$out" | grep -c 'send-role: delivered to b/thinker (worktree-run)')"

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
