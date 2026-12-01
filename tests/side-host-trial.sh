#!/usr/bin/env bash
# side-host-trial.sh test — bin/host/side-host-trial.sh refuses on a side host (side-loop-host U32): a loop.db with a
# side_link row (a joined side host) fails the preflight; main's, with none, gets past it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
BUN="$(command -v bun || echo "$HOME/.bun/bin/bun")"
[ -x "$BUN" ] || { echo "skip: no bun"; exit 0; }
unset DS_ROOT DS_MEMBER DS_GEN DS_WT DS_MAIN_URL
# shellcheck source=tests/lib/state-root.sh
. "$ROOT/tests/lib/state-root.sh"
fails=0
ok() { echo "ok: $1"; }
bad() { echo "FAIL: $1" >&2; fails=$((fails + 1)); }

"$BUN" -e 'const { open } = await import(process.argv[1] + "/bin/loop/core/store.ts"); open(process.argv[2]).db.close();' -- "$ROOT" "$DS_STATE_ROOT"

# main: no side_link row. The join wait ends at once, so the run stops at join, past the preflight.
rc=0; out="$(DS_TRIAL_TIMEOUT_S=1 DS_TRIAL_POLL_S=1 "$ROOT/bin/host/side-host-trial.sh" trial-host </dev/null 2>&1)" || rc=$?
[ "$rc" -ne 0 ] || bad "main: the trial cannot pass with no host"
case "$out" in *"this is a side host"*) bad "main was refused as a side host: $out" ;; *) ok "main gets past the preflight" ;; esac

# a side host: a side_link row
"$BUN" -e 'const { open } = await import(process.argv[1] + "/bin/loop/core/store.ts"); const s = open(process.argv[2]); s.db.run("INSERT INTO side_link (id, state) VALUES (1, \x27up\x27)"); s.db.close();' -- "$ROOT" "$DS_STATE_ROOT"
rc=0; out="$(DS_TRIAL_TIMEOUT_S=1 DS_TRIAL_POLL_S=1 "$ROOT/bin/host/side-host-trial.sh" trial-host </dev/null 2>&1)" || rc=$?
[ "$rc" -ne 0 ] || bad "side host: the trial must exit non-zero"
case "$out" in *"this is a side host"*) ok "a side host is refused" ;; *) bad "side host: no refusal in: $out" ;; esac

[ "$fails" -eq 0 ] || exit 1
echo "side-host-trial: all passed"
