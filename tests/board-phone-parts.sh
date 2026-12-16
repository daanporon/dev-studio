#!/usr/bin/env bash
# board-phone-parts.sh — the parts board-phone.yml runs side by side cover every view and check of
# tests/browser/board-phone.ts exactly once. --list starts no browser and stops on a check that asks for no part.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
YML="$ROOT/.github/workflows/board-phone.yml"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }
list() { bun "$ROOT/tests/browser/board-phone.ts" --list "$@"; }

n="$(sed -n 's/.*--part "\${{ matrix\.part }}\/\([0-9]*\)".*/\1/p' "$YML")"
[ -n "$n" ] || fail "no --part <matrix.part>/<n> in the workflow"
want="$(seq -s ', ' 1 "$n")"
grep -qF "part: [$want]" "$YML" || fail "the matrix is not [$want]"

list >"$TMP/all" || fail "--list failed"
grep -qx '375/page' "$TMP/all" || fail "the list has no 375/page"
grep -qx '1280/past-answer' "$TMP/all" || fail "the list has no 1280/past-answer, the last check"
[ -z "$(sort "$TMP/all" | uniq -d)" ] || fail "a view is listed twice: $(sort "$TMP/all" | uniq -d | head -3)"
echo "ok   the whole run lists $(wc -l <"$TMP/all") views, each once"

: >"$TMP/parts"
for i in $(seq 1 "$n"); do
  list --part "$i/$n" >"$TMP/part" || fail "--list --part $i/$n failed"
  [ -s "$TMP/part" ] || fail "part $i/$n runs nothing"
  cat "$TMP/part" >>"$TMP/parts"
done
diff <(sort "$TMP/all") <(sort "$TMP/parts") || fail "the $n parts together are not the whole run, each view once"
echo "ok   the $n parts cover every view exactly once"

for bad in 0/4 5/4 x/4 4; do
  rc=0; list --part "$bad" >/dev/null 2>&1 || rc=$?
  [ "$rc" = 2 ] || fail "--part $bad exits $rc, not 2"
done
echo "ok   a bad --part is refused"
