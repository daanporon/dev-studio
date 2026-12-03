// fallback-run.test.ts — the cases of fallback.test.ts that stop a member on its Run under the loop's coordinator pane. Split from fallback.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). The rest stays covered in fallback.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, TickCtx } from "../../bin/loop/core/plugins.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { decide } from "../../bin/loop/core/decide.ts";
import memberFulfiller from "../../bin/loop/fulfil/member.ts";
import record from "../../bin/loop/reconcilers/record.ts";

const ROOT = join(import.meta.dir, "..", "..");
const T = 1_792_144_800;
const WT = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo/ds-dev-studio-thinker-demo";
const temps: string[] = [], stores: Store[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.db.close(); for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

// The Thinker of the fixture squad, on `on` (agent:model), with the roster row `row` ("<agent> <model> spawn - <fallbacks>")
// and each account `agent:account=pct` listed with that session pct. `o.key` names the roster row
// (default `thinker`); role/suffix/tier/phase/doc reshape the member (a builder babysitter for U101).
function setup(row: string, on: string, accts: string[], o: { state?: string; min?: string; key?: string; role?: string; suffix?: string; tier?: string; phase?: string; doc?: string } = {}): Store {
  const d = mkdtempSync(join(tmpdir(), "zzfallback-")); temps.push(d);
  cpSync(join(ROOT, "tests", "fixtures", "loop", "state"), d, { recursive: true });
  copyFileSync(join(import.meta.dir, "..", "fixtures", "loop", "run", "demo-orca.json"), join(d, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  const s = open(d); stores.push(s); importJson(s, d, () => {});
  s.db.run("DELETE FROM accounts"); s.db.run("DELETE FROM observed_accounts");
  // configurable-role-elevation U1: the shipped default `thinker` row says `up` (column 8); the project
  // row above it has no column 8, so it inherits, and `thinker-*` rows inherit through the base row.
  s.upsert("config", { project: "", file: "roles.conf", key: "thinker" }, { value: "claude opus always - - - up", observed_at: T });
  s.upsert("config", { project: "fx", file: "roles.conf", key: o.key ?? "thinker" }, { value: row, observed_at: T });
  if (o.min !== undefined) s.upsert("config", { project: "fx", file: "limits.conf", key: "fallback_return_min" }, { value: o.min, observed_at: T });
  const [agent, model] = on.split(":");
  s.db.run("UPDATE members SET agent = ?, model = ?, account = '-', role = ?, suffix = ?, tier = ?, phase = ?, doc = ?, want = 'running', want_at = ?, want_result = 'fresh', status = 'running' WHERE wt = ?",
    [agent, model, o.role ?? "thinker", o.suffix ?? "", o.tier ?? null, o.phase ?? null, o.doc ?? null, T - 60, WT]);
  for (const a of accts) {
    const [ag, rest] = a.split(":"), [account, pct] = rest.split("=");
    s.upsert("accounts", { agent: ag, account }, { observed_at: T });
    s.upsert("observed_accounts", { agent: ag, account }, { updated: String(T), session_pct: pct, session_reset: String(T + 7200), weekly_pct: "10", weekly_reset: String(T + 86400), observed_at: T });
  }
  s.upsert("observed_workers", { project: "fx", wt: WT }, { state: o.state ?? "idle", tail: "❯", tail_at: T, since: T - 900, last_output_at: T - 900, limited: null, gone_at: null, suspect: 0, presence: "running", account_at: T, observed_at: T });
  // U266: a move up asks for a journal checkpoint first (stop-checkpoint.test.ts); these tests are
  // about the move, so each checkpoint is proved the moment it is asked.
  s.db.run("CREATE TRIGGER proved AFTER INSERT ON stop_checkpoints BEGIN UPDATE stop_checkpoints SET state = 'verified' WHERE id = NEW.id; END");
  return s;
}
const ctx = (s: Store, at = T): TickCtx => ({ store: s, project: "fx", tick: 1, now: at, fired: [], poked: new Set() });
const stops = (s: Store, at = T) => decide(ctx(s, at)).filter((a) => a.kind === "member" && (a.payload as Row)?.stop);
const memberId = (s: Store) => Number((s.db.query("SELECT id FROM members WHERE wt = ?").get(WT) as Row).id);
const stopAct = (s: Store, episode: string): Action => ({ project: "fx", squad: "demo", member: WT, subject: `member:${memberId(s)}`, kind: "member", episode, payload: { id: memberId(s), stop: true, why: "fallback" } });
const x = (s: Store, at = T) => ({ store: s, now: at });

describe("fallback through the decider (U66, U154)", () => {
  for (const role of ["builder", "lead", "tester", "reviewer"]) {
  }

  test("a rung-3 Thinker stops, starts on top, and stays quiet for a window", async () => {
    const s = setup("claude opus spawn - muse:m", "muse:m", ["claude:a1=20", "muse:mu=10"]);
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    const fulfillers = await load<Reconciler>(DIRS.fulfil);
    const decider = (await import("../../bin/loop/core/decide.ts")).default;
    s.upsert("coordinators", { project: "fx", squad: "demo" }, { handle: "term_loop", run_id: "run1", created_at: T - 3600, bound_at: T - 3600 });
    const loop = new Loop(s, { observers: [], reconcilers: [decider, ...fulfillers] }, act, { projects: () => ["fx"] });
    const tick = async (at: number) => { await loop.tick(at); await act.drain(); };
    await tick(T);
    expect(orca.of("worker-stop").filter((c) => c.args[1] === WT)).toHaveLength(1);
    expect(orca.of("worker-start")).toHaveLength(0);
    // The observer reads no agent: the start lands on the top rung.
    s.upsert("observed_workers", { project: "fx", wt: WT }, { presence: "none", account_at: T + 1, observed_at: T + 1 });
    await tick(T + 1);
    const started = orca.of("worker-start").filter((c) => c.args[1] === WT);
    expect(started).toHaveLength(1);
    expect(String(started[0].args[4])).toContain("opus");
    // The new agent works the brief (its delivery verifies), then the operator moves it back down.
    s.upsert("observed_workers", { project: "fx", wt: WT }, { state: "working", presence: "running", walk: "running", agent: "claude", account: "a1",
      live_model: "opus", account_at: T + 2, observed_at: T + 2 });
    await tick(T + 2);
    s.db.run("UPDATE members SET agent = 'muse', model = 'm', account = '-' WHERE wt = ?", [WT]);
    s.upsert("observed_workers", { project: "fx", wt: WT }, { state: "idle", presence: "running", walk: null, agent: null, account: null, live_model: null, account_at: T + 3, observed_at: T + 3 });
    // Inside the window: no second stop; past it, the same episode again.
    await tick(T + 60);
    expect(orca.of("worker-stop").filter((c) => c.args[1] === WT)).toHaveLength(1);
    await tick(T + 16 * 60);
    const again = orca.of("worker-stop").filter((c) => c.args[1] === WT);
    expect(again).toHaveLength(2);
  });
});

describe("U180: a fallback move up stops only the Thinkers that fit", () => {
  // Three idle Thinkers on the codex fallback; claude a1 is a Max account (scale 4, pick_load_thinker 1: 4% each).
  const three = (pct: string): { s: Store; wts: string[] } => {
    const s = setup("claude opus spawn - codex:gpt", "codex:gpt", [`claude:a1=${pct}`, "codex:default=10"]);
    s.db.run("UPDATE observed_accounts SET plan = 'Max' WHERE account = 'a1'");
    s.upsert("config", { project: "fx", file: "limits.conf", key: "pick_load_scale_claude_Max" }, { value: "4", observed_at: T });
    const cols = (s.db.query("PRAGMA table_info(members)").all() as Row[]).map((c) => String(c.name)).filter((c) => !["id", "wt", "suffix"].includes(c));
    const wts = [WT];
    for (const sfx of ["b", "c"]) {
      const wt = `${WT}-${sfx}`; wts.push(wt);
      s.db.run(`INSERT INTO members (${cols.join(", ")}, wt, suffix) SELECT ${cols.join(", ")}, ?, ? FROM members WHERE wt = ?`, [wt, sfx, WT]);
      const w = s.db.query("SELECT * FROM observed_workers WHERE wt = ?").get(WT) as Row;
      s.upsert("observed_workers", { project: "fx", wt }, Object.fromEntries(Object.entries(w).filter(([k]) => !["project", "wt"].includes(k))));
    }
    return { s, wts };
  };

  const looped = async (s: Store) => {
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    const fulfillers = await load<Reconciler>(DIRS.fulfil);
    s.upsert("coordinators", { project: "fx", squad: "demo" }, { handle: "term_loop", run_id: "run1", created_at: T - 3600, bound_at: T - 3600 });
    const loop = new Loop(s, { observers: [], reconcilers: [{ name: "decide", run: async (c) => decide(c) }, ...fulfillers] }, act, { projects: () => ["fx"] });
    return { orca, tick: async (at: number) => { await loop.tick(at); await act.drain(); } };
  };

  test("room for one: one stop, its start lands on top, and no stop while the estimate stays full", async () => {
    const { s, wts } = three("88");   // 88 + 4 fits; 88 + 4 + 4 does not
    expect(stops(s)).toHaveLength(1);
    const { tick, orca } = await looped(s);
    await tick(T);
    const stopped = orca.of("worker-stop");
    expect(stopped).toHaveLength(1);
    const wt = String(stopped[0].args[1]);
    expect(wts).toContain(wt);
    const held = s.db.query("SELECT state, episode_key FROM episodes WHERE kind = 'fallback-reserve'").all() as Row[];
    expect(held).toEqual([{ state: "reserved", episode_key: JSON.stringify({ agent: "claude", model: "opus", account: "a1" }) }]);
    // The stopped one starts on the reserved place; the other two get no stop.
    s.upsert("observed_workers", { project: "fx", wt }, { presence: "none", account_at: T + 1, observed_at: T + 1 });
    await tick(T + 1);
    expect(orca.of("worker-start").map((c) => [c.args[1], String(c.args[4]).includes("opus")])).toEqual([[wt, true]]);
    expect(orca.of("worker-stop")).toHaveLength(1);
    expect((s.db.query("SELECT state FROM episodes WHERE kind = 'fallback-reserve'").get() as Row).state).toBe("placed");
    s.upsert("observed_workers", { project: "fx", wt }, { state: "working", presence: "running", walk: "running", agent: "claude", account: "a1",
      live_model: "opus", account_at: T + 2, observed_at: T + 2 });
    await tick(T + 2);
    expect(stops(s, T + 3)).toEqual([]);   // a1: 88% + the placed Thinker 4% + 4% >= 95%
    expect(orca.of("worker-stop")).toHaveLength(1);
  });

  test("a start that lands lower anyway says why, and the window holds", async () => {
    const { s } = three("88");
    const { tick, orca } = await looped(s);
    await tick(T);
    const wt = String(orca.of("worker-stop")[0].args[1]);
    s.db.run("UPDATE observed_accounts SET session_pct = '99' WHERE account = 'a1'");   // full before the start
    s.upsert("observed_workers", { project: "fx", wt }, { presence: "none", account_at: T + 1, observed_at: T + 1 });
    await tick(T + 1);
    expect(String(orca.of("worker-start")[0].args[4])).not.toContain("opus");
    expect((s.db.query("SELECT state FROM episodes WHERE kind = 'fallback-reserve'").get() as Row).state).toBe("missed");
    const missed = s.db.query("SELECT payload FROM events WHERE kind = 'fallback_missed'").all() as Row[];
    expect(missed).toHaveLength(1);
    expect(JSON.parse(String(missed[0].payload))).toMatchObject({ aimed: "claude:opus@a1", landed: expect.stringContaining("codex:gpt") });
    expect(JSON.parse(String(missed[0].payload)).why).toContain("fallback_return_min");
  });
});

// configurable-role-elevation U1: roles.conf column 8 (`return`) says which rows move back up; the
// shipped default sets it on the Thinker alone (setup seeds that default row).
describe("move back up per roster row (configurable-role-elevation U1)", () => {
  const U2 = "u2-sqlite-store-migrations-and";
  const builder = (row: string, key = "builder", extra: { tier?: string } = {}) =>
    setup(row, "muse:m", ["claude:a1=20", "muse:mu=10"], { key, role: "builder", suffix: U2, ...extra });

  test("at max_builders with a unit queued, a Builder stopped to move up keeps its seat and restarts on its stronger model", async () => {
    const s = builder("claude opus ondemand - muse:m - up");
    s.upsert("config", { project: "fx", file: "limits.conf", key: "max_builders" }, { value: "1", observed_at: T });
    // A queued Builder on another dispatched unit, never started: it waits for the one seat.
    s.db.run("UPDATE units SET status = 'dispatched' WHERE slug = 'u3-loop-daemon-skeleton-health'");
    s.upsert("members", { project: "fx", squad: "demo", role: "builder", suffix: "u3-loop-daemon-skeleton-health" }, { want: "running", want_at: T - 30, status: "waiting", observed_at: T, updated_at: T });
    const queued = s.db.query("SELECT * FROM members WHERE suffix = 'u3-loop-daemon-skeleton-health'").get() as Row;
    const { slot } = await import("../../bin/loop/capacity/slot.ts");
    expect(slot(s, "fx", { member: queued }, T).ok).toBe(false);
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    const fulfillers = await load<Reconciler>(DIRS.fulfil);
    s.upsert("coordinators", { project: "fx", squad: "demo" }, { handle: "term_loop", run_id: "run1", created_at: T - 3600, bound_at: T - 3600 });
    const loop = new Loop(s, { observers: [], reconcilers: [(await import("../../bin/loop/core/decide.ts")).default, ...fulfillers] }, act, { projects: () => ["fx"] });
    const tick = async (at: number) => { await loop.tick(at); await act.drain(); };
    await tick(T);
    expect(orca.of("worker-stop").filter((c) => c.args[1] === WT)).toHaveLength(1);
    // Its agent is gone: the seat is still its own while the move's reservation is open.
    s.upsert("observed_workers", { project: "fx", wt: WT }, { presence: "none", account_at: T + 1, observed_at: T + 1 });
    expect(slot(s, "fx", { member: queued }, T + 1).ok).toBe(false);
    await tick(T + 1);
    const started = orca.of("worker-start").filter((c) => c.args[1] === WT);
    expect(started).toHaveLength(1);
    expect(String(started[0].args[4])).toContain("opus");
  });
});
