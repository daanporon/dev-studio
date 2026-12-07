// liveness-run.test.ts — the Run half of liveness.test.ts (split by U17): the verdicts liveness reads off a Run's
// dispatch (a crash by dispatch settle, dispatchVerdict), its relayed questions and worker_done, and the production
// Orca observer's dispatch reads. It goes with that code in U18 (docs/backends/tests-to-delete.txt). Each runs the
// real tick on a copy of tests/fixtures/loop/state with a world observer standing in for Orca.
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator, TickCtx } from "../../bin/loop/core/plugins.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import liveness, { builderHead, dispatchVerdict, leadVerdict } from "../../bin/loop/reconcilers/liveness.ts";
import { pick } from "../../bin/loop/capacity/pick.ts";
import ready from "../../bin/loop/reconcilers/ready.ts";
import { FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { orcaObserver } from "../../bin/loop/observers/orca.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const T = 1_800_000_000;
const MIN = 60;
const W = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo/";
const STUDIO = `${W}ds-fx-studio`, LEAD = `${W}ds-dev-studio-lead-demo`, THINKER = `${W}ds-dev-studio-thinker-demo`;
const B2 = `${W}ds-dev-studio-builder-u2-sqlite-store-migrations-and-demo`; // u2's Builder (dispatched, not in members)

type Seen = { state?: string; out?: number; agents?: number; unread?: number; limited?: string | null; dispatch?: string; dispatchId?: string; dispatchAt?: number; dispatchSeenAt?: number | null; said?: string; terminals?: string[] };
const temps: string[] = [], stores: Store[] = [];
const readHead = builderHead.read;
afterEach(() => {
  builderHead.read = readHead;
  delete process.env.DS_NOW;
  delete process.env.DS_SWEEP_SPAWN_GRACE_MIN;
  delete process.env.DS_SWEEP_CRASH_WINDOW_MIN;
  for (const s of stores.splice(0)) s.close();
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

// The fixture squad `demo`, all idle and healthy; `world` is what Orca shows (a missing wt is GONE).
function setup() {
  const root = mkdtempSync(join(tmpdir(), "zzloop-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  copyFileSync(join(import.meta.dir, "..", "fixtures", "loop", "run", "demo-orca.json"), join(root, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  const s = open(root); stores.push(s); importJson(s);
  { // the fixture approves only demo-plan.md; u3/u4 run on demo-loop-plan.md (U157: unapproved plans get no Builder)
    const row = s.get("squads", { project: "fx", topic: "demo" })!;
    const doc = JSON.parse(String(row.doc ?? "{}"));
    s.upsert("squads", { project: "fx", topic: "demo" },
      { doc: JSON.stringify({ ...doc, approved_plans: [...(doc.approved_plans ?? []), "/state/fx/squads/demo-loop-plan.md"] }) });
  }
  const world = new Map<string, Seen>([STUDIO, LEAD, THINKER, B2].map((wt) => [wt, { state: "idle", agents: 1 }]));
  const acted: Action[] = [];
  const act: Actuator & { fail?: boolean } = {
    act(a, c) {
      acted.push(a);
      if (a.kind === "run-switch" && (a.payload as Row).liveness) c.store.upsert("episodes", { project: a.project, subject: a.subject, kind: "req" }, {
        squad: a.squad, started_at: c.now, ended_at: null, count: 1, episode_key: a.episode, state: "sent", source: "loop", observed_at: c.now,
      });
      if (act.fail && a.kind === "poke") c.store.upsert("episodes", { project: a.project, subject: a.subject, kind: "action:poke" }, { state: "failed" });
    },
  };
  const observer = { name: "world", run(c: TickCtx) {
    c.store.db.run("UPDATE observed_workers SET gone_at = ? WHERE project = ?", [c.now, c.project]);
    c.store.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = ?", [c.now, c.project]);
    for (const [wt, w] of world) {
      c.store.upsert("observed_workers", { project: c.project, wt }, { state: w.state ?? "idle", last_output_at: w.out ?? null, unread: w.unread ?? 0,
        limited: w.limited ?? null, dispatch_id: w.dispatchId ?? (w.dispatch ? `ctx_${w.dispatchAt}` : null), dispatch: w.dispatch ?? null, dispatch_at: w.dispatchAt ?? null,
        dispatch_seen_at: w.dispatchSeenAt !== undefined ? w.dispatchSeenAt : c.now,
        said: w.said ?? null, observed_at: c.now, gone_at: null });
      c.store.upsert("observed_worktrees", { project: c.project, wt }, { doc: { agents: w.agents ?? 1 }, observed_at: c.now, gone_at: null });
      for (const [i, handle] of (w.terminals ?? []).entries()) c.store.upsert("observed_terminals", { project: c.project, handle }, {
        wt, doc: { newest: i === 0 }, observed_at: c.now, gone_at: null,
      });
    }
  } };
  const loop = new Loop(s, { observers: [observer], reconcilers: [liveness, ready] }, act, { projects: () => ["fx"] });
  const tick = async (at: number) => { process.env.DS_NOW = String(at); return (await loop.tick(at)).acted; };
  const reqs = (target: string) => acted.filter((a) => a.kind === "request.file" && (a.payload as Row).target === target);
  const text = (a: Action) => String((a.payload as Row).text);
  const pokes = () => acted.filter((a) => a.kind === "poke");
  const alerts = () => acted.filter((a) => a.kind === "alert");
  // U46: the fixture's unit with a dangling ext ref now has a Studio card; these tests are about liveness.
  s.db.run("UPDATE units SET ext_deps = '[]', hold = 1 WHERE slug = 'u10-ext-missing'");
  const sinceAll = (at: number) => s.db.run("UPDATE members SET since = ? WHERE project = 'fx'", [new Date(at * 1000).toISOString()]);
  return { s, world, act, acted, tick, reqs, text, pokes, alerts, sinceAll };
}

describe("U64: a standing role that settles or exits soon after a start crashed", () => {
  const iso = (t: number) => new Date(t * 1000).toISOString();
  // A restart stamps members.started (squad-state set-member-model); since stays the first spawn, long before.
  const restart = (t: ReturnType<typeof setup>, wt: string, at: number) =>
    t.s.db.run("UPDATE members SET since = ?, started = ? WHERE project = 'fx' AND wt = ?", [iso(T - 3 * 3600), iso(at), wt]);
  const member = (t: ReturnType<typeof setup>, wt: string) => t.s.db.query("SELECT agent, model FROM members WHERE project = 'fx' AND wt = ?").get(wt) as Row;
  const crashRow = (t: ReturnType<typeof setup>, key: string) => t.s.get("episodes", { project: "fx", subject: key, kind: "crash" });

  test("a Lead whose dispatch settles succeeded 2 minutes after a restart is a crash: one restart request", async () => {
    const t = setup();
    restart(t, LEAD, T);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "succeeded", dispatchAt: T + 2 * MIN });
    await t.tick(T + 2 * MIN);
    expect(t.reqs("_studio").map(t.text)).toEqual(["restart lead of demo (crashed: settled 2 min after a start on claude:sonnet)\n"]);
    expect(crashRow(t, "demo.lead")).toMatchObject({ episode_key: "claude:sonnet", count: 1, state: "settled", started_at: T });
    expect(t.alerts()).toEqual([]);
    await t.tick(T + 3 * MIN);   // the same start: handled once
    expect(t.reqs("_studio").length).toBe(1);
  });

  test("a second crash in a row on the same agent and model raises one alert and the next start may use that rung again", async () => {
    const t = setup();
    restart(t, LEAD, T);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "completed", dispatchAt: T + 2 * MIN });
    await t.tick(T + 2 * MIN);
    const T2 = T + 4 * MIN;
    restart(t, LEAD, T2);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "completed", dispatchAt: T2 + 2 * MIN, said: "Done. Sending worker_done." });
    await t.tick(T2 + 2 * MIN);
    await t.tick(T2 + 3 * MIN);
    expect(t.alerts().length).toBe(1);
    const a = t.alerts()[0].payload as Row;
    expect(String(a.text)).toBe("lead of demo (crashed: settled 2 min after a start on claude:sonnet) — the second crash in a row on claude:sonnet; the next start may use it again. Last output: Done. Sending worker_done.");
    expect(t.reqs("_studio").map(t.text)).toEqual([
      "restart lead of demo (crashed: settled 2 min after a start on claude:sonnet)\n",
      "restart lead of demo (crashed: settled 2 min after a start on claude:sonnet)\n",
    ]);
    expect(t.s.db.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'member_avoid'").get()).toEqual({ n: 0 });
    t.s.upsert("config", { project: "fx", file: "roles.conf", key: "lead" }, { value: "claude sonnet always", observed_at: T });
    t.s.upsert("accounts", { agent: "claude", account: "a1" }, { observed_at: T });
    t.s.upsert("observed_accounts", { agent: "claude", account: "a1" }, { plan: "Max", session_pct: "0", weekly_pct: "0", session_reset: T + 3600, weekly_reset: T + 86400, observed_at: T });
    expect(pick(t.s, { project: "fx", role: "lead", member: Number(t.s.db.query("SELECT id FROM members WHERE wt = ?").get(LEAD)!.id) }, T2 + 4 * MIN)).toMatchObject({ model: "sonnet" });

    // A third start on that rung that crashes again: an alert, no request (never a third restart into it).
    const T3 = T2 + 5 * MIN;
    restart(t, LEAD, T3);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "completed", dispatchAt: T3 + MIN });
    await t.tick(T3 + MIN);
    expect(t.reqs("_studio").length).toBe(2);
    expect(t.alerts().map((x) => String((x.payload as Row).text))).toContainEqual(expect.stringContaining("crash 3 in a row on claude:sonnet; not restarted again"));

    // Its agent then exits and stays gone, past the window and past rebreak: still parked — the
    // generic break path neither restarts it into that crash again nor says it "broke again".
    const alerts = t.alerts().length;
    t.world.set(LEAD, { state: "idle", agents: 0, dispatch: "completed", dispatchAt: T3 + MIN });
    for (const m of [12, 20, 45]) await t.tick(T3 + m * MIN);
    expect(t.reqs("_studio").length).toBe(2);
    expect(t.alerts().length).toBe(alerts);
  });

  test("two Thinker crashes do not bar the model: the next pick still has the rung", async () => {
    const t = setup();
    t.s.upsert("config", { project: "fx", file: "roles.conf", key: "thinker" }, { value: "claude opus spawn high claude:opus:low:Max Ultra", observed_at: T });
    for (const [account, plan] of [["ultra", "Ultra"], ["max", "Max"]]) {
      t.s.upsert("accounts", { agent: "claude", account }, { observed_at: T });
      t.s.upsert("observed_accounts", { agent: "claude", account }, { plan, session_pct: "0", weekly_pct: "0", session_reset: T + 3600, weekly_reset: T + 86400, observed_at: T });
    }
    t.s.db.run("UPDATE members SET account = 'ultra' WHERE wt = ?", [THINKER]);
    for (const at of [T, T + 4 * MIN]) {
      restart(t, THINKER, at);
      t.world.set(THINKER, { state: "idle", agents: 1, dispatch: "completed", dispatchAt: at + 2 * MIN });
      await t.tick(at + 2 * MIN);
    }
    const m = t.s.db.query("SELECT id FROM members WHERE wt = ?").get(THINKER) as Row;
    expect(pick(t.s, { project: "fx", role: "thinker", member: Number(m.id) }, T + 6 * MIN)).toMatchObject({ plan: "Ultra", effort: "high" });
  });

  test("a settle after the window is handled as before: nothing", async () => {
    const t = setup();
    restart(t, LEAD, T);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "succeeded", dispatchAt: T + 11 * MIN });
    await t.tick(T + 11 * MIN);
    expect(t.acted).toEqual([]);
    expect(crashRow(t, "demo.lead")).toBeNull();
  });

  test("crash_window_min is a knob: DS_SWEEP_CRASH_WINDOW_MIN=1 makes a settle at 2 minutes a clean finish", async () => {
    process.env.DS_SWEEP_CRASH_WINDOW_MIN = "1";
    const t = setup();
    restart(t, LEAD, T);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "succeeded", dispatchAt: T + 2 * MIN });
    await t.tick(T + 2 * MIN);
    expect(t.acted).toEqual([]);
  });

  test("a settle from before the start (the previous dispatch) is no crash", async () => {
    const t = setup();
    restart(t, LEAD, T);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "completed", dispatchAt: T - MIN });
    await t.tick(T + 2 * MIN);
    expect(t.acted).toEqual([]);
  });

  test("the loop's own restart stop is no crash: a restart wish after the start stands the rule down until the new start", async () => {
    const t = setup();
    restart(t, LEAD, T);
    t.s.db.run("UPDATE members SET restart_at = ? WHERE project = 'fx' AND wt = ?", [T + 5 * MIN, LEAD]);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "canceled", dispatchAt: T + 5 * MIN });
    await t.tick(T + 5 * MIN);
    expect(t.reqs("_studio")).toEqual([]);
    expect(crashRow(t, "demo.lead")).toBeNull();
    // set-member-model stamps the new start: the old stop is before it, so still no crash.
    restart(t, LEAD, T + 6 * MIN);
    await t.tick(T + 7 * MIN);
    expect(t.reqs("_studio")).toEqual([]);
  });

  test("a satisfied restart wish does not silence a later crash: past the crash window the rule counts again", async () => {
    const t = setup();
    restart(t, LEAD, T);
    // A restart wish written long before this start (already satisfied by it): no stand-down.
    t.s.db.run("UPDATE members SET restart_at = ? WHERE project = 'fx' AND wt = ?", [T - 3600, LEAD]);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "succeeded", dispatchAt: T + 2 * MIN });
    await t.tick(T + 2 * MIN);
    expect(crashRow(t, "demo.lead")).toMatchObject({ count: 1, state: "settled" });
  });

  test("a settle whose time is unknown (first seen already settled) is no crash", async () => {
    const t = setup();
    restart(t, LEAD, T);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "completed" });
    await t.tick(T + 2 * MIN);
    expect(t.acted).toEqual([]);
  });

  test("U89: a settle the loop did after its own rebind is no crash: the bind took", async () => {
    const t = setup();
    restart(t, LEAD, T);
    t.world.set(LEAD, { state: "idle", agents: 1, dispatch: "failed", dispatchAt: T + 2 * MIN });
    const dispatch = `ctx_${T + 2 * MIN}`;
    t.s.event("member_rebound", { project: "fx", squad: "demo", member: LEAD, payload: { run: "run_x", wt: LEAD, handle: "term_l", was: null, task: "task_1", from: "task_old", dispatch, fenced: null, at: T } });
    t.s.event("member_rebound_settled", { project: "fx", squad: "demo", member: LEAD, payload: { run: "run_x", wt: LEAD, handle: "term_l", task: "task_1", dispatch, at: T + 2 * MIN } });
    await t.tick(T + 2 * MIN);
    expect(t.acted).toEqual([]);
    expect(crashRow(t, "demo.lead")).toBeNull();
  });

  test("a Builder whose dispatch settles succeeded is not a crash", async () => {
    const t = setup();
    t.sinceAll(T);
    t.world.set(B2, { state: "idle", agents: 1, dispatch: "succeeded", dispatchAt: T + 2 * MIN });
    await t.tick(T + 2 * MIN);
    expect(t.acted).toEqual([]);
  });
});

