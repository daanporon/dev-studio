#!/usr/bin/env bash
# rewake-hook-run.sh — the Run half of rewake-hook.sh (split by U17c): the hook is off while the loop holds the
# squad's Run (a coordinators row). It goes with the Run code in U18 (docs/backends/tests-to-delete.txt).
set -euo pipefail
unset DS_STATE_ROOT   # a role terminal carries the live state root; this test builds its own world
# shellcheck source=tests/lib/hook-tree.sh
. "$(dirname "$0")/lib/hook-tree.sh"

SRC="$(cd "$(dirname "$0")/.." && pwd)/bin/hooks/rewake-hook.sh"
OPEN_DB="$(cd "$(dirname "$0")" && pwd)/lib/open-db.ts"; export OPEN_DB
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/ds/bin/hooks" "$TMP/ds/bin/lib"
cp "$SRC" "$TMP/ds/bin/hooks/rewake-hook.sh"
hook_tree "$TMP/ds"
cat > "$TMP/ds/bin/lib/watch.sh" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${WATCH_ARGS:-/dev/null}"
if [ "${FAKE_READ_FAIL:-0}" = 1 ]; then
  [ -z "${FAKE_REQ:-}" ] || printf 'REQUESTS:\n  ↻ request\t%s\n' "$FAKE_REQ"
  echo "INBOX READ FAILED: invalid_argument: Unknown flag --full" >&2
  exit 1
fi
if [ "${FAKE_MSG:-0}" = 1 ]; then echo "MESSAGES:"; { [ -n "${FAKE_MID:-}" ] && printf '  • [msg] wtLead — ping  (id=%s)\n' "$FAKE_MID"; } || echo "  m"; else echo "(none — timeout; do a check-in and re-arm)"; fi
[ -n "${FAKE_UNASKED:-}" ] && printf '  ❓ unasked\tthinker\twtTh\t%s\t(since 222)\n' "$FAKE_UNASKED"
[ -n "${FAKE_SIT:-}" ] && printf '  ⏸ sitting\tu1\twtSit\t20m idle\t%s\t(since 10:05)\n' "$FAKE_SIT"
[ -n "${FAKE_BANG:-}" ] && printf '  ‼ merged\t%s\twtBang\tPR #%s MERGED\tthe loop has not marked it done yet: it does on its next PR read; if this stays after a tick, mark it done (refused until the loop has read the merge), and it retires the Builder\n' "${FAKE_BANG%% *}" "${FAKE_BANG#* }"
[ -n "${FAKE_FIN:-}" ] && printf '  ★ finished\t%s\t%s\tall units merged: do the testability handoff\n' "${FAKE_FIN%% *}" "${FAKE_FIN#* }"
[ -n "${FAKE_STALLED:-}" ] && printf '  ⚠ sweep stalled\t-\t-\tlast full run %s\tno merges marked, no Builders retired — tell the operator\t(since %s)\n' "$FAKE_STALLED" "$FAKE_STALLED"
[ -n "${FAKE_MERGED:-}" ] && printf '  ✓ merged\t%s\tPR #%s\t(at 10:05)\n' "${FAKE_MERGED%% *}" "${FAKE_MERGED#* }"
[ -n "${FAKE_READY:-}" ] && printf '  ▶ ready\t%s\t%s\t(dispatch it or hold it)\n' "${FAKE_READY%% *}" "${FAKE_READY#* }"
[ -n "${FAKE_REQ:-}" ] && printf 'REQUESTS:\n  ↻ request\t%s\n' "$FAKE_REQ"
[ -n "${FAKE_REQ2:-}" ] && printf '  ↻ request\t%s\n' "$FAKE_REQ2"
true
FAKE
chmod +x "$TMP/ds/bin/hooks/rewake-hook.sh" "$TMP/ds/bin/lib/watch.sh"
H="$TMP/ds/bin/hooks/rewake-hook.sh"
# POLL_GAP=0 so the empty-window cases don't actually sleep 20s each.
export DS_REWAKE_LOG=none DS_REWAKE_WINDOW_SEC=1 DS_REWAKE_POLL_GAP_SEC=0 DS_REWAKE_BACKOFF_SEC=0

