// actuator-run.test.ts — the cases of actuator.test.ts that start a member from the sender and bind the squad's coordinator pane. Split from actuator.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). The rest stays covered in actuator.test.ts.
import { beforeAll, afterAll, afterEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failRequest, LoopActuator, ladderPick, type Exec, type Fulfiller, type Picker } from "../../bin/loop/core/actuator.ts";
import { codex } from "../../bin/loop/drivers/codex.ts";
import { muse } from "../../bin/loop/drivers/muse.ts";
import { standingNote, type Member, type Seat } from "../../bin/loop/drivers/types.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { handoff, withRoleNotes, NO_HEARTBEAT_NOTE, notesNote, PR_NOTE, TELL, worksAgain } from "../../bin/loop/squad/handoff.ts";
import { holdCredits } from "../../bin/loop/capacity/credits.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { childEnv, shell } from "../../bin/loop/io/orca.ts";
import { DIRS, load, type Action, type Reconciler, type TickCtx } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import requestsReconciler, { roleSpec } from "../../bin/loop/reconcilers/requests.ts";
import liveness from "../../bin/loop/reconcilers/liveness.ts";
import { pick } from "../../bin/loop/capacity/pick.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

import { classify, clear, fingerprint, lapse, launchRetryAt, LAUNCH_TRIES, refuse } from "../../bin/loop/io/refusals.ts";
import phases from "../../bin/loop/reconcilers/phases.ts";
import decider from "../../bin/loop/core/decide.ts";
import { alertGone, dropAlerts } from "../../bin/loop/reconcilers/alerts.ts";
import { wake } from "../../bin/loop/pause/wake.ts";
import { markStopping, resetStopping } from "../../bin/loop/core/stopping.ts";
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
    expect(ws.args).toEqual(["run_fixture01", wt, withRoleNotes("builder", "build u5"), "claude", "opus", "-", "-", "acct-b", "-", "builder"]);
    expect(ws.via.from).toBe("term_1");
    expect(s.get("coordinators", { project: "fx", squad: "demo" })).toMatchObject({ handle: "term_1", run_id: "run_fixture01", wt: LEAD });
    expect(member(s, id)).toMatchObject({ status: "running", account: "acct-b", model: "opus", want_result: "fresh" });
    const d = s.db.query("SELECT * FROM deliveries").get() as Row;
    expect(d).toMatchObject({ kind: "brief", state: "accepted", member: wt, text: withRoleNotes("builder", "build u5") });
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
  const prNote = () => carried(PR_NOTE, "(set-unit-pr) per the ship mode in roles/builder.md", "builder");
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
      "run_1", THINKER, "think", "codex", "gpt-6.1-sol", "-", "high", "default", "-", "thinker",
    ]);
    expect(await d.poke(worker, "answer from operator")).toBe("started");
    expect(await d.resume(worker)).toEqual({ ok: false, error: "codex restarts start fresh from the squad state" });
    expect(orca.of("worker-resume")).toHaveLength(0);
    expect(d.answerMenu("What do you want to do?\n1. Stop and wait")).toBeNull();
    expect(await d.start({ ...worker, wt: null, role: "builder", suffix: "u1" }, worker.model, worker.account, "build")).toMatchObject({ ok: true });
    expect(orca.of("role-start")[0].args.slice(3, 6)).toEqual(["build", "codex", "gpt-6.1-sol"]);
    expect(orca.of("role-start")[0].args.at(-1)).toBe("builder");
  });
});
