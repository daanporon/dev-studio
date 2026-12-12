#!/usr/bin/env bash
# compact-reread-hook.sh <role> — the SessionStart hook (matcher `compact`) armed beside the picker hooks: right after
# Claude compacts this session's context it tells the agent to re-read its instructions and forgets this worktree's
# watch.sh "unchanged" mark, so the next tick says `INSTRUCTIONS: changed (context compacted)`. Always exits 0.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
exec env DS_ROOT="$ROOT" "$ROOT/bin/ds" compact-reread-hook-ts "$@"
