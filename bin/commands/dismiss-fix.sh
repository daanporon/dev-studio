#!/usr/bin/env bash
# dismiss-fix.sh <project> <topic> <proposal-id> [--why "<text>"] [--no-tell]
#
# The operator's "not now" on a fix squad a testing squad's Thinker proposed: the proposal is marked
# dismissed (it leaves the board's Proposed squads box and the Needs you list), its approval question is
# resolved, and the proposing squad's Lead is told not to propose it again. Approving it later still spawns it
# (approve-fix.sh), and `squad-state.sh <state> set-proposal-status <id> proposed` restores it.
# --no-tell sends no message: the board's fulfiller (fulfil/proposal-dismiss.ts) writes it itself.
set -euo pipefail
# The work runs in TypeScript (bin/commands/dismiss-fix-ts.ts); this path stays for its callers.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
exec env DS_ROOT="$ROOT" "$ROOT/bin/ds" dismiss-fix-ts "$@"