describe("U100: a standing role's dispatch word is the loop's own verdict", () => {
  const iso = (t: number) => new Date(t * 1000).toISOString();
  const restart = (t: ReturnType<typeof setup>, wt: string, at: number) =>
    t.s.db.run("UPDATE members SET since = ?, started = ? WHERE project = 'fx' AND wt = ?", [iso(T - 3 * 3600), iso(at), wt]);
  const crashRow = (t: ReturnType<typeof setup>, key: string) => t.s.get("episodes", { project: "fx", subject: key, kind: "crash" });
  const verdict = (t: ReturnType<typeof setup>, wt: string, at: number) => dispatchVerdict(t.s, "fx", "demo", wt, at);
  const fresh = (dispatch: string, dispatchAt: number) => ({ state: "idle", agents: 1, dispatch, dispatchAt } as Seen);

  test("open for a fresh open dispatch, settled for a fresh settled one", async () => {
    const t = setup();
    t.sinceAll(T);
    t.world.set(LEAD, fresh("dispatched", T));
    t.world.set(THINKER, fresh("succeeded", T));
    await t.tick(T);
    expect([verdict(t, LEAD, T), verdict(t, THINKER, T)]).toEqual(["open", "settled"]);
  });

  test("rebound for a fresh dispatch the loop settled itself after a rebind", async () => {
    const t = setup();
    restart(t, LEAD, T);
    t.world.set(LEAD, fresh("failed", T + 2 * MIN));
    const dispatch = `ctx_${T + 2 * MIN}`;
    t.s.event("member_rebound_settled", { project: "fx", squad: "demo", member: LEAD, payload: { dispatch, at: T + 2 * MIN } });
    await t.tick(T + 2 * MIN);
    expect(verdict(t, LEAD, T + 2 * MIN)).toBe("rebound");
    expect(t.acted).toEqual([]);
  });

  test("unknown with no row, no dispatch, or a read older than twice the knob", async () => {
    const t = setup();
    t.sinceAll(T);
    t.world.set(LEAD, fresh("succeeded", T));
    await t.tick(T);
    expect(verdict(t, LEAD, T)).toBe("settled");
    expect(verdict(t, LEAD, T + 10 * MIN + 1)).toBe("unknown"); // stale: past 2 x DISPATCH_READ_MIN (5)
    expect(verdict(t, `${W}no-such-wt`, T)).toBe("unknown");    // no row
    t.world.set(THINKER, { state: "idle", agents: 1 });
    await t.tick(T);
    expect(verdict(t, THINKER, T)).toBe("unknown");             // no dispatch on the row
  });

  test("a stale settled dispatch is no crash: the display keeps the agent state, not a restart", async () => {
    const t = setup();
    restart(t, LEAD, T);
    // Settled two minutes after the start, but the loop last read dispatches an hour ago.
    t.world.set(LEAD, { ...fresh("succeeded", T + 2 * MIN), dispatchSeenAt: T - 60 * MIN });
    await t.tick(T + 3 * MIN);
    expect(t.acted).toEqual([]);
    expect(crashRow(t, "demo.lead")).toBeNull();
  });
});

