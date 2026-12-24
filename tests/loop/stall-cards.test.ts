// stall-cards.test.ts — stalls that used to reach nobody each give one card: a failed start or a crash until the
// agent runs again (reconcilers/alerts.ts), a pause that does not finish and a new agent that waits for an account
// (reconcilers/stalls.ts), and a loop step that keeps failing (core/step-alarm.ts).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import type { Action, Actuator, Observer, Reconciler, TickCtx } from "../../bin/loop/core/plugins.ts";
import alerts from "../../bin/loop/reconcilers/alerts.ts";
import stalls, { ACCOUNT_WAIT_S, PAUSE_STUCK_S } from "../../bin/loop/reconcilers/stalls.ts";
import { dispatchRuns } from "../../bin/loop/observers/orca.ts";
import pauseFlow from "../../bin/loop/fulfil/pause.ts";
import member from "../../bin/loop/fulfil/member.ts";
import type { Exec } from "../../bin/loop/core/actuator.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";

const T = 1_800_000_000, DAY = 86400;
const iso = (at: number) => new Date(at * 1000).toISOString();

function setup(squad: Row = {}): Store {
  const root = tempRoot("stall-cards-");
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root); onTestEnd(() => s.close());
  s.upsert("projects", { label: "p" }, { observed_at: 1 });
  s.upsert("squads", { project: "p", topic: "one" }, { run_id: "run_one", repo: "path:/fake", status: "running", want: "running", observed_at: 1, updated_at: 1, ...squad });
  return s;
}
function add(s: Store, role: string, values: Row = {}): Row {
  s.db.run("INSERT INTO members (project, squad, role, suffix, status, want, observed_at, updated_at) VALUES ('p', 'one', ?, '', 'running', 'running', 1, 1)", [role]);
  const id = (s.db.query("SELECT MAX(id) AS id FROM members").get() as { id: number }).id;
  s.upsert("members", { id }, values);
  return s.get("members", { id })!;
}
const runs = (s: Store, wt: string, at: number, w: Row = {}) => s.upsert("observed_workers", { project: "p", wt }, { presence: "running", walk: "running", gone_at: null, observed_at: at, ...w });
const ctx = (s: Store, at: number): TickCtx => ({ store: s, project: "p", tick: 1, now: at, fired: [], poked: new Set() });
// The cards on the project, as alerts.sh wrote them, and the ones the alerts step would clear.
const cards = (s: Store, p = "p"): Row[] => { const f = join(s.root, p, "alerts.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).alerts : []; };
const observe = (s: Store, list: Row[], p = "p") => { s.db.run("DELETE FROM observed_alerts"); for (const c of list) s.upsert("observed_alerts", { project: p, id: c.id }, { doc: JSON.stringify(c), observed_at: 1 }); };
const clears = async (s: Store, at: number, p = "p") => ((await alerts.run({ ...ctx(s, at), project: p })) as Action[]).filter((a) => a.kind === "alert-clear").map((a) => String((a.payload as Row).why));
// An `alert` action as the card fulfil/alert.ts writes.
const asCard = (a: Action, at: number): Row => { const p = a.payload as Row; return { id: p.id, asker: "sweep", blocking: false, title: p.title, question: p.text, kind: p.card, reason: p.reason, since: iso(at), ...(p.fields as Row) }; };
const raised = async (r: Reconciler, s: Store, at: number) => ((await r.run(ctx(s, at))) as Action[]).filter((a) => a.kind === "alert");

describe("a failed start's card", () => {
  async function failed() {
    const s = setup(), m = add(s, "builder");
    const a = { project: "p", squad: "one", subject: `member:${m.id}`, kind: "member", episode: "start:0", payload: { id: m.id } } as Action;
    s.upsert("episodes", { project: "p", subject: a.subject, kind: "action:member" }, { episode_key: "start:0", state: "failed", started_at: T, source: "loop", observed_at: T });
    await member.giveUp!(a, { store: s, now: T } as Exec, "terminal.create: boom");
    const c = cards(s).map((x) => ({ ...x, since: iso(T) }));
    expect(c.map((x) => x.kind)).toEqual(["start_failed"]);
    observe(s, c);
    return { s, id: Number(m.id) };
  }
  test("stays past a day while nothing runs, also when the member is stopped", async () => {
    const { s, id } = await failed();
    expect(await clears(s, T + 3 * DAY)).toEqual([]);
    s.upsert("episodes", { project: "p", subject: `member:${id}`, kind: "action:member" }, { episode_key: "limit:a:1", state: "done", observed_at: T });
    expect(await clears(s, T + 3 * DAY)).toEqual([]);
  });
  test("goes when the agent runs, the member is closed, or a newer start was made", async () => {
    const a = await failed();
    a.s.upsert("members", { id: a.id }, { wt: "r::/b" }); runs(a.s, "r::/b", T + 60);
    expect(await clears(a.s, T + 60)).toEqual(["its member runs again"]);
    const b = await failed();
    b.s.upsert("members", { id: b.id }, { want: "gone" });
    expect(await clears(b.s, T + 60)).toEqual(["its member no longer exists"]);
    const c = await failed();
    c.s.upsert("episodes", { project: "p", subject: `member:${c.id}`, kind: "action:member" }, { episode_key: `start:0:${T}`, state: "running", observed_at: T });
    expect(await clears(c.s, T + 60)).toEqual(["its member got a newer start"]);
  });
  test("goes when another row of the same role runs", async () => {
    const { s } = await failed();
    s.db.run("DROP INDEX IF EXISTS members_one_open");
    s.db.run("INSERT INTO members (project, squad, role, suffix, wt, status, want, observed_at, updated_at) VALUES ('p', 'one', 'builder', '', 'r::/first', 'running', 'running', 1, 1)");
    runs(s, "r::/first", T + 60);
    expect(await clears(s, T + 60)).toEqual(["its member runs again"]);
  });
});

describe("the card of a stop or switch that was given up", () => {
  test("stays while the old agent is still up; goes once a newer agent runs", async () => {
    for (const episode of [`stop:hung:${T}`, `switch:${T}`]) {
      const s = setup(), m = add(s, "builder", { wt: "r::/b", started: iso(T - DAY) });
      const a = { project: "p", squad: "one", subject: `member:${m.id}`, kind: "member", episode, payload: { id: m.id, stop: true } } as Action;
      await member.giveUp!(a, { store: s, now: T } as Exec, "stop failed");
      observe(s, cards(s).map((x) => ({ ...x, since: iso(T) })));
      runs(s, "r::/b", T + 60, { started_at: T - DAY, last_output_at: T + 60 });
      expect(await clears(s, T + 3 * DAY)).toEqual([]);
      runs(s, "r::/b", T + 120, { started_at: T + 100 });
      expect(await clears(s, T + 120)).toEqual(["its member runs again"]);
    }
  });
});

describe("a crash card", () => {
  const crash = (s: Store, id: unknown, cause: string) => observe(s, [{ id: "loop-x-1", asker: "sweep", kind: "agent_broken", squad: "one", since: iso(T), question: "lead of one (crashed: whatever the text says", member_id: id, start_was: T - 60, cause }]);
  test("stays past a day while the agent is gone; goes once it runs or got a newer start", async () => {
    const s = setup(), m = add(s, "lead", { wt: "r::/l", started: iso(T - 60) });
    runs(s, "r::/l", T, { gone_at: T, walk: "none" });
    crash(s, m.id, "exited");
    expect(await clears(s, T + 3 * DAY)).toEqual([]);
    runs(s, "r::/l", T, { walk: "none" });   // its worker row still open, no process found
    expect(await clears(s, T + 3 * DAY)).toEqual([]);
    s.upsert("members", { id: m.id }, { started: iso(T + 100) });
    expect(await clears(s, T + 200)).toEqual(["its member got a newer start"]);
    s.upsert("members", { id: m.id }, { started: iso(T - 60) }); runs(s, "r::/l", T + 200);
    expect(await clears(s, T + 200)).toEqual(["its member runs again"]);
  });
  test("an agent still at its prompt after it settled does not count as running until it moves", async () => {
    const s = setup(), m = add(s, "lead", { wt: "r::/l", started: iso(T - 60) });
    runs(s, "r::/l", T, { since: T - 10, last_output_at: T - 10 });
    crash(s, m.id, "settled");
    expect(await clears(s, T + 3 * DAY)).toEqual([]);
    runs(s, "r::/l", T + 300, { last_output_at: T + 300 });
    expect(await clears(s, T + 300)).toEqual(["its member runs again"]);
  });
});

describe("a pause that does not finish", () => {
  // A done squad on Orca whose Lead is asked to pause: its agent is gone, and nothing read its dispatch.
  function pausing() {
    const s = setup({ status: "done" }), m = add(s, "lead", { wt: "r::/l", started: iso(T - DAY) });
    s.pause({ scope: "member", project: "p", squad: "one", role: "lead", suffix: "" } as never);
    s.db.run("UPDATE pause_intents SET requested_at = ?", [T]);
    return { s, m };
  }
  const tick = async (s: Store, at: number, read = true) => {
    s.upsert("observed_workers", { project: "p", wt: "r::/l" }, { gone_at: at, observed_at: at, doc: JSON.stringify({ terminals_seen_at: at }) });
    if (read) for (const r of dispatchRuns(s, "p", at)) for (const wt of r.wts) s.upsert("observed_workers", { project: "p", wt }, { dispatch_seen_at: at });
    await pauseFlow.run(ctx(s, at));
    return s.get("pause_members", { project: "p", squad: "one", role: "lead", suffix: "" })!;
  };
  test("a done squad's dispatches are read while a member pauses, so its pause finishes", async () => {
    const { s } = pausing();
    expect((await tick(s, T, false)).reason).toBe("cannot verify agent state: dispatch observations missing or stale");
    expect(dispatchRuns(s, "p", T + 5)).toEqual([{ run: "run_one", wts: ["r::/l"] }]);
    expect((await tick(s, T + 5)).state).toBe("paused");
    expect(dispatchRuns(s, "p", T + 10), "the pause is over: a done squad is not read").toEqual([]);
  });
  test("a start that was given up does not hold the pause; one under way does", async () => {
    const { s, m } = pausing();
    s.db.run("INSERT INTO orca_calls (retry_id, key, op, project, squad, member, payload, at, state) VALUES ('r1', ?, 'worker-start', 'p', 'one', 'r::/l', '[]', ?, 'completed')", [`start:${m.id}:start:${T - DAY}`, T - 60]);
    await tick(s, T);
    expect((await tick(s, T + 5)).reason).toBe("resolving in-flight start before checkpoint");
    s.upsert("members", { id: m.id }, { want_result: "failed: no agent came up" });
    expect((await tick(s, T + 10)).state).toBe("paused");
  });
  test("open for 30 minutes: one card with the reason, gone once the pause ends", async () => {
    const { s } = pausing();
    await tick(s, T, false); await tick(s, T + 5, false);
    s.db.run("UPDATE pause_members SET requested_at = ?", [T]);
    expect((await raised(stalls, s, T + PAUSE_STUCK_S - 1)).length).toBe(0);
    const got = await raised(stalls, s, T + PAUSE_STUCK_S);
    expect(got.length).toBe(1);
    const c = asCard(got[0], T + PAUSE_STUCK_S);
    expect(c.kind).toBe("pause_stuck");
    expect(String(c.question)).toContain("The pause of the lead of one is still open after 30 minutes: cannot verify agent state: dispatch observations missing or stale.");
    expect((await raised(stalls, s, T + PAUSE_STUCK_S + 60)).map((a) => a.episode), "the same episode: the claim keeps it one card").toEqual([got[0].episode]);
    observe(s, [c]);
    expect(await clears(s, T + 3 * DAY)).toEqual([]);
    s.db.run("UPDATE pause_members SET state = 'paused'");
    expect(await clears(s, T + 3 * DAY)).toEqual(["the pause is over"]);
  });
});

describe("a new agent that waits for an account", () => {
  const pick = (s: Store, id: unknown, at: number, v: Row = {}) => {
    s.upsert("picks", { member: id }, { project: "p", squad: "one", role: "builder", account: null, wait_until: at + 3600, wait_known: 0, reason: "no account free", picked_at: at, ...v });
    s.upsert("health", { id: 1 }, { tick_at: at });
  };
  // Ticks every 5 minutes from `from` up to `to`; the alert actions of each.
  const wait = async (s: Store, id: unknown, from: number, to: number, v: Row = {}) => { const out: Action[] = []; for (let at = from; at <= to; at += 300) { pick(s, id, at, v); out.push(...await raised(stalls, s, at)); } return out; };

  test("two hours give one card that blocks nothing and goes once the wait ends", async () => {
    const s = setup(), m = add(s, "builder");
    expect((await wait(s, m.id, T, T + ACCOUNT_WAIT_S - 300)).length).toBe(0);
    const got = await wait(s, m.id, T + ACCOUNT_WAIT_S, T + ACCOUNT_WAIT_S + 600);
    expect(new Set(got.map((a) => a.episode)).size).toBe(1);
    const c = asCard(got[0], T + ACCOUNT_WAIT_S);
    expect([c.kind, c.squad, got[0].squad]).toEqual(["account_wait", "one", null]);
    expect(String(c.question)).toContain("The builder of one has waited 2 hours for an account");
    observe(s, [c]);
    expect(await clears(s, T + 3 * DAY)).toEqual([]);
    pick(s, m.id, T + 3 * DAY, { account: "acct-a", wait_until: null, slot: 1 }); await stalls.run(ctx(s, T + 3 * DAY));
    expect(await clears(s, T + 3 * DAY)).toEqual(["it no longer waits for an account"]);
  });
  test("a moment without an answer keeps the wait; ten minutes of them end it", async () => {
    const s = setup(), m = add(s, "builder"), queued = { wait_until: null, reason: "queued: 2 of 2 start slots in flight" };
    await wait(s, m.id, T, T + 3600);
    await wait(s, m.id, T + 3900, T + 3900, queued);
    expect((await wait(s, m.id, T + 4200, T + ACCOUNT_WAIT_S)).length).toBe(1);
    const s2 = setup(), n = add(s2, "builder");
    await wait(s2, n.id, T, T + 3600);
    await wait(s2, n.id, T + 3900, T + 4800, queued);
    expect((await wait(s2, n.id, T + 5100, T + ACCOUNT_WAIT_S)).length).toBe(0);
  });
  test("an agent that ran before, or a slot wait, gives none", async () => {
    const s = setup(), old = add(s, "builder", { wt: "r::/b", started: iso(T - DAY) }), slot = add(s, "tester");
    expect((await wait(s, old.id, T, T + 3 * 3600)).length).toBe(0);
    expect((await wait(s, slot.id, T, T + 3 * 3600, { wait_until: null, reason: "WAIT slot: 4 of 4" })).length).toBe(0);
  });
});

describe("a loop step that keeps failing", () => {
  function rig(s: Store, o: { observers?: Observer[]; reconcilers?: Reconciler[] }) {
    const act: Actuator = { act() {} };
    for (const p of ["p", "q"]) mkdirSync(join(s.root, p), { recursive: true });
    const make = () => new Loop(s, { observers: o.observers ?? [], reconcilers: o.reconcilers ?? [] }, act, { projects: () => ["p", "q"] });
    return { make, loop: make() };
  }
  const go = async (l: Loop, from: number, to: number) => { for (let at = from; at <= to; at += 60) await l.tick(at); };
  const step = (cond: (c: TickCtx) => boolean, name = "starts") => ({ name, run(c: TickCtx) { if (cond(c)) throw new Error("no such column: lane"); return []; } });

  test("ten minutes give one card with the step and the error, on its project; it goes when the step works", async () => {
    const s = setup(); let bad = true;
    const { loop } = rig(s, { reconcilers: [step((c) => bad && c.project === "p")] });
    await go(loop, T, T + 540);
    expect(cards(s).length).toBe(0);
    await go(loop, T + 600, T + 900);
    expect(cards(s).map((c) => [c.kind, c.blocking, c.step])).toEqual([["step_failing", false, "starts"]]);
    expect(String(cards(s)[0].question)).toContain('The loop step "starts" has failed for 10 minutes: no such column: lane.');
    expect(cards(s, "q").length).toBe(0);
    bad = false; await loop.tick(T + 960);
    expect(cards(s).length).toBe(0);
  });
  test("a step that works now and then gives none", async () => {
    const s = setup();
    const { loop } = rig(s, { reconcilers: [step((c) => c.now % 300 !== 0)] });
    await go(loop, T, T + 1800);
    expect(cards(s).length).toBe(0);
  });
  test("one failed call in a tick counts, whatever the step's later calls do", async () => {
    const s = setup();
    const two: Reconciler = { name: "emits", run: (c) => ["one", "two"].map((subject) => ({ project: "p", squad: null, subject, kind: "try", episode: String(c.now), payload: {} }) as Action) };
    const act: Actuator = { act(a) { if (a.subject === "one") throw new Error("one broke"); } };
    const loop = new Loop(s, { observers: [], reconcilers: [two] }, act, { projects: () => ["p"] });
    await go(loop, T, T + 660);
    expect(cards(s).map((c) => c.step)).toEqual(["actuator"]);
  });
  test("a step that is gone loses its card after 20 minutes without a run", async () => {
    const s = setup();
    const { loop } = rig(s, { reconcilers: [step((c) => c.project === "p")] });
    await go(loop, T, T + 600);
    expect(cards(s).length).toBe(1);
    const { loop: later } = rig(s, {});
    await later.tick(T + 1800);
    expect(cards(s).length).toBe(1);
    await later.tick(T + 1860);
    expect(cards(s).length).toBe(0);
  });
  test("a card that could not be written is tried again the next tick", async () => {
    const s = setup(), f = join(s.root, "p", "alerts.json");
    const { loop } = rig(s, { reconcilers: [step((c) => c.project === "p")] });
    await go(loop, T, T + 540);
    mkdirSync(f); await loop.tick(T + 600);
    rmdirSync(f); await go(loop, T + 660, T + 780);
    expect(cards(s).map((c) => c.step)).toEqual(["starts"]);
  });
  test("the alert step itself failing gives the card too, and it goes when it works", async () => {
    const s = setup(); let bad = true;
    const broken: Reconciler = { name: "alerts", run: (c) => { if (bad) throw new Error("alerts broke"); return alerts.run(c); } };
    const { loop } = rig(s, { reconcilers: [broken] });
    await go(loop, T, T + 600);
    expect(cards(s).map((c) => c.step)).toEqual(["alerts"]);
    expect(cards(s, "q").map((c) => c.step), "each project's own run of it failed").toEqual(["alerts"]);
    bad = false; await loop.tick(T + 660);
    expect(cards(s).length + cards(s, "q").length).toBe(0);
  });
  test("a host-wide step shows on every project, and a loop restart keeps the spell", async () => {
    const s = setup();
    const host = { ...step(() => true, "host-read"), scope: "host" } as unknown as Observer;
    const { loop, make } = rig(s, { observers: [host] });
    await go(loop, T, T + 300);
    await go(make(), T + 360, T + 660);
    expect([...cards(s), ...cards(s, "q")].map((c) => c.step)).toEqual(["host-read", "host-read"]);
    observe(s, cards(s));
    expect(await clears(s, T + 3 * DAY)).toEqual([]);
    s.db.run("UPDATE episodes SET ended_at = 1 WHERE kind = 'step_fail'");
    expect(await clears(s, T + 3 * DAY)).toEqual(["the step works again"]);
  });
});
