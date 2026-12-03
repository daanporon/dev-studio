// tracker.test.ts — linear-tracker U4: a unit's ticket in the project's issue tracker (bin/tracker/, squad/tracker.ts).
// A fake adapter records its calls. With `tracker linear` the ticket is started before the Builder spawns; each
// stop (a pause generation, the cancel, a failed finish) gets exactly one comment; `tracker none` makes no call;
// a failing start call still starts the Builder and raises one card. linear.ts itself runs on a fake fetch.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./pause-fixture.ts";
import { tempRoot } from "./temp-roots.ts";
import { LoopActuator, alertId } from "../../bin/loop/core/actuator.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import type { Row, Store } from "../../bin/loop/core/store.ts";
import trackerReconciler from "../../bin/loop/reconcilers/tracker.ts";
import trackerComment from "../../bin/loop/fulfil/tracker.ts";
import { journalPath } from "../../bin/loop/pause/pause.ts";
import { ticketOf, type Tracker } from "../../bin/tracker/tracker.ts";
import { linear } from "../../bin/tracker/linear.ts";
import { limitValueProblem } from "../../bin/lib/operator.ts";
import { redact } from "../../bin/loop/core/redact.ts";

const found = process.env.DS_LOOP_RETRY_S;
beforeAll(() => { process.env.DS_LOOP_RETRY_S = "1"; });
afterAll(() => { if (found === undefined) delete process.env.DS_LOOP_RETRY_S; else process.env.DS_LOOP_RETRY_S = found; });

type Log = { calls: string[]; bodies: string[] };
type Fails = { failStart?: boolean; failComment?: boolean };
function fakeTracker(log: Log, o: Fails = {}): Tracker {
  return {
    name: "fake",
    start: async (ticket, who) => { log.calls.push(`start ${ticket} ${who ?? "-"}`); return o.failStart ? { ok: false, error: "Linear answered HTTP 500" } : { ok: true }; },
    comment: async (ticket, body) => { log.calls.push(`comment ${ticket}`); log.bodies.push(body); return o.failComment ? { ok: false, error: "Linear answered HTTP 502" } : { ok: true }; },
  };
}

const setLimit = (s: Store, key: string, value: string) => s.upsert("config", { project: "p", file: "limits.conf", key }, { value, observed_at: 1 });
const unitDoc = (s: Store, doc: Row) => s.upsert("units", { project: "p", squad: "one", slug: "task" }, { doc: JSON.stringify(doc) });
const cards = (s: Store): Row[] => { try { return JSON.parse(readFileSync(join(s.root, "p", "alerts.json"), "utf8")).alerts; } catch { return []; } };
const START_CARD = alertId("tracker:one/task", "tracker-start");

// The fixture's Builder `task` of squad `one`, its unit titled with [PRD-7]; its agent crashed, so the next ticks restart it.
function rig(o: Fails & { tracker?: "linear" | "none" } = {}) {
  const log: Log = { calls: [], bodies: [] };
  const fake = fakeTracker(log, o);
  const f = fixture("builder", "task", { tracker: () => fake });
  if (o.tracker !== "none") setLimit(f.store, "tracker", "linear");
  unitDoc(f.store, { title: "[PRD-7] do the task", done: "the task works end to end" });
  f.hooks.before = (op) => { if (op === "terminal.create") log.calls.push("spawn"); };
  f.stopAgent();
  const started = async () => { for (let i = 0; i < 6 && !f.starts.length; i++) await f.tick(); };
  // The stop comments: a loop running only the tracker reconciler, its actuator only the comment fulfiller, a few ticks.
  const comments = new LoopActuator({ fulfillers: [trackerComment], tracker: () => fake });
  const loop = new Loop(f.store, { observers: [], reconcilers: [trackerReconciler] }, comments, { projects: () => ["p"] });
  const stops = async (n = 3) => {
    for (let i = 0; i < n; i++) { await loop.tick(f.ctx().now); await comments.drain(); }
  };
  return { f, log, started, stops, o };
}

