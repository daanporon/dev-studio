#!/usr/bin/env bash
# doctor.sh — ds-doctor U2: `ds doctor` on main, on a temp state root. The CLI only files a `doctor` request; the loop's
# fulfiller (bin/loop/fulfil/doctor.ts) runs the checks in the loop's own process, so a tool missing from the LOOP's PATH
# is a fail even when the shell has it. The loop is driven tick by tick (bun, fake gh/orca/disk), never a real host.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=tests/lib/state-root.sh
. "$ROOT/tests/lib/state-root.sh"
S="$DS_STATE_ROOT"
unset ORCA_TERMINAL_HANDLE DS_LOOP_CHILD DS_WHO DS_NOW DS_BACKEND
export HOME="$S/home"
mkdir -p "$HOME"
pass=0; fail=0
ck() { if [ "$2" = "$3" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }
has() { if grep -qF -- "$3" <<<"$2"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "  FAIL: $1 — [$2] missing [$3]" >&2; fi; }
bun="$(command -v bun 2>/dev/null || true)"; [ -n "$bun" ] || bun="$HOME/.bun/bin/bun"
[ -x "$bun" ] || bun="$(dirname "$ROOT")/.bun/bin/bun"
sql() { "$bun" -e 'const { Database } = require("bun:sqlite"); const d = new Database(process.argv[1]);
  const r = d.query(process.argv[2]).all(); if (r.length) console.log(r.map((x) => Object.values(x).join("|")).join("\n"))' "$S/loop.db" "$1"; }

# The loop's PATH: git, bun and fake gh/orca, with or without jq. The shell's PATH (the CLI's) always has jq.
LP="$S/looppath"; mkdir -p "$LP"
ln -s "$(command -v git)" "$LP/git"; ln -s "$bun" "$LP/bun"
for t in gh orca; do printf '#!/bin/sh\nexit 0\n' > "$LP/$t"; chmod +x "$LP/$t"; done
JQ="$(command -v jq)"

# The loop answers one request: wait for the CLI's request, then tick once with PATH=$1.
answer() {
  local before; before="$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor'")"
  for _ in $(seq 100); do [ "$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor'")" -gt "$before" ] && break; sleep 0.1; done
  PATH="$1" "$bun" -e '
    const root = process.argv[1];
    const { open } = await import(root + "/bin/loop/core/store.ts");
    const { LoopActuator } = await import(root + "/bin/loop/core/actuator.ts");
    const { Loop } = await import(root + "/bin/loop/core/tick.ts");
    const { FakeBackend } = await import(root + "/bin/loop/fakes/orca.ts");
    const { doctor } = await import(root + "/bin/loop/fulfil/doctor.ts");
    const { defaultDeps } = await import(root + "/bin/lib/host-checks.ts");
    const s = open(process.env.DS_STATE_ROOT);
    const deps = { ...defaultDeps(), run: async () => ({ rc: 0, out: "Logged in", err: "" }), disks: () => [{ path: "/", total_kb: 100, free_kb: 60 }] };
    const f = doctor({ deps, roots: [] });
    const act = new LoopActuator({ orca: new FakeBackend(), fulfillers: [f] });
    const loop = new Loop(s, { observers: [], reconcilers: [f] }, act, { projects: () => [] });
    const at = Math.floor(Date.now() / 1000);
    loop.boot(at); await loop.tick(at + 1); await act.drain(); s.close();' "$ROOT"
}
doctor_cli() { rc=0; out="$("$ROOT/bin/ds" doctor "$@" 2>&1)" || rc=$?; }

"$ROOT/bin/ds" health >/dev/null     # makes loop.db
# No loop: the CLI says so and files nothing.
doctor_cli --wait 2;                 ck "no loop: exit 1" "$rc" "1"; has "no loop" "$out" "the loop has never run here"
ck "no loop: nothing filed" "$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor'")" "0"

now="$(date +%s)"
sql "INSERT INTO health (id, pid, started_at, tick_at, progress_at) VALUES (1, 1, $now, $now, $now)"

# jq is in the shell but not on the loop's PATH.
( doctor_cli --wait 30; echo "$rc" > "$S/rc1"; echo "$out" > "$S/out1" ) &
cli=$!
answer "$LP"
wait "$cli"
ck "jq off the loop's PATH: exit 1" "$(cat "$S/rc1")" "1"
has "jq off the loop's PATH" "$(cat "$S/out1")" "tools fail jq"
has "the fix is printed" "$(cat "$S/out1")" "fix: install jq"
has "one block, host local" "$(cat "$S/out1")" "local"
ck "the shell still has jq" "$(PATH="$(dirname "$JQ"):$PATH" command -v jq >/dev/null && echo yes)" "yes"

# jq on the loop's PATH: every check passes.
ln -s "$JQ" "$LP/jq"
( doctor_cli --wait 30; echo "$rc" > "$S/rc2"; echo "$out" > "$S/out2" ) &
cli=$!
answer "$LP"
wait "$cli"
ck "all pass: exit 0" "$(cat "$S/rc2")" "0"
has "tools pass" "$(cat "$S/out2")" "tools pass"
ck "two requests, both done" "$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor' AND done_at IS NOT NULL")" "2"

# --json prints the result's hosts; a second ds doctor while one is open joins it.
( doctor_cli --json --wait 30; echo "$rc" > "$S/rc3"; echo "$out" > "$S/out3" ) &
c1=$!
( doctor_cli --wait 30; echo "$rc" > "$S/rc4" ) &
c2=$!
answer "$LP"
wait "$c1" "$c2"
ck "json: exit 0" "$(cat "$S/rc3")" "0"
ck "json: host local" "$(jq -r '.hosts[0].host' "$S/out3")" "local"
ck "joined: one request for both" "$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor'")" "3"

echo "doctor: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
