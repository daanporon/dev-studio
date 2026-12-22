#!/usr/bin/env bash
# board-serve-run.sh — the Run half of board-serve.sh (split by U17): the event log names a dispatch id by the
# member whose worktree holds it (observed_workers), or held it (the dispatches history, U2). It goes with the
# Run code in U18 (docs/backends/tests-to-delete.txt).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
. "$ROOT/tests/lib/state-root.sh"  # temp DS_STATE_ROOT: no write to the live state (U253)
# shellcheck source=tests/lib/board-setup.sh
. "$ROOT/tests/lib/board-setup.sh"

# A port block below Linux's ephemeral range that nothing listens on yet (as board-serve.sh picks one).
busy() { local p; for p in $(seq "$1" $(($1 + 2))); do (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null && return 0; done; return 1; }
PORT=$(( 20000 + ($$ + 6007) % 12000 ))
while busy "$PORT"; do PORT=$(( 20000 + (PORT - 20000 + 3) % 12000 )); done
mkdb "$LBL"
DS_STATE_ROOT="$DBR" DS_BIND=127.0.0.1 BACKEND="$TMP/fakeb" "$ROOT/bin/board/board.sh" "$LBL" --serve-fg "$PORT" >"$TMP/serve.log" 2>&1 &
SPID=$!
for _ in $(seq 1 300); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.2; done
EV="http://127.0.0.1:$PORT/api/events"

# Squad sq: a Builder's add-member, two requests naming a dispatch, and the dispatch its worktree holds.
WTX="0a1b2c3d-0000-4000-8000-00000000d3a0::/x/ds-$LBL-builder-u8-x-sq"
printf '%s\n' 'const { openDb } = require(process.env.OPEN_DB);' \
  'const [, , path, project, wt] = process.argv, d = openDb(path), at = Math.floor(Date.now() / 1000);' \
  'const ev = (kind, payload) => d.run("INSERT INTO events (at, project, squad, member, kind, payload) VALUES (?, ?, ?, ?, ?, ?)", [at, project, "sq", null, kind, JSON.stringify(payload)]);' \
  'ev("squad_state", { cmd: "add-member", args: ["builder", "u8-x", wt, "--owns", "U8"] });' \
  'ev("request_done", { id: 90, kind: "send-role", result: { ok: false, error: "send-worker: no answer from dispatch:ctx_aaaaaaaaaaaa" } });' \
  'ev("request_done", { id: 91, kind: "send-role", result: { ok: true, out: "send-worker: delivered to dispatch:ctx_bbbbbbbbbbbb (msg_1)" } });' \
  'd.run("INSERT INTO observed_workers (project, wt, dispatch_id, observed_at) VALUES (?, ?, ?, ?)", [project, wt, "ctx_aaaaaaaaaaaa", at]);' > "$TMP/evseed.ts"
bun "$TMP/evseed.ts" "$DBR/loop.db" "$LBL" "$WTX"
curl -s "$EV?limit=8&squad=sq" > "$TMP/evn.json"
jt "events: names name the dispatch the loop places, not the other" "$TMP/evn.json" \
  '.names.ctx_aaaaaaaaaaaa == "builder-u8-x" and (.names | has("ctx_bbbbbbbbbbbb") | not)'
named="$(bun -e 'const fs = require("fs"), h = fs.readFileSync(process.argv[1], "utf8"), cut = (n, end) => { const i = h.indexOf(n); return h.slice(i, h.indexOf(end, i) + end.length); };
  const [evSentence, named, evNamed] = new Function("hhmmss", cut("function evSentence(", "\n}\n") + cut("function named(", "\n}\n") + cut("const evNamed =", "\n};\n") + "return [evSentence, named, evNamed];")(() => "");
  const b = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  for (const e of b.events) console.log(e.kind + "\t" + named(evSentence(evNamed(e, b.names)), b.names));' "$ROOT/web/board.html" "$TMP/evn.json" 2>&1)"
eq "web board: a dispatch the loop places reads as its member" "$(printf '%s\n' "$named" | grep -m1 'request #90' | cut -f2)" "request #90 (send-role) failed: send-worker: no answer from builder-u8-x"
eq "web board: a dispatch it cannot place reads as an earlier dispatch" "$(printf '%s\n' "$named" | grep -m1 'request #91' | cut -f2)" "request #91 (send-role) done: send-worker: delivered to an earlier dispatch (msg_1)"
eq "web board: no row shows a dispatch id" "$(printf '%s\n' "$named" | grep -c 'ctx_' || true)" "0"

# U2: a dispatch the worktree no longer holds still names its member, from the dispatches history.
printf '%s\n' 'const { openDb } = require(process.env.OPEN_DB);' \
  'const [, , path, project, wt] = process.argv, d = openDb(path), at = Math.floor(Date.now() / 1000);' \
  'd.run("INSERT INTO dispatches (dispatch_id, project, wt, first_seen) VALUES (?, ?, ?, ?)", ["ctx_bbbbbbbbbbbb", project, wt, at]);' > "$TMP/evseed2.ts"
bun "$TMP/evseed2.ts" "$DBR/loop.db" "$LBL" "$WTX"
curl -s "$EV?limit=8&squad=sq" > "$TMP/evn2.json"
jt "events: a dispatch in the history names its member after a re-dispatch (U2)" "$TMP/evn2.json" \
  '.names.ctx_bbbbbbbbbbbb == "builder-u8-x" and .names.ctx_aaaaaaaaaaaa == "builder-u8-x"'
# U2: the history is read before the current holder, and a db without the table reads as before.
printf '%s\n' 'const { openDb } = require(process.env.OPEN_DB);' \
  'const [, , path, project] = process.argv, d = openDb(path), at = Math.floor(Date.now() / 1000);' \
  'd.run("INSERT OR REPLACE INTO dispatches (dispatch_id, project, wt, first_seen) VALUES (?, ?, ?, ?)", ["ctx_aaaaaaaaaaaa", project, "0a1b2c3d-0000-4000-8000-00000000d3a0::/x/ds-" + project + "-thinker-u9-y-sq", at]);' > "$TMP/evseed3.ts"
bun "$TMP/evseed3.ts" "$DBR/loop.db" "$LBL"
curl -s "$EV?limit=8&squad=sq" > "$TMP/evn3.json"
jt "events: the dispatches history wins over the current holder (U2)" "$TMP/evn3.json" '.names.ctx_aaaaaaaaaaaa == "thinker-u9-y-sq"'
printf '%s\n' 'const { openDb } = require(process.env.OPEN_DB);' \
  'const [, , path] = process.argv, d = openDb(path);' \
  'd.run("DROP TABLE dispatches");' > "$TMP/evseed4.ts"
bun "$TMP/evseed4.ts" "$DBR/loop.db"
curl -s "$EV?limit=8&squad=sq" > "$TMP/evn4.json"
jt "events: a db without the dispatches table names as before U2" "$TMP/evn4.json" \
  '.names.ctx_aaaaaaaaaaaa == "builder-u8-x" and (.names | has("ctx_bbbbbbbbbbbb") | not)'
stop_own "$SPID"; SPID=""

echo "board-serve-run: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
