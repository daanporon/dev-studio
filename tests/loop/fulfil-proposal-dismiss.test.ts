// fulfil-proposal-dismiss.test.ts — dismiss-proposed-fixes U2: the `proposal-dismiss` fulfiller behind the board's Dismiss button.
// A copy of tests/fixtures/loop/state whose squad fx/demo holds an open proposal s1.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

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
async function run(s: Store, payload: unknown): Promise<Row> {
  const id = Number(s.requestAny("proposal-dismiss", payload, { project: "fx", squad: "demo", by: "board" }).row.id);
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
});
