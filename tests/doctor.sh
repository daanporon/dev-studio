#!/usr/bin/env bash
# doctor.sh — ds-doctor U2: `ds doctor` on main, on a temp state root. The CLI only files a `doctor` request; the loop's
# fulfiller (bin/loop/fulfil/doctor.ts) runs the checks in the loop's own process, so a tool missing from the LOOP's PATH
# is a fail even when the shell has it. The loop is driven tick by tick (bun, fake gh/orca/disk), never a real host.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export OPEN_DB="$ROOT/tests/lib/open-db.ts"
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
sql() { "$bun" -e 'const { openDb } = require(process.env.OPEN_DB); const d = openDb(process.argv[1]);
  const r = d.query(process.argv[2]).all(); if (r.length) console.log(r.map((x) => Object.values(x).join("|")).join("\n"))' "${SQLDB:-$S/loop.db}" "$1"; }

# The loop's PATH: git, bun and fake gh/orca, with or without jq. The shell's PATH (the CLI's) always has jq.
LP="$S/looppath"; mkdir -p "$LP"
ln -s "$(command -v git)" "$LP/git"; ln -s "$bun" "$LP/bun"
for t in gh orca crontab; do printf '#!/bin/sh\nexit 0\n' > "$LP/$t"; chmod +x "$LP/$t"; done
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
    const { bunRun, defaultDeps } = await import(root + "/bin/lib/host-checks.ts");
    const s = open(process.env.DS_STATE_ROOT);
    const deps = { ...defaultDeps(), run: async (cmd, o) => cmd[1] === "--version" ? bunRun(cmd, o) : { rc: 0, out: process.env.GH_OUT ?? "Logged in", err: "" }, disks: () => [{ path: "/", total_kb: 100, free_kb: 60 }] };
    const f = doctor({ deps, roots: [] });
    const act = new LoopActuator({ orca: new FakeBackend(), fulfillers: [f] });
    const loop = new Loop(s, { observers: [], reconcilers: [f] }, act, { projects: () => [] });
    const at = Math.floor(Date.now() / 1000);
    loop.boot(at); await loop.tick(at + 1); await act.drain(); s.close();' "$ROOT"
  sql "UPDATE health SET pid = $$" >/dev/null   # the loop above was one tick of a process that has exited; this shell stands in for the running loop
}
doctor_cli() { rc=0; out="$("$ROOT/bin/ds" doctor "$@" 2>&1)" || rc=$?; }

"$ROOT/bin/ds" health >/dev/null     # makes loop.db
# No loop: the CLI says so and files nothing.
doctor_cli --wait 2;                 ck "no loop: exit 1" "$rc" "1"; has "no loop" "$out" "the loop has never run here"
ck "no loop: nothing filed" "$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor'")" "0"

now="$(date +%s)"
sql "INSERT INTO health (id, pid, started_at, tick_at, progress_at) VALUES (1, $$, $now, $now, $now)"

# jq is in the shell but not on the loop's PATH.
( doctor_cli --wait 30; echo "$rc" > "$S/rc1"; echo "$out" > "$S/out1" ) &
cli=$!
answer "$LP"
wait "$cli"
ck "jq off the loop's PATH: exit 1" "$(cat "$S/rc1")" "1"
has "jq off the loop's PATH" "$(cat "$S/out1")" "FAIL  tools"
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
has "tools pass" "$(cat "$S/out2")" "pass  tools"
ck "two requests, both done" "$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor' AND done_at IS NOT NULL")" "2"

# A main host without crontab fails: the loop's watchdog runs from it.
mv "$LP/crontab" "$S/crontab.off"
( doctor_cli --wait 30; echo "$rc" > "$S/rc7"; echo "$out" > "$S/out7" ) &
cli=$!
answer "$LP"
wait "$cli"
ck "no crontab: exit 1" "$(cat "$S/rc7")" "1"
has "no crontab: the fix" "$(cat "$S/out7")" "fix: install cron: the required loop watchdog runs from it"
mv "$S/crontab.off" "$LP/crontab"

# --json prints the result's hosts; a second ds doctor while one is open joins it.
( doctor_cli --json --wait 30; echo "$rc" > "$S/rc3"; echo "$out" > "$S/out3" ) &
c1=$!
( doctor_cli --wait 30; echo "$rc" > "$S/rc4" ) &
c2=$!
answer "$LP"
wait "$c1" "$c2"
ck "json: exit 0" "$(cat "$S/rc3")" "0"
ck "json: host local" "$(jq -r '.hosts[0].host' "$S/out3")" "local"
ck "joined: one request for both" "$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor'")" "4"

