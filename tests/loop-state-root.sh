#!/usr/bin/env bash
# loop-state-root.sh — a bun test run by hand from a shell whose DS_STATE_ROOT points at a state root (a
# role terminal: the live one) does not see it: the preload (tests/loop/preload-token-dir.ts) drops it.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
bun="$(command -v bun 2>/dev/null || echo "$HOME/.bun/bin/bun")"
cat > "$TMP/probe.test.ts" <<'PROBE'
import { expect, test } from "bun:test";
test("the inherited state root is dropped", () => expect(process.env.DS_STATE_ROOT ?? "").toBe(""));
PROBE
cd "$ROOT"   # bunfig.toml, which names the preload, is read from the working directory
DS_STATE_ROOT="$TMP/live" "$bun" test "$TMP/probe.test.ts"
