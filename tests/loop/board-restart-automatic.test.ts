// board-restart-automatic.test.ts — Restart on the board, for one member and for a whole squad, while a restart is
// already pending: the loop's or an update's is replaced by the person's, a person's own is refused as a repeat.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";

const ROOT = join(import.meta.dir, "..", "..");
const PLACED = 1_792_144_800;
let dir: string, s: Store, url: string, server: ReturnType<typeof Bun.spawn>, wt: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "zzrestart-"));
  cpSync(join(ROOT, "tests", "fixtures", "loop", "state"), dir, { recursive: true });
  s = open(dir);
  importJson(s, dir, () => {});
  wt = String((s.db.query("SELECT wt FROM members WHERE project = 'fx' AND squad = 'demo' AND role = 'builder' ORDER BY id DESC").get() as Row).wt);
  const probe = Bun.serve({ port: 0, fetch: () => new Response() }), port = probe.port;
  probe.stop(true);
  url = `http://127.0.0.1:${port}`;
  server = Bun.spawn([process.execPath, join(ROOT, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(ROOT, "web/board.html"), join(ROOT, "bin/board/board-data.ts"), "fx"], { env: { ...process.env, DS_STATE_ROOT: dir }, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 200; i++) { try { if ((await fetch(url + "/healthz")).ok) break; } catch { /* not up yet */ } await Bun.sleep(20); }
});
afterAll(async () => { server.kill(); await server.exited; s.close(); rmSync(dir, { recursive: true, force: true }); });

async function press(path: string, body: Row): Promise<number> {
  return (await fetch(url + path, { method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ project: "fx", topic: "demo", ...body }) })).status;
}
const pending = () => (buildBoard("fx", "", dir) as any).squads.find((q: any) => q.topic === "demo").members.find((m: any) => m.wt === wt).wish.pending;
const wish = () => s.db.query("SELECT restart_by, restart_mode FROM members WHERE project = 'fx' AND wt = ? ORDER BY id DESC").get(wt);

for (const [what, path, body] of [
  ["one member", "/api/restart", () => ({ wt })],
  ["the squad", "/api/request", () => ({ action: "restart" })],
] as const) {
  test(`${what}: a pending automatic restart is replaced, a person's is not asked twice`, async () => {
    for (const [by, status, after] of [
      ["update-squads", 202, "board"], ["loop", 202, "board"], ["seed", 202, "board"],
      ["board", 409, "board"], ["restart-role", 409, "restart-role"], [null, 409, null],
    ] as const) {
      s.db.run("UPDATE members SET placed_at = ?, restart_at = ?, restart_mode = 'idle', restart_by = ? WHERE project = 'fx' AND squad = 'demo'", [PLACED, PLACED + 60, by]);
      expect([by, await press(path, body())]).toEqual([by, status]);
      expect(wish()).toEqual({ restart_by: after, restart_mode: status === 202 ? "now" : "idle" });
    }
  });
}

test("the page is told which pending restart is automatic, so its button stays on for one", () => {
  for (const [by, automatic] of [["update-squads", true], ["loop", true], ["seed", true], ["board", undefined], [null, undefined]] as const) {
    s.db.run("UPDATE members SET placed_at = ?, restart_at = ?, reload_at = ?, reload_by = ?, restart_by = ? WHERE project = 'fx' AND wt = ?", [PLACED, PLACED + 60, PLACED + 90, by, by, wt]);
    expect(pending().map((p: any) => [p.wish, p.automatic])).toEqual([["restart", automatic], ["reload", undefined]]);
  }
});
