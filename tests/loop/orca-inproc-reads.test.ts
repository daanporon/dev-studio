// U248, split by U17: the Orca adapter's read verbs run in the loop's process and answer exactly what spawning
// orca.sh answers. A fake `orca` CLI (no live Orca) logs every call it gets. The Run half is inproc.test.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shell } from "../../bin/loop/io/orca.ts";

const tmp = mkdtempSync(join(tmpdir(), "zzinproc-"));
const data = join(tmp, "data"), bin = join(tmp, "bin"), log = join(tmp, "cli.log"), root = join(tmp, "state");
const saved: Record<string, string | undefined> = {};
const ENV = { DS_ORCA_CLI_BIN_DIR: bin, FAKE_DIR: data, CLI_LOG: log, DS_STATE_ROOT: root, DS_ROOT: join(import.meta.dir, "..", "..") };

const FAKE = `#!/usr/bin/env bash
echo "$1 $2 $*" >> "$CLI_LOG"
d="$FAKE_DIR"
case "$1 $2" in
  "terminal list") cat "$d/terminals.json" ;;
  "orchestration worker-list")
    run=""; cur=0
    while [ $# -gt 0 ]; do case "$1" in --run) run="$2"; shift;; --cursor) cur="$2"; shift;; esac; shift; done
    f="$d/wl-$run-$cur.json"
    if [ -f "$f" ]; then cat "$f"; else echo '{"ok":false,"error":"no such run"}'; echo "orca: no such run" >&2; exit 1; fi ;;
  "orchestration run-show")
    id=""; while [ $# -gt 0 ]; do case "$1" in --id) id="$2"; shift;; esac; shift; done
    printf '{"ok":true,"result":{"run":{"coordinator_handle":"term_lead_%s"}}}\n' "$id" ;;
  "orchestration inbox") cat "$d/inbox.json" ;;
  "orchestration check")
    run=""; while [ $# -gt 0 ]; do case "$1" in --run) run="$2"; shift;; esac; shift; done
    if [ -f "$d/check-$run.json" ]; then cat "$d/check-$run.json"; else echo '{"ok":true,"result":{"messages":[]}}'; fi ;;
  *) echo '{"ok":true}' ;;
esac
`;

const worker = (run: string, i: number) => ({ dispatchId: `d_${run}_${i}`, dispatchStatus: "dispatched", taskId: `task_${i}`, terminalState: "active",
  resource: { worktreeId: `wt_${run}_${i}`, terminalHandle: `term_${run}_${i}` } });
function writeRun(run: string, n: number): void {
  for (let page = 0, from = 0; from < n || page === 0; page++, from += 100) {
    const rows = Array.from({ length: Math.min(100, n - from) }, (_, i) => worker(run, from + i));
    const more = from + 100 < n;
    writeFileSync(join(data, `wl-${run}-${page === 0 ? 0 : page * 100}.json`),
      JSON.stringify({ ok: true, result: { workers: rows, page: { hasMore: more, nextCursor: more ? String((page + 1) * 100) : null } } }));
  }
}
const terminals = (list: unknown[]) => writeFileSync(join(data, "terminals.json"), JSON.stringify({ ok: true, result: { terminals: list } }));
const term = (run: string, i: number) => ({ handle: `term_${run}_${i}`, worktreeId: `wt_${run}_${i}`, connected: true, writable: true, orphaned: false, agentIdentity: "claude" });

beforeAll(() => {
  mkdirSync(data, { recursive: true }); mkdirSync(bin, { recursive: true }); mkdirSync(root, { recursive: true });
  writeFileSync(join(bin, "orca"), FAKE); chmodSync(join(bin, "orca"), 0o755);
  for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
  for (const k of ["BACKEND", "DS_LOOP_RUN_READ_S", "DS_ORCA_TICK_DIR", "DS_ORCA_KEEP_DIR", "DS_ORCA_SPAWN_LOG"]) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  rmSync(tmp, { recursive: true, force: true });
});

describe("in-process read verbs", () => {
  test("print and exit exactly what the spawned orca.sh does, errors included", async () => {
    writeRun("run_1", 3); writeRun("run_big", 250);
    writeFileSync(join(data, "check-run_1.json"), JSON.stringify({ ok: true, result: { messages: [{ id: "m9", from_handle: "term_w", type: "worker_done", subject: "s", body: "b", payload: null }] } }));
    terminals([term("run_1", 0), term("run_1", 1)]);
    writeFileSync(join(data, "inbox.json"), JSON.stringify({ ok: true, result: { messages: [
      { id: "m1", to_handle: "term_lead", run_id: "run_1", read: 0, type: "worker_done", created_at: "2026-11-12T10:00:00Z" },
      { id: "m2", to_handle: "term_lead", run_id: "run_1", read: 1, type: "ask", created_at: "2026-11-12T10:00:00Z" }] } }));
    const cases: [string, string[]][] = [["run-workers", ["run_1"]], ["run-workers", ["run_big"]], ["run-workers", ["run_none"]], ["worker-detail", ["run_1"]],
      ["run-dispatches", ["run_big"]], ["run-dispatches", ["run_none"]], ["loop-terminals", []], ["wt-terminals", []], ["inbox-unread-all", []], ["run-inbox-peek", ["run_1"]]];
    const orca = shell();
    const spawnedOp = async (op: string, args: string[]) => { const p = Bun.spawnSync([join(ENV.DS_ROOT, "bin/backend/orca.sh"), op, ...args], { env: { ...process.env, DS_ORCA_FROM: "term_loop", DS_WORKER_START_RETRIES: "1" }, stdout: "pipe", stderr: "pipe" }); return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() }; };
    for (const [op, args] of cases) {
      const spawned = await spawnedOp(op, args);
      const inproc = await orca.run(op, args, { from: "term_loop" });
      expect({ op, ...inproc }).toEqual({ op, ...spawned });
    }
    expect((await orca.run("run-workers", ["run_none"])).code).toBe(1);
    expect((await orca.run("inbox-unread-all", [])).out).toBe("term_lead\trun_1\t2026-11-12T10:00:00Z\tm1\n".replace("2026-11-12T10:00:00Z", String(Date.parse("2026-11-12T10:00:00Z") / 1000)));
  });
});
