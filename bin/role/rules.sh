#!/usr/bin/env bash
# rules.sh — print the project rules files a role reads (conventions/project-rules.md).
#
#   rules.sh <project> <role> [print]    state/<label>/rules/AGENTS.md, then rules/<role>.md
#
# A worker on a side host cannot read main's files: there bin/ds forwards the call to main.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
exec env DS_ROOT="$ROOT" "$ROOT/bin/ds" rules-ts "$@"
