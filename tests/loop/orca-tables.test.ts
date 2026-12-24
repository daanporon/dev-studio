// orca-tables.test.ts — 0086-drop-orca-copy-tables.sql: the five `orca_*` copy tables and the triggers that
// filled them are gone. On a made-up database at the migration before it, with rows in all five source tables,
// every source row is still there after it and every kind of write a trigger fired on still works. A fake-Orca
// squad's Run, coordinator and dispatch land in the source tables.
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import decider from "../../bin/loop/core/decide.ts";
import { migrate, open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { FakeBackend, FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { orcaObserver } from "../../bin/loop/observers/orca.ts";

const ROOT = join(import.meta.dir, "..", "..");
const MIGRATIONS = join(ROOT, "bin", "loop", "migrations");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const FILE = "0086-drop-orca-copy-tables.sql";
const SOURCES = ["squads", "coordinators", "dispatches", "observed_workers", "pause_members"];
const T = 1_800_000_000;
const R = "0b5e0c1a-repo";
const id = (p: string) => `${R}::/w/${p}`;

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  delete process.env.DS_LOOP_RETRY_S;
});
const all = (s: Store, sql: string, ...a: (string | number)[]) => s.db.query(sql).all(...a) as Row[];
const rows = (s: Store) => Object.fromEntries(SOURCES.map((t) => [t, all(s, `SELECT * FROM ${t} ORDER BY rowid`)]));
/** Every table and trigger that is, or writes to, an `orca_*` table. */
const orcaParts = (s: Store) => all(s, "SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger') AND (name LIKE '%orca\\_%' ESCAPE '\\' OR name LIKE '%\\_orca%' ESCAPE '\\') ORDER BY name").map((r) => r.name);

// A loop.db at the migration before FILE with a made-up project `realp`: a squad with a Run and task,
// one with only a Run; a squad coordinator and the outside pane; two dispatches; workers with and without
// one; a pause delivered under a dispatch.
function before(): Store {
  const root = mkdtempSync(join(tmpdir(), "zzorcatab-")); temps.push(root);
  const dir = join(root, "migrations"); mkdirSync(dir);
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && f < FILE)) copyFileSync(join(MIGRATIONS, f), join(dir, f));
  const s = open(root, { migrations: dir }); stores.push(s);
  const run = (sql: string, ...a: (string | number | null)[]) => s.db.run(sql, a);
  run("INSERT INTO squads (id, project, topic, status, run_id, task_id, lead_wt, observed_at, updated_at) VALUES (1, 'realp', 'alpha', 'running', 'run_a', 'task_a', ?, 100, 100)", id("alpha-lead"));
  run("INSERT INTO squads (id, project, topic, status, run_id, observed_at, updated_at) VALUES (2, 'realp', 'beta', 'running', 'run_b', 100, 100)");
  run("INSERT INTO coordinators (project, squad, run_id, handle, pane_key, wt, created_at, bound_at) VALUES ('realp', 'alpha', 'run_a', 'term_a', 'ds-alpha', ?, 100, 110)", id("alpha-lead"));
  run("INSERT INTO coordinators (project, squad, run_id, handle, created_at) VALUES ('realp', '', '', 'term_out', 90)");
  run("INSERT INTO dispatches (dispatch_id, project, wt, first_seen) VALUES ('ctx_1', 'realp', ?, 120)", id("alpha-lead"));
  run("INSERT INTO dispatches (dispatch_id, project, wt, first_seen) VALUES ('ctx_2', 'realp', '/plain/alpha-u1', 130)");
  run("INSERT INTO observed_workers (project, wt, dispatch_id, dispatch, dispatch_at, dispatch_seen_at, observed_at) VALUES ('realp', ?, 'ctx_1', 'dispatched', 120, 140, 140)", id("alpha-lead"));
  run("INSERT INTO observed_workers (project, wt, state, observed_at) VALUES ('realp', ?, 'idle', 140)", id("beta-lead"));
  run(`INSERT INTO pause_members (project, squad, role, suffix, generation, state, requested_at, dispatch, session, delivered_at, task_completed)
       VALUES ('realp', 'alpha', 'builder', 'u1', 'gen-1', 'pausing', 150, 'ctx_2', 'term_b', 151, 1)`);
  return s;
}
/** FILE applied on its own: a later migration may change the source tables. */
function after(s: Store): Store {
  const dir = join(s.root, "migrations");
  copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
  expect(migrate(s.db, dir).applied).toEqual([FILE]);
  return s;
}

