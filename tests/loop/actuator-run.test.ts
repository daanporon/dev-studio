// actuator-run.test.ts — the cases of actuator.test.ts that start a member from the sender and bind the squad's coordinator pane. Split from actuator.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). U17g moved here the cases that test only Orca (its start, keys,
// fresh-start guard, call ledger and poke-terminal), each with its reason; actuator.test.ts runs the rest
// on the run-free contract seed (tests/loop/contract-seed.ts).
import { beforeAll, afterAll, afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Exec, type Fulfiller, type Picker } from "../../bin/loop/core/actuator.ts";
import { codex } from "../../bin/loop/drivers/codex.ts";
import { muse } from "../../bin/loop/drivers/muse.ts";
import { type Member, type Seat } from "../../bin/loop/drivers/types.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { handoff, withRoleNotes, NO_HEARTBEAT_NOTE, notesNote, PR_NOTE, TELL } from "../../bin/loop/squad/handoff.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Action, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { withReadNote } from "../../bin/lib/read-note.ts";
import requestsReconciler, { roleSpec } from "../../bin/loop/reconcilers/requests.ts";
import liveness from "../../bin/loop/reconcilers/liveness.ts";
import { pick } from "../../bin/loop/capacity/pick.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

import { classify, fingerprint } from "../../bin/loop/io/refusals.ts";
import phases from "../../bin/loop/reconcilers/phases.ts";
import decider from "../../bin/loop/core/decide.ts";
import { wake } from "../../bin/loop/pause/wake.ts";
import { lastTyped } from "../../bin/loop/pause/typed.ts";
import { pause as pauseScope } from "../../bin/loop/pause/pause.ts";

