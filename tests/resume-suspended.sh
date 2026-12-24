#!/usr/bin/env bash
# `ds resume --suspended` writes a running wish only for a squad that exists and is suspended.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export OPEN_DB="$ROOT/tests/lib/open-db.ts"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
S="$TMP/state"; mkdir -p "$S/fx/squads"
echo '{"home_repo":"fx"}' > "$S/fx/dispatcher.json"
for t in "live running" "asleep suspended"; do
  printf '{"topic":"%s","repo":"fx","type":"feature","status":"%s","members":[],"units":[]}\n' "${t% *}" "${t#* }" > "$S/fx/squads/${t% *}.json"
done
export DS_STATE_ROOT="$S" DS_NOW=1800000000
unset ORCA_TERMINAL_HANDLE DS_LOOP_CHILD DS_WHO DS_MEMBER
bun="$(command -v bun 2>/dev/null || true)"; [ -n "$bun" ] || bun="$HOME/.bun/bin/bun"
"$ROOT/bin/ds" import >/dev/null
db() { "$bun" -e 'const { openDb } = require(process.env.OPEN_DB); const d = openDb(process.argv[1]);
  if (/^SELECT/.test(process.argv[2])) for (const r of d.query(process.argv[2]).values()) console.log(r.map((v) => v ?? "").join("\t")); else d.run(process.argv[2])' "$S/loop.db" "$1"; }
pass=0; fail=0
ck() { if [ "$2" = "$3" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }
resume() { rc=0; out="$("$ROOT/bin/ds" resume --suspended fx "$1" 2>&1)" || rc=$?; }
has() { ck "$1" "$(printf '%s' "$out" | grep -cF -- "$2" || true)" "1"; }
wishes() { db "SELECT COUNT(*) FROM events WHERE kind LIKE '%want%'"; }
rows() { db "SELECT topic, status FROM squads ORDER BY topic"; }

before="$(rows) $(wishes)"
resume nope; ck "unknown squad: exits non-zero" "$((rc != 0))" "1"; has "unknown squad: named" "no squad 'nope' for 'fx'"
resume live; ck "running squad: exits non-zero" "$((rc != 0))" "1"; has "running squad: says why" "'live' is not suspended"
ck "refusals write nothing" "$(rows) $(wishes)" "$before"
db "CREATE TRIGGER refuse_wish BEFORE UPDATE ON squads BEGIN SELECT RAISE(ABORT, 'write refused'); END"
resume asleep; ck "failed write: exits non-zero" "$((rc != 0))" "1"; has "failed write: says why" "write refused"
db "DROP TRIGGER refuse_wish"
resume asleep; ck "suspended squad: exits 0" "$rc" "0"

echo "resume-suspended: $pass passed, $fail failed"
[ "$fail" = 0 ]
