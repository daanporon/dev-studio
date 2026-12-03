// squad-lifecycle-run.test.ts — the cases of squad-lifecycle.test.ts that create a squad's Run and task, or archive a Run squad through its coordinator pane. Split from squad-lifecycle.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). The rest stays covered in squad-lifecycle.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import decider from "../../bin/loop/core/decide.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { studioOn } from "./studio-on.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  delete process.env.DS_LOOP_RETRY_S;
});

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
async function rig() {
  const d = mkdtempSync(join(tmpdir(), "zzsquad-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  copyFileSync(join(import.meta.dir, "..", "fixtures", "loop", "run", "demo-orca.json"), join(d, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  const s = open(d);
  stores.push(s);
  importJson(s);
  process.env.DS_LOOP_RETRY_S = "1";
  // The roster the config observer would import from the project roles.conf (whole-file).
  for (const [role, value] of [["lead", "claude sonnet always"], ["thinker", "claude opus always"], ["builder", "claude opus ondemand"]] as const)
    s.upsert("config", { project: "fx", file: "roles.conf", key: role }, { value, observed_at: T });
  const orca = new FakeOrca();
  const act = new LoopActuator({ orca, fulfillers: fulfillers.filter((f) => f.kinds) });
  const reconcilers = await load<Reconciler>(DIRS.reconcilers);
  const loop = new Loop(s, { observers: [], reconcilers: [decider, ...reconcilers, ...fulfillers] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  let at = T;
  const tick = async (n = 1) => { for (let i = 0; i < n; i++) { at += 5; await loop.tick(at); await act.drain(); } };
  return { s, orca, act, loop, tick, now: () => at };
}

const squad = (s: Store, topic: string) => s.db.query("SELECT * FROM squads WHERE project = 'fx' AND topic = ?").get(topic) as Row;
const members = (s: Store, topic: string) => s.db.query("SELECT * FROM members WHERE project = 'fx' AND squad = ? AND COALESCE(status, '') != 'gone' ORDER BY id").all(topic) as Row[];
function seedPicks(s: Store, topic: string) {
  for (const m of members(s, topic))
    s.upsert("picks", { member: m.id }, { project: "fx", squad: topic, role: m.role, agent: "claude", model: m.role === "lead" ? "sonnet" : "opus", slot: 1, picked_at: T });
}
function seedWorkers(s: Store, topic: string, presence: string, state = "idle", path?: string) {
  for (const m of members(s, topic)) if (m.wt) {
    s.upsert("observed_workers", { project: "fx", wt: m.wt }, { presence, state, observed_at: T, account_at: T });
    s.upsert("observed_worktrees", { project: "fx", wt: m.wt }, { path: path ?? s.root, branch: "main", observed_at: T });
  }
}
// A real clean, pushed git repo at <root>/wt-repo, so close.ts's wt_probe passes and the
// removal path (terminal-close + worktree-rm) is exercised, not the already-gone branch.
function cleanRepo(s: Store): string {
  const dir = join(s.root, "wt-repo"), bare = join(s.root, "wt-bare.git");
  const git = (...args: string[]) => { const r = Bun.spawnSync(["git", ...args]); if (r.exitCode !== 0) throw new Error(`git ${args[0]}: ${r.stderr.toString()}`); };
  git("init", "-q", "-b", "main", dir); git("-C", dir, "config", "user.email", "t@t"); git("-C", dir, "config", "user.name", "t");
  git("-C", dir, "commit", "-q", "--allow-empty", "-m", "init");
  git("init", "-q", "--bare", bare); git("-C", dir, "remote", "add", "origin", bare); git("-C", dir, "push", "-q", "-u", "origin", "main");
  return dir;
}

describe("squad create (U158)", () => {
  test("a running wish creates one Run, one task, and the Lead + always-role wishes; their starts follow", async () => {
    const { s, orca, tick } = await rig();
    s.want("squad", "fx/new1", "running", { payload: { repo: "path:/nonexistent/fixture-repo", type: "feature" }, fill: { repo: "path:/nonexistent/fixture-repo", type: "feature" }, by: "spawn-squad" });
    await tick();
    const r = squad(s, "new1");
    expect(String(r.run_id)).toMatch(/^run_/);
    expect(String(r.task_id)).toMatch(/^task_/);
    expect(r.status).toBe("running");
    expect(orca.of("run-create")).toHaveLength(1);
    expect(orca.of("task-create")).toHaveLength(1);
    // U159: the Lead prompt never tells it to adopt — the loop holds the Run seat, and orch.sh
    // refuses adopt. The task spec says so up front.
    expect(orca.of("task-create")[0].args[1]).toContain("never adopt it");
    expect(orca.of("task-create")[0].args[1]).not.toContain("orch.sh adopt");
    const ms = members(s, "new1");
    expect(ms.map((m) => m.role)).toEqual(["lead", "thinker"]);
    expect(ms.every((m) => m.want === "running")).toBe(true);
    // The decider starts them (picks seeded as the pick reconciler writes them), Lead first.
    seedPicks(s, "new1");
    await tick(2);
    expect(orca.started.filter((x) => x.wt.includes("new1")).map((x) => x.op)).toEqual(["role-start", "role-start"]);
    expect(members(s, "new1").every((m) => m.wt != null)).toBe(true);
    expect(squad(s, "new1").lead_wt).toBe(members(s, "new1")[0].wt);
    await tick(2);
    expect(orca.of("run-create")).toHaveLength(1);   // no second Run on later ticks
  });

  test("a crash mid-create (task-create fails once) still gives one Run", async () => {
    const { s, orca, tick } = await rig();
    orca.fail("task-create", { code: 1, out: "", err: "boom" });
    s.want("squad", "fx/new2", "running", { payload: { repo: "path:/nonexistent/fixture-repo", type: "feature" }, fill: { repo: "path:/nonexistent/fixture-repo", type: "feature" }, by: "spawn-squad" });
    await tick(3);
    expect(orca.of("run-create")).toHaveLength(1);
    expect(String(squad(s, "new2").run_id)).toMatch(/^run_/);
    expect(String(squad(s, "new2").task_id ?? "")).toMatch(/^task_/);
  });
});

describe("squad archive (U158)", () => {
  test("archive closes a live agent, removes worktrees, leaves PRs alone and takes the squad off the live board", async () => {
    const { s, orca, tick } = await rig();
    const lead = members(s, "demo").find((m) => m.role === "lead")!;
    s.upsert("coordinators", { project: "fx", squad: "demo" }, { handle: "term_loop", run_id: "run_fixture01", created_at: T, bound_at: T });
    orca.agent(String(lead.wt), "term_lead");
    seedWorkers(s, "demo", "none");
    s.upsert("observed_workers", { project: "fx", wt: lead.wt }, { presence: "running", state: "idle", observed_at: T, account_at: T });
    const prBefore = (s.db.query("SELECT pr FROM units WHERE project = 'fx' AND squad = 'demo' ORDER BY id").all() as Row[]).map((u) => u.pr);
    const { readdirSync: readDir } = await import("node:fs");
    const archBefore = existsSync(join(s.root, "fx", "archive")) ? readDir(join(s.root, "fx", "archive")) : [];
    // A registered cleanup command runs on archive, as close-squad.sh ran it.
    const marker = join(s.root, "cleanup-ran");
    const sq = squad(s, "demo"), doc0 = JSON.parse(String(sq.doc)) as Row;
    s.upsert("squads", { id: sq.id }, { doc: JSON.stringify({ ...doc0, cleanup: [`touch ${marker}`] }) });
    s.want("squad", "fx/demo", "gone", { by: "close-squad" });
    await tick(2);
    // The observer would now read the stopped Lead as gone; the remove and archive follow.
    seedWorkers(s, "demo", "none");
    await tick(3);
    expect(orca.of("worker-stop").length).toBeGreaterThanOrEqual(1);   // the live Lead was closed
    const r = squad(s, "demo");
    expect(r.status).toBe("closed");
    expect(String(r.want_result)).toContain("archived");
    expect(existsSync(join(s.root, "fx", "squads", "demo.json"))).toBe(false);
    const arch = join(s.root, "fx", "archive");
    const { readdirSync } = await import("node:fs");
    const archived = readdirSync(arch).filter((f) => f.startsWith("demo-") && f.endsWith(".json") && !archBefore.includes(f));
    expect(archived.length).toBe(1);
    const doc = JSON.parse(readFileSync(join(arch, archived[0]), "utf8")) as Row;
    expect(doc.status).toBe("closed");
    expect((s.db.query("SELECT pr FROM units WHERE project = 'fx' AND squad = 'demo' ORDER BY id").all() as Row[]).map((u) => u.pr)).toEqual(prBefore);
    expect(existsSync(marker)).toBe(true);
    // Re-spawning the archived topic makes a new Run instead of a silent no-op.
    const runsBefore = orca.of("run-create").length;
    s.want("squad", "fx/demo", "running", { payload: { repo: "path:/nonexistent/fixture-repo", type: "feature" }, by: "spawn-squad" });
    await tick(2);
    expect(orca.of("run-create").length).toBe(runsBefore + 1);
    expect(String(squad(s, "demo").run_id)).toMatch(/^run_/);
    expect(squad(s, "demo").status).toBe("running");
  });
});