// U150: a transient refusal is tried again every 15 minutes (DS_LOOP_RETRY_S); these tests step
// a retry one tick at a time. The spacing itself is tested in actuator.test.ts ("refusals").
beforeAll(() => { process.env.DS_LOOP_RETRY_S = "1"; });
afterAll(() => { delete process.env.DS_LOOP_RETRY_S; });

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const LEAD = `${WS}/ds-dev-studio-lead-demo`;
const THINKER = `${WS}/ds-dev-studio-thinker-demo`;
const ACCT = "6b9a19e7-e78f-4a78-ba77-b573b3c9f95d";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function tmp(): string { const d = mkdtempSync(join(tmpdir(), "zzloop-")); temps.push(d); return d; }
function imported(): Store {
  const d = tmp();
  cpSync(FIXTURE, d, { recursive: true });
  copyFileSync(join(import.meta.dir, "..", "fixtures", "loop", "run", "demo-orca.json"), join(d, "fx", "squads", "demo.json"));   // the squad on its Run (U17f)
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
const picked = (account = "acct-b", agent = "claude", model = "opus"): Picker => async () => ({ agent, model, effort: null, account });

// A loop over the decider (U152: it files the starts) and the real fulfillers (plus `extra`
// reconcilers after them), with the fake Orca.
function rig(s: Store, o: { orca?: FakeOrca; pick?: Picker; extra?: Reconciler[] } = {}) {
  const orca = o.orca ?? new FakeOrca();
  const act = new LoopActuator({ orca, pick: o.pick ?? picked(), fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: [decider, ...fulfillers, ...(o.extra ?? [])] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async (at: number) => { const r = await loop.tick(at); await act.drain(); return r; };
  return { orca, act, loop, tick };
}
const once = (actions: Action[]): Reconciler => { let done = false; return { name: "once", run: () => (done ? [] : ((done = true), actions)) }; };
const claim = (s: Store, a: { subject: string; kind: string }) => s.get("episodes", { project: "fx", subject: a.subject, kind: `action:${a.kind}` });
const member = (s: Store, id: number) => s.db.query("SELECT * FROM members WHERE id = ?").get(id) as Row & { wt: string };
const req = (s: Store, id: number) => s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row;
const working = (s: Store, wt: string, at: number) => s.upsert("observed_workers", { project: "fx", wt }, { state: "working", observed_at: at });
const builder = (s: Store, suffix: string, wt: string | null = `${WS}/ds-dev-studio-builder-${suffix}-demo`) => {
  s.db.run("INSERT INTO members (project, squad, role, suffix, wt, agent, model, account, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', ?, ?, 'claude', 'opus', ?, ?, ?)", [suffix, wt, ACCT, T, T]);
  return Number((s.db.query("SELECT id FROM members WHERE suffix = ?").get(suffix) as Row).id);
};
const pokeReq = (s: Store, text: string, key: string | null = null) =>
  Number(s.request("poke", { text }, { project: "fx", squad: "demo", member: LEAD, key }).row.id);

describe("member wishes", () => {
  test("end to end: want=running -> pick -> worker-start from the sender -> running -> brief verified next tick", async () => {
    const s = imported();
    const id = builder(s, "u5");
    const wt = member(s, id).wt as string;
    s.want("member", String(id), "running", { payload: { prompt: "build u5" } });
    const { orca, tick } = rig(s, { pick: picked("acct-b") });
    await tick(T);
    expect(orca.calls.map((c) => c.op)).toEqual(["terminal-create", "adopt", "worker-start"]);
    const ws = orca.of("worker-start")[0];
    expect(ws.args).toEqual(["run_fixture01", wt, withReadNote("claude", withRoleNotes("builder", "build u5")), "claude", "opus", "-", "-", "acct-b", "-", "builder"]);
    expect(ws.via.from).toBe("term_1");
    expect(s.get("coordinators", { project: "fx", squad: "demo" })).toMatchObject({ handle: "term_1", run_id: "run_fixture01", wt: LEAD });
    expect(member(s, id)).toMatchObject({ status: "running", account: "acct-b", model: "opus", want_result: "fresh" });
    const d = s.db.query("SELECT * FROM deliveries").get() as Row;
    expect(d).toMatchObject({ kind: "brief", state: "accepted", member: wt, text: withReadNote("claude", withRoleNotes("builder", "build u5")) });
    working(s, wt, T + 5);
    await tick(T + 5);
    expect((s.db.query("SELECT state FROM deliveries").get() as Row).state).toBe("verified");
    expect(orca.of("worker-start").length).toBe(1);
  });

  test("a failed adopt keeps its terminal unbound; the next try binds that one, so one terminal in all (U54)", async () => {
    const s = imported(), orca = new FakeOrca();
    const id = builder(s, "a1");
    s.want("member", String(id), "running");
    orca.fail("adopt", { code: 1, out: "", err: "orca adapter: adopt (run-use) failed for run run_fixture01: invalid_argument: Unknown flag --full" });
    const { tick } = rig(s, { orca });
    await tick(T);
    expect(s.get("coordinators", { project: "fx", squad: "demo" })).toMatchObject({ handle: "term_1", run_id: "", bound_at: null });
    expect(member(s, id).status).not.toBe("running");
    await tick(T + 1);
    expect(member(s, id).status).toBe("running");
    expect(orca.of("terminal-create").length).toBe(1);
    expect(orca.of("adopt").map((a) => a.via.from)).toEqual(["term_1", "term_1"]);
    expect(s.get("coordinators", { project: "fx", squad: "demo" })).toMatchObject({ handle: "term_1", run_id: "run_fixture01" });
  });
});

describe("handoff (§5b)", () => {
  const m = (o: Partial<Member> = {}): Member => ({ id: 1, project: "fx", squad: "demo", wt: "wt", role: "builder", suffix: "u1", agent: "claude", model: "opus", effort: null, account: "a1", ...o });
  test.each([
    ["start", m(), { why: "start", model: "opus", account: "a2", prompt: "go" }, { launch: "fresh", model: "opus", account: "a2", context: withRoleNotes("builder", "go") }],
    ["phase change", m(), { why: "phase", model: "sonnet", account: "a2", prompt: "babysit" }, { launch: "fresh", model: "sonnet", account: "a2", context: withRoleNotes("builder", "babysit") }],
    ["wrong model", m({ model: "sonnet" }), { why: "model", model: "opus", account: "a1" }, { launch: "fresh", model: "opus", account: "a1" }],
    ["limit, Builder under the line starts fresh (U95)", m(), { why: "limit", account: "a2", ctx: 99_999 }, { launch: "fresh", model: "opus", account: "a2" }],
    ["limit, Builder over the line", m(), { why: "limit", account: "a2", ctx: 100_000 }, { launch: "fresh", model: "opus", account: "a2" }],
    ["limit, Builder ctx unknown", m(), { why: "limit", account: "a2" }, { launch: "fresh", account: "a2" }],
    ["limit, a Lead", m({ role: "lead", suffix: "" }), { why: "limit", account: "a2", ctx: 10 }, { launch: "fresh", model: "opus", account: "a2" }],
    ["limit, a muse Builder", m({ agent: "muse", model: "muse-spark" }), { why: "limit", account: "a2", ctx: 10 }, { launch: "fresh", model: "muse-spark", account: "a2" }],
    ["limit, nowhere to move", m(), { why: "limit", account: null }, { launch: "tell", model: "opus", account: "a1", context: TELL }],
    ["limit, same account", m(), { why: "limit", account: "a1", ctx: 10 }, { launch: "tell", account: "a1" }],
  ] as const)("%s", (_name, mem, reason, want) => {
    expect(handoff(mem, reason as Parameters<typeof handoff>[1])).toMatchObject(want);
  });
  // The sentences a role's start spec carries (roleSpec: add-role's prompt and the loop's role requests), pinned
  // by a literal piece each, so a brief or a spec that drifts from them fails here.
  const spec = (role: string) => roleSpec("fx", role, "demo", "run_1", "/s.json");
  const carried = (v: string, pin: string, role: string) => {
    expect(v).toContain(pin);
    expect(spec(role)).toContain(v.trim());
    return v;
  };
  const prNote = () => carried(PR_NOTE, "per the ship mode in roles/builder.md", "builder");
  const beatNote = (role: string) => carried(NO_HEARTBEAT_NOTE, "Do not send heartbeats: the loop tracks liveness", role);
  const notesFor = (role: string) => carried(notesNote({ project: "fx", role }), `notes.sh fx ${role} print`, role);
  const briefs = (mem: Member) => [
    handoff(mem, { why: "start", run: "run_1" }).context,
    handoff(mem, { why: "phase", run: "run_1" }).context,
    handoff(mem, { why: "model", model: "opus", run: "run_1" }).context,
    handoff(mem, { why: "limit", account: "a2", ctx: 200_000, run: "run_1" }).context,
  ];
});

// U97: the backend's fresh-start guard (bin/backend/orca.sh) refuses a start into a worktree whose
// old agent is mid-turn with `agent_busy`. The loop reads that as a wait: the wish stays open and
// retries next tick. A close that fails is a plain refusal: the wish fails, no second session made.

// U150: one classifier reads every backend answer; a refusal that will not change is reality (the
// `refusals` table), with one event and one card, and no further call while its fingerprint holds.
// A probe fulfiller proposes its action every tick (as every reconciler does) through a real Loop
// tick with claims; `answers` scripts what Orca says to its call.

// studio-chat-queued-busy U1: a handle with rows under two projects (one a worktree the other once
// claimed by name) is checked against the sending action's own project, not whichever row came first.

// U17b: the drivers start on the seat's Run (startVia, bin/loop/drivers/types.ts), so they need one.
describe("drivers", () => {
  const seat = (orca: FakeOrca): Seat => ({
    squad: { project: "fx", topic: "demo", run_id: "run_1", repo: "path:/r", lead_wt: LEAD },
    call: (op, args) => orca.run(op, args, { from: "term_1" }),
    send: (op, args) => orca.run(op, args),
  });
  const mem: Member = { id: 1, project: "fx", squad: "demo", wt: THINKER, role: "thinker", suffix: "", agent: "muse", model: "muse-spark", effort: null, account: null };

  test("muse starts and wakes by poke, and never resumes", async () => {
    const orca = new FakeOrca();
    orca.bound.set("run_1", "term_1");
    const d = muse.make(seat(orca));
    expect(muse.resumes).toBe(false);
    expect(await d.start(mem, "muse-spark", null, "think")).toEqual({ ok: true, wt: THINKER });
    expect(orca.of("worker-start")[0].args.slice(3, 5)).toEqual(["muse", "muse-spark"]);
    expect(await d.poke(mem, "wake up")).toBe("started");
    expect((await d.resume(mem)).ok).toBe(false);
    expect(orca.of("worker-resume").length).toBe(0);
    expect(d.answerMenu("What do you want to do?\n1. Stop and wait")).toBeNull();
  });

  test("start and resume carry the role's auto-compact window when the seat knows it (U104)", async () => {
    const { claude } = await import("../../bin/loop/drivers/claude.ts");
    const orca = new FakeOrca();
    orca.bound.set("run_1", "term_1");
    const d = claude.make({ ...seat(orca), window: (role) => (role === "builder" ? "200000" : "-") });
    await d.start({ ...mem, role: "builder" }, "opus", null, "build");
    await d.start({ ...mem, wt: null, role: "builder", suffix: "u1" }, "opus", null, "build");
    await d.resume({ ...mem, role: "builder" });
    expect(orca.of("worker-start")[0].args[8]).toBe("200000");
    expect(orca.of("role-start")[0].args[10]).toBe("200000");
    expect(orca.of("worker-resume")[0].args[6]).toBe("200000");
  });

  test("the actuator's seat reads the window from the limits rows: role key, else other, else -", async () => {
    const s = imported();
    const row = (key: string, value: string) => s.upsert("config", { project: "fx", file: "limits.conf", key }, { value, observed_at: T });
    row("auto_compact_builder", "200000"); row("auto_compact_other", "400000"); row("auto_compact_lead", "off");
    const { act } = rig(s);
    const w = act.seat(s, "fx", "demo", "k", null, T).window!;
    expect([w("builder"), w("researcher"), w("lead"), w("thinker")]).toEqual(["200000", "400000", "-", "-"]);
  });

  test("claude answers its known menus", async () => {
    const { claude } = await import("../../bin/loop/drivers/claude.ts");
    const d = claude.make(seat(new FakeOrca()));
    expect(d.answerMenu("You've hit your limit\nWhat do you want to do?\n❯ 1. Stop and wait for limit to reset\n  2. Upgrade")).toBe("1");
    expect(d.answerMenu("Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit")).toBe("1");
    expect(d.answerMenu("$ ls")).toBeNull();
  });

  test("every start op carries the member's role last, so the backend keeps a standing role open (U64)", async () => {
    const { claude } = await import("../../bin/loop/drivers/claude.ts");
    const orca = new FakeOrca();
    orca.bound.set("run_1", "term_1");
    const d = claude.make(seat(orca));
    await d.start(mem, "opus", null, "think");
    await d.start({ ...mem, wt: null, role: "builder", suffix: "u1" }, "opus", null, "build");
    await d.resume({ ...mem, role: "lead" });
    expect(orca.of("worker-start")[0].args.at(-1)).toBe("thinker");
    expect(orca.of("role-start")[0].args.at(-1)).toBe("builder");
    const r = orca.of("worker-resume")[0].args;
    expect(r.at(-1)).toBe("lead");
    expect(r[2]).toContain("never call worker_done");
  });

  test("codex starts with model and effort, wakes by poke, and restarts fresh", async () => {
    const orca = new FakeOrca();
    orca.bound.set("run_1", "term_1");
    const d = codex.make(seat(orca));
    const worker = { ...mem, agent: "codex", model: "gpt-6.1-sol", effort: "high", account: "default" };
    expect(codex.resumes).toBe(false);
    expect(await d.start(worker, worker.model, worker.account, "think")).toEqual({ ok: true, wt: THINKER });
    expect(orca.of("worker-start")[0].args).toEqual([
      "run_1", THINKER, withReadNote("codex", "think"), "codex", "gpt-6.1-sol", "-", "high", "default", "-", "thinker",
    ]);
    expect(await d.poke(worker, "answer from operator")).toBe("started");
    expect(await d.resume(worker)).toEqual({ ok: false, error: "codex restarts start fresh from the squad state" });
    expect(orca.of("worker-resume")).toHaveLength(0);
    expect(d.answerMenu("What do you want to do?\n1. Stop and wait")).toBeNull();
    expect(await d.start({ ...worker, wt: null, role: "builder", suffix: "u1" }, worker.model, worker.account, "build")).toMatchObject({ ok: true });
    expect(orca.of("role-start")[0].args.slice(3, 6)).toEqual([withReadNote("codex", "build"), "codex", "gpt-6.1-sol"]);
    expect(orca.of("role-start")[0].args.at(-1)).toBe("builder");
  });
});

// Moved from actuator.test.ts (orca-backend-alternatives U17g): each tests only the Orca start, for the reason
// above it; actuator.test.ts runs the rest on the contract seed.
describe("Orca starts", () => {
  const tries = process.env.DS_LOOP_SEND_TRIES;
  afterEach(() => { if (tries === undefined) delete process.env.DS_LOOP_SEND_TRIES; else process.env.DS_LOOP_SEND_TRIES = tries; });

  // Orca only: Orca's request-show settles a call a crash cut short; the contract start's crash replay is in contract-squad.test.ts.
  test("the retry id is stored before the call; a crash mid-call is settled with request-show and not started twice", async () => {
    const s = imported(), orca = new FakeOrca();
    const id = builder(s, "u9");
    s.want("member", String(id), "running", { payload: { prompt: "build u9" } });
    let before: Row | null = null;
    orca.onCall = (c) => { if (c.op === "worker-start") before = s.db.query("SELECT * FROM orca_calls WHERE retry_id = ?").get(c.via.retry ?? "") as Row | null; };
    orca.hang = true;
    const a = rig(s, { orca });
    await a.loop.tick(T);                      // the start lands in Orca, the loop "dies" before the answer
    while (!orca.started.length) await Bun.sleep(1);
    expect(before).not.toBeNull();
    expect(before!.state).toBe("sent");
    expect(before!.sender).toBe("term_1");
    const sent = s.db.query("SELECT * FROM orca_calls WHERE op = 'worker-start'").get() as Row;
    expect(sent.settled_at).toBeNull();
    expect(orca.started.length).toBe(1);

    orca.hang = false;                         // a new loop process, the same Orca
    const b = rig(s, { orca });
    await b.act.boot(s, T + 10);
    const settled = s.db.query("SELECT * FROM orca_calls WHERE id = ?").get(sent.id as number) as Row;
    expect(settled.state).toBe("completed");
    expect(String(settled.dispatch)).toMatch(/^ctx_/);
    expect(settled.result).toBeNull();          // request-show gives no output: the replay gets it
    expect(claim(s, { subject: `member:${id}`, kind: "member" })!.state).toBe("pending");
    await b.tick(T + 10);
    expect(orca.started.length).toBe(1);       // no second worker
    const ws = orca.of("worker-start");
    expect(ws.length).toBe(2);                 // the replay, answered from Orca's receipt
    expect(ws[1].via.retry).toBe(ws[0].via.retry ?? "");
    expect(member(s, id).status).toBe("running");
  });

  // Orca only: role-start makes the worktree inside Orca's start; a contract start makes it first, through the squad's worktree provider.
  test("a role-start a crash cut short gets its worktree from the replay, not the dispatch id", async () => {
    const s = imported(), orca = new FakeOrca();
    const id = builder(s, "u8", null);
    s.want("member", String(id), "running");
    orca.hang = true;
    const a = rig(s, { orca });
    await a.loop.tick(T);
    while (!orca.started.length) await Bun.sleep(1);
    orca.hang = false;
    const b = rig(s, { orca });
    await b.act.boot(s, T + 10);
    await b.tick(T + 10);
    expect(orca.started.length).toBe(1);
    expect(member(s, id)).toMatchObject({ status: "running", wt: "fakerepo::/wt/ds-fx-builder-u8-demo" });
  });

  // Orca only: Orca's receipt answers the replay of a start whose answer was lost; the contract's lost answer is in contract-squad.test.ts.
  test("a start that landed but answered an error is replayed under its retry id, never started twice", async () => {
    const s = imported(), orca = new FakeOrca();
    const id = builder(s, "u4");
    s.want("member", String(id), "running");
    orca.lose = true;                          // Orca started it; the backend timed out on the answer
    const { tick } = rig(s, { orca });
    await tick(T);
    expect(member(s, id).status).not.toBe("running");
    orca.lose = false;
    await tick(T + 5);
    const ws = orca.of("worker-start");
    expect(ws.length).toBe(2);
    expect(ws[1].via.retry).toBe(ws[0].via.retry ?? "");
    expect(orca.started.length).toBe(1);
    expect(member(s, id).status).toBe("running");
  });

  // Orca only: request-show and its pending answer are Orca's; a contract call has none (boot puts it back absent).
  test("a call request-show calls pending waits, and is asked again on the next call", async () => {
    const s = imported(), orca = new FakeOrca();
    const act = new LoopActuator({ orca, fulfillers: [] });
    s.db.run("INSERT INTO orca_calls (retry_id, key, op, sender, at, state) VALUES ('rid-2', 'k', 'keys', 'term_9', ?, 'sent')", [T]);
    orca.pending.add("rid-2");
    await act.boot(s, T);
    const k = { key: "k", project: "fx", squad: "demo", member: null, sender: "term_9", at: T + 5 };
    expect((await act.call(s, "keys", ["x", "y"], k)).code).toBe(75);
    expect(orca.of("keys").length).toBe(0);
    orca.pending.delete("rid-2");              // Orca never got to it after all
    expect((await act.call(s, "keys", ["x", "y"], k)).code).toBe(0);
    expect(orca.of("keys")[0].via.retry).toBe("rid-2");
    expect(orca.of("request-show").length).toBe(3);   // at boot, then once per call
  });

  // Orca only: "the create is still pending" is bin/backend/orca.sh's answer; a contract start never gives it.
  test("an adapter that says the start is still pending keeps its retry id, waits, and uses no try", async () => {
    process.env.DS_LOOP_SEND_TRIES = "2";
    const s = imported(), orca = new FakeOrca();
    const id = builder(s, "u5");
    s.want("member", String(id), "running");
    for (let i = 0; i < 3; i++) orca.fail("worker-start", { code: 1, out: "", err: "orca adapter: cannot list worktrees to look for nm: the create is still pending" });
    const { tick } = rig(s, { orca });
    for (let t = T; t <= T + 15; t += 5) await tick(t);
    const ws = orca.of("worker-start");
    expect(ws.length).toBe(4);
    expect(new Set(ws.map((w) => w.via.retry)).size).toBe(1);
    expect(orca.of("request-show").length).toBe(0);
    expect(member(s, id).status).toBe("running");
    expect(orca.started.length).toBe(1);
  });

  // Orca only: "the create is still pending" is bin/backend/orca.sh's answer; a contract start never gives it.
  test("a fresh start Orca still works on waits past the tries, on one retry id, and is not given up (U95)", async () => {
    process.env.DS_LOOP_SEND_TRIES = "2";
    const s = imported(), orca = new FakeOrca();
    const id = builder(s, "u10");
    s.upsert("observed_tokens", { worker: member(s, id).wt, model: "opus" }, { ctx: 40_000, observed_at: T });
    s.want("member", String(id), "running", { payload: { why: "limit" } });
    for (let i = 0; i < 4; i++) orca.fail("worker-start", { code: 1, out: "", err: "orca adapter: cannot list worktrees to look for nm: the create is still pending" });
    const { tick } = rig(s, { orca });
    for (let t = T; t <= T + 25; t += 5) await tick(t);
    const ws = orca.of("worker-start");
    expect(ws.length).toBe(5);
    expect(new Set(ws.map((c) => c.via.retry)).size).toBe(1);
    expect(member(s, id)).toMatchObject({ status: "running", want_result: "fresh" });
  });

  // Orca only: a call replayed from the same sender terminal is Orca's; a contract call has no sender pane.
  test("an unsettled call Orca never saw is replayed under the same retry id from the same sender", async () => {
    const s = imported(), orca = new FakeOrca();
    const act = new LoopActuator({ orca, fulfillers: [] });
    s.db.run("INSERT INTO orca_calls (retry_id, key, op, sender, at, state) VALUES ('rid-1', 'k', 'worker-start', 'term_9', ?, 'sent')", [T]);
    await act.boot(s, T);
    expect((s.db.query("SELECT state FROM orca_calls").get() as Row).state).toBe("absent");
    await act.call(s, "keys", ["x", "y"], { key: "k", project: "fx", squad: "demo", member: null, sender: "term_9", at: T });
    expect(orca.of("keys")[0].via).toMatchObject({ from: "term_9", retry: "rid-1" });
    expect((s.db.query("SELECT COUNT(*) AS n FROM orca_calls").get() as Row).n).toBe(1);
  });

  // Orca only: role-start, under its add-role name, is Orca's start of a member with no worktree yet.
  test("a member with no worktree yet is started with role-start under its add-role name", async () => {
    const s = imported();
    const id = builder(s, "u7", null);
    s.want("member", String(id), "running");
    const { orca, tick } = rig(s);
    await tick(T);
    expect(orca.of("role-start")[0].args[6]).toBe("ds-fx-builder-u7-demo");
    expect(member(s, id)).toMatchObject({ status: "running", wt: "fakerepo::/wt/ds-fx-builder-u7-demo" });
  });

  // Orca only: the sender terminal and its pane are Orca's; a contract squad has no sender.
  test("the sender terminal is found again by pane after an Orca restart, and re-created when it is gone", async () => {
    const s = imported(), orca = new FakeOrca();
    const { tick } = rig(s, { orca });
    const start = async (suffix: string, at: number) => { const id = builder(s, suffix); s.want("member", String(id), "running"); await tick(at); return member(s, id); };
    await start("s1", T);
    const seen = (handles: string[], at: number) => { for (const h of handles) s.upsert("observed_terminals", { project: "fx", handle: h }, { observed_at: at }); };
    seen(["term_1"], T);

    orca.restart();                                       // same pane, new handle term_2
    seen(["term_2"], T + 5);
    expect((await start("s2", T + 5)).status).toBe("running");
    expect(orca.of("terminal-find").length).toBe(1);
    expect(s.get("coordinators", { project: "fx", squad: "demo" })!.handle).toBe("term_2");

    orca.gone("term_2");                                  // the tab is closed; the observer marks it gone
    seen(["term_x"], T + 10);
    s.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = 'fx' AND handle = 'term_2'", [T + 10]);
    expect((await start("s3", T + 10)).status).toBe("running");
    expect(orca.of("terminal-create").length).toBe(2);
    const c = s.get("coordinators", { project: "fx", squad: "demo" })!;
    expect(c.handle).toBe("term_3");
    expect(orca.of("adopt").map((a) => a.via.from)).toEqual(["term_1", "term_2", "term_3"]);
  });

  // Orca only: a fenced sender is Orca's; a contract squad has no sender.
  test("a sender Orca fenced (restarted, nothing observed) is found again by its pane and the start goes through", async () => {
    const s = imported(), orca = new FakeOrca();
    const a = builder(s, "f1"), b = builder(s, "f2");
    s.want("member", String(a), "running");
    const { tick } = rig(s, { orca });
    await tick(T);
    orca.restart();                            // new handles, nothing bound; no observer saw it
    s.want("member", String(b), "running");
    await tick(T + 5);
    expect(member(s, b).status).toBe("running");
    expect(orca.of("terminal-find").length).toBe(1);
    expect(s.get("coordinators", { project: "fx", squad: "demo" })!.handle).toBe("term_2");
  });
});

// Orca only: bin/backend/orca.sh's lock-holder answer ("pid N holds its lock"); a contract start takes no name lock.
describe("a start stuck behind a live lock holder", () => {
  const alerts = (s: Store) => { const f = join(s.root, "fx", "alerts.json"); return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((x) => x.title === "Start stuck") : []; };
  const stuckRow = (s: Store, id: number) => s.get("episodes", { project: "fx", subject: `member:${id}`, kind: "start-stuck" });
  const heldFor = (wts: Set<string>) => (c: { op: string; args: string[] }) => (c.op === "worker-start" && wts.has(c.args[1]) ? { code: 1, out: "", err: "orca adapter: nm is still pending: pid 4242 holds its lock after 120s" } : undefined);

  test("one alert after 10 minutes, a try every 5 minutes on one retry id, and the start finishes when the holder ends", async () => {
    const s = imported(), orca = new FakeOrca(), id = builder(s, "u42"), wt = member(s, id).wt;
    s.want("member", String(id), "running");
    orca.answer = heldFor(new Set([wt]));
    const { tick } = rig(s, { orca });
    await tick(T);
    expect(claim(s, { subject: `member:${id}`, kind: "member" })).toMatchObject({ state: "pending", next_at: T + 300 });
    for (let t = T + 60; t < T + 300; t += 60) await tick(t);
    expect(orca.of("worker-start").length).toBe(1);
    for (let t = T + 300; t < T + 600; t += 60) await tick(t);
    expect(orca.of("worker-start").length).toBe(2);
    expect(alerts(s).length).toBe(0);
    await tick(T + 600);
    expect(orca.of("worker-start").length).toBe(3);
    expect(alerts(s).length).toBe(1);
    expect(String(alerts(s)[0].question)).toContain("builder u42 of demo");
    expect(String(alerts(s)[0].question)).toContain("pid 4242");
    expect(stuckRow(s, id)).toMatchObject({ started_at: T, state: "alerted", ended_at: null });
    for (let t = T + 660; t <= T + 3600; t += 60) await tick(t);
    expect(alerts(s).length).toBe(1);
    const held = orca.of("worker-start");
    expect(held.length).toBe(13);
    expect(new Set(held.map((c) => c.via.retry)).size).toBe(1);
    expect(orca.of("request-show").length).toBe(0);
    expect(orca.started.length).toBe(0);
    expect(member(s, id).want_result).toBeNull();

    orca.answer = undefined;
    await tick(T + 3900);
    expect(new Set(orca.of("worker-start").map((c) => c.via.retry)).size).toBe(1);
    expect(orca.started.length).toBe(1);
    expect(member(s, id)).toMatchObject({ status: "running", want_result: "fresh" });
    expect(alerts(s).length).toBe(0);
    expect(stuckRow(s, id)).toMatchObject({ state: "closed", ended_at: T + 3900 });
  });

  test.each([false, true])("a free placement does not shorten a backend name-lock retry deadline (diagnostic WAIT %s)", async diagnostic => {
    const s = imported(), orca = new FakeOrca(), id = builder(s, "held");
    s.want("member", String(id), "running");
    const held = heldFor(new Set([member(s, id).wt]));
    orca.answer = c => { const out = held(c); return out && diagnostic ? { ...out, err: `${out.err}\nWAIT ${T + 7200}` } : out; };
    const r = rig(s, { orca, extra: [requestsReconciler] });
    await r.tick(T);
    s.upsert("picks", { member: id }, { project: "fx", squad: "demo", role: "builder", agent: "claude", model: "opus", account: "acct-b", slot: 1, picked_at: T });
    await r.tick(T + 1); await r.tick(T + 299);
    expect(orca.of("worker-start")).toHaveLength(1);
    expect(claim(s, { subject: `member:${id}`, kind: "member" })?.next_at).toBe(T + 300);
    orca.answer = undefined; await r.tick(T + 300);
    expect(orca.started).toHaveLength(1);
    const calls = orca.of("worker-start");
    expect(calls[1].via.retry).toBe(calls[0].via.retry);
    expect(calls[1].args).toEqual(calls[0].args);
  });

  test("stuck members leave the start slots to the others", async () => {
    const s = imported(), orca = new FakeOrca(), stuck = ["a", "b", "c", "d"].map((x) => builder(s, `u42${x}`));
    const other = builder(s, "u42z");
    for (const id of [...stuck, other]) s.want("member", String(id), "running");
    // Each wait answers late, as the adapter does after its 120 s, so it holds its slot meanwhile.
    const held = heldFor(new Set(stuck.map((id) => member(s, id).wt)));
    orca.answer = async (c) => { const a = held(c); if (a) await Bun.sleep(5); return a; };
    const { tick } = rig(s, { orca });
    await tick(T);
    expect(orca.of("worker-start").length).toBe(4);
    expect(member(s, other).status).not.toBe("running");
    await tick(T + 1);
    expect(orca.of("worker-start").length).toBe(5);
    expect(member(s, other).status).toBe("running");
    for (const id of stuck) expect(member(s, id).status).not.toBe("running");
  });

  test("the first wait survives a loop restart, so the alert still comes once and on time", async () => {
    const s = imported(), orca = new FakeOrca(), id = builder(s, "u42r");
    s.want("member", String(id), "running");
    orca.answer = heldFor(new Set([member(s, id).wt]));
    await rig(s, { orca }).tick(T);
    const { tick } = rig(s, { orca });
    for (let t = T + 300; t <= T + 900; t += 300) await tick(t);
    expect(stuckRow(s, id)!.started_at).toBe(T);
    expect(alerts(s).length).toBe(1);
    expect(new Set(orca.of("worker-start").map((c) => c.via.retry)).size).toBe(1);
  });

  test("a holder gone within 10 minutes raises nothing, and a later wait counts from its own start", async () => {
    const s = imported(), orca = new FakeOrca(), id = builder(s, "u42q");
    s.want("member", String(id), "running");
    orca.answer = heldFor(new Set([member(s, id).wt]));
    const { tick } = rig(s, { orca });
    await tick(T);
    orca.answer = undefined;
    await tick(T + 300);
    expect(member(s, id).status).toBe("running");
    expect(alerts(s).length).toBe(0);
    expect(stuckRow(s, id)).toMatchObject({ state: "closed", ended_at: T + 300 });

    // U152: its agent gone (the walk reads it), the decider starts it again.
    s.upsert("observed_workers", { project: "fx", wt: member(s, id).wt }, { presence: "none", account_at: T + 1999, observed_at: T + 1999 });
    orca.answer = heldFor(new Set([member(s, id).wt]));
    await tick(T + 2000);
    expect(stuckRow(s, id)).toMatchObject({ state: "waiting", started_at: T + 2000, ended_at: null });
    await tick(T + 2300);
    expect(alerts(s).length).toBe(0);
  });

  test("a wish withdrawn while stuck closes the alert and starts nothing", async () => {
    const s = imported(), orca = new FakeOrca(), id = builder(s, "u42w");
    s.want("member", String(id), "running");
    orca.answer = heldFor(new Set([member(s, id).wt]));
    const { tick } = rig(s, { orca });
    for (let t = T; t <= T + 600; t += 300) await tick(t);
    expect(alerts(s).length).toBe(1);
    s.want("member", String(id), "gone");
    orca.answer = undefined;
    await tick(T + 900);
    expect(alerts(s).length).toBe(0);
    expect(stuckRow(s, id)!.ended_at).toBe(T + 900);
    expect(orca.started.length).toBe(0);
  });

  test("a failed try between two waits does not end the episode or raise a second alert", async () => {
    const s = imported(), orca = new FakeOrca(), id = builder(s, "u42b");
    s.want("member", String(id), "running");
    orca.answer = heldFor(new Set([member(s, id).wt]));
    const { tick } = rig(s, { orca });
    for (let t = T; t <= T + 600; t += 300) await tick(t);
    expect(alerts(s).length).toBe(1);
    const since = String(alerts(s)[0].since);
    const held = orca.answer;
    orca.answer = (c) => (c.op === "worker-start" ? { code: 1, out: "", err: "boom" } : undefined);
    await tick(T + 900);
    orca.answer = held;
    await tick(T + 901);
    await tick(T + 1201);
    expect(stuckRow(s, id)).toMatchObject({ started_at: T, state: "alerted", ended_at: null });
    expect(alerts(s).length).toBe(1);
    expect(String(alerts(s)[0].since)).toBe(since);
  });

  test("an alert that could not be written is tried again at the next wait", async () => {
    const s = imported(), orca = new FakeOrca(), id = builder(s, "u42e");
    s.want("member", String(id), "running");
    orca.answer = heldFor(new Set([member(s, id).wt]));
    const { tick } = rig(s, { orca });
    const f = join(s.root, "fx", "alerts.json"), good = existsSync(f) ? readFileSync(f, "utf8") : "";
    writeFileSync(f, "not json");
    for (let t = T; t <= T + 600; t += 300) await tick(t);
    expect(stuckRow(s, id)!.state).toBe("waiting");
    expect(s.db.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'plugin_error'").get()).toMatchObject({ n: 1 });
    writeFileSync(f, good);
    await tick(T + 900);
    expect(alerts(s).length).toBe(1);
    expect(stuckRow(s, id)!.state).toBe("alerted");
  });
});

// Moved from actuator.test.ts (U17g): the answer fulfiller's picker and a keys request's text go through
// Orca's `keys` op (bin/loop/fulfil/answer.ts, keys.ts), which a contract squad refuses; the gap is named
// to the Lead. A plain answer's poke is in actuator.test.ts.
describe("Orca keys", () => {
  // Orca only: the picker's digit and its free text are pressed with Orca's `keys` op.
  test("keys and a picker answer by keystroke; a plain answer is the board's message", async () => {
    const s = imported();
    const k = Number(s.request("keys", { text: "2", enter: false }, { project: "fx", squad: "demo", member: LEAD }).row.id);
    // The picker is still open: its transcript has the tool_use and no tool_result.
    const t = join(s.root, "t.jsonl");
    writeFileSync(t, `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: "AskUserQuestion" }] } })}\n`);
    s.request("answer", { id: "q1", answer: "free text", choices: [{ label: "yes" }, { label: "no" }], transcript: t, tool_use_id: "toolu_1" }, { project: "fx", squad: "demo", member: LEAD });
    s.request("answer", { id: "q2", answer: "ship it" }, { project: "fx", squad: "demo", member: THINKER });
    process.env.DS_LOOP_PICKER_TYPE_MS = "1";
    try {
      const { orca, tick } = rig(s);
      await tick(T);
      expect(orca.of("keys").map((c) => c.args)).toEqual([[LEAD, "3"], [LEAD, "free text", "enter"], [LEAD, "2"]]);
      expect(orca.of("poke")[0].args[1]).toStartWith("dev-studio board: the operator answered question q2: ship it");
      expect(req(s, k).done_at).toBe(T);
    } finally { delete process.env.DS_LOOP_PICKER_TYPE_MS; }
  });

  test("a line submitted from the board is noted as typed; text left unsubmitted is not", async () => {
    const s = imported(), orca = new FakeOrca(), { tick } = rig(s, { orca });
    s.request("keys", { text: "draft", enter: false }, { project: "fx", squad: "demo", member: LEAD });
    await tick(T);
    expect(orca.of("keys")).toHaveLength(1);
    expect(lastTyped(s, "fx", LEAD)).toBe(0);
    s.request("keys", { text: "hello", enter: true }, { project: "fx", squad: "demo", member: LEAD });
    await tick(T + 5);
    expect(lastTyped(s, "fx", LEAD)).toBe(T + 5);
  });

  // Orca only: "Enter failed" is the Orca adapter's `keys` answer once the text landed.
  test("keys whose Enter failed after the text landed are not typed again", async () => {
    const s = imported(), orca = new FakeOrca();
    orca.fail("keys", { code: 1, out: "", err: `orca adapter: keys: Enter failed for ${LEAD}` });
    const k = Number(s.request("keys", { text: "hello", enter: true }, { project: "fx", squad: "demo", member: LEAD }).row.id);
    const { tick } = rig(s, { orca });
    await tick(T);
    await tick(T + 5);
    expect(orca.of("keys").length).toBe(1);
    expect(JSON.parse(String(req(s, k).result))).toMatchObject({ ok: false });
  });
});

// Moved from actuator.test.ts (U17g): the U97 fresh-start guard's agent_busy wait is bin/backend/orca.ts's
// (guardFreshStart). A failed close is in actuator.test.ts.
describe("a babysit phase start the backend guard refuses", () => {
  // Orca only: guardFreshStart refuses with agent_busy while the old agent is mid-turn; a contract start closes it (gap named to the Lead).
  test("agent_busy keeps the wish open and retries; once idle the start closes the old agent and starts", async () => {
    const s = imported(), orca = new FakeOrca();
    const id = builder(s, "u97busy");
    const wt = member(s, id).wt;
    orca.agent(wt, "term_old", "claude", true);
    s.want("member", String(id), "running", { payload: { why: "phase", prompt: "babysit" } });
    const a = rig(s, { orca });
    await a.tick(T);
    expect(orca.of("worker-start")).toHaveLength(1);
    expect(orca.started).toEqual([]);
    expect(member(s, id).want_result).toBeNull();
    expect(member(s, id).status).not.toBe("running");
    orca.agents.find((x) => x.handle === "term_old")!.busy = false;
    await a.tick(T + 70);
    expect(orca.of("worker-start")).toHaveLength(2);
    expect(orca.started).toHaveLength(1);
    expect(orca.agents.map((x) => x.handle)).toEqual([]);
    expect(member(s, id).status).toBe("running");
  });

  // Orca only: the agent_busy card follows guardFreshStart's refusal, which a contract start never makes.
  test("still busy after 30 min gets one agent_busy card; a later start resolves it", async () => {
    const s = imported(), orca = new FakeOrca();
    const id = builder(s, "u97card");
    const wt = member(s, id).wt;
    orca.agent(wt, "term_old", "claude", true);
    s.want("member", String(id), "running", { payload: { why: "phase", prompt: "babysit" } });
    const a = rig(s, { orca });
    const cards = () => { const f = join(s.root, "fx", "alerts.json"); return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((x) => x.kind === "agent_busy") : []; };
    await a.tick(T);
    await a.tick(T + 1801);
    expect(cards()).toHaveLength(1);
    orca.agents.find((x) => x.handle === "term_old")!.busy = false;
    await a.tick(T + 1862);
    expect(member(s, id).status).toBe("running");
    expect(cards()).toEqual([]);
    expect(s.get("episodes", { project: "fx", subject: `member:${id}`, kind: "agent_busy" })?.ended_at).not.toBeNull();
  });
});

// Moved from actuator.test.ts (U17g): refusal cases whose answer comes through the Orca call path (act.call),
// each for the reason above it; the classifier, cards and retry cadence are in actuator.test.ts.
describe("refusals on the Orca call path", () => {
  const cards = (s: Store) => { const f = join(s.root, "fx", "alerts.json"); return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((x) => x.title === "Loop action refused") : []; };
  const evs = (s: Store, kind: string) => (s.db.query("SELECT payload FROM events WHERE kind = ? ORDER BY id").all(kind) as { payload: string }[]).map((e) => JSON.parse(e.payload));
  const rows = (s: Store) => s.db.query("SELECT * FROM refusals ORDER BY first_at").all() as Row[];
  const saved = { gap: process.env.DS_LOOP_RETRY_S, tries: process.env.DS_LOOP_SEND_TRIES };
  afterEach(() => {
    for (const [k, v] of [["DS_LOOP_RETRY_S", saved.gap], ["DS_LOOP_SEND_TRIES", saved.tries]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  function probe(o: { gap?: string; answers: () => { code: number; out?: string; err?: string } | undefined; facts?: () => unknown; episode?: () => string; room?: () => boolean; show?: () => { code: number; out: string } | undefined;
    giveUp?: (a: Action, x: Exec, why: string) => unknown; payload?: () => unknown; subject?: string; squad?: string }) {
    if (o.gap === undefined) delete process.env.DS_LOOP_RETRY_S; else process.env.DS_LOOP_RETRY_S = o.gap;
    process.env.DS_LOOP_SEND_TRIES = "5";
    const s = imported(), orca = new FakeOrca();
    orca.answer = (c) => c.op === "probe" ? (() => { const a = o.answers(); return a && { code: a.code, out: a.out ?? "", err: a.err ?? "" }; })()
      : c.op === "request-show" ? o.show?.() && { ...o.show()!, err: "" } : undefined;
    const f: Fulfiller & Reconciler = {
      name: "probe", kinds: ["probe"],
      run: () => [{ project: "fx", subject: o.subject ?? "probe:1", kind: "probe", ...(o.squad ? { squad: o.squad } : {}), episode: o.episode?.() ?? "wish-1", ...(o.payload ? { payload: o.payload() } : {}) }],
      ready: () => o.room?.() ?? true,
      ...(o.facts ? { fingerprint: () => o.facts!() } : {}),
      ...(o.giveUp ? { giveUp: async (a: Action, x: Exec, why: string) => o.giveUp!(a, x, why) } : {}),
      exec: async (a, x) => {
        const out = await x.act.call(x.store, "probe", [a.episode], { key: `probe:${a.episode}`, project: "fx", squad: null, member: null, sender: "term_probe", at: x.now });
        return out.code === 0 ? { done: true } : { retry: out.err };
      },
    };
    const act = new LoopActuator({ orca, pick: picked(), fulfillers: [f] });
    const loop = new Loop(s, { observers: [], reconcilers: [f] }, act, { projects: () => ["fx"] });
    loop.boot(T);
    const tick = async (at: number) => { await loop.tick(at); await act.drain(); };
    return { s, orca, tick, calls: () => orca.of("probe") };
  }

  const NEVER = "orca adapter: claude on account acctA never came up in wt_1";

  // Orca only: keepStartFailed reads the Orca adapter's start_failed line on its call path (act.call), and the pointer is kept in orca_calls.
  test("U270: a start_failed line is one event with the screen and load1; the answer keeps only a pointer", async () => {
    const doc = { failure: NEVER.slice("orca adapter: ".length), worktree: "wt_1", account: "acctA", screen: "Error: ~/.claude.json is locked", orca: "orca: wait timed out\nexit 1" };
    const { s, tick } = probe({ answers: () => ({ code: 1, err: `${NEVER}\norca adapter: start_failed ${JSON.stringify(doc)}\n` }) });
    s.db.run("INSERT INTO observed_machine (host, cores, load1, observed_at) VALUES ('local', 8, 12.25, ?), ('sidebox', 8, 3.5, ?)", [T - 60, T - 5]);   // the side's newer sample is not main's
    await tick(T);
    const ev = s.db.query("SELECT id, project, payload FROM events WHERE kind = 'start_failed'").all() as { id: number; project: string; payload: string }[];
    expect(ev).toHaveLength(1);
    expect(ev[0].project).toBe("fx");
    expect(JSON.parse(ev[0].payload)).toEqual({ worktree: "wt_1", account: "acctA", failure: doc.failure, screen: doc.screen, orca: doc.orca, load1: 12.25 });
    const result = (s.db.query("SELECT result FROM orca_calls WHERE op = 'probe'").get() as { result: string }).result;
    expect(result).toBe(`${NEVER} (screen in event start_failed ${ev[0].id})`);
    expect(classify(result)).toBe("launch");
  });

  // Orca only: every fixable cause (refusals.ts CAUSES) is the Orca Run's or the coordinator pane's.
  test("a fixable cause gets one more try, uncounted; seen again it is a transient refusal", async () => {
    let n = 0;
    const answers = [{ code: 1, err: "orca: run_not_bound: the sender is not bound to Run run_x" }, { code: 0 }];
    const once = probe({ gap: "1", answers: () => answers[n++] });
    await once.tick(T); await once.tick(T + 1);
    expect(once.calls()).toHaveLength(2);
    expect(rows(once.s)).toEqual([]);
    expect(evs(once.s, "refusal")).toEqual([]);
    const again = probe({ answers: () => ({ code: 1, err: "orca: run_not_bound: the sender is not bound to Run run_x" }) });
    for (let t = T; t < T + 60; t++) await again.tick(t);
    expect(again.calls()).toHaveLength(2);                  // the fix, then a refusal like any other
    expect(rows(again.s)).toEqual([expect.objectContaining({ class: "transient", count: 1, next_at: T + 1 + 900 })]);
    expect(cards(again.s)).toEqual([]);
  });

  // Orca only: the call's retry id and request-show's unknown outcome are Orca's call ledger (act.call).
  test("a refusal marks the call failed so the next try gets a new id; an unknown outcome replays the same id", async () => {
    let lost = false;
    const { tick, calls } = probe({ gap: "1", answers: () => ({ code: 1, err: "orca: something odd" }), show: () => lost ? { code: 1, out: "" } : undefined });
    await tick(T); await tick(T + 1);
    const [a, b] = calls().map((c) => c.via.retry);
    expect(a).not.toBe(b);
    lost = true;                                            // request-show cannot say: the outcome is unknown
    await tick(T + 2); await tick(T + 3); await tick(T + 4);
    const ids = calls().slice(2).map((c) => c.via.retry);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
  });
});

// Moved from actuator.test.ts (U17g). Orca only: poke-terminal is the Orca seat's op, and these check its
// pause guard by the handle's project; a contract seat types through terminal.send (studio-send.ts).
// studio-chat-queued-busy U1: a handle with rows under two projects (one a worktree the other once
// claimed by name) is checked against the sending action's own project, not whichever row came first.
describe("poke-terminal under the action's project", () => {
  const PUB = `${WS}/ds-fx-public-studio`;
  function two(): { s: Store; orca: FakeOrca; act: LoopActuator } {
    const s = imported(), orca = new FakeOrca();
    s.upsert("projects", { label: "fx-public" }, { observed_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: "term_pub" }, { wt: PUB, observed_at: T - 60, gone_at: T });   // the stray row, first
    s.upsert("observed_terminals", { project: "fx-public", handle: "term_pub" }, { wt: PUB, observed_at: T, gone_at: null });
    return { s, orca, act: new LoopActuator({ orca, pick: picked(), fulfillers: [] }) };
  }

  test("a pause on the other project does not block it", async () => {
    const { s, orca, act } = two();
    pauseScope(s, { scope: "project", project: "fx" }, {}, T);
    const out = await act.seat(s, "fx-public", null, "k1", null, T).send("poke-terminal", ["term_pub", "hello"]);
    expect([out.code, out.err]).toEqual([0, ""]);
    expect(orca.of("poke-terminal")).toHaveLength(1);
  });

  test("a pause on its own project still blocks it", async () => {
    const { s, orca, act } = two();
    pauseScope(s, { scope: "project", project: "fx-public" }, {}, T);
    const out = await act.seat(s, "fx-public", null, "k2", null, T).send("poke-terminal", ["term_pub", "hello"]);
    expect([out.code, out.err]).toEqual([75, "activity: paused"]);
    expect(orca.of("poke-terminal")).toHaveLength(0);
  });

  test("no row under its own project: a live row of another project is used", async () => {
    const { s, orca, act } = two();
    pauseScope(s, { scope: "project", project: "fx-public" }, {}, T);
    const out = await act.seat(s, "other", null, "k3", null, T).send("poke-terminal", ["term_pub", "hello"]);
    expect(out.code).toBe(75);                                          // fx-public's live row, not fx's gone one
    expect(orca.of("poke-terminal")).toHaveLength(0);
  });
});