pass=0; fail=0
# shellcheck disable=SC2086  # $1 is a watch-arg string that must split into the hook's args
rc() { printf '{%s}' "${2:-}" | FAKE_MSG="${3:-0}" "$H" $1 >/dev/null 2>&1; echo $?; }
eq() { if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 (want $3, got $2)" >&2; fi; }

# A state file with two Builders' units: one done, one still working — for the done-check.
ST="$TMP/sq.json"
printf '{"units":[{"slug":"a","builder_wt":"wtDone","status":"done"},{"slug":"b","builder_wt":"wtWork","status":"dispatched"}]}' > "$ST"

# U74: when the loop runs the squad (a coordinators row with a run_id) the hook is off:
# exit 0 at once, no watch call, one `off` log line. No row, empty run_id, no db, the Studio: as today.
mkdir -p "$TMP/ds/state"
mkdb() { rm -f "$TMP/ds/state/loop.db"; bun -e '
  const { openDb } = require(process.env.OPEN_DB);
  const db = openDb(process.argv[1], { create: true });
  db.run("CREATE TABLE coordinators (project TEXT, squad TEXT, run_id TEXT, handle TEXT, PRIMARY KEY (project, squad))");
  db.run("INSERT INTO coordinators VALUES (?,?,?,?)", ["acme", "topic", process.argv[2], "h"]);' "$TMP/ds/state/loop.db" "$1"; }
off() {  # off <cwd-worktree-name> <args...> -> "<rc> <watch-calls> <off-lines>"
  local wt="$1"; shift
  export WATCH_ARGS="$TMP/wargs2" DS_REWAKE_LOG="$TMP/hook.log"; : > "$WATCH_ARGS"; : > "$DS_REWAKE_LOG"
  local r=0; printf '{}' | CLAUDE_PROJECT_DIR="/x/$wt" FAKE_MSG=1 "$H" "$@" >/dev/null 2>&1 || r=$?
  echo "$r $(wc -l < "$WATCH_ARGS" | tr -d ' ') $(grep -c 'loop runs acme/topic: off' "$DS_REWAKE_LOG" || true)"
  export DS_REWAKE_LOG=none; unset WATCH_ARGS
}
mkdb run1
eq "bound squad: Lead hook is off"        "$(off ds-acme-lead-topic acme topic)"        "0 0 1"
eq "bound squad: Thinker hook is off"     "$(off ds-acme-thinker-topic --worktree)"     "0 0 1"
eq "bound squad: Builder hook is off"     "$(off ds-acme-builder-u1-topic --worktree --done-check "$ST" wtWork)" "0 0 1"
eq "bound squad: legacy suffix-last name is off" "$(off ds-acme-builder-topic-u1 --worktree)" "0 0 1"
eq "bound squad: DS_PREFIX is honoured"   "$(DS_PREFIX=x- off x-acme-thinker-topic --worktree)" "0 0 1"
bun -e 'const { openDb } = require(process.env.OPEN_DB); openDb(process.argv[1]).run("INSERT INTO coordinators VALUES (?,?,?,?)", ["acme", "sweep-topic", "", "h"]);' "$TMP/ds/state/loop.db"
eq "longer unbound squad ending the same way wins: as today" "$(off ds-acme-builder-u1-sweep-topic --worktree)" "2 1 0"
eq "other squad in same project: as today" "$(off ds-acme-thinker-other --worktree)"    "2 1 0"
eq "Studio worktree: as today"            "$(off ds-acme-studio --worktree)"            "2 1 0"
eq "Lead of an unbound squad: as today"   "$(off ds-acme-lead-other acme other)"        "2 1 0"
mkdb ""
eq "empty run_id: as today"               "$(off ds-acme-lead-topic acme topic)"        "2 1 0"

echo "rewake-hook-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