describe("U69: an idle Builder with an open unit", () => {
  const IDLE = { state: "idle", agents: 1, out: T, said: "waiting for a go-ahead" } as Seen;
  // The unit open with no PR, and its Builder a squad member (wake() pokes members only).
  const stale = (t: ReturnType<typeof setup>) => {
    t.s.db.run("UPDATE units SET pr = NULL, hold = NULL, doc = NULL WHERE builder_wt = ?", [B2]);
    t.s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, since, observed_at, updated_at) VALUES ('fx', 'demo', ?, 'builder', 'u2', 'claude', 'running', ?, ?, ?)", [B2, new Date((T - 7200) * 1000).toISOString(), T, T]);
  };
  const nudges = (t: ReturnType<typeof setup>) => t.pokes().filter((a) => a.subject.split("|")[0] === B2);

  const RUN = "run_fixture01", DISPATCH = "ctx_builder_current";
  const current = () => {
    const t = setup(); stale(t); t.sinceAll(T - 3600);
    t.world.set(B2, { ...IDLE, dispatch: "dispatched", dispatchId: DISPATCH, terminals: ["term_b2"] });
    return t;
  };
  const question = (t: ReturnType<typeof setup>, id = "canonical", facts: Row = {}) => t.s.upsert("relayed", { msg_id: id }, {
    project: "fx", squad: "demo", run_id: RUN, from_handle: `dispatch:${DISPATCH}`, type: "question",
    payload: { taskId: "task_builder", dispatchId: DISPATCH, question: "Which approach?" }, seen_at: T - 3600, ...facts,
  });
  const reply = (t: ReturnType<typeof setup>, id = "canonical", facts: Row = {}) => t.s.request("reply", {
    id, run: RUN, answer: "Proceed", ...(facts.payload as Row ?? {}),
  }, { project: String(facts.project ?? "fx"), squad: String(facts.squad ?? "demo") }).row;
  const complete = (t: ReturnType<typeof setup>, r: Row, result: Row = { ok: true }) => t.s.db.run(
    "UPDATE requests SET done_at = ?, result = ? WHERE id = ?", [T + 30 * MIN, JSON.stringify(result), Number(r.id)],
  );
  const idleEpisode = (t: ReturnType<typeof setup>) => t.s.get("episodes", { project: "fx", subject: "demo.builder-u2.idle", kind: "idle" });
  const waiting = (t: ReturnType<typeof setup>) => {
    expect(nudges(t)).toEqual([]); expect(t.reqs("demo")).toEqual([]);
    expect(idleEpisode(t)?.state).toBe("waiting");
  };

  // Reuse the state/actions fixture, with the production observer's dispatch-read cadence.
  const observed = () => {
    const t = current(), o = FakeOrca.recorded(join(FIXTURE, "..", "orca"));
    o.mail = [];
    o.worktrees = o.worktrees.map((w) => ({ ...w, lastOutputAt: T * 1000,
      agents: [{ state: "idle", stateStartedAt: (T - 3600) * 1000 }] }));
    o.worktrees.push({ worktreeId: B2, lastOutputAt: T * 1000,
      agents: [{ state: "idle", stateStartedAt: (T - 3600) * 1000 }] });
    o.dirs.get("fx")!.push({ squad: "demo", role: "builder", suffix: "u2", wt: B2, run_id: RUN, terminals: ["term_b2"] });
    const dispatch = (id: string | null) => o.runs.set(RUN, [
      { wt: LEAD, id: "ctx_lead", status: "dispatched" }, { wt: THINKER, id: "ctx_thinker", status: "dispatched" },
      ...(id ? [{ wt: B2, id, status: "dispatched" }] : []),
    ]);
    dispatch(DISPATCH);
    const loop = new Loop(t.s, { observers: [orcaObserver(o)], reconcilers: [liveness] }, t.act, { projects: () => ["fx"] });
    const tick = async (at: number) => { process.env.DS_NOW = String(at); return (await loop.tick(at)).acted; };
    const held = () => t.s.db.run("UPDATE units SET hold = 1 WHERE builder_wt = ?", [B2]);
    return { ...t, o, tick, dispatch, held };
  };
  const failDispatchReads = (t: ReturnType<typeof observed>) => {
    const read = t.o.dispatches.bind(t.o);
    t.o.dispatches = async (run) => { t.o.calls.dispatches.push(run); throw new Error("dispatch read unavailable"); };
    return () => { t.o.dispatches = read; };
  };
  const ownActions = (t: ReturnType<typeof observed>) => t.acted.filter((a) => a.subject.split("|")[0] === B2 || a.subject === "demo.builder-u2.idle");

  test("production observer: a new held-unit question stays quiet before the next periodic dispatch read", async () => {
    const t = observed(); await t.tick(T);
    expect(t.o.calls.dispatches).toHaveLength(1);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })).toMatchObject({ dispatch_id: DISPATCH, dispatch_seen_at: T });
    t.dispatch("ctx_replacement"); t.held();
    question(t, "new-terminal", { from_handle: "term_b2", seen_at: T + 30, payload: { dispatchId: "ctx_replacement" } });
    await t.tick(T + MIN);
    expect(t.s.get("observed_terminals", { project: "fx", handle: "term_b2" })).toMatchObject({ observed_at: T + MIN, gone_at: null });
    expect(t.acted).toEqual([]);
    await t.tick(T + 5 * MIN); waiting(t);
  });

  test("production observer: a verified replacement releases only its old question on a held unit", async () => {
    const t = observed(); t.held(); question(t, "old-terminal", { from_handle: "term_b2" });
    await t.tick(T); waiting(t);
    t.dispatch("ctx_replacement"); await t.tick(T + 5 * MIN);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })).toMatchObject({ dispatch_id: "ctx_replacement", dispatch_seen_at: T + 5 * MIN });
    expect(nudges(t)).toEqual([]); expect(t.reqs("demo")).toHaveLength(1);
    expect(t.text(t.reqs("demo")[0])).toContain("idle:");
  });

  test("production observer: a newly seen dispatch sender is associated by the current listing, not its payload", async () => {
    const t = observed(); await t.tick(T); t.held(); t.dispatch("ctx_replacement");
    question(t, "new-dispatch", { from_handle: "dispatch:ctx_replacement", seen_at: T + 30, payload: { dispatchId: "ctx_untrusted_payload" } });
    await t.tick(T + MIN); waiting(t);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })).toMatchObject({ dispatch_id: "ctx_replacement", dispatch_seen_at: T + MIN });
  });

  test("production observer: a failed dispatch read defers a new question decision until a successful read", async () => {
    const t = observed(); await t.tick(T);
    t.dispatch("ctx_replacement"); t.held();
    question(t, "new-terminal", { from_handle: "term_b2", seen_at: T + 30, payload: { dispatchId: "ctx_replacement" } });
    const read = t.o.dispatches.bind(t.o);
    t.o.dispatches = async (run) => { t.o.calls.dispatches.push(run); throw new Error("dispatch read unavailable"); };
    await t.tick(T + 5 * MIN);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_seen_at).toBe(T);
    t.o.dispatches = read; await t.tick(T + 5 * MIN + 1);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })).toMatchObject({ dispatch_id: "ctx_replacement", dispatch_seen_at: T + 5 * MIN + 1 });
    expect(t.acted).toEqual([]); waiting(t);
  });

  test("production observer: checked-absent dispatch evidence does not retain an old question wait", async () => {
    const t = observed(); t.held(); question(t, "old-terminal", { from_handle: "term_b2" });
    await t.tick(T); waiting(t);
    t.dispatch(null); await t.tick(T + 5 * MIN);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })).toMatchObject({ dispatch_id: null, dispatch_seen_at: T + 5 * MIN });
    expect(t.reqs("demo")).toHaveLength(1);
  });

  test("production observer: a Builder-only Run can verify replacement instead of retaining its old question forever", async () => {
    const t = observed(); t.held(); question(t, "old-terminal", { from_handle: "term_b2" });
    await t.tick(T); waiting(t);
    t.s.db.run("UPDATE members SET status = 'gone' WHERE project = 'fx' AND role != 'builder'");
    t.dispatch("ctx_replacement"); await t.tick(T + 5 * MIN);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })).toMatchObject({ dispatch_id: "ctx_replacement", dispatch_seen_at: T + 5 * MIN });
    expect(t.acted.filter((a) => a.kind === "request.file" && String((a.payload as Row).text).startsWith("idle:"))).toHaveLength(1);
  });

  test("production observer: 100 unavailable bindings defer only the uncertain Builder, then confirm its current question", async () => {
    const t = observed(), other = `${W}ds-dev-studio-builder-u1-spike-loop-as-coordinator-demo`;
    t.s.db.run("UPDATE units SET status = 'dispatched', pr = NULL, hold = NULL, doc = NULL WHERE builder_wt = ?", [other]);
    await t.tick(T); t.held(); t.dispatch("ctx_replacement");
    question(t, "uncertain", { from_handle: "term_b2", seen_at: T + 30, payload: { dispatchId: "ctx_replacement" } });
    const read = t.o.dispatches.bind(t.o);
    t.o.dispatches = async (run) => { t.o.calls.dispatches.push(run); throw new Error("dispatch read unavailable"); };
    const own = () => t.acted.filter((a) => a.subject.split("|")[0] === B2 || a.subject === "demo.builder-u2.idle");
    for (let i = 0; i < 100; i++) {
      await t.tick(T + (25 + 25 * i) * MIN);
      expect(own()).toEqual([]); expect(idleEpisode(t)).toBeNull();
      expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_seen_at).toBe(T);
    }
    expect(t.acted.filter((a) => a.kind === "poke" && a.subject.split("|")[0] === other)).toHaveLength(2);
    expect(t.acted.filter((a) => a.kind === "request.file" && a.member === "builder-u1-spike-loop-as-coordinator")).toHaveLength(1);
    expect(t.o.calls.dispatches).toHaveLength(101);
    t.o.dispatches = read; await t.tick(T + 2501 * MIN);
    expect(own()).toEqual([]); expect(idleEpisode(t)?.state).toBe("waiting");
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_id).toBe("ctx_replacement");
  });

  test("production observer: 100 failed first binding reads keep a current question from filing idle recovery", async () => {
    const t = observed(); t.held();
    question(t, "first-current", { from_handle: "term_b2", payload: { dispatchId: DISPATCH } });
    const read = t.o.dispatches.bind(t.o);
    t.o.dispatches = async (run) => { t.o.calls.dispatches.push(run); throw new Error("dispatch read unavailable"); };
    const own = () => t.acted.filter((a) => a.subject.split("|")[0] === B2 || a.subject === "demo.builder-u2.idle");
    for (let i = 0; i < 100; i++) {
      await t.tick(T + (25 + 25 * i) * MIN);
      expect(own()).toEqual([]); expect(idleEpisode(t)).toBeNull();
      expect(t.s.get("observed_workers", { project: "fx", wt: B2 })).toMatchObject({ dispatch_id: null, dispatch_seen_at: null });
    }
    t.o.dispatches = read; await t.tick(T + 2501 * MIN);
    expect(own()).toEqual([]); expect(idleEpisode(t)?.state).toBe("waiting");
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_id).toBe(DISPATCH);
  });

  test("production observer: 100 failed first binding reads defer old-only recovery until a different binding is verified", async () => {
    const t = observed(); t.held();
    question(t, "first-old", { from_handle: "term_b2", payload: { dispatchId: "ctx_old" } });
    const read = t.o.dispatches.bind(t.o);
    t.o.dispatches = async (run) => { t.o.calls.dispatches.push(run); throw new Error("dispatch read unavailable"); };
    const own = () => t.acted.filter((a) => a.subject.split("|")[0] === B2 || a.subject === "demo.builder-u2.idle");
    for (let i = 0; i < 100; i++) {
      await t.tick(T + (25 + 25 * i) * MIN);
      expect(own()).toEqual([]); expect(idleEpisode(t)).toBeNull();
    }
    t.o.dispatches = read; await t.tick(T + 2501 * MIN);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_id).toBe(DISPATCH);
    expect(own().filter((a) => a.kind === "request.file")).toHaveLength(1);
    expect(idleEpisode(t)?.state).toBe("reported");
  });

  test("production observer: 100 failed first binding reads keep a dispatch question pending until its binding is confirmed", async () => {
    const t = observed(); t.held();
    question(t, "first-dispatch", { from_handle: `dispatch:${DISPATCH}`, payload: { dispatchId: DISPATCH } });
    const restore = failDispatchReads(t);
    for (let i = 0; i < 100; i++) {
      await t.tick(T + (25 + 25 * i) * MIN);
      expect(ownActions(t)).toEqual([]); expect(idleEpisode(t)).toBeNull();
      expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_seen_at).toBeNull();
    }
    restore(); await t.tick(T + 2501 * MIN);
    expect(ownActions(t)).toEqual([]); expect(idleEpisode(t)?.state).toBe("waiting");
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_id).toBe(DISPATCH);
  });

  test("production observer: a retired dispatch question permits one report after the first successful binding read", async () => {
    const t = observed(); t.held();
    question(t, "retired-dispatch", { from_handle: "dispatch:ctx_retired", payload: { dispatchId: "ctx_retired" } });
    const restore = failDispatchReads(t);
    for (let i = 0; i < 100; i++) {
      await t.tick(T + (25 + 25 * i) * MIN);
      expect(ownActions(t)).toEqual([]); expect(idleEpisode(t)).toBeNull();
    }
    restore(); await t.tick(T + 2501 * MIN);
    expect(ownActions(t).filter((a) => a.kind === "request.file")).toHaveLength(1);
    expect(idleEpisode(t)?.state).toBe("reported");
  });

  test("production observer: another live Builder's dispatch question does not block first-binding recovery", async () => {
    const t = observed(), other = `${W}ds-dev-studio-builder-u1-spike-loop-as-coordinator-demo`;
    t.o.runs.get(RUN)!.push({ wt: other, id: "ctx_other_builder", status: "dispatched" });
    await t.tick(T);
    t.s.db.run("UPDATE observed_workers SET dispatch_id = NULL, dispatch = NULL, dispatch_seen_at = NULL WHERE project = 'fx' AND wt = ?", [B2]);
    t.held();
    question(t, "theirs", { from_handle: "dispatch:ctx_other_builder", seen_at: T + 30, payload: { dispatchId: "ctx_other_builder" } });
    failDispatchReads(t); await t.tick(T + 25 * MIN);
    expect(t.s.get("observed_workers", { project: "fx", wt: other })?.dispatch_id).toBe("ctx_other_builder");
    expect(ownActions(t).filter((a) => a.kind === "request.file")).toHaveLength(1);
    expect(idleEpisode(t)?.state).toBe("reported");
  });

  test("production observer: 100 failed reads preserve the episode, then verified replacement releases an old-only question", async () => {
    const t = observed(); t.held(); question(t, "old-terminal", { from_handle: "term_b2" });
    await t.tick(T); waiting(t); const episode = idleEpisode(t);
    t.dispatch("ctx_replacement"); const read = t.o.dispatches.bind(t.o);
    t.o.dispatches = async (run) => { t.o.calls.dispatches.push(run); throw new Error("dispatch read unavailable"); };
    for (let i = 0; i < 100; i++) {
      await t.tick(T + (25 + 25 * i) * MIN);
      expect(t.acted).toEqual([]); expect(idleEpisode(t)).toEqual(episode);
      expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_seen_at).toBe(T);
    }
    t.o.dispatches = read; await t.tick(T + 2501 * MIN);
    expect(t.reqs("demo")).toHaveLength(1); expect(idleEpisode(t)?.state).toBe("reported");
  });

  test("production observer: two eligible Builders share one current Run read per tick", async () => {
    const t = observed(), other = `${W}ds-dev-studio-builder-u1-spike-loop-as-coordinator-demo`;
    t.s.db.run("UPDATE units SET status = 'dispatched', pr = NULL, hold = 1, doc = NULL WHERE builder_wt = ?", [other]);
    t.o.runs.get(RUN)!.push({ wt: other, id: "ctx_other_builder", status: "dispatched" });
    t.held(); question(t, "own", { from_handle: "term_b2" });
    question(t, "other", { from_handle: "term_b1", payload: { dispatchId: "ctx_other_builder" } });
    await t.tick(T); await t.tick(T + MIN);
    expect(t.acted).toEqual([]); expect(t.o.calls.dispatches).toEqual([RUN, RUN]);
    for (const wt of [B2, other]) expect(t.s.get("observed_workers", { project: "fx", wt })?.dispatch_seen_at).toBe(T + MIN);
  });

  test("production observer: an unassociated unknown dispatch question cannot defer unrelated recovery", async () => {
    const t = observed(); await t.tick(T); t.held();
    question(t, "unknown", { from_handle: "dispatch:ctx_unknown", seen_at: T + 30, payload: { taskId: "task_unknown", dispatchId: "ctx_unknown" } });
    t.o.dispatches = async (run) => { t.o.calls.dispatches.push(run); throw new Error("dispatch read unavailable"); };
    await t.tick(T + MIN);
    expect(t.reqs("demo")).toHaveLength(1); expect(idleEpisode(t)?.state).toBe("reported");
  });

  test("production observer: checked absence retains a supported terminal-only question", async () => {
    const t = observed(); t.dispatch(null); t.held();
    question(t, "terminal-only", { from_handle: "term_b2", payload: null });
    await t.tick(T); await t.tick(T + MIN); waiting(t);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })).toMatchObject({ dispatch_id: null, dispatch_seen_at: T + MIN });
  });

  test("production observer: independent U69 guards do not request an extra question read", async () => {
    for (const guard of ["pr", "wait", "off", "pause", "limited"]) {
      const t = observed(); await t.tick(T);
      t.o.worktrees.find((w) => w.worktreeId === B2)!.lastOutputAt = (T - 25 * MIN) * 1000;
      question(t, "candidate", { from_handle: "term_b2", seen_at: T + 30 });
      if (guard === "pr") t.s.db.run("UPDATE units SET pr = '99' WHERE builder_wt = ?", [B2]);
      if (guard === "wait") t.s.db.run("UPDATE units SET doc = '{\"waiting_on\":\"operator\"}' WHERE builder_wt = ?", [B2]);
      if (guard === "off") t.s.upsert("config", { project: "fx", file: "limits.conf", key: "stale_min" }, { value: "0", observed_at: T });
      if (guard === "pause") t.s.pause({ scope: "member", project: "fx", squad: "demo", role: "builder", suffix: "u2" });
      if (guard === "limited") t.s.db.run("UPDATE members SET limited_until = ? WHERE wt = ?", [T + 3600, B2]);
      await t.tick(T + MIN);
      // Pausing already requests a binding read each tick, independently of U69.
      expect(t.o.calls.dispatches).toHaveLength(guard === "pause" ? 2 : 1);
      expect(t.acted.filter((a) => a.subject.split("|")[0] === B2 || a.subject === "demo.builder-u2.idle")).toEqual([]);
    }
  });

  test("a current native dispatch question suppresses the stale nudge and idle report", async () => {
    const t = current(); question(t);
    await t.tick(T + 25 * MIN); await t.tick(T + 60 * MIN);
    expect(t.s.get("observed_workers", { project: "fx", wt: B2 })?.dispatch_id).toBe(DISPATCH);
    expect(t.s.get("relayed", { msg_id: "canonical" })).toMatchObject({ type: "question", from_handle: `dispatch:${DISPATCH}`, run_id: RUN });
    waiting(t);
  });

  test("100 full ticks: an old unanswered question survives later output, forwarding, taking and acknowledgment", async () => {
    const t = current(); question(t, "canonical", { forwarded_at: T + MIN, taken_at: T + 2 * MIN });
    t.s.event("run_mail_relayed", { project: "fx", squad: "demo", payload: { id: "canonical", run: RUN, type: "question", from: `dispatch:${DISPATCH}` } });
    for (let i = 0; i < 100; i++) {
      const at = T + (25 + 25 * i) * MIN;
      if (i % 10 === 0) t.world.set(B2, { ...t.world.get(B2), state: i % 20 === 0 ? "idle" : "done", out: at - 25 * MIN });
      await t.tick(at); waiting(t);
    }
    expect(t.s.get("relayed", { msg_id: "canonical" })).toMatchObject({ forwarded_at: T + MIN, taken_at: T + 2 * MIN });
    expect(t.acted).toEqual([]);
  });

  test("an auxiliary reply mentioning the blocker does not release it; exact success restores the nudges then one report", async () => {
    const t = current(); question(t); question(t, "auxiliary");
    complete(t, reply(t, "auxiliary", { payload: { answer: "canonical is still waiting" } }));
    await t.tick(T + 35 * MIN); waiting(t);
    const r = reply(t); complete(t, r);
    expect(t.s.get("requests", { id: r.id })).toMatchObject({ done_at: T + 30 * MIN, result: '{"ok":true}' });
    await t.tick(T + 36 * MIN);
    expect(nudges(t)).toHaveLength(1); expect(idleEpisode(t)?.state).toBe("nudged");
    await t.tick(T + 57 * MIN); expect(nudges(t)).toHaveLength(2);
    await t.tick(T + 100 * MIN);
    expect(nudges(t)).toHaveLength(2); expect(t.reqs("demo")).toHaveLength(1);
    expect(idleEpisode(t)?.state).toBe("reported");
  });

  test("answering one current question leaves another current question waiting", async () => {
    const t = current(); question(t); question(t, "second"); complete(t, reply(t));
    await t.tick(T + 35 * MIN); await t.tick(T + 60 * MIN); waiting(t);
    complete(t, reply(t, "second"));
    await t.tick(T + 61 * MIN); expect(nudges(t)).toHaveLength(1);
  });

  test("queued, retrying, failed and terminal-refused replies cannot release a question", async () => {
    for (const state of ["queued", "retry", "failed", "question_not_found"]) {
      const t = current(); question(t); const r = reply(t);
      if (state === "retry") t.s.upsert("episodes", { project: "fx", subject: `req:${r.id}`, kind: "action:reply" }, {
        state: "pending", episode_key: `req:${r.id}`, source: "loop", observed_at: T, next_at: T + MIN,
      });
      if (state === "failed" || state === "question_not_found") complete(t, r, { ok: false, error: state });
      await t.tick(T + 35 * MIN); await t.tick(T + 60 * MIN); waiting(t);
    }
  });

  test("only an exact successful reply in the question's project, squad and Run resolves it", async () => {
    for (const facts of [
      { project: "other" }, { squad: "other" }, { payload: { run: "run_other" } }, { payload: { id: "canonical-extra" } },
    ]) {
      const t = current(); question(t); complete(t, reply(t, "canonical", facts));
      await t.tick(T + 35 * MIN); await t.tick(T + 60 * MIN); waiting(t);
    }
    const t = current(); question(t); const r = reply(t);
    t.s.db.run("UPDATE requests SET result = '{\"ok\":true}' WHERE id = ?", [Number(r.id)]);
    await t.tick(T + 35 * MIN); waiting(t);
    for (const result of [{ ok: 1 }, { ok: "true" }, {}]) {
      complete(t, r, result);
      await t.tick(T + 60 * MIN); waiting(t);
    }
  });

  test("a replacement dispatch ignores the old question and retained terminal; its new question suppresses recovery", async () => {
    const t = current(); question(t);
    await t.tick(T + 25 * MIN); waiting(t);
    t.world.set(B2, { ...IDLE, dispatch: "dispatched", dispatchId: "ctx_replacement", terminals: ["term_replacement"] });
    await t.tick(T + 26 * MIN);
    expect(t.s.get("observed_terminals", { project: "fx", handle: "term_b2" })?.gone_at).toBe(T + 26 * MIN);
    expect(nudges(t)).toHaveLength(1);
    question(t, "new", { from_handle: "dispatch:ctx_replacement", payload: { dispatchId: "ctx_replacement" } });
    await t.tick(T + 60 * MIN);
    expect(nudges(t)).toHaveLength(1); expect(t.reqs("demo")).toEqual([]); expect(idleEpisode(t)?.state).toBe("waiting");
  });

  test("a current terminal sender waits; a retired or older terminal cannot block its replacement", async () => {
    const t = current(); question(t, "terminal", { from_handle: "term_b2" });
    await t.tick(T + 25 * MIN); waiting(t);
    t.world.set(B2, { ...t.world.get(B2), terminals: ["term_new", "term_b2"] });
    await t.tick(T + 26 * MIN); expect(nudges(t)).toHaveLength(1);
    question(t, "new-terminal", { from_handle: "term_new" });
    await t.tick(T + 60 * MIN); expect(t.reqs("demo")).toEqual([]); expect(idleEpisode(t)?.state).toBe("waiting");
    t.world.set(B2, { ...t.world.get(B2), terminals: [] });
    await t.tick(T + 61 * MIN); expect(nudges(t)).toHaveLength(2);
  });

  test("other members, projects, squads, Runs and message types do not create this Builder's wait", async () => {
    for (const facts of [
      { from_handle: "dispatch:ctx_other" }, { from_handle: "term_thinker" }, { project: "other" },
      { squad: "other" }, { run_id: "run_other" }, { type: "ask" }, { type: "message" },
    ]) {
      const t = current(); t.world.set(THINKER, { terminals: ["term_thinker"] }); question(t, "foreign", facts);
      await t.tick(T + 25 * MIN); await t.tick(T + 46 * MIN); await t.tick(T + 67 * MIN);
      expect(nudges(t)).toHaveLength(2); expect(t.reqs("demo")).toHaveLength(1);
    }
  });

  test("a surviving terminal cannot carry its previous dispatch's question into a replacement", async () => {
    const t = current(); question(t, "old-terminal", { from_handle: "term_b2" });
    await t.tick(T + 25 * MIN); waiting(t);
    t.world.set(B2, { ...t.world.get(B2), dispatchId: "ctx_replacement" });
    await t.tick(T + 26 * MIN);
    expect(t.s.get("observed_terminals", { project: "fx", handle: "term_b2" })).toMatchObject({ gone_at: null, observed_at: T + 26 * MIN });
    expect(nudges(t)).toHaveLength(1);
    await t.tick(T + 47 * MIN); expect(nudges(t)).toHaveLength(2);
    await t.tick(T + 68 * MIN); expect(t.reqs("demo")).toHaveLength(1);
    question(t, "new-terminal", { from_handle: "term_b2", payload: { dispatchId: "ctx_replacement" } });
    await t.tick(T + 69 * MIN); await t.tick(T + 120 * MIN);
    expect(nudges(t)).toHaveLength(2); expect(t.reqs("demo")).toHaveLength(1);
    expect(idleEpisode(t)?.state).toBe("waiting");
  });

  test("a terminal-only question without a dispatch cannot follow its terminal into a new dispatch", async () => {
    const t = current(); t.world.set(B2, { ...IDLE, terminals: ["term_b2"] });
    question(t, "terminal-only", { from_handle: "term_b2", payload: null });
    await t.tick(T + 25 * MIN); waiting(t);
    t.world.set(B2, { ...t.world.get(B2), dispatch: "dispatched", dispatchId: DISPATCH });
    await t.tick(T + 26 * MIN); expect(nudges(t)).toHaveLength(1);
    question(t, "current-terminal", { from_handle: "term_b2" });
    await t.tick(T + 60 * MIN);
    expect(nudges(t)).toHaveLength(1); expect(t.reqs("demo")).toEqual([]);
    expect(idleEpisode(t)?.state).toBe("waiting");
  });

  test("a successful question reply preserves a separate recorded wait", async () => {
    const t = current(); question(t); complete(t, reply(t));
    t.s.db.run("UPDATE units SET doc = ? WHERE builder_wt = ?", [JSON.stringify({ waiting_on: "operator decision" }), B2]);
    await t.tick(T + 35 * MIN); await t.tick(T + 60 * MIN); waiting(t);
  });

  test("retired or superseded member rows cannot keep the current unit waiting on their questions", async () => {
    for (const retired of ["status", "replaced"]) {
      const t = current(); question(t);
      if (retired === "replaced") t.s.db.run(`INSERT INTO members (project, squad, wt, role, suffix, agent, status, since, observed_at, updated_at)
        SELECT project, squad, ?, role, suffix, agent, status, since, observed_at, updated_at FROM members WHERE wt = ?`, [`${B2}-replacement`, B2]);
      else t.s.db.run("UPDATE members SET status = 'gone' WHERE wt = ?", [B2]);
      await t.tick(T + 25 * MIN); await t.tick(T + 46 * MIN); await t.tick(T + 67 * MIN);
      expect(t.reqs("demo")).toHaveLength(1);
      expect(t.text(t.reqs("demo")[0])).toContain("idle:");
      expect(t.s.db.query("SELECT 1 FROM episodes WHERE project = 'fx' AND kind = 'idle' AND state = 'waiting'").get()).toBeNull();
    }
  });

  test("a gone wish keeps cancellation in control even with a pending question", async () => {
    const t = current(); question(t);
    t.s.db.run("UPDATE members SET want = 'gone' WHERE wt = ?", [B2]);
    await t.tick(T + 25 * MIN); await t.tick(T + 46 * MIN);
    expect(t.acted).toEqual([]); expect(idleEpisode(t)).toBeNull();
  });

});

