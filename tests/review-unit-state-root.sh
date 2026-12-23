#!/usr/bin/env bash
# review-unit-state-root.sh — part of the review-unit suite: run by hand from a shell whose DS_STATE_ROOT
# points at a state root (a Builder's or Lead's terminal: the live one), a review writes nothing there.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CALLER_ROOT="$(mktemp -d)"; export DS_STATE_ROOT="$CALLER_ROOT"
. "$ROOT/tests/lib/review-unit-prelude.sh"

mkdir -p "$SD"; printf 'builder-review claude opus elevate\n' > "$SD/roles.conf"
echo one > "$TMP/repo/a.txt"; git -C "$TMP/repo" add a.txt
git -C "$TMP/repo" -c user.email=t@t -c user.name=t commit -q -m one
run_ru "$LBL" origin/main >/dev/null 2>"$TMP/err"; rc=$?
check "a review with an inherited state root exits 0" "0" "$rc"
check "...and writes nothing into it" "" "$(ls -A "$CALLER_ROOT")"
rm -rf "$CALLER_ROOT"

echo "review-unit-state-root: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