describe("start", () => {
  test("tracker linear: the ticket is assigned and started before the Builder spawns", async () => {
    const { f, log, started } = rig();
    setLimit(f.store, "tracker_assignee", "dev@example.com");
    await started();
    expect(f.starts).toHaveLength(1);
    expect(log.calls).toEqual(["start PRD-7 dev@example.com", "spawn"]);
    expect(f.store.get("episodes", { project: "p", subject: "tracker:one/task", kind: "tracker-start" })?.state).toBe("done");
    expect(cards(f.store).filter((c) => c.id === START_CARD)).toHaveLength(0);
  });

  test("tracker none: no tracker call, the Builder starts", async () => {
    const { f, log, started, stops } = rig({ tracker: "none" });
    await started();
    expect(f.starts).toHaveLength(1);
    expect(log.calls).toEqual(["spawn"]);
    // Even a unit the loop once started, cancelled now, gets no comment while the setting is none.
    f.store.upsert("episodes", { project: "p", subject: "tracker:one/task", kind: "tracker-start" }, { squad: "one", started_at: 1, source: "loop", observed_at: 1 });
    f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "cancelled" });
    await stops();
    expect(log.calls).toEqual(["spawn"]);
  });

  test("a unit with no ticket: no tracker call", async () => {
    const { f, log, started } = rig();
    unitDoc(f.store, { title: "do the task" });
    await started();
    expect(log.calls).toEqual(["spawn"]);
  });

  test("a failing start call: the Builder still starts and one card is raised, resolved by a later success", async () => {
    const { f, log, started, o } = rig({ failStart: true });
    await started();
    expect(f.starts).toHaveLength(1);
    expect(log.calls).toEqual(["start PRD-7 -", "spawn"]);
    const card = cards(f.store).filter((c) => c.id === START_CARD);
    expect(card).toHaveLength(1);
    expect(JSON.stringify(card[0])).toContain("Linear answered HTTP 500");
    expect(f.store.get("episodes", { project: "p", subject: "tracker:one/task", kind: "tracker-start" })?.state).toBe("failed");

    // The next start's call succeeds: the card is resolved.
    o.failStart = false;
    f.stopAgent(f.starts[0].id);
    for (let i = 0; i < 6 && f.starts.length < 2; i++) await f.tick();
    expect(f.starts).toHaveLength(2);
    expect(log.calls).toEqual(["start PRD-7 -", "spawn", "start PRD-7 -", "spawn"]);
    expect(f.store.get("episodes", { project: "p", subject: "tracker:one/task", kind: "tracker-start" })?.state).toBe("done");
    expect(cards(f.store).filter((c) => c.id === START_CARD)).toHaveLength(0);
  });
});