describe("0086 drops the orca copy tables", () => {
  test("the five tables and their 11 triggers go, orca_calls and every source row stay", () => {
    const s = before(), had = rows(s);
    expect(orcaParts(s).length).toBe(17);   // 5 copies + 11 triggers + orca_calls
    expect(Object.values(had).map((r) => r.length)).toEqual([2, 2, 2, 2, 1]);
    after(s);
    expect(orcaParts(s)).toEqual(["orca_calls"]);
    expect(rows(s)).toEqual(had);
  });

  test("a write to each source table still works: insert, update of the copied columns, delete", () => {
    const s = after(before());
    s.db.run("INSERT INTO squads (project, topic, run_id, task_id, observed_at, updated_at) VALUES ('realp', 'delta', 'run_d', 'task_d', 204, 204)");
    s.upsert("squads", { id: 1 }, { run_id: null, task_id: null, updated_at: 202 });
    expect(all(s, "SELECT topic, run_id, task_id FROM squads ORDER BY topic")).toEqual([
      { topic: "alpha", run_id: null, task_id: null }, { topic: "beta", run_id: "run_b", task_id: null }, { topic: "delta", run_id: "run_d", task_id: "task_d" }]);

    s.db.run("INSERT INTO coordinators (project, squad, run_id, handle, created_at) VALUES ('realp', 'delta', 'run_d', 'term_d', 205)");
    s.upsert("coordinators", { project: "realp", squad: "alpha" }, { handle: "term_a2", bound_at: 210 });
    s.db.run("DELETE FROM coordinators WHERE project = 'realp' AND squad = ''");
    expect(all(s, "SELECT squad, handle FROM coordinators ORDER BY squad")).toEqual([{ squad: "alpha", handle: "term_a2" }, { squad: "delta", handle: "term_d" }]);

    s.db.run("INSERT INTO dispatches (dispatch_id, project, wt, first_seen) VALUES ('ctx_3', 'realp', ?, 230)", [id("beta-lead")]);
    s.db.run("UPDATE dispatches SET wt = ?, wt_path = '/w/moved' WHERE dispatch_id = 'ctx_2'", [id("moved")]);
    expect(all(s, "SELECT dispatch_id, wt FROM dispatches ORDER BY 1")).toEqual([
      { dispatch_id: "ctx_1", wt: id("alpha-lead") }, { dispatch_id: "ctx_2", wt: id("moved") }, { dispatch_id: "ctx_3", wt: id("beta-lead") }]);

    s.db.run("INSERT INTO observed_workers (project, wt, dispatch_id, dispatch, observed_at) VALUES ('realp', ?, 'ctx_4', 'dispatched', 236)", [id("fresh")]);
    s.upsert("observed_workers", { project: "realp", wt: id("alpha-lead") }, { dispatch: "completed", dispatch_at: 232 });
    expect(all(s, "SELECT wt, dispatch_id, dispatch FROM observed_workers ORDER BY wt")).toEqual([
      { wt: id("alpha-lead"), dispatch_id: "ctx_1", dispatch: "completed" }, { wt: id("beta-lead"), dispatch_id: null, dispatch: null },
      { wt: id("fresh"), dispatch_id: "ctx_4", dispatch: "dispatched" }]);

    s.db.run(`INSERT INTO pause_members (project, squad, role, suffix, generation, state, requested_at, dispatch)
              VALUES ('realp', 'alpha', 'thinker', '', 'gen-2', 'pausing', 240, 'ctx_9')`);
    s.upsert("pause_members", { project: "realp", squad: "alpha", role: "builder", suffix: "u1" }, { generation: "gen-3", dispatch: null, task_completed: 0 });
    expect(all(s, "SELECT role, generation, dispatch, task_completed FROM pause_members ORDER BY role")).toEqual([
      { role: "builder", generation: "gen-3", dispatch: null, task_completed: 0 }, { role: "thinker", generation: "gen-2", dispatch: "ctx_9", task_completed: 0 }]);
  });
});

