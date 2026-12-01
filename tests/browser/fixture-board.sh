#!/usr/bin/env bash
# fixture-board.sh <port> — serves the tests/lib/board-setup.sh fixture board on 127.0.0.1:<port> until it is killed.
# Used by board-phone.ts; never touches the live state (temp DS_STATE_ROOT).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BASH_ARGV0="$ROOT/tests/fixture-board.sh"   # board-setup.sh finds ROOT from $0 (it expects a script in tests/)
# shellcheck source=tests/lib/state-root.sh
. "$ROOT/tests/lib/state-root.sh"
# shellcheck source=tests/lib/board-setup.sh
. "$ROOT/tests/lib/board-setup.sh"
# Events for the event-log view: the seed is JSON, so add a few rows (one long sentence) before the db is made.
python3 - "$SEED" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
# Screen tails (chat-key-buttons U1): the tester is idle with an ordinary screen, the platform builder works with a numbered menu on its screen.
w = {x[0]: x for x in d["workers"]}
w["wtTe"] = ["wtTe", "waiting", "ds-tester", None, None, None, None, None, None, "● Done.\n\n> "]
w["wtBp"] = ["wtBp", "working", "ds-bp", None, None, None, None, None, None, " Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again\n   3. No, and tell Claude what to do differently (esc)\n"]
# A long unit-named builder (mobile-chat-close-hidden U1) with a live screen: its name must never push the chat's ✕ off a phone.
w["wtLong"] = ["wtLong", "working", "ds-long", None, None, None, None, None, None, " compiling\n"]
d["workers"] = list(w.values())
d["worktrees"].append(["wtLong", None])
d["events"] = [{"ago": 60 * i, "squad": "manual-testing", "kind": k} for i, k in enumerate(["unit_dispatched", "pr_opened", "merge_waiting_on_a_long_named_reconciler_check", "member_started"])]
json.dump(d, open(sys.argv[1], "w"))
PY
python3 - "$SD/manual-testing.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d["worktrees"].append("wtLong")
d["members"].append({"role": "builder", "suffix": "u51-compliance-manager-scope", "wt": "wtLong", "owns": [], "for": ""})
json.dump(d, open(sys.argv[1], "w"))
PY
# mobile-layout-fixes U1: a finished squad and one with a long topic, both sorting after manual-testing, so the first squad row keeps its units, crew and plans.
python3 - "$SD" <<'PY'
import json, sys
d = json.load(open(sys.argv[1] + "/manual-testing.json"))
base = {k: d[k] for k in ("run_id", "task_id", "type", "autonomy", "repo")}
for topic, status, q in (("zz-finished-squad", "done", []), ("zz-orca-accounts-display-and-a-long-topic", "running", [{"id": "q9", "asker": "lead", "blocking": False, "question": "a question for the long-named squad", "since": "2026-10-08T07:00:00Z"}])):
    json.dump({**base, "status": status, "worktrees": [], "members": [], "units": [], "waiting_on_you": q}, open(f"{sys.argv[1]}/{topic}.json", "w"))
PY
mkdb "$LBL"
DS_STATE_ROOT="$DBR" DS_BIND=127.0.0.1 BACKEND="$TMP/fakeb" "$ROOT/bin/board/board.sh" "$LBL" --serve-fg "$1" &
pid=$!
trap 'kill "$pid" 2>/dev/null; rm -rf "$DS_STATE_ROOT/$LBL" "$TMP" "${DS_STATE_PARENT:-}"' EXIT TERM INT
wait "$pid"
