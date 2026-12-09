// squad-rename.test.ts — rename-squads-option U1: a squad's display name. `ds rename` files a `squad-rename` request, the
// loop's fulfiller runs `squad-state.sh set-name`, the doc carries `name`, a `squad_renamed` event says from/to, and
// `board.sh --json` and the text board show it. A copy of tests/fixtures/loop/state, squad fx/demo.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  const d = mkdtempSync(join(tmpdir(), "zzsn-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  writeFileSync(join(d, ".loop-migrated"), "test\n"); // squad-state now writes the store, as on a loop root
  return s;
}
const fulfillers = (await load<Fulfiller & Reconciler>(DIRS.fulfil)).filter((f) => f.kinds) as Fulfiller[];
async function tick(s: Store) {
  const act = new LoopActuator({ orca: new FakeOrca(), fulfillers });
  const loop = new Loop(s, { observers: [], reconcilers: fulfillers as unknown as Reconciler[] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  await loop.tick(T); await act.drain();
}
const env = (s: Store) => ({ ...process.env, DS_STATE_ROOT: s.root, DS_WHO: "", DS_MEMBER: "", DS_BACKEND: "" });
const ds = (s: Store, ...args: string[]) => { const r = Bun.spawnSync([join(ROOT, "bin", "ds"), ...args], { env: env(s) }); return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }; };
const rename = (s: Store, target: string, name: string) => ds(s, "rename", target, name);
const doc = (s: Store) => JSON.parse(Bun.spawnSync([join(ROOT, "bin", "role", "squad-state.sh"), join(s.root, "fx", "squads", "demo.json"), "get"], { env: env(s) }).stdout.toString());
const events = (s: Store) => (s.db.query("SELECT payload FROM events WHERE kind = 'squad_renamed' ORDER BY id").all() as Row[]).map((r) => JSON.parse(String(r.payload)));
const requests = (s: Store) => s.db.query("SELECT id, done_at, result FROM requests WHERE kind = 'squad-rename' ORDER BY id").all() as Row[];
const boardJson = (s: Store) => JSON.parse(Bun.spawnSync([join(ROOT, "bin", "board", "board.sh"), "fx", "--json"], { env: env(s) }).stdout.toString());
const boardText = (s: Store) => Bun.spawnSync([join(ROOT, "bin", "board", "board.sh"), "fx"], { env: env(s) }).stdout.toString();
const squadOf = (b: any) => (b.squads as any[]).find((q) => q.topic === "demo");

describe("squad-rename", () => {
  test("ds rename → request → fulfiller → doc, event, board json and text line; \"\" takes it back", async () => {
    const s = imported();
    const r = rename(s, "fx/demo", "  Squad rename ");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^request \d+:/);
    expect(requests(s)).toHaveLength(1);
    expect(doc(s).name).toBeUndefined();   // nothing written until the loop ticks
    await tick(s);
    expect(requests(s)[0].done_at).not.toBeNull();
    expect(doc(s).name).toBe("Squad rename");
    expect(events(s)).toEqual([{ from: "", to: "Squad rename" }]);
    expect(squadOf(boardJson(s)).name).toBe("Squad rename");
    expect(boardText(s)).toContain("▣ Squad rename (demo)");

    expect(rename(s, "fx/demo", "").code).toBe(0);
    await tick(s);
    expect(doc(s).name).toBeUndefined();
    expect(events(s)[1]).toEqual({ from: "Squad rename", to: "" });
    expect(squadOf(boardJson(s)).name).toBeNull();
    expect(boardText(s)).toMatch(/▣ demo /);
    expect(boardText(s)).not.toContain("(demo)");
  });

  test("the CLI refuses a long name, a control character, _studio, an unknown topic and a waiting rename, and files nothing", async () => {
    const s = imported();
    expect(rename(s, "fx/demo", "x".repeat(61)).code).toBe(1);
    expect(rename(s, "fx/demo", "a\nb").code).toBe(1);
    expect(rename(s, "fx/_studio", "Hi").code).toBe(1);
    expect(rename(s, "fx/nope", "Hi").code).toBe(1);
    expect(rename(s, "demo", "Hi").code).toBe(2);
    expect(rename(s, "fx/demo", "x".repeat(60)).code).toBe(0);
    const again = rename(s, "fx/demo", "Other");
    expect(again.code).toBe(1);
    expect(again.err).toContain("already requested");
    expect(requests(s)).toHaveLength(1);
    await tick(s);
    expect(doc(s).name).toBe("x".repeat(60));
  });

  test("a closed squad and a squad with a close in flight are refused by the CLI", () => {
    const s = imported();
    s.db.run("UPDATE squads SET want = 'gone' WHERE project = 'fx' AND topic = 'demo'");
    expect(rename(s, "fx/demo", "Hi").err).toContain("being closed");
    s.db.run("UPDATE squads SET want = NULL, status = 'closed' WHERE project = 'fx' AND topic = 'demo'");
    const r = rename(s, "fx/demo", "Hi");
    expect(r.code).toBe(1);
    expect(r.err).toContain("closed");
    expect(requests(s)).toHaveLength(0);
  });

  test("a rename queued and then the squad closed ends failed and the squad stays closed", async () => {
    const s = imported();
    expect(rename(s, "fx/demo", "Late").code).toBe(0);
    s.db.run("UPDATE squads SET status = 'closed' WHERE project = 'fx' AND topic = 'demo'");
    await tick(s);
    const q = requests(s)[0];
    expect(q.done_at).not.toBeNull();
    expect(JSON.parse(String(q.result))).toMatchObject({ ok: false });
    expect(events(s)).toEqual([]);
    expect(s.db.query("SELECT status FROM squads WHERE project = 'fx' AND topic = 'demo'").get()).toEqual({ status: "closed" });
    expect(JSON.stringify(s.db.query("SELECT doc FROM squads WHERE project = 'fx' AND topic = 'demo'").get())).not.toContain("Late");
    // the failed request does not block a new rename of the squad
    s.db.run("UPDATE squads SET status = 'running' WHERE project = 'fx' AND topic = 'demo'");
    expect(rename(s, "fx/demo", "Again").code).toBe(0);
  });
});
