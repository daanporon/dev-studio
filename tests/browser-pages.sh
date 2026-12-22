#!/usr/bin/env bash
# Only tests/browser/page.ts creates a browser context, loads or reloads a page and closes it: a check that does it
# itself gets back the fixed pauses and the crashes that helper removed. Runs without a browser.
set -u
cd "$(dirname "$0")/.." || exit 1
fail=0

# refuse <dir> <pattern> <use instead>
refuse() {
  local hits
  hits=$(grep -rnE --include='*.ts' --exclude=page.ts -- "$2" "$1")
  [ -n "$hits" ] || return 0
  printf 'FAIL %s: use %s from tests/browser/page.ts\n' "$2" "$3"
  printf '%s\n' "$hits" | cut -d: -f1,2 | sed 's/^/  /'
  fail=1
}

refuse tests/browser 'networkidle' 'load() or reload()'
refuse tests/browser 'newContext' 'openContext()'
refuse tests/browser '\.goto\(' 'load()'
refuse tests/browser '\.reload\(' 'reload()'
refuse tests/browser '(ctx|context)\.close\(' 'close()'

if [ "$fail" -eq 0 ]; then echo "ok   tests/browser opens, loads and closes pages only through page.ts"; fi
exit "$fail"
