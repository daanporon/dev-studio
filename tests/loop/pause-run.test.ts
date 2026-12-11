// pause-run.test.ts — the pause fence on Orca Run mail (relayed Run questions, a reply to a parked
// dispatch) and on an Orca start in flight on the Run (U17b). Split from pause.test.ts
// (orca-backend-alternatives U17): these cases exercise the Run relay (bin/loop/messages/relay.ts),
// dispatch-bound replies and Run starts, so they go with that code in U18 (docs/backends/tests-to-delete.txt). The pause fence itself stays covered in pause.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import type { Action, TickCtx } from "../../bin/loop/core/plugins.ts";
import { resume } from "../../bin/loop/pause/pause.ts";
import { relay } from "../../bin/loop/messages/relay.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import member from "../../bin/loop/fulfil/member.ts";
import decider from "../../bin/loop/core/decide.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

const roots: string[] = [], stores: Store[] = [];
const T = 1_800_000_000;
const savedNow = process.env.DS_NOW;
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch {} }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedNow === undefined) delete process.env.DS_NOW; else process.env.DS_NOW = savedNow;
});
function fixture() {
  process.env.DS_NOW = String(T);
  const root = mkdtempSync(join(tmpdir(), "loop-pause-")); roots.push(root);
  const s = open(root); stores.push(s);
  s.upsert("projects", { label: "p" }, { observed_at: T });
  for (const squad of ["one", "two"]) {
    s.upsert("squads", { project: "p", topic: squad }, { status: "running", run_id: `run_${squad}`, lead_wt: `wt-${squad}-lead`, repo: "path:/fake",
      doc: JSON.stringify({ topic: squad, members: [], units: [], worktrees: [] }), observed_at: T, updated_at: T });
    for (const [role, suffix] of [["lead", ""], ["builder", "task"]]) {
      s.upsert("members", { project: "p", squad, role, suffix }, { wt: `wt-${squad}-${role}`, status: "running", agent: "claude", model: "opus", account: "a", observed_at: T, updated_at: T });
      s.upsert("observed_workers", { project: "p", wt: `wt-${squad}-${role}` }, { state: "idle", since: T - 5000, observed_at: T });
    }
  }
  s.upsert("members", { project: "p", squad: "studio", role: "studio", suffix: "" }, { wt: "wt-studio", status: "running", observed_at: T, updated_at: T });
  const ctx = (at = T): TickCtx => ({ store: s, project: "p", tick: 1, now: at, fired: [], poked: new Set() });
  return { s, root, ctx };
}
const role = { project: "p", squad: "one", role: "builder", suffix: "task" };

