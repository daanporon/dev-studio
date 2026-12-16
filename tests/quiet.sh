#!/usr/bin/env bash
# quiet.sh — a command runner that prints only what failed, on recorded tool output.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
Q="$ROOT/bin/role/quiet.sh"
FX="$ROOT/tests/fixtures/quiet"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
export TMPDIR="$T"

pass=0; fail=0
eq(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — want [$3] got [$2]" >&2; fi; }
has(){ if grep -qF -- "$2" <<<"$out"; then pass=$((pass+1)); else fail=$((fail+1)); echo "  FAIL: $1 — missing [$2]" >&2; fi; }
hasnt(){ if grep -qF -- "$2" <<<"$out"; then fail=$((fail+1)); echo "  FAIL: $1 — should not print [$2]" >&2; else pass=$((pass+1)); fi; }
# run <exit code> <command…>: sets out and code.
run(){ set +e; out="$("$Q" "$@" 2>&1)"; code=$?; set -e; }
replay(){ run bash -c 'cat "$1"; exit "$2"' _ "$FX/$1.txt" "$2"; }
under(){ eq "$1: under 4000 bytes" "$([ "$(printf '%s\n' "$out" | wc -c)" -lt 4000 ] && echo yes || echo no)" yes; }
logfile(){ sed -n 's/^log: \(.*\) (.*)$/\1/p' <<<"$out"; }

replay nextest-pass 0
eq "nextest pass: code" "$code" 0
has "nextest pass: summary" "2 tests run: 2 passed"
has "nextest pass: exit line" "exit: 0"
hasnt "nextest pass: no passing lines" "PASS ["
has "nextest pass: log path" "log: $T/ds-quiet-"
eq "the log holds the full output" "$(cat "$(logfile)")" "$(cat "$FX/nextest-pass.txt")"

replay nextest-fail 100
eq "nextest fail: the command's own code" "$code" 100
has "nextest fail: counted once" "failures (1):"
has "nextest fail: test name" "bad::wrong"
has "nextest fail: assertion" "sum is off"
has "nextest fail: summary" "summary: Summary ["
hasnt "nextest fail: no passing lines" "PASS ["
under "nextest fail"

replay clippy-pass 0
has "clippy pass: summary" "summary: Finished"
hasnt "clippy pass: nothing else" "Checking demo"

replay clippy-fail 101
eq "clippy fail: code" "$code" 101
has "clippy fail: count" "failures (3):"
has "clippy fail: first lint" "error: unneeded \`return\` statement"
has "clippy fail: location" "src/lib.rs:7:21"
has "clippy fail: summary" "could not compile \`demo\`"
under "clippy fail"

replay bun-pass 0
has "bun pass: summary" "summary: 1 pass"
hasnt "bun pass: no header" "bun test v"

replay bun-fail 1
has "bun fail: counted once" "failures (1):"
has "bun fail: test name" "(fail) sum is right"
has "bun fail: values" "Received: 4"
has "bun fail: summary" "summary: 1 fail"

replay shell-pass 0
has "shell pass: summary" "summary: demo: 1 passed, 0 failed"
replay shell-fail 1
has "shell fail: failing line" "FAIL: sum is right — want [5] got [4]"
has "shell fail: summary" "summary: demo: 1 passed, 1 failed"

# A failure the command's exit code hides is still printed.
replay shell-fail 0
eq "swallowed failure: the command's code" "$code" 0
has "swallowed failure: shown" "FAIL: sum is right"
has "swallowed failure: said" "exit: 0 (but the output reports failures)"

# Unknown format: the end of the log, and it says so.
run bash -c 'for i in $(seq 1 500); do echo "step $i"; done; echo "boom: the frobnicator fell over" >&2; exit 7'
eq "unknown: code" "$code" 7
has "unknown: says so" "format not recognised"
has "unknown: the end of the log, stderr too" "boom: the frobnicator fell over"
hasnt "unknown: not the start" "step 100"
under "unknown"

# A crash after a recognised failure stays visible.
run bash -c 'echo "  FAIL: one — x"; echo "t.sh: line 9: nope: unbound variable"; exit 1'
has "crash after a failure" "nope: unbound variable"

# Too many failures: some are left out, and it says how many.
run bash -c 'for i in $(seq 1 200); do echo "  FAIL: case $i — $(printf "é%.0s" $(seq 1 200))"; done; echo "x: 0 passed, 200 failed"; exit 1'
has "many: total" "failures (200):"
has "many: left out, counted" "more failures left out"
has "many: log path kept" "log: $T/"
under "many"
shown="$(grep -c '^  FAIL: case' <<<"${out%%end of the log:*}")"
left="$(sed -n 's/^… \([0-9]*\) more failures.*/\1/p' <<<"$out")"
eq "many: shown plus left out is all" "$((shown + left))" 200

# One huge failure and one huge line are cut, not dropped.
run bash -c 'echo "error: huge"; for i in $(seq 1 300); do printf "%0500d\n" "$i"; done; exit 1'
has "huge: named" "error: huge"
under "huge"

# A long output before the panic: the panic is what stays.
run bash -c 'echo "        FAIL [ 0.1s] (1/1) demo noisy"; echo "  stdout ───"; for i in $(seq 1 60); do echo "    noise $i"; done
  echo "  stderr ───"; echo "    panicked at src/lib.rs:8:60:"; echo "      left: 4"; echo "     right: 5"
  for i in $(seq 1 8); do echo "after $i"; done; exit 100'
has "noisy: the test is named" "demo noisy"
has "noisy: the panic" "panicked at src/lib.rs:8:60:"
has "noisy: the values" "right: 5"
has "noisy: the cut is said" "more lines in the log"
# The same for wide lines, where bytes run out before lines do.
run bash -c 'echo "error: wide"; for i in $(seq 1 30); do printf "%0200d\n" "$i"; done; echo "the assertion at the end"; echo; for i in $(seq 1 8); do echo "after $i"; done; exit 1'
has "wide: named" "error: wide"
has "wide: the end of the block" "the assertion at the end"
under "wide"

# Colour codes do not hide a failure.
run bash -c 'printf "\033[31m  FAIL: red one\033[0m\n"; exit 1'
has "colour" "failures (1):"

run sh -c 'exit 3'
eq "silent failure: code" "$code" 3
has "silent failure: exit line" "exit: 3"
run no-such-command-zz
eq "missing command: code" "$code" 127
has "missing command: reason" "no-such-command-zz"
run -- printf '%s|' 'a b' c
has "arguments arrive unsplit" "a b|c|"
run
eq "no command: usage" "$code" 2

# The log never lands in the worktree, even with TMPDIR inside it.
git -C "$T" init -q repo
mkdir "$T/repo/tmp"
out="$(cd "$T/repo" && TMPDIR="$T/repo/tmp" "$Q" true)"
eq "log outside the worktree" "$(case "$(logfile)" in "$T/repo/"*) echo inside ;; /tmp/ds-quiet-*) echo outside ;; esac)" outside

echo "quiet: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