describe("stop comments", () => {
  test("one comment per stop episode: a pause, a failed finish, the cancel, a second pause", async () => {
    const { f, log, started, stops } = rig();
    await started();
    f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { pr: "https://github.com/o/r/pull/12" });
    const comments = () => log.calls.filter((c) => c.startsWith("comment"));
    await stops();
    expect(comments()).toEqual([]);

    // A pause whose checkpoint is in the Builder's journal.
    const pause = (gen: string, text: string) => {
      const file = journalPath(f.store, f.target);
      mkdirSync(join(f.root, "p", "journals"), { recursive: true });
      writeFileSync(file, `- 2026-12-03T10:00:00Z [keep] checkpoint ${gen}: ${text}\n`, { flag: "a" });
      f.store.upsert("pause_members", f.target, { generation: gen, state: "paused", requested_at: f.now(), acknowledged_at: f.now(), checkpoint: file });
    };
    pause("gen-1", "tests green; the docs are left");
    await stops();
    expect(comments()).toEqual(["comment PRD-7"]);
    expect(log.bodies[0]).toContain("paused the Builder of task");
    expect(log.bodies[0]).toContain("tests green; the docs are left");
    expect(log.bodies[0]).toContain("the task works end to end");
    expect(log.bodies[0]).toContain("PR: https://github.com/o/r/pull/12");

    f.store.db.run("INSERT INTO finishes (key, project, squad, member, wt, unit, gen, outcome, body, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ["k1", "p", "one", "p/one/builder-task", f.wt, "task", "g1", "failed", "the build cannot reach the API", f.now()]);
    await stops();
    expect(comments()).toHaveLength(2);
    expect(log.bodies[1]).toContain("the build cannot reach the API");

    f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "cancelled",
      doc: JSON.stringify({ title: "[PRD-7] do the task", cancel_reason: "folded into the next unit", cancelled_at: new Date(f.now() * 1000).toISOString() }) });
    await stops();
    expect(comments()).toHaveLength(3);
    expect(log.bodies[2]).toContain("cancelled task: folded into the next unit");

    pause("gen-2", "half the adapter written");
    await stops();
    expect(comments()).toHaveLength(4);
    expect(log.bodies[3]).toContain("half the adapter written");
  });

  test("stops before the loop first started the ticket get no comment", async () => {
    const { f, log, stops } = rig();
    const before = f.now();
    f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "cancelled" });
    await stops();
    expect(log.calls).toEqual([]);   // never started: no tracker-start episode

    // Started later than a pause, a failed finish and the cancel: none of them is commented on.
    f.store.upsert("episodes", { project: "p", subject: "tracker:one/task", kind: "tracker-start" }, { squad: "one", started_at: before + 100, source: "loop", observed_at: before });
    f.store.upsert("pause_members", f.target, { generation: "gen-0", state: "paused", requested_at: before, acknowledged_at: before });
    f.store.db.run("INSERT INTO finishes (key, project, squad, member, wt, unit, gen, outcome, body, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ["k0", "p", "one", "p/one/builder-task", f.wt, "task", "g0", "failed", "an old failure", before]);
    f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { doc: JSON.stringify({ title: "[PRD-7] do the task", cancelled_at: new Date(before * 1000).toISOString() }) });
    await stops();
    expect(log.calls).toEqual([]);
  });

  test("a squad pause does not hold a stop's comment", async () => {
    const { f, log, started, stops } = rig();
    await started();
    f.store.pause({ scope: "squad", project: "p", squad: "one" });
    f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "cancelled" });
    await stops();
    expect(log.calls.filter((c) => c.startsWith("comment"))).toEqual(["comment PRD-7"]);
  });

  test("a comment Linear keeps refusing is retried, then raises one card", async () => {
    const { f, log, started, stops } = rig({ failComment: true });
    await started();
    f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "cancelled" });
    await stops(12);
    expect(log.calls.filter((c) => c.startsWith("comment")).length).toBe(5);
    const card = cards(f.store).filter((c) => c.id === alertId("tracker:one/task", "tracker-comment"));
    expect(card).toHaveLength(1);
    expect(JSON.stringify(card[0])).toContain("Linear answered HTTP 502");
  });
});

describe("ticket and setting", () => {
  test("ticketOf: a leading or trailing [ID], else a Link: URL naming /issue/<ID>", () => {
    const of = (doc: Row) => ticketOf({ doc: JSON.stringify(doc) });
    expect(of({ title: "[PRD-12] add it" })).toBe("PRD-12");
    expect(of({ title: "add it [prd-12]" })).toBe("PRD-12");
    expect(of({ title: "add it", links: ["https://linear.app/acme/issue/ENG-4/add-it"] })).toBe("ENG-4");
    expect(of({ title: "[#12] add it" })).toBeNull();
    expect(of({ title: "add it" })).toBeNull();
    expect(ticketOf(null)).toBeNull();
  });

  test("the settings' values are checked", () => {
    expect(limitValueProblem("tracker", "linear")).toBe("");
    expect(limitValueProblem("tracker", "jira")).toContain("none or linear");
    expect(limitValueProblem("tracker_assignee", "dev@example.com")).toBe("");
    expect(limitValueProblem("tracker_assignee", "two words")).toContain("tracker_assignee");
  });

  test("a Linear API key is redacted", () => {
    expect(redact("key lin_api_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 end")).not.toContain("lin_api_ABCDEF");
  });
});