describe("U267: a stalled Builder escalates on progress, not output", () => {
  const IDLE = { state: "idle", agents: 1, out: T, said: "on it", dispatch: "dispatched", dispatchId: "ctx_b2" } as Seen;
  const start = (heads: string[] = ["abc123"]) => {
    const t = setup(); t.sinceAll(T - 3600);
    t.s.db.run("UPDATE units SET pr = NULL, hold = NULL, doc = NULL WHERE builder_wt = ?", [B2]);
    t.s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, since, observed_at, updated_at) VALUES ('fx', 'demo', ?, 'builder', 'u2', 'claude', 'running', ?, ?, ?)", [B2, new Date((T - 7200) * 1000).toISOString(), T, T]);
    t.world.set(B2, IDLE);
    const head = { now: heads[0] }, reads: string[] = [];
    builderHead.read = (_s, _p, wt) => { reads.push(wt); return head.now; };
    // The Builder answers a nudge a minute after it lands: output, no commit.
    const answer = (at: number) => t.world.set(B2, { ...t.world.get(B2), out: at + MIN });
    const stalls = () => (t.s.db.query("SELECT unit, member, payload FROM events WHERE kind = 'builder_stall' ORDER BY id").all() as Row[])
      .map((e) => ({ unit: e.unit, member: e.member, ...JSON.parse(String(e.payload)) }));
    return { ...t, head, reads, answer, stalls, nudges: () => t.pokes().filter((a) => a.subject.split("|")[0] === B2) };
  };
  // The Builder's own worker_done, and its dispatch settled as Orca then reports it.
  const workerDone = (t: ReturnType<typeof setup>, facts: Row = {}) => {
    t.s.upsert("relayed", { msg_id: "msg_done" }, {
      project: "fx", squad: "demo", run_id: "run_fixture01", from_handle: "dispatch:ctx_b2", type: "worker_done",
      subject: "U2 not done: no code, no PR", body: "I did not implement U2.\nThe store needs a migration first.\nThird line.\nFourth line.",
      payload: { taskId: "task_b2", dispatchId: "ctx_b2", outcome: "failed" }, seen_at: T, ...facts,
    });
    t.world.set(B2, { ...t.world.get(B2), dispatch: (facts.payload as Row | undefined)?.outcome === "succeeded" ? "succeeded" : "completed" });
  };

  test("a worker_done with no PR: no nudge, and two minutes on exactly one report naming the body", async () => {
    const t = start(); workerDone(t);
    await t.tick(T + MIN);
    expect(t.reqs("demo")).toEqual([]);
    await t.tick(T + 2 * MIN);
    expect(t.reqs("demo").map(t.text)).toEqual([expect.stringMatching(
      /^failed report: builder-u2.* of demo ended its task on unit u2-.* with no PR \(worker_done, outcome failed\): U2 not done: no code, no PR \/ I did not implement U2\. \/ The store needs a migration first\.\. Answer it/)]);
    expect(t.text(t.reqs("demo")[0])).not.toContain("Third line");
    for (const m of [25, 46, 67, 120, 300]) await t.tick(T + m * MIN);
    expect(t.nudges()).toEqual([]); expect(t.reqs("demo")).toHaveLength(1);
    expect(t.stalls().map((e) => e.step)).toEqual(["failed_report"]);
    expect(t.s.get("episodes", { project: "fx", subject: "demo.builder-u2.idle", kind: "idle" })).toMatchObject({ state: "failed_report", ended_at: null });
  });

  test("a succeeded worker_done with no PR (finish-unit --no-pr) is a report with no PR, not a failed one", async () => {
    const t = start(); workerDone(t, { payload: { dispatchId: "ctx_b2", outcome: "succeeded" } });
    await t.tick(T + 3 * MIN);
    expect(t.reqs("demo").map(t.text)).toEqual([expect.stringMatching(/^report with no PR: .* \(worker_done, outcome succeeded\)/)]);
  });

  test("a new dispatch clears the failed report; the new task is nudged as usual", async () => {
    const t = start(); workerDone(t);
    await t.tick(T + 2 * MIN);
    expect(t.reqs("demo")).toHaveLength(1);
    t.world.set(B2, { ...t.world.get(B2), dispatchId: "ctx_b2_again", out: T + 2 * MIN });
    await t.tick(T + 3 * MIN);
    expect(t.s.get("episodes", { project: "fx", subject: "demo.builder-u2.idle", kind: "idle" })).toMatchObject({ state: "cleared", ended_at: T + 3 * MIN });
    await t.tick(T + 25 * MIN);
    expect(t.nudges()).toHaveLength(1); expect(t.reqs("demo")).toHaveLength(1);
  });

  test("a worker_done from another dispatch, squad or a unit with a PR files no failed report", async () => {
    for (const [facts, pr] of [[{ payload: { dispatchId: "ctx_other", outcome: "failed" } }, null], [{ squad: "other" }, null], [{}, "77"]] as [Row, string | null][]) {
      const t = start(); workerDone(t, facts);
      if (pr) t.s.db.run("UPDATE units SET pr = ? WHERE builder_wt = ?", [pr, B2]);
      await t.tick(T + 3 * MIN);
      expect(t.reqs("demo")).toEqual([]);
    }
  });

  test("a recorded waiting_on gets neither a nudge nor a report, a worker_done one included", async () => {
    for (const done of [false, true]) {
      const t = start(); if (done) workerDone(t);
      t.s.db.run("UPDATE units SET doc = ? WHERE builder_wt = ?", [JSON.stringify({ waiting_on: "squad x/u1" }), B2]);
      for (const m of [1, 25, 46, 67, 120]) await t.tick(T + m * MIN);
      expect(t.nudges()).toEqual([]); expect(t.reqs("demo")).toEqual([]); expect(t.stalls()).toEqual([]);
    }
  });

  test("an open question gets neither a nudge nor a report", async () => {
    const t = start();
    t.s.upsert("relayed", { msg_id: "q1" }, { project: "fx", squad: "demo", run_id: "run_fixture01", from_handle: "dispatch:ctx_b2", type: "question",
      payload: { taskId: "task_b2", dispatchId: "ctx_b2", question: "Which approach?" }, seen_at: T });
    for (const m of [25, 46, 67, 120]) await t.tick(T + m * MIN);
    expect(t.nudges()).toEqual([]); expect(t.reqs("demo")).toEqual([]); expect(t.stalls()).toEqual([]);
  });
});

