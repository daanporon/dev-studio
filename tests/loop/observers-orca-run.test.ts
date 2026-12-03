// observers-orca-run.test.ts — the Run cases of observers-orca.test.ts (orca-backend-alternatives U17f): the Orca
// observer's reads of a Run's dispatches (U64, U100, U2) and a dispatch's presence (U149), which only a squad on
// Orca has. They go with the Run (U18).
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { since } from "../../bin/loop/core/events.ts";
import { FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { mangle, orcaObserver, parseAgentAccounts, walkNoneAt } from "../../bin/loop/observers/orca.ts";
import { codexObserver, scanRollouts } from "../../bin/loop/observers/codex.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const RECORDED = join(ROOT, "tests", "fixtures", "loop", "orca");
const T = 1_800_000_000;
const W = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const LEAD = `${W}/ds-dev-studio-lead-demo`, THINKER = `${W}/ds-dev-studio-thinker-demo`;
const BUILDER = `${W}/ds-dev-studio-builder-u1-spike-loop-as-coordinator-demo`;
const STUDIO = `${W}/ds-fx-studio`, STRAY = `${W}/ds-fx-builder-stray-demo`;

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzloop-run-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  cpSync(join(ROOT, "tests", "fixtures", "loop", "run", "demo-orca.json"), join(d, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}
function loopOf(s: Store, orca: FakeOrca, projects = ["fx"]) {
  const l = new Loop(s, { observers: [orcaObserver(orca)], reconcilers: [] }, { act() {} }, { projects: () => projects });
  l.boot(T);
  return l;
}
const workers = (s: Store, project = "fx") => Object.fromEntries((s.db.query("SELECT * FROM observed_workers WHERE project = ?").all(project) as Row[]).map((r) => [r.wt, r]));
const errors = (s: Store) => since(s, 0, { kinds: ["plugin_error"] });


describe("orca observer", () => {
  test("U64: a Run's dispatches are read while a standing member is new, then throttled (U100); a settle is dated only when watched", async () => {
    const s = imported(), o = FakeOrca.recorded(RECORDED), l = loopOf(s, o);
    const iso = (t: number) => new Date(t * 1000).toISOString();
    const disp = () => { const w = workers(s); return [LEAD, BUILDER].map((wt) => [w[wt].dispatch_id, w[wt].dispatch, w[wt].dispatch_at]); };
    const seen = () => { const w = workers(s); return [LEAD, THINKER].map((wt) => w[wt].dispatch_seen_at); };
    s.db.run("UPDATE members SET since = ? WHERE project = 'fx'", [iso(T - 3600)]);
    await l.tick(T);   // every member past crash_window_min: one read to stamp dispatch_seen_at, then throttled
    expect(o.calls.dispatches).toEqual(["run_fixture01"]);
    expect(seen()).toEqual([T, T]);
    await l.tick(T + 60);   // inside DISPATCH_READ_MIN: no reread
    expect(o.calls.dispatches.length).toBe(1);

    s.db.run("UPDATE members SET started = ? WHERE project = 'fx' AND role = 'lead'", [iso(T)]);   // a restart: since stays old
    o.runs.set("run_fixture01", [{ wt: LEAD, id: "ctx_old", status: "completed" }, { wt: BUILDER, id: "ctx_b", status: "dispatched" }, { wt: `${W}/elsewhere`, id: "ctx_x", status: "completed" }]);
    await l.tick(T + 65);   // the dispatch before the restart, already settled: its time is unknown
    expect(o.calls.dispatches).toEqual(["run_fixture01", "run_fixture01"]);
    expect(disp()).toEqual([["ctx_old", "completed", null], ["ctx_b", "dispatched", T + 65]]);
    expect(s.get("observed_workers", { project: "fx", wt: `${W}/elsewhere` })).toBeNull();

    o.runs.set("run_fixture01", [{ wt: LEAD, id: "ctx_new", status: "dispatched" }, { wt: BUILDER, id: "ctx_b", status: "dispatched" }]);
    await l.tick(T + 70);
    o.runs.set("run_fixture01", [{ wt: LEAD, id: "ctx_new", status: "completed" }, { wt: BUILDER, id: "ctx_b", status: "dispatched" }]);
    await l.tick(T + 75);   // watched settling: dated
    await l.tick(T + 80);   // unchanged: the first time kept
    expect(disp()).toEqual([["ctx_new", "completed", T + 75], ["ctx_b", "dispatched", T + 65]]);

    // A new dispatch that started and settled between two reads, after another was on record: dated.
    o.runs.set("run_fixture01", [{ wt: LEAD, id: "ctx_fast", status: "succeeded" }, { wt: BUILDER, id: "ctx_b", status: "dispatched" }]);
    await l.tick(T + 85);
    expect(disp()[0]).toEqual(["ctx_fast", "succeeded", T + 85]);

    await l.tick(T + 11 * 60);   // past the window and the throttle: one reread, then quiet again
    expect(o.calls.dispatches.length).toBe(7);
    await l.tick(T + 11 * 60 + 10);
    expect(o.calls.dispatches.length).toBe(7);
    expect(errors(s)).toEqual([]);
  });

  test("U100: a failed dispatches read stamps nothing, so the verdict falls back to unknown", async () => {
    const s = imported(), o = FakeOrca.recorded(RECORDED), l = loopOf(s, o);
    const iso = (t: number) => new Date(t * 1000).toISOString();
    const seen = () => { const w = workers(s); return [LEAD, THINKER].map((wt) => w[wt].dispatch_seen_at); };
    s.db.run("UPDATE members SET since = ? WHERE project = 'fx'", [iso(T - 3600)]);
    o.runs.set("run_fixture01", [{ wt: LEAD, id: "ctx_l", status: "dispatched" }]);
    await l.tick(T);
    expect(seen()).toEqual([T, T]);
    o.dispatches = async (run: string) => { o.calls.dispatches.push(run); throw new Error("orca down"); };
    await l.tick(T + 5 * 60);   // due, but the read fails: the old stamp stands, nothing throws
    expect(o.calls.dispatches.length).toBe(2);
    expect(seen()).toEqual([T, T]);
    expect(errors(s)).toEqual([]);
  });

  test("U100: past the crash window a live standing member's Run is read once per DISPATCH_READ_MIN, stamped, not more often", async () => {
    const s = imported(), o = FakeOrca.recorded(RECORDED), l = loopOf(s, o);
    const iso = (t: number) => new Date(t * 1000).toISOString();
    const seen = () => { const w = workers(s); return [LEAD, THINKER].map((wt) => w[wt].dispatch_seen_at); };
    s.db.run("UPDATE members SET since = ? WHERE project = 'fx'", [iso(T - 3600)]);
    o.runs.set("run_fixture01", [{ wt: THINKER, id: "ctx_t", status: "dispatched" }, { wt: LEAD, id: "ctx_l", status: "dispatched" }]);
    await l.tick(T);
    expect(o.calls.dispatches).toEqual(["run_fixture01"]);
    expect(seen()).toEqual([T, T]);   // stamped even though the rows only carry a status
    await l.tick(T + 4 * 60);         // inside the 5 min knob: no reread
    expect(o.calls.dispatches.length).toBe(1);
    await l.tick(T + 5 * 60);         // the knob elapsed: reread once
    expect(o.calls.dispatches.length).toBe(2);
    expect(seen()).toEqual([T + 300, T + 300]);
    await l.tick(T + 5 * 60 + 10);    // not due again yet
    expect(o.calls.dispatches.length).toBe(2);
    expect(errors(s)).toEqual([]);
  });

  test("a pausing Builder's dispatch is refreshed every tick, and absence clears the old identity", async () => {
    const s = imported(), o = FakeOrca.recorded(RECORDED), l = loopOf(s, o);
    await l.tick(T);
    const m = s.db.query("SELECT * FROM members WHERE wt = ?").get(BUILDER) as Row;
    s.pause({ scope: "member", project: "fx", squad: String(m.squad), role: "builder", suffix: String(m.suffix) });
    o.runs.set("run_fixture01", [{ wt: BUILDER, id: "ctx_builder", status: "dispatched" }]);
    await l.tick(T + 1); await l.tick(T + 2);
    expect(o.calls.dispatches).toHaveLength(3);
    expect(s.get("observed_workers", { project: "fx", wt: BUILDER })).toMatchObject({ dispatch_id: "ctx_builder", dispatch_seen_at: T + 2 });
    o.runs.set("run_fixture01", []); await l.tick(T + 3);
    expect(s.get("observed_workers", { project: "fx", wt: BUILDER })).toMatchObject({ dispatch_id: null, dispatch: null, dispatch_seen_at: T + 3 });
    expect(errors(s)).toEqual([]);
  });

  test("U2: a dispatch keeps its member after the worktree is re-dispatched; a repeat sighting writes nothing", async () => {
    const s = imported(), o = FakeOrca.recorded(RECORDED), l = loopOf(s, o);
    await l.tick(T);
    const m = s.db.query("SELECT * FROM members WHERE wt = ?").get(BUILDER) as Row;
    s.pause({ scope: "member", project: "fx", squad: String(m.squad), role: "builder", suffix: String(m.suffix) });
    const rows = () => s.db.query("SELECT dispatch_id, project, wt, first_seen FROM dispatches ORDER BY first_seen, dispatch_id").all();
    o.runs.set("run_fixture01", [{ wt: BUILDER, id: "ctx_aaaaaaaaaaaa", status: "dispatched" }]);
    await l.tick(T + 1);
    o.runs.set("run_fixture01", [{ wt: BUILDER, id: "ctx_bbbbbbbbbbbb", status: "dispatched" }]);
    await l.tick(T + 2);
    expect(s.get("observed_workers", { project: "fx", wt: BUILDER })?.dispatch_id).toBe("ctx_bbbbbbbbbbbb");
    expect(rows()).toEqual([
      { dispatch_id: "ctx_aaaaaaaaaaaa", project: "fx", wt: BUILDER, first_seen: T + 1 },
      { dispatch_id: "ctx_bbbbbbbbbbbb", project: "fx", wt: BUILDER, first_seen: T + 2 }]);
    o.runs.set("run_fixture01", [{ wt: BUILDER, id: "ctx_aaaaaaaaaaaa", status: "dispatched" }]);
    await l.tick(T + 3);   // A seen again: no new row, its first_seen stands
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toMatchObject({ dispatch_id: "ctx_aaaaaaaaaaaa", first_seen: T + 1 });
    expect(errors(s)).toEqual([]);
  });
});

describe("U149: the main agent's presence, kind, process and live model", () => {
  const P = "/home/user/orca/workspaces/demo", START = 1_799_996_400;
  const ACCOUNTS = join(RECORDED, "agent-accounts.tsv");
  const main = (s: Store, wt: string) => {
    const r = s.get("observed_workers", { project: "fx", wt })!;
    return { presence: r.presence, agent: r.agent, account: r.account, pid: r.pid, started_at: r.started_at, rss_kb: r.rss_kb, live_model: r.live_model, live_effort: r.live_effort };
  };

  test("the live ACME shape (Orca idle, dispatch failed, a leftover terminal, no process) reads none; a live dispatch reads running", async () => {
    const s = imported(), o = FakeOrca.recorded(RECORDED), l = loopOf(s, o);
    o.worktrees = o.worktrees.map((w) => (w.worktreeId === BUILDER ? { ...w, agents: [{ state: "idle" }] } : w));
    o.procs = [];
    await l.tick(T);
    s.db.run("UPDATE observed_workers SET dispatch = 'failed' WHERE wt = ?", [BUILDER]);
    await l.tick(T + 30);
    expect([workers(s)[BUILDER].state, s.get("observed_terminals", { project: "fx", handle: "term_b1" })?.gone_at]).toEqual(["idle", null]);
    expect(main(s, BUILDER).presence).toBe("none");
    s.db.run("UPDATE observed_workers SET dispatch = 'dispatched' WHERE wt = ?", [BUILDER]);
    await l.tick(T + 45);
    expect(main(s, BUILDER).presence).toBe("running");
  });
});