# m2 — a loop that was stopped just now (its health row is fresh, its pid gone) is reported at once, not after 12 ticks.
sleep 0 & dead=$!; wait "$dead"
sql "UPDATE health SET pid = $dead" >/dev/null
t0=$SECONDS; doctor_cli --wait 30; took=$((SECONDS - t0))
ck "stopped loop: exit 1" "$rc" "1"; has "stopped loop: says so" "$out" "the loop is not running"
if [ "$took" -lt 5 ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "  FAIL: stopped loop answered in ${took}s" >&2; fi
ck "stopped loop: nothing filed" "$(sql "SELECT COUNT(*) FROM requests WHERE kind = 'doctor' AND done_at IS NULL")" "0"
sql "UPDATE health SET pid = $$" >/dev/null

# A main host whose only project is on herdr, with no orca on the loop's PATH: a herdr backend row, no orca row.
NO="$S/looppath-noorca"; mkdir -p "$NO"
for t in git bun gh jq crontab; do ln -s "$LP/$t" "$NO/$t"; done
printf '#!/bin/sh\necho herdr 0.8.0\n' > "$NO/herdr"; chmod +x "$NO/herdr"
export XDG_DATA_HOME="$S/data"   # no pinned herdr install but the one made below
sql "INSERT INTO projects (label, doc, observed_at) VALUES ('zzherd', '{\"studio_backend\":\"herdr\"}', 1)"
( doctor_cli --wait 30; echo "$rc" > "$S/rc5"; echo "$out" > "$S/out5" ) &
cli=$!
answer "$NO"
wait "$cli"
ck "another herdr: exit 1" "$(cat "$S/rc5")" "1"
has "another herdr: names both versions" "$(cat "$S/out5")" "herdr 0.8.0 at $NO/herdr, dev-studio needs 0.9.5"
has "another herdr: the install fix" "$(cat "$S/out5")" "fix: bun bin/backend/herdr.ts install"
ck "herdr only: no orca row" "$(grep -cE 'orca (answers|is not|status|gave)' "$S/out5" || true)" "0"
mkdir -p "$S/data/dev-studio/herdr/0.9.5"; cp "$NO/herdr" "$S/data/dev-studio/herdr/0.9.5/herdr"
( doctor_cli --wait 30; echo "$rc" > "$S/rc6"; echo "$out" > "$S/out6" ) &
cli=$!
answer "$NO"
wait "$cli"
ck "pinned herdr: exit 0" "$(cat "$S/rc6")" "0"
has "pinned herdr: the row passes" "$(cat "$S/out6")" "herdr 0.9.5 (the pinned release)"
sql "DELETE FROM projects WHERE label = 'zzherd'"

# U3 — main with an accepted side host whose link is down: one block for it, `link down`, and the command still answers.
sql "INSERT INTO hosts (name, status, requested_at, public_key, fingerprint, last_seen_at, unreachable_since) VALUES ('mac', 'accepted', $now, 'k', 'f', $now, $now)"
( doctor_cli --wait 30; echo "$rc" > "$S/rc5"; echo "$out" > "$S/out5" ) &
cli=$!
answer "$LP"
wait "$cli"
ck "side down: exit 0" "$(cat "$S/rc5")" "0"
has "side down: its block" "$(cat "$S/out5")" "mac"
has "side down: link down" "$(cat "$S/out5")" "WARN  link"
has "side down: the fix" "$(cat "$S/out5")" "fix: if it should be online"
has "side down: main's block is still there" "$(cat "$S/out5")" "pass  tools"

# U4 — `--host local`: main's own block only, the side host is not asked.
( doctor_cli --host local --wait 30; echo "$rc" > "$S/rc6"; echo "$out" > "$S/out6" ) &
cli=$!
answer "$LP"
wait "$cli"
ck "--host local: exit 0" "$(cat "$S/rc6")" "0"
has "--host local: main's block" "$(cat "$S/out6")" "pass  tools"
if grep -qF "mac" "$S/out6"; then fail=$((fail + 1)); echo "  FAIL: --host local must not show the side host" >&2; else pass=$((pass + 1)); fi
doctor_cli --host mac --wait 2; ck "--host other: usage error" "$rc" "2"

# U3 — `ds doctor` on a side host: a root `ds join` made. Its own loop answers with its checks and its link; a gh login
# in the keyring fails there. The link is up, then main stops.
S2="$S/side"; mkdir -p "$S2/link"
export DS_STATE_ROOT="$S2" SQLDB="$S2/loop.db"
printf '{"main":"ws://127.0.0.1:1","name":"mac"}\n' > "$S2/link/host.json"
printf '{"state":"up","why":"","main":"ws://127.0.0.1:1","at":%s,"pid":1}\n' "$now" > "$S2/link/status.json"
"$ROOT/bin/ds" health >/dev/null
sql "INSERT INTO health (id, pid, started_at, tick_at, progress_at) VALUES (1, 1, $now, $now, $now)"
ln -sf "$(command -v crontab 2>/dev/null || echo /bin/true)" "$LP/crontab"; ln -sf "$(command -v tmux 2>/dev/null || echo /bin/true)" "$LP/tmux"
( GH_OUT="Logged in to github.com account me (keyring)" doctor_cli --wait 30; echo "$rc" > "$S/rc6"; echo "$out" > "$S/out6" ) &
cli=$!
GH_OUT="Logged in to github.com account me (keyring)" answer "$LP"
wait "$cli"
has "side root: its own block" "$(cat "$S/out6")" "mac"
has "side root: github login fail" "$(cat "$S/out6")" "FAIL  github login"
has "side root: the keyring fix" "$(cat "$S/out6")" "--insecure-storage"
has "side root: link pass" "$(cat "$S/out6")" "pass  link"
printf '{"state":"down","why":"main is gone","main":"ws://127.0.0.1:1","at":%s,"pid":1}\n' "$now" > "$S2/link/status.json"
( doctor_cli --wait 30; echo "$rc" > "$S/rc7"; echo "$out" > "$S/out7" ) &
cli=$!
answer "$LP"
wait "$cli"
has "main stopped: link fail" "$(cat "$S/out7")" "FAIL  link"
has "main stopped: why" "$(cat "$S/out7")" "main is gone"
ck "main stopped: exit 1" "$(cat "$S/rc7")" "1"

echo "doctor: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