// builder-idle-no-pr-card U1: public-readiness-audit's U4 Builder read `working` for 3 h after its turn
// ended, its only open work a background `until ! pgrep -f …` loop that matched itself. Replayed here
// with T as 14:24, the minute its transcript last moved.

// U17b: a Lead with no Run reads no verdict; this case flips run_id, so it goes with the Run.
describe("leadVerdict on a squad without a Run", () => {
  const verdict = (t: ReturnType<typeof setup>, at: number) => leadVerdict(t.s, "fx", LEAD, at);
  test("no run, usage-limited, inside the spawn grace: none", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    expect(verdict(t, T + 15 * MIN)?.verdict).toBe("not responding");
    t.s.db.run("UPDATE squads SET lead_wt = ?, run_id = NULL WHERE project = 'fx' AND topic = 'demo'", [LEAD]);
    expect(verdict(t, T + 15 * MIN)).toBeNull();
    t.s.db.run("UPDATE squads SET run_id = 'run_x' WHERE project = 'fx' AND topic = 'demo'");
    expect(verdict(t, T + 15 * MIN)?.verdict).toBe("not responding");
    t.s.db.run("UPDATE observed_workers SET limited = 'limit' WHERE project = 'fx' AND wt = ?", [LEAD]);
    expect(verdict(t, T + 15 * MIN)).toBeNull();
    t.s.db.run("UPDATE observed_workers SET limited = NULL, started_at = ? WHERE project = 'fx' AND wt = ?", [T + 14 * MIN, LEAD]);
    expect(verdict(t, T + 15 * MIN)).toBeNull();
  });
});
