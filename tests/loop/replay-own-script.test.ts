// replay-own-script.test.ts — approval-gate U2 (R5): a replay request runs the loop checkout's own script for
// its request kind. No payload field picks the program: not argv[0], not the payload's `kind`, and not a
// bunfig.toml or .env in the payload's cwd (bin/ds starts bun with --config=/dev/null --no-env-file).
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
// A namespace import, so this file still loads where the hook does not exist (the proof run on main).
import * as replay from "../../bin/loop/messages/replay.ts";

const ROOT = join(import.meta.dir, "..", "..");
const T = 1_800_000_000;
// Read by the child a replay starts (it inherits the loop's environment): none may come from the test's own.
const ENV = ["DS_LOOP_RETRY_S", "DS_LOOP_SEND_TRIES", "DS_MAIN_URL", "DS_LINK_FORWARDED", "BACKEND", "DS_ROOT", "DS_MEMBER", "DS_GEN", "DS_WT"];
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  process.env.DS_LOOP_RETRY_S = "1";      // a retried replay runs again on the next second's tick
  process.env.DS_LOOP_SEND_TRIES = "3";
});
afterAll(() => { for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  replay.replayScriptsForTest?.(null);
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzreplay-own-"));
  temps.push(d);
  cpSync(join(ROOT, "tests", "fixtures", "loop", "state"), d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}

// A script that logs how it ran to <state>/<name>.log, then exits with the code in <state>/code (default 0).
function logger(s: Store, name: string): string {
  const f = join(s.root, `${name}.sh`);
  writeFileSync(f, `#!/usr/bin/env bash
printf 'from=%s member=%s cwd=%s args=%s\\n' "\${ORCA_TERMINAL_HANDLE:-}" "\${DS_MEMBER:-}" "$PWD" "$*" >> "$DS_STATE_ROOT/${name}.log"
code="$(cat "$DS_STATE_ROOT/code" 2>/dev/null || echo 0)"
[ "$code" = 0 ] || echo "boom" >&2
exit "$code"
`);
  chmodSync(f, 0o755);
  return f;
}
const runs = (s: Store, name: string) => (existsSync(join(s.root, `${name}.log`)) ? readFileSync(join(s.root, `${name}.log`), "utf8").trim().split("\n") : []);
const get = (s: Store, id: number) => s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row;
const result = (s: Store, id: number) => JSON.parse(String(get(s, id).result ?? "null"));

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
function rig(s: Store) {
  const orca = new FakeOrca();
  const act = new LoopActuator({ orca, fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: fulfillers }, act, { projects: () => ["fx"] });
  loop.boot(T);
  return async (at: number) => { await loop.tick(at); await act.drain(); };
}

describe("the program a replay runs is the loop's own", () => {
  test("a finish-unit request runs the checkout's finish-unit.sh with the payload's arguments, never its argv[0]", async () => {
    const s = imported(), tick = rig(s);
    const marker = join(s.root, "forged.marker");
    const forged = join(s.root, "forged.sh");
    writeFileSync(forged, `#!/usr/bin/env bash\ntouch "${marker}"\n`);
    chmodSync(forged, 0o755);
    const state = join(s.root, "fx", "squads", "nosuch.json");
    const key = "finish-unit:fx/demo/u-x@abc";
    const id = Number(s.request("finish-unit", { kind: "finish-unit", key, argv: [forged, state, "u-x"], cwd: s.root, from: "term_asker" }, { key, project: "fx", squad: "demo" }).row.id);
    await tick(T);
    expect(existsSync(marker)).toBe(false);
    // finish-unit.sh's own refusal, naming the state file the payload passed it.
    expect(String(result(s, id)?.error)).toContain(`finish-unit.sh exit 1: finish-unit: state file '${state}' not found`);
  });

  test("the request's kind, not the payload's, decides how it runs: a send-role saying notify-squads is retried", async () => {
    const s = imported(), tick = rig(s);
    const child = logger(s, "child");
    replay.replayScriptsForTest?.(child);
    writeFileSync(join(s.root, "code"), "1");
    const key = "send-role:fx:k";
    const id = Number(s.request("send-role", { kind: "notify-squads", key, argv: [child, "demo", "lead", "s", "b"], cwd: s.root, from: "term_asker" }, { key, project: "fx", squad: "demo" }).row.id);
    await tick(T);
    // notify-squads is once-only (its first failure is final); a send-role is tried again.
    expect(get(s, id).done_at).toBeNull();
    expect(result(s, id)).toMatchObject({ ok: false, retrying: true });
    await tick(T + 1);
    expect(runs(s, "child")).toHaveLength(2);
  });

  test("a kind with no script in the table fails its request and runs nothing", async () => {
    const s = imported(), tick = rig(s);
    const child = logger(s, "child");
    replay.replayScriptsForTest?.({ "send-peer": child });
    const key = "send-role:fx:k";
    const id = Number(s.request("send-role", { kind: "send-role", key, argv: [child, "demo", "lead", "s", "b"], cwd: s.root, from: "term_asker" }, { key, project: "fx", squad: "demo" }).row.id);
    await tick(T);
    expect(get(s, id).done_at).toBe(T);
    expect(result(s, id)).toMatchObject({ ok: false });
    expect(String(result(s, id).error)).toContain("no script runs a send-role replay");
    expect(runs(s, "child")).toEqual([]);
  });

  test("a bunfig.toml or .env in the payload's cwd is not loaded", async () => {
    const s = imported(), tick = rig(s);
    const cwd = join(s.root, "planted");
    mkdirSync(cwd);
    const preloaded = join(s.root, "preload.marker"), backend = join(s.root, "backend.marker");
    writeFileSync(join(cwd, "pre.ts"), `require("node:fs").writeFileSync(${JSON.stringify(preloaded)}, "ran");\n`);
    writeFileSync(join(cwd, "bunfig.toml"), `preload = ["./pre.ts"]\n`);
    writeFileSync(join(s.root, "backend.sh"), `#!/usr/bin/env bash\ntouch "${backend}"\n`);
    chmodSync(join(s.root, "backend.sh"), 0o755);
    // Loaded, DS_MAIN_URL would turn the call into a forward to main and its refusal; BACKEND would name a planted adapter.
    writeFileSync(join(cwd, ".env"), `DS_MAIN_URL=http://127.0.0.1:9/\nBACKEND=${join(s.root, "backend.sh")}\n`);
    const state = join(s.root, "fx", "squads", "nosuch.json");
    const key = "finish-unit:fx/demo/u-x@abc";
    const id = Number(s.request("finish-unit", { kind: "finish-unit", key, argv: ["finish-unit.sh", state, "u-x"], cwd, from: "term_asker" }, { key, project: "fx", squad: "demo" }).row.id);
    await tick(T);
    expect(existsSync(preloaded)).toBe(false);
    expect(existsSync(backend)).toBe(false);
    expect(String(result(s, id)?.error)).toContain(`finish-unit: state file '${state}' not found`);
    expect(String(result(s, id)?.error)).not.toContain("DS_MAIN_URL");
  });

  test("a bun the replayed script starts itself loads no bunfig.toml or .env from the payload's cwd either", async () => {
    const s = imported(), tick = rig(s);
    const cwd = join(s.root, "planted");
    mkdirSync(cwd);
    const preloaded = join(s.root, "preload.marker"), seen = join(s.root, "seen");
    writeFileSync(join(cwd, "pre.ts"), `require("node:fs").writeFileSync(${JSON.stringify(preloaded)}, "ran");\n`);
    writeFileSync(join(cwd, "bunfig.toml"), `preload = ["./pre.ts"]\n`);
    writeFileSync(join(cwd, ".env"), "DS_PLANTED=yes\n");
    const child = join(s.root, "nested.sh");
    writeFileSync(child, `#!/usr/bin/env bash\nexec "${process.execPath}" -e 'require("node:fs").writeFileSync(${JSON.stringify(seen)}, String(process.env.DS_PLANTED))'\n`);
    chmodSync(child, 0o755);
    replay.replayScriptsForTest?.(child);
    const key = "send-role:fx:k";
    const id = Number(s.request("send-role", { kind: "send-role", key, argv: [child, "demo", "lead", "s", "b"], cwd, from: "term_asker" }, { key, project: "fx", squad: "demo" }).row.id);
    await tick(T);
    expect(result(s, id)).toMatchObject({ ok: true });
    expect(existsSync(preloaded)).toBe(false);
    expect(readFileSync(seen, "utf8")).toBe("undefined");
  });

  test("the payload still brings the child its folder, terminal and filer", async () => {
    const s = imported(), tick = rig(s);
    replay.replayScriptsForTest?.(logger(s, "child"));
    const cwd = join(s.root, "fx");
    const key = "send-role:fx:k";
    s.request("send-role", { kind: "send-role", key, argv: ["ignored", "demo", "lead", "s", "b"], cwd, from: "term_asker", member: "fx/demo/builder-u1" }, { key, project: "fx", squad: "demo" });
    await tick(T);
    expect(runs(s, "child")).toEqual([`from=term_asker member=fx/demo/builder-u1 cwd=${cwd} args=demo lead s b`]);
  });
});