describe("a fake-Orca squad", () => {
  const fulfillers = load<Fulfiller & Reconciler>(DIRS.fulfil);
  test("its start, dispatch and coordinator land in the source tables", async () => {
    const d = mkdtempSync(join(tmpdir(), "zzorcasq-")); temps.push(d);
    cpSync(FIXTURE, d, { recursive: true });
    const s = open(d); stores.push(s);
    importJson(s);
    process.env.DS_LOOP_RETRY_S = "1";
    for (const [role, value] of [["lead", "claude sonnet always"], ["thinker", "claude opus always"]] as const)
      s.upsert("config", { project: "fx", file: "roles.conf", key: role }, { value, observed_at: T });
    const orca = new FakeBackend(), seen = FakeOrca.recorded(join(ROOT, "tests", "fixtures", "loop", "orca")), fs = await fulfillers;   // the actuator's backend, the observer's reads
    const act = new LoopActuator({ orca, fulfillers: fs.filter((f) => f.kinds) });
    const loop = new Loop(s, { observers: [orcaObserver(seen)], reconcilers: [decider, ...(await load<Reconciler>(DIRS.reconcilers)), ...fs] }, act, { projects: () => ["fx"] });
    loop.boot(T);
    let at = T;
    const tick = async (n = 1) => { for (let i = 0; i < n; i++) { at += 5; await loop.tick(at); await act.drain(); } };

    const repo = "path:/nonexistent/fixture-repo";
    s.want("squad", "fx/orc1", "running", { payload: { repo, type: "feature", from: "term_asker" }, fill: { repo, type: "feature" }, by: "spawn-squad" });
    await tick();
    const sq = s.db.query("SELECT * FROM squads WHERE project = 'fx' AND topic = 'orc1'").get() as Row;
    expect(String(sq.run_id)).toMatch(/^run_/);
    expect(String(sq.task_id)).toMatch(/^task_/);
    expect(s.get("coordinators", { project: "fx", squad: "orc1" })).toMatchObject({ run_id: sq.run_id, handle: "term_asker" });

    // The Lead starts (its pick seeded as the pick reconciler writes it) and the Run dispatches it: the
    // observer's read lands in observed_workers and dispatches.
    for (const m of all(s, "SELECT id, role FROM members WHERE project = 'fx' AND squad = 'orc1'"))
      s.upsert("picks", { member: m.id }, { project: "fx", squad: "orc1", role: m.role, agent: "claude", model: m.role === "lead" ? "sonnet" : "opus", slot: 1, picked_at: T });
    await tick(2);
    const wt = String((s.db.query("SELECT wt FROM members WHERE project = 'fx' AND squad = 'orc1' AND role = 'lead'").get() as Row).wt);
    expect(wt).toContain("orc1");
    s.upsert("observed_workers", { project: "fx", wt }, { presence: "live", state: "idle", observed_at: at });
    seen.worktrees.push({ ...seen.worktrees[0], worktreeId: wt, path: wt.split("::")[1], branch: "orc1-lead" });
    seen.runs.set(String(sq.run_id), [{ wt, id: "ctx_orc1", status: "dispatched" }]);
    await tick();
    expect(seen.calls.dispatches).toContain(String(sq.run_id));
    expect(s.get("observed_workers", { project: "fx", wt })).toMatchObject({ dispatch_id: "ctx_orc1", dispatch: "dispatched" });
    expect(s.get("dispatches", { dispatch_id: "ctx_orc1" })).toMatchObject({ project: "fx", wt });
  });
});
