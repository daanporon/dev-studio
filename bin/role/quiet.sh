#!/usr/bin/env bash
# quiet.sh <command…> — run a test, build or lint and print only what failed.
# The full output goes to a log in a temp folder (never the worktree); what is printed stays
# under 4,000 bytes. Exits with the command's own code.
set -uo pipefail

[ "${1:-}" = "--" ] && shift
[ $# -gt 0 ] || { echo "usage: quiet.sh <command> [args…]" >&2; exit 2; }

base="${TMPDIR:-/tmp}"
top="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -n "$top" ]; then case "$base/" in "$top"/*) base=/tmp ;; esac; fi
dir="$base/ds-quiet-$(id -u)"
# No log, no run: a command whose output is lost is worse than one that did not start.
mkdir -p "$dir" && log="$(mktemp "$dir/run.XXXXXX")" || { echo "quiet.sh: cannot write a log in $dir; nothing ran" >&2; exit 2; }

"$@" > "$log" 2>&1
rc=$?

size="$(wc -l < "$log" | tr -d ' ') lines, $(wc -c < "$log" | tr -d ' ') bytes"

# Colour codes and progress redraws would break the patterns below.
esc="$(printf '\033')"
LC_ALL=C tr -d '\000' < "$log" | LC_ALL=C sed "s/$esc\[[0-9;?]*[A-Za-z]//g; s/\r\$//; s/.*\r//" |
LC_ALL=C awk -v rc="$rc" -v log_path="$log" -v size="$size" '
function cut(s, max) {
  if (length(s) <= max) return s
  s = substr(s, 1, max)
  sub(/[\300-\377][\200-\277]*$/, "", s)   # never half a character
  return s "…"
}
# A block is one failure. kind: t = test failure, e = compiler or lint error, w = warning.
function open_block(kind, key) { close_block(); cur = kind; curkey = key; rows = 0 }
function add(s) { row[++rows] = cut(s, 240) }
# The block within max bytes, cut in the middle: the first lines name the failure and the last
# ones hold the assertion or the panic.
function squeeze(max,   i, j, head, tail, used) {
  used = 40   # the marker
  for (i = 1; i <= rows && i <= 10 && used + length(row[i]) < max / 3; i++) { head = head row[i] "\n"; used += length(row[i]) + 1 }
  for (j = rows; j >= i && rows - j < 28 && used + length(row[j]) < max; j--) { tail = row[j] "\n" tail; used += length(row[j]) + 1 }
  return head (j >= i ? "  … " (j - i + 1) " more lines in the log\n" : "") tail
}
function close_block(   i, body) {
  if (cur == "") return
  body = squeeze(2200)
  # nextest names a failed test again after its summary: keep the fuller copy.
  if (curkey != "" && (curkey in seen)) { i = seen[curkey]; if (length(body) > length(text[i])) text[i] = body }
  else { n++; kinds[n] = cur; text[n] = body; if (curkey != "") seen[curkey] = n }
  cur = ""
}
function summary(s) { sub(/^ +/, "", s); sums[++ns] = cut(s, 200) }

{ line = $0; last[NR % 40] = line; if (line ~ /[^ ]/) final = line }

# summary lines
line ~ /^ *Summary \[/ || line ~ /^test result:/ || line ~ /^Ran [0-9]+ tests? / ||
line ~ /^ *Finished / || line ~ /^error: could not compile/ || line ~ /^warning: .* generated [0-9]+ warnings?/ { summary(line) }
line ~ /^ *[0-9]+ (pass|fail|skip|todo|errors?)$/ { summary(line); if (line ~ /[1-9][0-9]* (fail|errors?)$/) red = 1 }
line ~ /^[^ ]+: [0-9]+ passed, [0-9]+ failed/ || line ~ /^ci: [0-9]+s, [0-9]+ failed/ {
  summary(line); if (line ~ /[, ][1-9][0-9]* failed/) red = 1 }
line ~ /^ *Summary \[.* [1-9][0-9]* (failed|timed out)/ || line ~ /^test result: FAILED/ { red = 1 }

# nextest
line ~ /^ +(FAIL|TIMEOUT|ABORT|LEAK-FAIL|SIG[A-Z]+) \[/ {
  key = line; sub(/^.*\] +(\([ 0-9]+\/[0-9]+\) +)?/, "", key)
  open_block("t", "nx:" key); add(line); mode = "nx"; red = 1; next }
mode == "nx" {
  if (line == "" || line ~ /^  / ) {
    if (line ~ /^ +(PASS|SLOW|LEAK|Cancelling|Summary|Canceling)[ \[]/) { close_block(); mode = "" }
    else { if (line != "" && line !~ /^ +(running [0-9]+ tests?|failures:)$/) add(line); next }
  } else { close_block(); mode = "" }
}

# bun: the error and its code frame come before the "(fail)" line
line ~ /^bun test v/ { bun = 1; nb = 0; next }
bun && line ~ /^\(fail\) / {
  open_block("t", ""); add(line); from = nb > 30 ? nb - 29 : 1
  for (i = from; i <= nb; i++) add(buf[i])
  close_block(); nb = 0; red = 1; next }
bun && (line ~ /^\((pass|skip|todo)\) / || line ~ /^[^ ]+\.(test|spec)\.[cm]?[jt]sx?:$/) { nb = 0; next }
bun && line != "" { buf[++nb] = line }

bun && line ~ /^Ran [0-9]+ tests? / { bun = 0 }   # a later command in the same run is not bun

# rustc and clippy: a diagnostic ends at the first empty line
line ~ /^error: (could not compile|test run failed|test failed)/ { close_block(); mode = ""; next }
line ~ /^warning: .* generated [0-9]+ warnings?/ { close_block(); mode = ""; next }
!bun && line ~ /^(error|warning)(\[[A-Za-z0-9_:]+\])?: / {
  open_block(line ~ /^error/ ? "e" : "w", ""); add(line); mode = "rs"; next }
mode == "rs" {
  if (line == "") { close_block(); mode = "" }
  else if (line !~ /= help: for further information/) add(line)
  next }

# shell tests
line ~ /^ *(FAIL|not ok)([: ]|$)/ { open_block("t", ""); add(line); mode = "sh"; ind = match(line, /[^ ]/); red = 1; next }
mode == "sh" {
  if (line != "" && match(line, /[^ ]/) > ind) { add(line); next }
  close_block(); mode = "" }

END {
  close_block()
  failed = (rc != 0 || red)
  out = ""
  if (failed) {
    errors = 0; for (i = 1; i <= n; i++) if (kinds[i] != "w") errors++
    want = 0; for (i = 1; i <= n; i++) if (errors == 0 || kinds[i] != "w") pick[++want] = text[i]
    if (want > 0) {
      room = 2400; shown = 0   # a single block is at most 2200, so the first one always fits
      for (i = 1; i <= want; i++) {
        b = pick[i]
        if (length(out) + length(b) > room) continue
        out = out b; shown++
      }
      printf "failures (%d):\n%s", want, out
      if (shown < want) printf "… %d more failures left out; read the log\n", want - shown
    } else print "format not recognised: no known failure in the output"
    # The end of the log too: a crash after a known failure must not stay unseen.
    keep = want > 0 ? 6 : 40; room = want > 0 ? 500 : 2900
    tail = ""; got = 0
    for (i = NR; i > 0 && i > NR - 40 && got < keep; i--) {
      s = cut(last[i % 40], 240); if (s == "") continue
      if (length(tail) + length(s) + 1 > room) break
      tail = s "\n" tail; got++
    }
    if (tail != "") printf "end of the log:\n%s", tail
  }
  printf "exit: %d%s\n", rc, (rc == 0 && red) ? " (but the output reports failures)" : ""
  if (ns == 0) { if (!failed) printf "summary: %s\n", final == "" ? "(no output)" : cut(final, 200) }
  else {
    # The last few, within a budget: a loop of suites prints one summary each.
    s = ""; got = 0
    for (i = ns; i > 0 && got < 5 && length(s) + length(sums[i]) <= 500; i--) { s = "summary: " sums[i] "\n" s; got++ }
    printf "%s", s
  }
  printf "log: %s (%s)\n", log_path, size
}'
# A broken filter must not lose the result.
[ "${PIPESTATUS[2]}" -eq 0 ] || printf 'quiet.sh: could not read the output\nexit: %d\nlog: %s\n' "$rc" "$log"
exit "$rc"
