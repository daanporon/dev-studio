// board-asked-clear.test.ts — questions-pane-content-leak U2: POST /api/asked-clear on a board scoped to one squad
// (`board-server.ts … <project> --topic <slug>`): another project or squad is refused 403, a cross-origin post 403, and
// a clear or Clear all answered from this board touches only its own squad's cards.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open } from "../../bin/loop/core/store.ts";

const ROOT = join(import.meta.dir, "..", "..");
const now = Math.floor(Date.now() / 1000);
const tmp = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "boardclear-"));
const state = join(tmp, "state");
let proc: ReturnType<typeof Bun.spawn>, board = "";
const ids: Record<string, number> = {};
const freePort = () => { const p = Bun.serve({ port: 0, fetch: () => new Response() }); const n = p.port!; p.stop(true); return n; };

beforeAll(async () => {
  const s = open(state);
  s.upsert("projects", { label: "p" }, { observed_at: now });
  // An answered (and seen) operator question in squad `mine` and one in squad `theirs`.
  const q = (name: string, squad: string) => {
    s.db.run(`INSERT INTO messages (key, project, squad, to_role, from_project, from_role, kind, subject, body, needs_reply, sent_at)
      VALUES (?, 'p', ?, 'thinker', 'p', 'operator', 'question', ?, ?, 1, ?)`, [`ask:${name}`, squad, name, name, now - 100]);
    ids[name] = Number((s.db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
    s.db.run(`INSERT INTO messages (key, project, squad, to_role, from_project, from_squad, from_role, kind, subject, body, reply_to, sent_at, read_at)
      VALUES (?, 'p', ?, 'operator', 'p', ?, 'thinker', 'reply', 're', 'yes', ?, ?, ?)`, [`re:${name}`, squad, squad, ids[name], now - 90, now - 80]);
  };
  q("mine", "mine"); q("theirs", "theirs");
  s.close();
  const port = freePort();
  board = `http://127.0.0.1:${port}`;
  proc = Bun.spawn([process.execPath, join(ROOT, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(ROOT, "web/board.html"), join(ROOT, "bin/board/board-data.ts"), "p", "--topic", "mine"],
  { env: { ...process.env, DS_STATE_ROOT: state }, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 200; i++) { try { if ((await fetch(board + "/healthz")).ok) break; } catch { /* not up yet */ } await Bun.sleep(20); }
});
afterAll(async () => { proc?.kill(); await proc?.exited; rmSync(tmp, { recursive: true, force: true }); });

const post = (body: unknown, origin = board) => fetch(board + "/api/asked-clear",
  { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
const cleared = () => { const s = open(state); try { return (s.db.query("SELECT id FROM messages WHERE cleared_at IS NOT NULL ORDER BY id").all() as { id: number }[]).map((r) => r.id); } finally { s.close(); } };

test("another project, another squad and another origin are refused; nothing is cleared", async () => {
  expect((await post({ project: "q", ids: [ids.mine] })).status).toBe(403);
  expect((await post({ squad: "theirs", answered: true })).status).toBe(403);
  expect((await post({ ids: [ids.mine] }, "http://evil.example")).status).toBe(403);
  expect((await post({ ids: [ids.mine], answered: true })).status).toBe(400);
  expect(cleared()).toEqual([]);
});

test("a clear from this board touches only its squad's cards; restore brings one back", async () => {
  const r = await post({ ids: [ids.mine, ids.theirs] });
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ cleared: [ids.mine], new_answers: 0 });
  expect((await (await post({ ids: [ids.mine], restore: true })).json()).restored).toEqual([ids.mine]);
  expect(cleared()).toEqual([]);
  expect((await (await post({ answered: true })).json()).cleared).toEqual([ids.mine]);
  expect(cleared()).toEqual([ids.mine]);
});
