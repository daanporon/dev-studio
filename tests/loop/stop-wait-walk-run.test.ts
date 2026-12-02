// stop-wait-walk-run.test.ts — the cases of stop-wait-walk.test.ts that wait on a stop whose Run dispatch is still open. Split from stop-wait-walk.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). The rest stays covered in stop-wait-walk.test.ts.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { decide, reality } from "../../bin/loop/core/decide.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Action, type Reconciler, type TickCtx } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

const T = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);

// Squad t1 with a Lead and a running Builder (wtb) whose agent Orca still lists.
function rig() {
  const t = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzstopwalk-")), S = join(t, "state");
  temps.push(t);
  mkdirSync(join(S, "fx", "squads"), { recursive: true });
  writeFileSync(join(S, "fx", "dispatcher.json"), '{"home_repo":"fx"}');
  writeFileSync(join(S, "fx", "squads", "t1.json"), JSON.stringify({
    topic: "t1", repo: "fx", type: "feature", status: "running", run_id: "run1", lead_wt: "wtl", worktrees: ["wtl", "wtb"],
    members: [{ role: "lead", wt: "wtl" }, { role: "builder", suffix: "u1", wt: "wtb" }],
    units: [{ slug: "u1", status: "dispatched", tier: "hard", builder_wt: "wtb" }],
  }));
  const s = open(S);
  stores.push(s);
  importJson(s);
  writeFileSync(join(S, ".loop-migrated"), "");
  const b = s.db.query("SELECT * FROM members WHERE project = 'fx' AND squad = 't1' AND wt = 'wtb'").get() as Row;
  s.upsert("members", { id: b.id }, { want: "running", status: "running" });
  s.upsert("coordinators", { project: "fx", squad: "t1" }, { handle: "term_loop", run_id: "run1", created_at: T, bound_at: T });
  s.upsert("picks", { member: b.id }, { project: "fx", squad: "t1", role: "builder", agent: "claude", model: "opus", slot: 1, picked_at: T });
  // Before the stop: the walk saw the agent and its dispatch is live.
  s.upsert("observed_workers", { project: "fx", wt: "wtb" }, { presence: "running", walk: "running", dispatch: "running", account_at: T, state: "idle", observed_at: T });

  const orca = new FakeOrca(), queue: Action[] = [];
  orca.agent("wtb", "term_b");
  const emit: Reconciler = { name: "emit", run: () => queue.splice(0) };
  const act = new LoopActuator({ orca, fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: [...fulfillers, emit] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  let at = T;
  const tick = async () => { at += 1; await loop.tick(at); await act.drain(); };
  const stop: Action = { project: "fx", squad: "t1", member: "wtb", subject: `member:${b.id}`, kind: "member", episode: "stop:restart:1",
    payload: { id: Number(b.id), stop: true, why: "restart" } };
  // The stop goes out; the worker still reads running (presence from walk and dispatch), so it waits.
  const sendStop = async () => {
    queue.push(stop);
    await tick();
    expect(orca.of("worker-stop").length).toBe(1);
    expect(stopped()).toBe(0);
    return Number((s.db.query("SELECT at FROM orca_calls WHERE key LIKE 'stop:%:worker-stop' ORDER BY id DESC LIMIT 1").get() as Row).at);
  };
  // What the observer writes after a walk: its verdict, its read time and presence (here still running:
  // Orca's dispatch for the old agent is open).
  const observe = (walk: string, accountAt: number) =>
    s.upsert("observed_workers", { project: "fx", wt: "wtb" }, { walk, account_at: accountAt, presence: "running", dispatch: "running", observed_at: at });
  const stopped = () => (s.db.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'member_stopped'").get() as { n: number }).n;
  const waits = () => (s.db.query("SELECT payload FROM events WHERE kind = 'action_pending' ORDER BY id").all() as { payload: string }[])
    .map((e) => JSON.parse(e.payload).wait as string);
  return { s, b, orca, tick, sendStop, observe, stopped, waits, now: () => at };
}

test("a walk read after the stop that finds no agent ends the stop although the dispatch is still open", async () => {
  const r = rig();
  const sentAt = await r.sendStop();
  r.observe("none", sentAt + 1);
  await r.tick();
  expect(r.stopped()).toBe(1);
  expect(r.orca.of("worker-stop").length).toBe(1);   // done, not stopped again
  const ev = r.s.db.query("SELECT payload FROM events WHERE kind = 'member_stopped'").get() as { payload: string };
  expect(JSON.parse(ev.payload).sent_at).toBe(sentAt);
  // The decider reads the same walk: gone, so the start is not held behind the open dispatch.
  expect(reality(r.s, r.s.get("members", { id: r.b.id })!, r.now())).toBe("none");
});

test("a walk read before the stop, or in the stop's own tick, keeps it waiting", async () => {
  for (const before of [-1, 0]) {
    const r = rig();
    const sentAt = await r.sendStop();
    r.observe("none", sentAt + before);
    for (let i = 0; i < 3; i++) await r.tick();
    expect(r.stopped()).toBe(0);
    expect(r.waits().at(-1)).toBe("agent still running after stop");
  }
});

test("a walk that still sees the agent keeps the stop waiting", async () => {
  const r = rig();
  const sentAt = await r.sendStop();
  r.observe("running", sentAt + 1);
  for (let i = 0; i < 3; i++) await r.tick();
  expect(r.stopped()).toBe(0);
  expect(r.waits().at(-1)).toBe("agent still running after stop");
});

test("a walk that could not tell (unknown) keeps the stop waiting", async () => {
  const r = rig();
  const sentAt = await r.sendStop();
  r.observe("unknown", sentAt + 1);
  for (let i = 0; i < 3; i++) await r.tick();
  expect(r.stopped()).toBe(0);
  expect(r.waits().at(-1)).toBe("agent still running after stop");
});

// The decider side, on a bare store: a Lead the loop stopped (its member_stopped event with sent_at)
// whose worker still reads presence running from Orca's open dispatch.
function standing() {
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzstopwalk-decide-")); temps.push(root);
  const s = open(root); stores.push(s);
  s.upsert("projects", { label: "p" }, { observed_at: 1 });
  s.upsert("squads", { project: "p", topic: "one" }, { run_id: "run_one", repo: "path:/fake", observed_at: 1, updated_at: 1, status: "running" });
  s.upsert("members", { project: "p", squad: "one", role: "lead", suffix: "" }, { wt: "wt_lead", status: "running", want: "running", want_at: T - 2000, placed_at: T - 1000, observed_at: 1, updated_at: 1 });
  const m = () => s.get("members", { project: "p", squad: "one", role: "lead", suffix: "" })!;
  const sent = T - 100;
  s.event("member_stopped", { project: "p", squad: "one", member: "wt_lead", payload: { id: Number(m().id), why: "limit", sent_at: sent } });
  const worker = (walk: string, accountAt: number) => s.upsert("observed_workers", { project: "p", wt: "wt_lead" },
    { presence: "running", walk, dispatch: "running", account_at: accountAt, state: "idle", observed_at: T });
  const ctx: TickCtx = { store: s, project: "", tick: 1, now: T, fired: [], poked: new Set() };
  const starts = () => decide(ctx).filter((a) => a.kind === "member" && !(a.payload as { stop?: boolean }).stop).map((a) => a.subject);
  return { s, m, sent, worker, starts };
}

