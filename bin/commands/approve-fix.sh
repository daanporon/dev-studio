#!/usr/bin/env bash
# approve-fix.sh <project> <topic> <proposal-id> [--autonomy checkpoints|lfg]
#
# The terminal way to start a squad another squad proposed (its state's proposed_squads[], shown on
# the board with its briefing). Reads the proposal and SPAWNS that squad independently (its own run)
# with the proposal's type, start and autonomy (--autonomy wins), marks the proposal spawned, answers
# its questions and tells the proposing squad's Lead. Run it from the Studio; spawn-squad writes the
# wish and the loop starts it.
set -euo pipefail
# U263: the work runs in TypeScript (bin/commands/approve-fix-ts.ts); this path stays for its callers.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
exec env DS_ROOT="$ROOT" "$ROOT/bin/ds" approve-fix-ts "$@"
