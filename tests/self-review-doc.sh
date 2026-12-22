#!/usr/bin/env bash
# self-review-doc.sh — the self-review recipe (conventions/self-review.md) names only commands and paths
# that exist: `~/.dev-studio/` maps to this repo's root (a `~/.dev-studio/state/` path is host state), each
# `bin/ds` command and subcommand is in `bin/ds help`, each squad-state.sh subcommand is in its usage, and
# `bin/ds review-input --help` exits 0. It also holds the two lines that lead a Thinker to the recipe.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=tests/lib/state-root.sh
. "$ROOT/tests/lib/state-root.sh"
DOC="$ROOT/conventions/self-review.md"
pass=0; fail=0
ok() { echo "ok   $1"; pass=$((pass + 1)); }
bad() { echo "FAIL $1"; fail=$((fail + 1)); }
has() { if grep -qF -- "$2" "$ROOT/$1"; then ok "$1: $2"; else bad "$1 lacks: $2"; fi; }

[ -f "$DOC" ] || { echo "FAIL no $DOC"; exit 1; }

# Every dev-studio script is named as the host copy.
if bare="$(grep -nE '(^|[^/[:alnum:]_.-])bin/' "$DOC")"; then bad "repo-relative bin/ path: $bare"; else ok "no repo-relative bin/ path"; fi

# shellcheck disable=SC2088 # the tilde is text in the doc
paths="$(grep -oE '~/\.dev-studio/[A-Za-z0-9_./-]+' "$DOC" | sed 's/[./]*$//' | sort -u)"
[ -n "$paths" ] || bad "the recipe names no ~/.dev-studio/ path"
while IFS= read -r p; do
  rel="${p#*.dev-studio/}"
  case "$rel" in
    "" | state | state/*) continue ;;
    bin/*) if [ -x "$ROOT/$rel" ]; then ok "runs: $rel"; else bad "not an executable: $rel"; fi ;;
    *) if [ -e "$ROOT/$rel" ]; then ok "exists: $rel"; else bad "missing: $rel"; fi ;;
  esac
done <<<"$paths"

help="$("$ROOT/bin/ds" help 2>&1)"
# shellcheck disable=SC2088 # the tilde is text in the doc
cmds="$(grep -oE '~/\.dev-studio/bin/ds [a-z][a-z-]*( [a-z][a-z-]*)?' "$DOC" | sed 's/^.*bin\/ds //' | sort -u)"
[ -n "$cmds" ] || bad "the recipe names no bin/ds command"
while read -r cmd sub; do
  line="$(grep -E "^  $cmd — " <<<"$help" || true)"
  if [ -z "$line" ]; then bad "no such command: ds $cmd"; continue; fi
  if [ -z "$sub" ] || grep -qE "(— |\| )$sub " <<<"$line"; then ok "ds $cmd $sub"; else bad "ds $cmd has no subcommand $sub"; fi
done <<<"$cmds"

usage="$("$ROOT/bin/role/squad-state.sh" 2>&1 || true)"
while IFS= read -r sub; do
  if grep -qE "^  $sub( |$)" <<<"$usage"; then ok "squad-state.sh $sub"; else bad "squad-state.sh has no command $sub"; fi
done < <(grep -oE 'squad-state\.sh <state> [a-z-]+' "$DOC" | awk '{print $3}' | sort -u)

if out="$("$ROOT/bin/ds" review-input --help 2>&1)"; then ok "bin/ds review-input --help exits 0"; else bad "bin/ds review-input --help: $out"; fi
for flag in --scope --since --until; do
  if grep -qF -- "$flag" <<<"$out"; then ok "review-input takes $flag"; else bad "review-input has no $flag"; fi
done
triage="$("$ROOT/bin/ds" feedback --help 2>&1 || true)"
while IFS= read -r verdict; do
  if grep -qE "triage .*--as [a-z|-]*\b$verdict\b" <<<"$triage"; then ok "triage verdict $verdict"; else bad "ds feedback triage takes no --as $verdict"; fi
done < <(grep -oE -- '--as [a-z-]+' "$DOC" | awk '{print $2}' | sort -u)

# The round's framing (bin/loop/squad/self-review.ts) names the recipe and a part of it by kind.
has conventions/self-review.md "## A dev-studio round"
has conventions/self-review.md "## A project round"
has conventions/self-review.md "direction-review"
has conventions/self-review.md "Fixes in the window"
has conventions/self-review.md "**what would end it**"
has conventions/self-review.md "must fail on a real past case"
has conventions/self-review.md "A kind seen in three or more PRs is a theme"
# The dev-studio round's wider scope.
has conventions/self-review.md "end with work worth building"
has conventions/self-review.md "**the program**, **how it is used**, **this repo**"
has conventions/self-review.md "Items that save steering or many tokens come first"
has conventions/self-review.md "which count the next round should see go down"
has conventions/self-review.md "\"Landed\" alone is not an answer"
has conventions/self-review.md "**No previous round in the facts:**"
has conventions/self-review.md "a quarter or more against the window before"
has conventions/self-review.md "where did the operator have to step in?"
has conventions/self-review.md "3 chats, or from 1 when work stood still"
has conventions/self-review.md "gh issue list --state open --limit 200"
has conventions/self-review.md "**No steering or token facts:**"
has docs/USAGE.md "not dev-studio under Self-review"
has conventions/self-review.md "those from other machines apart"
has conventions/self-review.md "never comments on, labels or closes an issue"
has conventions/self-review.md "Board chats are private too"
# A project round that got the host-wide facts.
has conventions/self-review.md "### When this project checks dev-studio"
has conventions/self-review.md "**at most five notes**"
has conventions/self-review.md "Never plan or propose a dev-studio fix"
has docs/USAGE.md "reads the board chats"
has docs/USAGE.md "Let only one machine propose the fixes"
# The facts' headings the recipe sends the Thinker to.
for h in "What reviews found" "Where the operator steered" "Merged into dev-studio" "Feedback posted from this host"; do
  has conventions/self-review.md "\"$h\""
  if grep -qF -- "$h" "$ROOT/bin/commands/review-input.ts" "$ROOT/bin/loop/squad/review-steering.ts" "$ROOT/bin/loop/squad/review-found.ts"; then ok "review-input prints $h"; else bad "review-input prints no $h"; fi
done
has roles/thinker.md "A framing that names \`conventions/self-review.md\` is an **investigate** start"
has AGENTS.md "bin/ds review-input <label>"
has docs/USAGE.md "(../conventions/self-review.md)"

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
