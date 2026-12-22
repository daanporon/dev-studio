#!/usr/bin/env bash
# Lint + self-test: a test script opens a database file only through tests/lib/open-db.ts.
#
# A plain open has no busy wait, so a test fails with SQLITE_BUSY whenever the loop, the board or
# another of its own helpers holds a lock for a moment. The helper sets the 5 s wait. A test that
# needs a plain open on purpose says why on that line, in a JavaScript comment:
#   /* open-db: plain: <reason> */
# An in-memory database (":memory:") has nothing to wait for and stays as it is.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export OPEN_DB="$ROOT/tests/lib/open-db.ts"
# shellcheck source=tests/lib.sh
. "$ROOT/tests/lib.sh"
pass=0; fail=0
ok()  { pass=$((pass+1)); }
bad() { fail=$((fail+1)); echo "  FAIL: $*" >&2; }

# lint <dir>: print every plain open of a file in <dir>/**/*.sh; exit 0 when there are none.
lint() {
  local out
  out="$(find "$1" -name '*.sh' -type f -print0 | sort -z | xargs -0 awk '
    /^[[:space:]]*#/ { next }
    /open-db: plain: *[A-Za-z0-9]/ { next }
    {
      line = $0
      gsub(/new[[:space:]]+Database[[:space:]]*\([[:space:]]*\\?["\047]:memory:\\?["\047]/, "", line)
      if (line ~ /new[[:space:]]+Database[[:space:]]*\(/ || line ~ /new[[:space:]]*\(.*\.Database[[:space:]]*\)/)
        print FILENAME ":" FNR ": " substr($0, 1, 160)
    }')"
  [ -z "$out" ] || { printf '%s\n' "$out"; return 1; }
}

# 1. the repo's test scripts are clean
if out="$(lint "$ROOT/tests")"; then ok
else bad "plain open of a database file: use openDb from tests/lib/open-db.ts (const { openDb } = require(process.env.OPEN_DB)):"$'\n'"$out"; fi

# 2. the lint refuses planted offenders, naming file and line, and passes what may stay
T="$(mktemp -d)"; HPID=""
trap 'stop_own "$HPID"; rm -rf "$T"' EXIT
N='new Data''base'   # built here so this script is not its own offender
planted() { # planted <want: refuse|pass> <name> <line>
  local d="$T/$2"; mkdir -p "$d/lib"; printf '%s\n' "$3" > "$d/lib/x.sh"
  local out rc=0; out="$(lint "$d")" || rc=$?
  case "$1:$rc" in
    refuse:1) case "$out" in *"$d/lib/x.sh:1:"*) ok ;; *) bad "$2: no file:line in: $out" ;; esac ;;
    pass:0) ok ;;
    *) bad "$2: want $1, lint exit $rc: $out" ;;
  esac
}
planted refuse file     "bun -e 'const d = $N(process.argv[1]);'"
planted refuse readonly "const d = $N(path, { readonly: true });"
planted refuse required "bun -e 'const d = new (require(\"bun:sqlite\").Data""base)(p);'"
planted refuse mixed    "const m = $N(\":memory:\"), d = $N(p);"
planted refuse noreason "const d = $N(p); /* open-db: plain: */"
planted pass   memory   "const d = $N(\":memory:\");"
planted pass   marked   "const d = $N(p); /* open-db: plain: this case wants the busy error */"
planted pass   helper   "const d = openDb(p);"

# 3. under a lock held by another process a plain open fails busy and the helper's open succeeds.
# The holder keeps the lock until the probe says it is about to use the helper, then 1 s more.
cat > "$T/hold.ts" <<'TS'
const { openDb } = require(process.env.OPEN_DB!);
const { existsSync, writeFileSync } = require("fs");
const [db, held, go] = process.argv.slice(2);
const d = openDb(db);
d.run("BEGIN EXCLUSIVE");
writeFileSync(held, "");
for (const end = Date.now() + 30000; !existsSync(go) && Date.now() < end; ) Bun.sleepSync(10);
Bun.sleepSync(1000);
d.run("COMMIT");
TS
cat > "$T/probe.ts" <<'TS'
const { Database } = require("bun:sqlite");
const { openDb } = require(process.env.OPEN_DB!);
const { writeFileSync } = require("fs");
const [db, go, mode] = process.argv.slice(2);
const sql = mode === "read" ? "SELECT COUNT(*) FROM t" : "INSERT INTO t VALUES (1)";
const opts = mode === "read" ? { readonly: true } : undefined;
let plain = "ok";
try { new Database(db, opts).query(sql).all(); } /* open-db: plain: shows the error the helper prevents */
catch (e) { plain = (e as { code?: string }).code ?? String(e); }
writeFileSync(go, "");
const start = Date.now();
openDb(db, opts).query(sql).all();
console.log(`${plain} helper-ok ${Date.now() - start >= 500 ? "waited" : "no-wait"}`);
TS
bun -e 'const { openDb } = require(process.env.OPEN_DB); openDb(process.argv[1]).run("CREATE TABLE t (x INTEGER)");' "$T/l.db"
for mode in read write; do
  bun "$T/hold.ts" "$T/l.db" "$T/held-$mode" "$T/go-$mode" & HPID=$!
  for _ in $(seq 1 600); do [ -f "$T/held-$mode" ] && break; sleep 0.05; done
  got="$(bun "$T/probe.ts" "$T/l.db" "$T/go-$mode" "$mode" 2>&1)"
  if [ "$got" = "SQLITE_BUSY helper-ok waited" ]; then ok; else bad "locked $mode: got [$got]"; fi
  wait "$HPID" || bad "locked $mode: the lock holder failed"; HPID=""
done

echo "open-db: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
