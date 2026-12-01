// bun test preload: DS_TOKEN_DIR defaults to an empty temp dir, so no test's tokens reconciler scans the
// host's real ~/.claude/projects (KTD4). An explicit DS_TOKEN_DIR is kept.
import { setDefaultTimeout } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// U233: every test gets 30 s unless it sets its own limit (an explicit one still wins). Set here because
// bun 1.4.4 ignores `[test] timeout` in bunfig.toml, while it does apply `preload`.
setDefaultTimeout(30_000);
// The dir is ours when we made it: each file makes it in beforeAll and removes it in afterAll (bun test never
// fires process exit handlers), so a run leaves no temp dir behind.
const ownToken = !process.env.DS_TOKEN_DIR;
if (ownToken) process.env.DS_TOKEN_DIR = join(tmpdir(), `ds-token-dir-${process.pid}`);
const tokenDir = process.env.DS_TOKEN_DIR as string;
// U284: every test file's temp dirs (tests/loop/temp-roots.ts) are removed after each test, whichever file made them.
import { installTempRootsHook } from "./temp-roots.ts";
installTempRootsHook();

// A file that sets DS_NOW or TZ and leaks it must not reach the next file (bun runs every file in one process):
// put both back to what they were when the process started, after each file.
import { afterAll, beforeAll } from "bun:test";
const ENV0 = { DS_NOW: process.env.DS_NOW, TZ: process.env.TZ };

// U28: the other preload's variables (and this one's) must reach every file as the preload set them. A file that
// clears DS_* variables and leaves them so breaks the files after it in its shard only (CI run 46667388290: the db-template
// test saw no DS_LOOP_DB_TEMPLATE). Compare after each file; the failure lands under that file's own name in bun's output; put them back so the next file is sound.
// Two preload files share this check (bunfig.toml runs this one first), so the values are read when each file's
// beforeAll runs, after both preloads have set theirs.
const PRELOAD_VARS = ["DS_LOOP_DB_TEMPLATE", "DS_TOKEN_DIR"] as const;
let preloadEnv: Record<string, string | undefined> | undefined;
beforeAll(() => { preloadEnv ??= Object.fromEntries(PRELOAD_VARS.map((k) => [k, process.env[k]])); });
afterAll(() => {
  const was = preloadEnv;
  if (!was) return;
  const bad = PRELOAD_VARS.filter((k) => process.env[k] !== was[k]);
  for (const k of PRELOAD_VARS) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
  if (bad.length) throw new Error(`this test file left ${bad.join(", ")} changed from the preload's value; restore what it found in afterAll`);
});
beforeAll(() => { if (ownToken) mkdirSync(tokenDir, { recursive: true }); });
afterAll(() => {
  if (ownToken) rmSync(tokenDir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(ENV0)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
