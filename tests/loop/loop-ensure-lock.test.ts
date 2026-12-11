// loop-ensure-lock.test.ts — only one `loop.sh --ensure` runs at a time (ensure.lock under the state root).
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { takeEnsureLock } from "../../bin/commands/loop-ts.ts";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const root = () => { const r = mkdtempSync(join(tmpdir(), "ensure-lock-")); roots.push(r); return r; };

test("a held lock: a second take gets nothing, and release frees it", () => {
  const f = join(root(), "loop", "ensure.lock");
  const rel = takeEnsureLock(f)!;
  expect(rel).toBeDefined();
  expect(takeEnsureLock(f)).toBeUndefined();
  rel();
  expect(existsSync(f)).toBe(false);
  expect(takeEnsureLock(f)).toBeDefined();
});

test("a lock left by a dead pid is taken over", () => {
  const dir = root(); mkdirSync(join(dir, "loop"));
  const f = join(dir, "loop", "ensure.lock");
  writeFileSync(f, "999999999\n");
  expect(takeEnsureLock(f)).toBeDefined();
});

test("--ensure with the lock held leaves the loop alone and exits 0", async () => {
  const dir = root();
  const f = join(dir, "loop", "ensure.lock");
  const rel = takeEnsureLock(f)!;
  const p = Bun.spawn([join(import.meta.dir, "../../bin/ds"), "loop-ts", "--ensure"], {
    env: { ...process.env, DS_STATE_ROOT: dir, DS_LOOP_SYSTEMD: "0" }, stdout: "pipe", stderr: "pipe",
  });
  const out = await new Response(p.stdout).text();
  expect(await p.exited).toBe(0);
  expect(out).toBe("loop: another ensure is running\n");
  expect(existsSync(join(dir, "loop.pid"))).toBe(false);
  expect(existsSync(join(dir, "loop.log"))).toBe(false);
  rel();
});