describe("linear.ts", () => {
  const KEY = "lin_api_testkeyAAAAAAAAAAAAAAAAAAAAAAAA";
  function keyFile(mode: number): string {
    const d = tempRoot("tracker-key-"), file = join(d, "linear-key");
    writeFileSync(file, `${KEY}\n`); chmodSync(file, mode);
    return file;
  }
  type Sent = { query: string; variables: Row; auth: string };
  function fakeFetch(answers: ((q: string) => unknown)[], sent: Sent[]) {
    return async (_url: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body));
      sent.push({ query: b.query, variables: b.variables, auth: String((init.headers as Record<string, string>).Authorization) });
      return new Response(JSON.stringify(answers.shift()!(b.query)), { status: 200 });
    };
  }
  const issue = (assignee: string | null, type: string) => ({ data: { issue: { id: "uuid-1", identifier: "PRD-7", assignee: assignee ? { id: assignee } : null,
    state: { id: `s-${type}`, type }, team: { states: { nodes: [{ id: "s-later", name: "Review", position: 2 }, { id: "s-started", name: "In Progress", position: 1 }] } } } } });

  test("start: assigns to the key's user and moves to the lowest started state, the key only in the header", async () => {
    const sent: Sent[] = [];
    const t = linear({ keyFile: keyFile(0o600), fetch: fakeFetch([() => issue(null, "unstarted"), () => ({ data: { viewer: { id: "me" } } }),
      () => ({ data: { issueUpdate: { success: true } } })], sent) });
    expect(await t.start("PRD-7", null)).toEqual({ ok: true });
    expect(sent.map((s) => s.auth)).toEqual([KEY, KEY, KEY]);
    expect(sent[2].variables).toEqual({ id: "uuid-1", input: { assigneeId: "me", stateId: "s-started" } });
    expect(JSON.stringify(sent.map((s) => [s.query, s.variables]))).not.toContain(KEY);
  });

  test("start: already assigned and started makes no update", async () => {
    const sent: Sent[] = [];
    const t = linear({ keyFile: keyFile(0o600), fetch: fakeFetch([() => issue("u1", "started"), () => ({ data: { users: { nodes: [{ id: "u1" }] } } })], sent) });
    expect(await t.start("PRD-7", "dev@example.com")).toEqual({ ok: true, note: "already assigned and started" });
    expect(sent).toHaveLength(2);
  });

  test("comment: posts on the issue's id; errors come back without the key", async () => {
    const sent: Sent[] = [];
    const t = linear({ keyFile: keyFile(0o600), fetch: fakeFetch([() => issue(null, "started"), () => ({ data: { commentCreate: { success: true } } })], sent) });
    expect(await t.comment("PRD-7", "paused")).toEqual({ ok: true });
    expect(sent[1].variables).toEqual({ input: { issueId: "uuid-1", body: "paused" } });
    const bad = linear({ keyFile: keyFile(0o600), fetch: fakeFetch([() => ({ errors: [{ message: "Entity not found" }] })], []) });
    const r = await bad.comment("PRD-9", "x");
    expect(r).toEqual({ ok: false, error: "Linear: Entity not found" });
  });

  test("a key file others can read, or none, is refused with no call", async () => {
    const sent: Sent[] = [];
    const open = linear({ keyFile: keyFile(0o644), fetch: fakeFetch([], sent) });
    expect(await open.start("PRD-7", null)).toEqual({ ok: false, error: expect.stringContaining("chmod 600") });
    const none = linear({ keyFile: join(tempRoot("tracker-nokey-"), "absent"), fetch: fakeFetch([], sent) });
    expect(await none.comment("PRD-7", "x")).toEqual({ ok: false, error: expect.stringContaining("no Linear API key file") });
    expect(sent).toEqual([]);
  });
});

