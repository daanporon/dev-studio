#!/usr/bin/env bash
# loop-isolate.sh — every loop test file starts clean: both `bun test` calls in tests/loop.sh (the whole suite and
# `--shard K/N`) pass --isolate, so a file's working directory and environment never reach the next file.
# It copies tests/loop.sh into a temp tree with two planted test files: the first moves to a directory it deletes and
# sets a DS_ variable, the second asserts a clean start too (and leaks the variable), so the order they run in does not matter. The control run takes --isolate out of the copy and must fail,
# so the plant is known to catch a leak. Nothing touches this repo's tests/loop/ or state/.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
bun="$(command -v bun 2>/dev/null || true)"
[ -n "$bun" ] || [ ! -x "$HOME/.bun/bin/bun" ] || bun="$HOME/.bun/bin/bun"
[ -n "$bun" ] || { echo "loop-isolate: bun missing — skipped"; echo "loop-isolate: 0 passed, 0 failed"; exit 0; }
PATH="$(dirname "$bun"):$PATH"; export PATH
T="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$T"' EXIT
pass=0; fail=0
good() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); echo "  FAIL: $1" >&2; }

plant() { # plant <tree>: tests/loop.sh from the repo + the two planted files (the leaker is the bigger, so it is first in a shard too)
  mkdir -p "$1/tests/loop"
  cp "$ROOT/tests/loop.sh" "$1/tests/loop.sh"
  cat > "$1/tests/loop/a-leaker.test.ts" <<'T'
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// padding so this file sorts first by size: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
test("leaks a directory and a variable", () => {
  expect(process.env.DS_LOOP_ISOLATE_PLANT).toBeUndefined();
  const d = mkdtempSync(join(tmpdir(), "loop-isolate-"));
  process.chdir(d);
  rmSync(d, { recursive: true });
  process.env.DS_LOOP_ISOLATE_PLANT = "1";
  expect(process.env.DS_LOOP_ISOLATE_PLANT).toBe("1");
});
T
  cat > "$1/tests/loop/b-clean.test.ts" <<'T'
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
test("starts clean, then leaks too", () => {
  expect(process.env.DS_LOOP_ISOLATE_PLANT).toBeUndefined();
  expect(existsSync(process.cwd())).toBe(true);
  process.env.DS_LOOP_ISOLATE_PLANT = "1";
});
T
}

for mode in full shard; do
  tree="$T/$mode"; plant "$tree"
  if [ "$mode" = full ]; then run=(bash "$tree/tests/loop.sh"); else run=(bash "$tree/tests/loop.sh" --shard 1/1); fi
  out="$("${run[@]}" 2>&1)"; rc=$?
  if [ "$rc" = 0 ]; then good; else bad "$mode: the planted pair fails with --isolate: $out"; fi
  # control: without the flag the same pair fails, so the plant catches a leak
  ctl="$T/$mode-ctl"; plant "$ctl"
  sed -i 's/ --isolate//' "$ctl/tests/loop.sh"
  if grep -q -- --isolate "$ctl/tests/loop.sh"; then bad "$mode: control still has --isolate"; fi
  if [ "$mode" = full ]; then run=(bash "$ctl/tests/loop.sh"); else run=(bash "$ctl/tests/loop.sh" --shard 1/1); fi
  "${run[@]}" > /dev/null 2>&1; rc=$?
  if [ "$rc" != 0 ]; then good; else bad "$mode: the pair passes without --isolate, so the plant catches nothing"; fi
done
# the real script carries the flag on both calls
[ "$(grep -c 'exec "\$bun" test --isolate' "$ROOT/tests/loop.sh")" = 2 ] && good || bad "tests/loop.sh: want --isolate on both bun test calls"

echo "loop-isolate: $pass passed, $fail failed"
[ "$fail" = 0 ]
