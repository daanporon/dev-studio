// nesting.test.ts — U206: the squad tree (Studio > Lead > the Lead's roles) as reality. A new
// squad's Lead starts under the Studio's worktree, its other roles under the Lead once it has one;
// reconcilers/nesting.ts files one `wt-set-parent` for a standing member observed under the wrong
// parent; Builders are nested too (U213). Hermetic: the FakeBackend and a copy of the fixture state.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { parentFor, type Squad } from "../../bin/loop/drivers/types.ts";
import decider from "../../bin/loop/core/decide.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const STUDIO = "fakerepo::/wt/studio";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  delete process.env.DS_LOOP_RETRY_S; delete process.env.DS_LOOP_NEST_GRACE_S;
});

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
async function rig() {
  const d = mkdtempSync(join(tmpdir(), "zznest-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  s.db.run("UPDATE units SET wait_until = NULL");   // the fixture's waiting unit is not under test: its Builder would take a start slot
  process.env.DS_LOOP_RETRY_S = "1";
  for (const [role, value] of [["lead", "claude sonnet always"], ["thinker", "claude opus always"], ["builder", "claude opus ondemand"]] as const)
    s.upsert("config", { project: "fx", file: "roles.conf", key: role }, { value, observed_at: T });
  s.db.run("UPDATE projects SET studio_wt = ? WHERE label = 'fx'", [STUDIO]);
  const orca = new FakeOrca();
  const act = new LoopActuator({ orca, fulfillers: fulfillers.filter((f) => f.kinds) });
  const reconcilers = await load<Reconciler>(DIRS.reconcilers);
  const loop = new Loop(s, { observers: [], reconcilers: [decider, ...reconcilers, ...fulfillers] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  let at = T;
  const tick = async (n = 1) => { for (let i = 0; i < n; i++) { at += 5; await loop.tick(at); await act.drain(); } };
  return { s, orca, act, tick };
}

const members = (s: Store, topic: string) => s.db.query("SELECT * FROM members WHERE project = 'fx' AND squad = ? AND COALESCE(status, '') != 'gone' ORDER BY id").all(topic) as Row[];
const sets = (orca: FakeOrca) => orca.of("wt-set-parent");
function observe(s: Store, wt: string, parent: string | null, gone = false) {
  s.upsert("observed_worktrees", { project: "fx", wt }, { path: `/x/${wt}`, branch: "b", parent, observed_at: T, gone_at: gone ? T : null });
}
function seedMember(s: Store, n: string, role: string, wt: string) {
  s.db.run("INSERT INTO members (project, squad, wt, role, suffix, status, observed_at, updated_at) VALUES ('fx', ?, ?, ?, '', 'running', ?, ?)", [n, wt, role, T, T]);
}
// A running squad `n` with a Lead, a Thinker and a Builder holding worktrees.
function seedSquad(s: Store, n: string, lead: string, thinker: string, builder: string) {
  s.upsert("squads", { project: "fx", topic: n }, { repo: "r", lead_wt: lead, status: "running", observed_at: T, updated_at: T });
  for (const [role, wt] of [["lead", lead], ["thinker", thinker], ["builder", builder]] as const) seedMember(s, n, role, wt);
}

describe("squad nesting (U206)", () => {
  test("parentFor: the Lead's is the Studio, another role's the Lead (none while unset)", () => {
    const sq = { project: "fx", topic: "t", repo: "r", lead_wt: null, studio_wt: STUDIO } as Squad;
    expect(parentFor(sq, "lead")).toBe(STUDIO);
    expect(parentFor(sq, "thinker")).toBeNull();
    expect(parentFor({ ...sq, lead_wt: "L" }, "thinker")).toBe("L");
    expect(parentFor({ ...sq, studio_wt: null }, "lead")).toBeNull();
  });

  test("a new squad: the Lead starts under the Studio and its Thinker under the Lead; a Thinker seen top-level is moved by one set", async () => {
    const { s, orca, tick } = await rig();
    s.want("squad", "fx/nest1", "running", { payload: { repo: "path:/nonexistent/fixture-repo", type: "feature" }, fill: { repo: "path:/nonexistent/fixture-repo", type: "feature" }, by: "spawn-squad" });
    await tick();
    for (const m of members(s, "nest1"))
      s.upsert("picks", { member: m.id }, { project: "fx", squad: "nest1", role: m.role, agent: "claude", model: "sonnet", slot: 1, picked_at: T });
    await tick(2);
    const starts = orca.started.filter((x) => x.wt.includes("nest1"));
    expect(starts.map((x) => x.op)).toEqual(["role-start", "role-start"]);
    const [lead, thinker] = starts;
    expect(lead.args[2]).toBe(STUDIO);
    const lwt = String(members(s, "nest1")[0].wt), twt = String(members(s, "nest1")[1].wt);
    expect(thinker.args[2]).toBe(lwt);   // lead_wt was set by then: nested at creation
    expect(String(s.db.query("SELECT lead_wt FROM squads WHERE project = 'fx' AND topic = 'nest1'").get()!["lead_wt" as never])).toBe(lwt);
    observe(s, STUDIO, null); observe(s, lwt, STUDIO); observe(s, twt, null);   // Orca put the Thinker top-level
    await tick(2);
    expect(sets(orca).map((c) => c.args)).toEqual([[twt, lwt]]);
    observe(s, twt, lwt);
    await tick(3);
    expect(sets(orca)).toHaveLength(1);
  }, 30_000);




  test("a correctly nested squad whose members hold worktrees files nothing and starts nothing new", async () => {
    const { s, orca, tick } = await rig();
    seedSquad(s, "a", "L1", "T1", "B1");
    observe(s, STUDIO, null); observe(s, "L1", STUDIO); observe(s, "T1", "L1");
    await tick(2);
    expect(orca.started.filter((x) => ["L1", "T1", "B1"].includes(x.wt))).toHaveLength(0);   // members with worktrees are not role-started
    expect(sets(orca)).toHaveLength(0);
  });

  // U259: the parent is a wish. A set that landed and was later undone is a new drift.



});
