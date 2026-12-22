#!/usr/bin/env bash
# unit-picture.sh — a Builder attaches pictures of a visible change to its unit; the board shows
# them in the unit's details.
#
#   unit-picture.sh <state> <unit> <file>...
#
# Run in the Builder's worktree with files it already made: 1 to 6 png, jpg or webp files of at
# most 2 MB each, inside that worktree and not symlinks. Every accepted call replaces the unit's
# whole earlier set; a refused call changes nothing. They stay on this host, under
# state/<project>/pages/<topic>/pictures/<unit>/, never go to GitHub, and no merge waits for them.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
exec env DS_ROOT="$ROOT" "$ROOT/bin/ds" unit-picture-ts "$@"