describe("pause fences on Run mail", () => {
  test("paused Lead mail stays durable with unchanged delivery retry budget", async () => {
    const { s } = fixture(), orca = new FakeBackend();
    const message = orca.ask("run_one", "term_builder", "Which approach?");
    orca.bound.set("run_one", "term_control");
    s.pause({ scope: "member", project: "p", squad: "one", role: "lead" });
    const act = new LoopActuator({ orca, fulfillers: [] });
    for (let i = 0; i < 100; i++) await relay(act, s, { project: "p", squad: "one", run: "run_one", handle: "term_control", lead: "wt-one-lead", at: T + i * 600 });
    expect(s.get("relayed", { msg_id: message })).toBeNull();   // not peeked while paused: the mail stays unread in the Run
    expect(orca.unread("run_one")).toHaveLength(1);
    expect(orca.of("run-inbox-peek")).toHaveLength(0);
    expect(orca.of("send-run-worker")).toHaveLength(0);
    expect(orca.of("dispatch")).toHaveLength(0);
    expect(s.db.query("SELECT COUNT(*) AS n FROM episodes WHERE kind = 'relay-stuck'").get()).toEqual({ n: 0 });
  });

  test("a reply to a parked dispatch waits for its exact recipient", async () => {
    const { s, ctx } = fixture();
    s.upsert("observed_workers", { project: "p", wt: "wt-one-builder" }, { dispatch_id: "ctx_builder" });
    s.upsert("relayed", { msg_id: "question" }, { project: "p", squad: "one", run_id: "run_one", from_handle: "dispatch:ctx_builder", seen_at: T });
    let sent = 0;
    const reply: Fulfiller = { name: "reply-proof", kinds: ["reply"], run: () => [], exec: () => { sent++; return { done: true }; } };
    const act = new LoopActuator({ fulfillers: [reply] });
    const a: Action = { project: "p", squad: "one", subject: "question", kind: "reply", episode: "1", payload: { id: "question" } };
    s.pause({ scope: "member", ...role });
    expect(await act.act(a, ctx())).toMatchObject({ wait: "paused" });
    expect(sent).toBe(0);
    s.resume({ scope: "member", ...role });
    expect(await act.act(a, ctx())).toMatchObject({ done: true });
    expect(sent).toBe(1);
  });

  test("a paused Lead's Run mail waits; on resume it is written as the Lead's row with its stuck clock moved by the pause", async () => {
    const { s } = fixture(), orca = new FakeBackend();
    orca.bound.set("run_one", "term_control");
    orca.agent("wt-one-lead", "term_lead", "claude");
    const message = orca.ask("run_one", "term_builder", "Which approach?");
    s.upsert("relayed", { msg_id: message }, { project: "p", squad: "one", run_id: "run_one", type: "question", from_handle: "term_builder", body: "Which approach?", seen_at: T });
    s.pause({ scope: "member", project: "p", squad: "one", role: "lead" });
    const act = new LoopActuator({ orca, fulfillers: [] });
    const pass = (at: number) => relay(act, s, { project: "p", squad: "one", run: "run_one", handle: "term_control", lead: "wt-one-lead", at });
    const rows = () => s.db.query("SELECT * FROM messages WHERE project = 'p' AND squad = 'one' AND to_role = 'lead'").all() as Row[];
    await pass(T + 100);
    expect(s.get("relayed", { msg_id: message })).toMatchObject({ forwarded_at: null, paused_at: T });   // frozen when the pause began
    expect(rows()).toEqual([]);
    resume(s, { scope: "member", project: "p", squad: "one", role: "lead" }, T + 10_100);
    await pass(T + 10_101);
    expect(s.get("relayed", { msg_id: message })).toMatchObject({ forwarded_at: T + 10_101, seen_at: T + 10_100, paused_at: null });
    expect(rows()).toEqual([expect.objectContaining({ key: `relay:${message}`, needs_reply: 1 })]);
    expect(orca.of("send-run-worker")).toHaveLength(0);
  });
});

// U17b: a start on Orca goes through worker-start or role-start on the squad's Run.
describe("pause fences an Orca start in flight", () => {
  test.each(["wt-one-builder", null])("an in-flight start retains its returned worktree (%s) without sending the brief again", async (wt) => {
    const { s } = fixture(), orca = new FakeBackend();
    const m = s.get("members", role)!;
    s.upsert("members", { id: m.id }, { wt });
    if (wt) s.upsert("observed_workers", { project: "p", wt }, { presence: "none" });   // the walk reads no agent: the decider starts it
    s.want("member", String(m.id), "running", { payload: { prompt: "build" } });
    orca.onCall = (c) => { if (c.op === "worker-start" || c.op === "role-start") s.pause({ scope: "member", ...role }); };
    const act = new LoopActuator({ orca, pick: async () => ({ agent: "claude", model: "opus", effort: null, account: "a" }), fulfillers: [member] });
    const loop = new Loop(s, { observers: [], reconcilers: [decider, member] }, act, { projects: () => ["p"] }); loop.boot(T);
    await loop.tick(T); await act.drain(); await loop.tick(T + 1);
    expect(orca.started).toHaveLength(1);
    expect(s.get("members", { id: m.id })?.wt).toBe(orca.started[0].wt);
    expect(s.db.query("SELECT COUNT(*) AS n FROM deliveries").get()).toEqual({ n: 0 });
    expect(s.db.query("SELECT state FROM pause_members WHERE role = 'builder'").get()).toEqual({ state: "pausing" });
  });
});
