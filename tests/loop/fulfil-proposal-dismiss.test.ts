// fulfil-proposal-dismiss.test.ts — dismiss-proposed-fixes U2: the `proposal-dismiss` fulfiller behind the board's Dismiss button.
// A copy of tests/fixtures/loop/state whose squad fx/demo holds an open proposal s1.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Exec, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

import dismiss from "../../bin/loop/fulfil/proposal-dismiss.ts";
import { fileProjectProposal, projectProposal, startProjectProposal } from "../../bin/loop/squad/project-proposals.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzpd-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const file = join(d, "fx", "squads", "demo.json"), doc = JSON.parse(readFileSync(file, "utf8"));
  doc.proposed_squads = [{ id: "s1", topic: "fix-one", status: "proposed" }];
  writeFileSync(file, JSON.stringify(doc));
  const s = open(d);
  stores.push(s);
  importJson(s);
  writeFileSync(join(d, ".loop-migrated"), "test\n"); // squad-state now writes the store, as on a loop root
  return s;
}
const fulfillers = (await load<Fulfiller & Reconciler>(DIRS.fulfil)).filter((f) => f.kinds) as Fulfiller[];
async function run(s: Store, payload: unknown, squad = "demo"): Promise<Row> {
  const id = Number(s.requestAny("proposal-dismiss", payload, { project: "fx", squad, by: "board" }).row.id);
  const act = new LoopActuator({ orca: new FakeOrca(), fulfillers });
  const loop = new Loop(s, { observers: [], reconcilers: fulfillers as unknown as Reconciler[] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  await loop.tick(T); await act.drain();
  const r = s.db.query("SELECT done_at, result FROM requests WHERE id = ?").get(id) as Row;
  return { done: r.done_at != null, ...(r.result ? JSON.parse(String(r.result)) : {}) };
}
// The store is the truth (the squad file is not rewritten): read the doc through squad-state itself.
const doc = (s: Store) => JSON.parse(Bun.spawnSync([join(ROOT, "bin", "role", "squad-state.sh"), join(s.root, "fx", "squads", "demo.json"), "get"], { env: { ...process.env, DS_STATE_ROOT: s.root } }).stdout.toString());

describe("proposal-dismiss", () => {
  test("runs dismiss-fix: the proposal is dismissed with the reason plus (board)", async () => {
    const s = imported();
    const r = await run(s, { id: "s1", why: "later" });
    expect(r).toMatchObject({ done: true, ok: true, id: "s1" });
    const p = doc(s).proposed_squads[0];
    expect(p.status).toBe("dismissed");
    expect(p.why).toBe("later (board)");
  });

  const mail = (s: Store) => s.db.query("SELECT project, squad, to_role, from_role, subject, body FROM messages ORDER BY id").all() as Row[];

  test("one loop.db message to the proposing Lead, with no Orca terminal; a second run of the request adds none", async () => {
    delete process.env.DS_SEND_ROLE;
    const s = imported();
    const r = await run(s, { id: "s1", why: "later" });
    expect(r).toMatchObject({ done: true, told: true });
    const want = [{ project: "fx", squad: "demo", to_role: "lead", from_role: "operator", subject: "proposal s1 dismissed",
      body: "operator dismissed proposal s1 (fix-one): later (board). Don't propose it again unless asked; journal it." }];
    expect(mail(s)).toEqual(want);
    const id = Number((s.db.query("SELECT id FROM requests WHERE kind = 'proposal-dismiss'").get() as Row).id);
    const a = { project: "fx", squad: "demo", member: null, subject: `req:${id}`, kind: "proposal-dismiss", episode: `req:${id}`, payload: { id: "s1", why: "later", request: id } };
    const x = { store: s, now: T + 600, act: new LoopActuator({ orca: new FakeOrca(), fulfillers }) } as unknown as Exec;
    expect(await dismiss.exec(a, x)).toMatchObject({ done: true });
    expect(mail(s)).toEqual(want);
  });

  test("a message that cannot be written is said in the result; the dismissal stands", async () => {
    const s = imported();
    s.db.run("CREATE TRIGGER no_mail BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'no mail today'); END");
    expect(await run(s, { id: "s1", why: "later" })).toMatchObject({ done: true, ok: true, told: false, told_why: "no mail today" });
    expect(doc(s).proposed_squads[0].status).toBe("dismissed");
  });

  test("a proposal already dismissed elsewhere gets no second message", async () => {
    const s = imported();
    await run(s, { id: "s1", why: "later" });
    expect(await run(s, { id: "s1", why: "another" })).toMatchObject({ done: true, told: false });
    expect(mail(s).length).toBe(1);
  });

  test("an empty reason becomes not now", async () => {
    const s = imported();
    await run(s, { id: "s1", why: " " });
    expect(doc(s).proposed_squads[0].why).toBe("not now (board)");
  });

  test("a failing script (unknown proposal) becomes a retry, not a finish", async () => {
    const s = imported();
    const r = await run(s, { id: "nope", why: "x" });
    expect(r.done).toBe(false);
    expect(doc(s).proposed_squads[0].status).toBe("proposed");
  });

  // squad-proposal-handoff U10: the request's squad "" is the project's own proposal (an MCP client's).
  describe("a project-level proposal", () => {
    const filed = () => {
      const s = imported();
      expect(fileProjectProposal(s, "fx", { framing: "Look at the banner" }, "mcp:hermes")).toMatchObject({ id: "c1" });
      return s;
    };
    test("is dismissed with the operator's reason, no command and no Lead message; a second dismiss finishes done", async () => {
      const s = filed();
      expect(await run(s, { id: "c1", why: "later" }, "")).toEqual({ done: true, ok: true, id: "c1", lines: ["dismissed project proposal c1"] });
      expect(projectProposal(s.db, "fx", "c1")).toMatchObject({ status: "dismissed", why: "later" });
      expect(mail(s)).toEqual([]);
      expect(doc(s).proposed_squads[0].status).toBe("proposed");
      expect(await run(s, { id: "c1", why: "again" }, "")).toEqual({ done: true, ok: true, id: "c1", lines: ["proposal c1 is already dismissed"] });
      expect(projectProposal(s.db, "fx", "c1")!.why).toBe("later");
    });
    // proposal-home U2: filed by a squad of another project.
    test("a squad source's Lead gets one message with the reason; a second dismiss adds none", async () => {
      delete process.env.DS_SEND_ROLE;
      const s = imported();
      fileProjectProposal(s, "fx", { framing: "Look at the banner", slug: "banner" }, "squad:other/sq:lead");
      expect(await run(s, { id: "c1", why: "later" }, "")).toMatchObject({ done: true, ok: true, told: true });
      expect(await run(s, { id: "c1", why: "again" }, "")).toMatchObject({ done: true, ok: true, told: false });
      expect(mail(s)).toEqual([{ project: "other", squad: "sq", to_role: "lead", from_role: "operator", subject: "proposal c1 dismissed",
        body: "operator dismissed proposal c1 on fx's board (banner): later. Don't propose it again unless asked; journal it." }]);
    });
    test("an empty reason becomes not now; a spawned or unknown one fails the request", async () => {
      const s = filed();
      fileProjectProposal(s, "fx", { framing: "second" }, "mcp:hermes");
      await run(s, { id: "c2", why: " " }, "");
      expect(projectProposal(s.db, "fx", "c2")!.why).toBe("not now");
      startProjectProposal(s, "fx", "c1", "banner");
      expect(await run(s, { id: "c1", why: "late" }, "")).toEqual({ done: true, ok: false, error: "proposal c1 is already spawned as banner" });
      expect(projectProposal(s.db, "fx", "c1")).toMatchObject({ status: "spawned", why: null });
      expect(await run(s, { id: "c9", why: "x" }, "")).toEqual({ done: true, ok: false, error: "project fx has no proposal c9" });
    });
  });
});
