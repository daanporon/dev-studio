#!/usr/bin/env bash
# review-unit-hang.sh — part of the review-unit suite: a dirty tree is refused before any reviewer
# starts (unless --uncommitted), and a reviewer that hangs, or whose script is stopped, is ended with
# everything it started. The time limit is shortened with REVIEW_UNIT_TIMEOUT_S.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/review-unit-prelude.sh"
# A stopped review leaves its own tmp.* files; they go under $TMP, which the prelude's trap removes.
mkdir -p "$TMP/tmpd"; export TMPDIR="$TMP/tmpd"

GD="$TMP/repo/.git"
mkdir -p "$SD"; printf 'builder-review claude opus elevate\n' > "$SD/roles.conf"
gc() { git -C "$TMP/repo" -c user.email=t@t -c user.name=t "$@"; }
echo one > "$TMP/repo/a.txt"; gc add a.txt; gc commit -q -m one

# --- a dirty tree ------------------------------------------------------------------------------
for kind in untracked modified; do
  if [ "$kind" = untracked ]; then echo x > "$TMP/repo/new.txt"; else echo two >> "$TMP/repo/a.txt"; fi
  : > "$CLAUDE_LOG"; rm -f "$RFILE" "$GD/ds-review-log"
  run_ru "$LBL" origin/main >/dev/null 2>"$TMP/err"; rc=$?
  check "$kind: exits 2" "2" "$rc"
  has   "$kind: says commit first" "$(cat "$TMP/err")" "commit first"
  check "$kind: no reviewer started" "" "$(cat "$CLAUDE_LOG")"
  check "$kind: no receipt and no log line" "absent absent" "$([ -e "$RFILE" ] && echo present || echo absent) $([ -e "$GD/ds-review-log" ] && echo present || echo absent)"
  rm -f "$TMP/repo/new.txt"; gc checkout -q a.txt
done

echo x > "$TMP/repo/new.txt"; : > "$CLAUDE_LOG"
run_ru "$LBL" origin/main --uncommitted >/dev/null 2>"$TMP/err"; rc=$?
check "--uncommitted: runs a reviewer" "1" "$(grep -c '^args:' "$CLAUDE_LOG")"
check "--uncommitted: leaves no receipt" "4 absent" "$rc $([ -e "$RFILE" ] && echo present || echo absent)"
rm -f "$TMP/repo/new.txt"

# --- a hanging reviewer --------------------------------------------------------------------------
# Running, not a zombie, within five seconds.
alive() { local s; s="$(awk '{print $3}' "/proc/$1/stat" 2>/dev/null)"; [ -n "$s" ] && [ "$s" != Z ]; }
recorded() { cat "$TMP/tree" "$TMP/stub-pid" 2>/dev/null; }
left() { local n p; for _ in $(seq 1 50); do n=0; for p in $(recorded); do alive "$p" && n=$((n+1)); done; [ "$n" = 0 ] && break; sleep 0.1; done; echo "$n"; }
started() { recorded | wc -l | tr -d ' '; }
# Only what this test's own reviewer recorded.
stop_left() { local p; for p in $(recorded); do kill -KILL "$p" 2>/dev/null; done; rm -f "$TMP/tree" "$TMP/stub-pid"; }
export STUB_SLEEP=120 STUB_TREE="$TMP/tree" STUB_SLEEP_PID="$TMP/stub-pid"

rm -f "$RFILE" "$GD/ds-review-stop" "$TMP/tree" "$TMP/stub-pid"; : > "$CLAUDE_LOG"
REVIEW_UNIT_TIMEOUT_S=6 run_ru "$LBL" origin/main >/dev/null 2>"$TMP/err"; rc=$?
check "hang: a failed review" "4" "$rc"
has   "hang: says why" "$(cat "$TMP/err")" "ran over 0.1 minutes and was ended"
check "hang: the reviewer had started three processes of its own" "4" "$(started)"
check "hang: none of them is left" "0" "$(left)"
check "hang: no receipt" "absent" "$([ -e "$RFILE" ] && echo present || echo absent)"
check "hang: no start marker" "absent" "$([ -e "$GD/ds-review-start" ] && echo present || echo absent)"
check "hang: counts toward the stop" "1" "$(cut -f1 "$GD/ds-review-stop" 2>/dev/null)"
check "hang: one reviewer, no retry" "1" "$(grep -c '^args:' "$CLAUDE_LOG")"
stop_left

# --- the script gets a stop signal ---------------------------------------------------------------
for sig in TERM INT HUP; do
  rm -f "$GD/ds-review-stop"
  # A background job of a non-interactive shell ignores INT; `set -m` leaves it to the script.
  set -m
  (cd "$TMP/repo" && exec "$RU" "$LBL" origin/main) >/dev/null 2>"$TMP/err" &
  rp=$!
  set +m
  for _ in $(seq 1 600); do [ -s "$TMP/stub-pid" ] && break; sleep 0.1; done
  check "$sig: the reviewer and what it started run" "4" "$(started)"
  kill -s "$sig" "$rp"; wait "$rp"; rc=$?
  check "$sig: the script exits on it" "$((128 + $(kill -l "$sig")))" "$rc"
  check "$sig: no process is left" "0" "$(left)"
  stop_left
done

echo "review-unit-hang: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
