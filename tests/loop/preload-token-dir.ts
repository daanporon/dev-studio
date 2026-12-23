// bun test preload: DS_TOKEN_DIR defaults to an empty temp dir, so no test's tokens reconciler scans the
// host's real ~/.claude/projects (KTD4). An explicit DS_TOKEN_DIR is kept.
import { setDefaultTimeout } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// A role terminal carries DS_STATE_ROOT set to the live state, and a test run by hand from it would read and
// write there: drop the inherited value. A test that needs a state root sets its own.
delete process.env.DS_STATE_ROOT;
// U233: every test gets 30 s unless it sets its own limit (an explicit one still wins). Set here because
// bun 1.4.4 ignores `[test] timeout` in bunfig.toml, while it does apply `preload`.
setDefaultTimeout(30_000);
// The dir is ours when we made it: each file makes it in beforeAll and removes it in afterAll (bun test never
// fires process exit handlers), so a run leaves no temp dir behind.
const ownToken = !process.env.DS_TOKEN_DIR;
if (ownToken) process.env.DS_TOKEN_DIR = join(tmpdir(), `ds-token-dir-${process.pid}`);
const tokenDir = process.env.DS_TOKEN_DIR as string;
// A test's loop never moves a real process into a memory scope (bin/loop/observers/agent-mem.ts): a test that
// marks its own pid as an agent would otherwise be moved. Its own test passes `enabled` and a fake systemd.
process.env.DS_AGENT_MEM ??= "off";
// U284: every test file's temp dirs (tests/loop/temp-roots.ts) are removed after each test, whichever file made them.
import { installTempRootsHook } from "./temp-roots.ts";
installTempRootsHook();

// tests/loop.sh runs bun with --isolate, so each file starts from the environment and working directory the
// preloads set; nothing here compares or restores them per file.
import { afterAll, beforeAll } from "bun:test";
beforeAll(() => { if (ownToken) mkdirSync(tokenDir, { recursive: true }); });
afterAll(() => {
  if (ownToken) rmSync(tokenDir, { recursive: true, force: true });
});
