#!/usr/bin/env bash
# tests-to-delete.sh — docs/backends/tests-to-delete.txt (orca-backend-alternatives U17): every line names a test
# file that exists, once; and every test file whose header says it goes with the Run (names this list) is on it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
L="$ROOT/docs/backends/tests-to-delete.txt"
pass=0; fail=0
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }

missing=""; while IFS= read -r p; do [ -f "$ROOT/$p" ] || missing="$missing $p"; done < "$L"
eq "every listed path is a file" "$missing" ""
eq "every listed path is under tests/" "$(grep -vc '^tests/' "$L" || true)" "0"
eq "no path listed twice" "$(sort "$L" | uniq -d)" ""
unlisted=""
while IFS= read -r f; do
  [ "$f" = tests/tests-to-delete.sh ] && continue
  head -6 "$ROOT/$f" | grep -q 'tests-to-delete\.txt' && ! grep -qxF "$f" "$L" && unlisted="$unlisted $f"
done < <(cd "$ROOT" && find tests -type f \( -name '*.sh' -o -name '*.ts' \) | sort)
eq "every test whose header names the list is on it" "$unlisted" ""

echo "tests-to-delete: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
