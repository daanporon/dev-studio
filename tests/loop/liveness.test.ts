// liveness.test.ts — U7: broken members, the account-wait poke and unpark (bin/loop/reconcilers/liveness.ts).
// Scenario names are the removed sweep tests's (main 0fbb8be) for step 2, step 4, spawn grace (sweep-required
// U2) and parked re-evaluation (U7). Each runs the real tick on a copy of tests/fixtures/loop/state
// with a world observer standing in for Orca and the clock injected per tick (DS_NOW-style).
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator, TickCtx } from "../../bin/loop/core/plugins.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import liveness, { QUIET_POKE_TEXT, builderHead, foregroundOpen, leadVerdict, linesEnded, longStepOpen, openCalls, operatorWait, stepOpen, turnEnded } from "../../bin/loop/reconcilers/liveness.ts";
import ready from "../../bin/loop/reconcilers/ready.ts";
import { alertGone } from "../../bin/loop/reconcilers/alerts.ts";
import { noteTyped } from "../../bin/loop/pause/typed.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const DIALOG = readFileSync(join(import.meta.dir, "..", "fixtures", "screens", "claude-auto-mode-dialog.txt"), "utf8");
const T = 1_800_000_000;
const MIN = 60;
const W = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo/";
const STUDIO = `${W}ds-fx-studio`, LEAD = `${W}ds-dev-studio-lead-demo`, THINKER = `${W}ds-dev-studio-thinker-demo`;
const B2 = `${W}ds-dev-studio-builder-u2-sqlite-store-migrations-and-demo`; // u2's Builder (dispatched, not in members)
const B2NAME = "builder-u2-sqlite-store-migrations-and";

type Seen = { state?: string; out?: number; since?: number; agents?: number; unread?: number; limited?: string | null; said?: string; terminals?: string[]; tail?: string };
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
  const s = open(root); stores.push(s);
  // The squad off Orca (no Run, U17f), its backend written before its file is read (migration 0054): a
  // member's unread mail is its unread `messages` rows (U12b).
  s.upsert("squads", { project: "fx", topic: "demo" }, { backend: "tmux", worktree_provider: "git", observed_at: T, updated_at: T });
  importJson(s);
  { // the fixture approves only demo-plan.md; u3/u4 run on demo-loop-plan.md (U157: unapproved plans get no Builder)
    const row = s.get("squads", { project: "fx", topic: "demo" })!;
    const doc = JSON.parse(String(row.doc ?? "{}"));
    s.upsert("squads", { project: "fx", topic: "demo" },
      { doc: JSON.stringify({ ...doc, approved_plans: [...(doc.approved_plans ?? []), "/state/fx/squads/demo-loop-plan.md"] }) });
  }
  const world = new Map<string, Seen>([STUDIO, LEAD, THINKER, B2].map((wt) => [wt, { state: "idle", agents: 1 }]));
  // `n` unread rows to the member on `wt`: the rows past `n` are read, missing ones are sent.
  let sent = 0;
  const mail = (wt: string, n: number, at: number) => {
    const m = s.db.query("SELECT squad, role, suffix FROM members WHERE project = 'fx' AND wt = ?").get(wt) as Row | null;
    if (!m) return;
    const to = [String(m.squad), String(m.role), String(m.suffix ?? "")];
    const unread = s.db.query("SELECT id FROM messages WHERE project = 'fx' AND squad = ? AND to_role = ? AND to_suffix = ? AND read_at IS NULL ORDER BY id").all(...to) as { id: number }[];
    for (const r of unread.slice(n)) s.db.run("UPDATE messages SET read_at = ? WHERE id = ?", [at, r.id]);
    for (let i = unread.length; i < n; i++) s.db.run("INSERT INTO messages (project, squad, to_role, to_suffix, from_role, subject, body, sent_at, key) VALUES ('fx', ?, ?, ?, 'builder', 'mail', 'mail', ?, ?)", [...to, at, `mail-${++sent}`]);
  };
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
      c.store.upsert("observed_workers", { project: c.project, wt }, { state: w.state ?? "idle", last_output_at: w.out ?? null, since: w.since ?? null, unread: w.unread ?? 0,
        limited: w.limited ?? null, said: w.said ?? null, tail: w.tail ?? null, observed_at: c.now, gone_at: null });
      mail(wt, w.unread ?? 0, c.now);
      c.store.upsert("observed_worktrees", { project: c.project, wt }, { doc: { agents: w.agents ?? 1 }, observed_at: c.now, gone_at: null });
      for (const [i, handle] of (w.terminals ?? []).entries()) c.store.upsert("observed_terminals", { project: c.project, handle }, {
        wt, doc: { newest: i === 0, identity: "claude" }, observed_at: c.now, gone_at: null,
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

describe("step 2: dead", () => {
  test("Lead GONE: no request and no alert; the decider starts it (U152); minutes on: still nothing", async () => {
    const t = setup();
    t.world.delete(LEAD);
    await t.tick(T);
    await t.tick(T + 6 * MIN);
    expect(t.acted).toEqual([]);
  });
  test("Lead/Thinker 'done' (turn ended): no request", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "done" }); t.world.set(THINKER, { state: "done" });
    await t.tick(T);
    expect(t.acted).toEqual([]);
  });

  test("Studio GONE with no terminal left: no liveness card and no request (post-reboot-system-check U3: startCard's)", async () => {
    const t = setup();
    t.world.delete(STUDIO);
    await t.tick(T);
    await t.tick(T + MIN);
    // A Studio with no handle and no terminal is "Studio not running" (reconcilers/studio.ts startCard), not this card.
    expect(t.alerts()).toEqual([]);
    expect(t.acted.filter((a) => a.kind === "request.file")).toEqual([]);
  });

  test("studio-hung-agent-broken U2: a hung Studio no handle was adopted for: the one acknowledgement, no Restart Studio", async () => {
    const t = setup();
    t.world.set(STUDIO, { state: "working", out: T - 35 * MIN, terminals: ["term_s", "term_t"] });
    await t.tick(T);
    await t.tick(T + MIN);
    const cards = t.alerts().filter((a) => a.subject === "_studio");
    expect(cards.map(t.text)).toEqual([expect.stringMatching(/^studio \(hung since .*\) — the fx Studio \(your cockpit terminal; the loop has adopted none\) has shown no output/)]);
    expect(cards[0]!.payload).toMatchObject({ title: "Studio not responding", card: "agent_broken", option: "look at it, then restart it by hand", why: "The loop never restarts the Studio on its own." });
    expect((cards[0]!.payload as Row).fields).toBeUndefined();
  });

  test("studio-hung-agent-broken U2: a hung Studio with an adopted handle: Studio not responding, Restart Studio / It's fine, the terminal named", async () => {
    const t = setup();
    t.s.db.run("INSERT INTO members (project, squad, role, suffix, wt, handle, agent, observed_at, updated_at) VALUES ('fx', '_studio', 'studio', '', ?, 'term_s', 'claude', ?, ?)", [STUDIO, T, T]);
    t.world.set(STUDIO, { state: "working", out: T - 35 * MIN, terminals: ["term_s"] });
    t.s.upsert("observed_terminals", { project: "fx", handle: "term_s" }, { wt: STUDIO, title: "fx studio", observed_at: T, gone_at: null });
    await t.tick(T);
    await t.tick(T + MIN);
    const cards = t.alerts().filter((a) => a.subject === "_studio");
    expect(cards).toHaveLength(1);
    expect(t.text(cards[0]!)).toMatch(/^studio \(hung since \d\d:\d\d\) — the fx Studio \(your cockpit terminal fx studio, term_s\) has shown no output for 3[56] min while Orca reads it as working$/);
    expect(cards[0]!.payload).toMatchObject({ title: "Studio not responding", card: "agent_broken", option: "", to: "@project", why: "The loop never restarts the Studio on its own.",
      fields: { restart: true, handle: "term_s", options: ["Restart Studio", "It's fine"] } });
    expect(t.acted.filter((a) => a.kind === "studio-move" || a.kind === "request.file")).toEqual([]);
  });

  test("Lead + Studio GONE: no Lead alert (the Studio is the problem; startCard cards it, post-reboot-system-check U3)", async () => {
    const t = setup();
    t.world.delete(STUDIO); t.world.delete(LEAD);
    await t.tick(T);
    expect(t.alerts()).toEqual([]);
  });
  test("Builder GONE, its unit open or done: no request (the decider starts an unfinished one)", async () => {
    const t = setup();
    t.world.delete(B2);
    await t.tick(T);
    expect(t.acted).toEqual([]);
    t.s.db.run("UPDATE units SET status = 'done' WHERE slug = 'u2-sqlite-store-migrations-and'");
    await t.tick(T + MIN);
    // u4 is now ready: no poke — the loop writes its Builder wish instead (U157).
    expect(t.pokes()).toEqual([]);
    expect(t.s.db.query("SELECT want, want_by FROM members WHERE project = 'fx' AND squad = 'demo' AND role = 'builder' AND suffix = 'u4-orca-state-file-config'").get()).toEqual({ want: "running", want_by: "loop" });
  });
  test("suspended squad: no request", async () => {
    const t = setup();
    t.s.db.run("UPDATE squads SET status = 'suspended'");
    t.world.delete(LEAD); t.world.delete(B2);
    await t.tick(T);
    expect(t.acted).toEqual([]);
  });

  test("empty worker-states: no request (no fresh Orca observation this tick)", async () => {
    const t = setup();
    await t.tick(T);
    t.s.db.run("UPDATE observed_workers SET observed_at = ?", [T]);
    const l = new Loop(t.s, { observers: [], reconcilers: [liveness] }, t.act, { projects: () => ["fx"] });
    t.s.db.run("DELETE FROM observed_workers WHERE wt = ?", [LEAD]);
    expect((await l.tick(T + MIN)).acted).toEqual([]);
  });
});

describe("step 2: not responding", () => {
  test("the Lead is poked; 2 min later no second poke; 5 min later poked again; after 2 pokes a restart request", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);                      // first unread seen
    await t.tick(T + 9 * MIN);
    expect(t.pokes()).toEqual([]);
    await t.tick(T + 10 * MIN);
    expect(t.pokes().map((a) => [a.member, (a.payload as Row).reason])).toEqual([[LEAD, "silent"]]);
    await t.tick(T + 12 * MIN);
    expect(t.pokes().length).toBe(1);
    await t.tick(T + 15 * MIN);
    expect(t.pokes().length).toBe(2);
    expect(t.reqs("_studio")).toEqual([]);
    await t.tick(T + 20 * MIN);
    expect(t.pokes().length).toBe(2);
    expect(t.reqs("_studio").map(t.text)).toEqual([expect.stringContaining("restart lead of demo (not responding since")]);
  });

  test("poke fails (no terminal): request at once", async () => {
    const t = setup();
    t.act.fail = true;
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    await t.tick(T + 10 * MIN);
    expect(t.pokes().length).toBe(1);
    await t.tick(T + 10 * MIN + 5);
    expect(t.reqs("_studio").map(t.text)).toEqual([expect.stringContaining("not responding since")]);
    expect(t.pokes().length).toBe(1);
  });

  test("mail read: the unread clock starts over", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    t.world.set(LEAD, { state: "idle", unread: 0 });
    await t.tick(T + 5 * MIN);
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T + 12 * MIN);
    expect(t.pokes()).toEqual([]);
  });

  test("U20: an open dialog is not silence; SILENT_MIN counts from when it closed", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1, tail: DIALOG });
    await t.tick(T);
    await t.tick(T + 11 * MIN);
    await t.tick(T + 25 * MIN);
    expect(t.pokes()).toEqual([]);
    expect(leadVerdict(t.s, "fx", LEAD, T + 25 * MIN)).toBeNull();
    t.world.set(LEAD, { state: "idle", unread: 1, tail: "❯ \n" });
    await t.tick(T + 26 * MIN);
    await t.tick(T + 35 * MIN);
    expect(t.pokes()).toEqual([]);
    await t.tick(T + 36 * MIN);           // SILENT_MIN after the first tick without it
    expect(t.pokes().map((a) => (a.payload as Row).reason)).toEqual(["silent"]);
  });

  const dialogCards = (acted: Action[]) => acted.filter((a) => a.kind === "alert" && (a.payload as Row).card === "dialog_held");

  test("U21: a dialog held past SILENT_MIN gives one alert, which ends when the dialog closes", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1, tail: DIALOG });
    await t.tick(T);
    await t.tick(T + 9 * MIN);
    expect(dialogCards(t.acted)).toEqual([]);
    await t.tick(T + 10 * MIN);
    await t.tick(T + 25 * MIN);
    const cards = dialogCards(t.acted);
    expect(cards.length).toBe(1);
    expect(t.text(cards[0])).toBe("lead of demo is waiting on a Claude dialog: answer it in its terminal");
    expect(t.pokes()).toEqual([]);
    expect(leadVerdict(t.s, "fx", LEAD, T + 25 * MIN)).toBeNull();
    const card = { kind: "dialog_held", wt: LEAD, asker: "sweep" };
    expect(alertGone(t.s, "fx", card, T + 25 * MIN)).toBe(false);
    t.world.set(LEAD, { state: "idle", unread: 1, tail: "❯ \n" });
    await t.tick(T + 26 * MIN);
    expect(alertGone(t.s, "fx", card, T + 26 * MIN)).toBe("the dialog closed");

    // A second hold is its own alert.
    t.world.set(LEAD, { state: "idle", unread: 1, tail: DIALOG });
    await t.tick(T + 27 * MIN);
    await t.tick(T + 37 * MIN);
    expect(dialogCards(t.acted).length).toBe(2);
  });

  test("U21: a worker that went away ends the hold, so its next dialog gets its own alert", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1, tail: DIALOG });
    await t.tick(T);
    await t.tick(T + 10 * MIN);
    t.world.delete(LEAD);
    await t.tick(T + 11 * MIN);
    t.world.set(LEAD, { state: "idle", unread: 1, tail: DIALOG });
    await t.tick(T + 20 * MIN);
    await t.tick(T + 40 * MIN);
    expect(dialogCards(t.acted).length).toBe(2);
  });

  test("U21: no dialog, no dialog alert", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    await t.tick(T + 11 * MIN);
    expect(dialogCards(t.acted)).toEqual([]);
    expect(t.pokes().length).toBe(1);
  });

  test("U20: a dialog that opens on a running unread clock restarts it", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    t.world.set(LEAD, { state: "idle", unread: 1, tail: DIALOG });
    await t.tick(T + 9 * MIN);
    await t.tick(T + 12 * MIN);
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T + 21 * MIN);
    expect(t.pokes()).toEqual([]);
    await t.tick(T + 22 * MIN);
    expect(t.pokes().length).toBe(1);
  });
});

describe("leadVerdict: the board's read of a Lead agrees with the reconciler", () => {
  const verdict = (t: ReturnType<typeof setup>, at: number) => leadVerdict(t.s, "fx", LEAD, at);
  test("idle with unread mail: none before SILENT_MIN, not responding from it, in step with the first poke", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    expect(verdict(t, T + 5 * MIN)).toBeNull();
    await t.tick(T + 9 * MIN);
    expect(verdict(t, T + 9 * MIN)).toBeNull();
    expect(t.pokes()).toEqual([]);
    await t.tick(T + 10 * MIN);
    expect(verdict(t, T + 10 * MIN)).toEqual({ verdict: "not responding", since: T });
    expect(t.pokes().length).toBe(1);
  });
  test("idle or done with nothing unread, however long: none; the read writes no row", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "done", out: T - 80 * MIN });
    await t.tick(T);
    const before = JSON.stringify(t.s.db.query("SELECT * FROM episodes ORDER BY id").all());
    expect(verdict(t, T + 80 * MIN)).toBeNull();
    expect(JSON.stringify(t.s.db.query("SELECT * FROM episodes ORDER BY id").all())).toBe(before);
    expect(t.pokes()).toEqual([]);
  });
  test("the mail was read (count 0) while the episode is still open: none", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    t.s.db.run("UPDATE messages SET read_at = ? WHERE project = 'fx'", [T]);
    expect(verdict(t, T + 15 * MIN)).toBeNull();
  });
  test("working with no output: hung at HUNG_MIN (an open step shares broken()'s longStepOpen, covered by the U82 tests)", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 35 * MIN });
    await t.tick(T);
    expect(verdict(t, T)).toEqual({ verdict: "hung", since: T - 35 * MIN });
    expect(verdict(t, T - 10 * MIN)).toBeNull();
  });
  test("u3: turned working a moment ago after a long idle: not hung; hung HUNG_MIN after it turned working", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 35 * MIN, since: T - 3 });
    await t.tick(T);
    expect(verdict(t, T)).toBeNull();
    expect(verdict(t, T - 3 + 30 * MIN)).toEqual({ verdict: "hung", since: T - 3 });
  });
  test("u3: a message typed into it a moment ago: not hung; hung HUNG_MIN after it", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 35 * MIN, since: T - 35 * MIN });
    t.s.db.run("INSERT INTO deliveries (project, squad, member, kind, text, tries, state, at) VALUES ('fx', 'demo', ?, 'poke', 'hi', 1, 'verified', ?)", [LEAD, T - 3]);
    await t.tick(T);
    expect(verdict(t, T)).toBeNull();
    expect(verdict(t, T - 3 + 30 * MIN)).toEqual({ verdict: "hung", since: T - 3 });
  });
  test("u3: working 35 min with no output, no recent state change or delivery: still hung", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 35 * MIN, since: T - 35 * MIN });
    await t.tick(T);
    expect(verdict(t, T)).toEqual({ verdict: "hung", since: T - 35 * MIN });
  });
});

describe("U82: no quiet poke during a long step", () => {
  const use = (id: string, input: Row = {}) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input }] } });
  const res = (id: string, content = "ok") => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
  const note = (bid: string, status: string) => JSON.stringify({ type: "user", message: { content: `<task-notification><task-id>${bid}</task-id><status>${status}</status></task-notification>` } });
  function member(lines: string[], out: number) {
    const t = setup();
    t.s.db.run("INSERT INTO members (project, squad, role, suffix, wt, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', 'u2-sqlite-store-migrations-and', ?, ?, ?)", [B2, T, T]);
    const path = join(temps[temps.length - 1], "b2.jsonl");
    writeFileSync(path, lines.join("\n") + "\n");
    t.s.upsert("observed_transcripts", { path }, { project: "fx", wt: B2, mtime: T, size: 1, observed_at: T });
    t.world.set(B2, { state: "working", out: T - out * MIN });
    return t;
  }
  test("an open tool_use, quiet 13 min: no poke, no request, no event", async () => {
    const t = member([use("a", {}), res("a"), use("b")], 13);
    await t.tick(T);
    expect(t.pokes()).toEqual([]);
    expect(t.reqs("demo")).toEqual([]);
    expect(t.alerts()).toEqual([]);
  });
  test("an open tool_use, quiet 35 min: not hung either", async () => {
    const t = member([use("b")], 35);
    await t.tick(T);
    expect(t.pokes()).toEqual([]);
    expect(t.reqs("demo")).toEqual([]);
  });
  test("a running background task: no poke; once it completes: poked", async () => {
    const lines = [use("a", { run_in_background: true }), res("a", "Command running in background with ID: bx1"), use("b"), res("b")];
    const t = member(lines, 13);
    await t.tick(T);
    expect(t.pokes()).toEqual([]);
    const u = member([...lines, note("bx1", "completed")], 13);
    await u.tick(T);
    await u.tick(T + MIN);
    expect(u.pokes().map((a) => (a.payload as Row).text)).toEqual([QUIET_POKE_TEXT]);
  });
  test("a completion recorded only as a queue-operation, a stopped task, a TaskStop: none keeps the member exempt", async () => {
    const start = [use("a", { run_in_background: true }), res("a", "Command running in background with ID: bx1")];
    const queued = JSON.stringify({ type: "queue-operation", operation: "enqueue", content: "<task-notification><task-id>bx1</task-id><status>completed</status></task-notification>" });
    const stopped = note("bx1", "stopped");
    const stop = [use("s", {}).replace('"name":"Bash"', '"name":"TaskStop"').replace('"input":{}', '"input":{"task_id":"bx1"}'), res("s")];
    for (const tail of [[queued], [stopped], stop]) {
      const t = member([...start, ...tail], 13);
      await t.tick(T);
      await t.tick(T + MIN);
      expect(t.pokes().length).toBe(1);
    }
  });
  test("long_step_min 0 turns the exemption off; an open step past cap + HUNG_MIN is hung", async () => {
    const t = member([use("a")], 13);
    t.s.upsert("config", { project: "fx", file: "limits.conf", key: "long_step_min" }, { value: "0", observed_at: T });
    await t.tick(T); await t.tick(T + MIN);
    expect(t.pokes().length).toBe(1);
    const u = member([use("a")], 91);
    await u.tick(T);
    expect(u.reqs("demo")).toEqual([]);   // U153: hung is the decider's stop, no Lead request
  });
  test("nothing open: poked once as before", async () => {
    const t = member([use("a"), res("a")], 13);
    await t.tick(T);
    await t.tick(T + MIN);
    expect(t.pokes().length).toBe(1);
  });
  test("an open step past the long cap: poked once", async () => {
    const t = member([use("a")], 61);
    await t.tick(T);
    await t.tick(T + MIN);
    expect(t.pokes().map((a) => (a.payload as Row).text)).toEqual([QUIET_POKE_TEXT]);
    expect(t.reqs("demo")).toEqual([]);
  });
  test("u24: a background lavish-axi poll waits on the operator: no quiet poke and not hung past long_step_min + HUNG_MIN; once it returns: poked", async () => {
    const poll = (cmd: string) => [use("a", { run_in_background: true, command: cmd }), res("a", "Command running in background with ID: lp1"), use("b"), res("b")];
    for (const cmd of ["lavish-axi poll", "cd state/fx && npx -y lavish-axi@1.4.0 poll --json"]) {
      const t = member(poll(cmd), 120);
      expect(operatorWait(t.s, B2)).toBe(true);
      expect(longStepOpen(t.s, "fx", B2, T, T - 120 * MIN)).toBe(true);
      await t.tick(T); await t.tick(T + MIN);
      expect(t.pokes()).toEqual([]);
      expect(t.reqs("demo")).toEqual([]);
    }
    const done = member([...poll("lavish-axi poll"), note("lp1", "completed")], 13);
    expect(operatorWait(done.s, B2)).toBe(false);
    await done.tick(T); await done.tick(T + MIN);
    expect(done.pokes().map((a) => (a.payload as Row).text)).toEqual([QUIET_POKE_TEXT]);
  });
  test("u24: no operator wait for another background task, a lavish-axi serve or poll-* command, a foreground call or a second background task beside the poll", async () => {
    const bg = (cmd: string, id = "a", bid = "lp1") => [use(id, { run_in_background: true, command: cmd }), res(id, `Command running in background with ID: ${bid}`)];
    const cases = [bg("sleep 9000"), bg("npx -y lavish-axi state/fx/pages/demo/plan.html"), bg("lavish-axi poll-status"), [...bg("lavish-axi poll"), use("c")], [...bg("lavish-axi poll"), ...bg("sleep 9000", "c", "bx2")]];
    for (const lines of cases) {
      const t = member(lines, 61);
      expect(operatorWait(t.s, B2)).toBe(false);
      await t.tick(T); await t.tick(T + MIN);
      expect(t.pokes().map((a) => (a.payload as Row).text)).toEqual([QUIET_POKE_TEXT]);
    }
  });
  test("u24: leadVerdict: a Lead quiet 120 min on a lavish-axi poll is not hung", async () => {
    const t = setup();
    const path = join(temps[temps.length - 1], "lead.jsonl");
    writeFileSync(path, [use("a", { run_in_background: true, command: "lavish-axi poll" }), res("a", "Command running in background with ID: lp1"), use("b"), res("b")].join("\n") + "\n");
    t.s.upsert("observed_transcripts", { path }, { project: "fx", wt: LEAD, mtime: T, size: 1, observed_at: T });
    t.world.set(LEAD, { state: "working", out: T - 120 * MIN });
    await t.tick(T);
    expect(leadVerdict(t.s, "fx", LEAD, T)).toBeNull();
    expect(t.pokes()).toEqual([]);
  });
});

describe("studio-hung-agent-broken U1: an agent at its prompt after Esc is not hung", () => {
  const FX = join(import.meta.dir, "..", "fixtures", "liveness");
  const MEMBERS = [LEAD, B2, STUDIO];
  // The Lead, u2's Builder and the Studio: Orca reads each `working` with no output for 40 min, and each one's
  // newest transcript is a copy of `fixture`, last written when its output stopped.
  function quiet40(fixture: string) {
    const t = setup();
    for (const [i, wt] of MEMBERS.entries()) {
      const path = join(temps[temps.length - 1], `t${i}-${fixture}`);
      copyFileSync(join(FX, fixture), path);
      t.s.upsert("observed_transcripts", { path }, { project: "fx", wt, mtime: T - 40 * MIN, size: 1, observed_at: T });
      // post-reboot-system-check U3: the Studio's own terminal, so it is a hung Studio, not one that is not running.
      t.world.set(wt, { state: "working", out: T - 40 * MIN, ...(wt === STUDIO ? { terminals: ["term_s"] } : {}) });
    }
    return t;
  }
  // The `req` markers liveness leaves for the decider's hung stop (U153), by member key.
  const hungMarks = (t: ReturnType<typeof setup>) => (t.s.db.query("SELECT subject, episode_key FROM episodes WHERE project = 'fx' AND kind = 'req'").all() as Row[])
    .filter((r) => String(r.episode_key).startsWith("hung|")).map((r) => r.subject).sort();

  for (const fixture of ["interrupted.jsonl", "ended.jsonl"]) {
    test(`${fixture}: no hung verdict, no restart marker, no request and no card for the Lead, a Builder or the Studio`, async () => {
      const t = quiet40(fixture);
      for (const wt of MEMBERS) expect(turnEnded(t.s, wt)).toBe(true);
      await t.tick(T);
      await t.tick(T + MIN);
      expect(leadVerdict(t.s, "fx", LEAD, T + MIN)).toBeNull();
      expect(hungMarks(t)).toEqual([]);
      expect(t.alerts()).toEqual([]);
      expect(t.acted.filter((a) => a.kind === "request.file")).toEqual([]);
    });
  }

  test("open.jsonl (a new prompt after an ended turn, no end record since): hung for all three, as today", async () => {
    const t = quiet40("open.jsonl");
    for (const wt of MEMBERS) expect(turnEnded(t.s, wt)).toBe(false);
    await t.tick(T);
    expect(leadVerdict(t.s, "fx", LEAD, T)).toEqual({ verdict: "hung", since: T - 40 * MIN });
    expect(hungMarks(t)).toEqual([`demo.${B2NAME}`, "demo.lead"]);
    expect(t.alerts().map(t.text)).toEqual([expect.stringMatching(/^studio \(hung since .*\) — the fx Studio \(.*\) has shown no output for 40 min while Orca reads it as working$/)]);
  });

  test("turnEnded: no transcript, or one last written before this process started, keeps today's rule", async () => {
    const t = quiet40("interrupted.jsonl");
    await t.tick(T);
    expect(turnEnded(t.s, THINKER)).toBe(false);
    t.s.db.run("UPDATE observed_workers SET started_at = ? WHERE project = 'fx' AND wt = ?", [T - 30 * MIN, LEAD]);
    expect(turnEnded(t.s, LEAD)).toBe(false);
    expect(turnEnded(t.s, B2)).toBe(true);
  });

  test("linesEnded: the newest record that speaks for the turn decides", () => {
    const rec = (r: Row) => JSON.stringify(r);
    const user = (content: unknown, extra: Row = {}) => rec({ type: "user", message: { content }, ...extra });
    const end = rec({ type: "system", subtype: "turn_duration" });
    const asst = rec({ type: "assistant", message: { content: [{ type: "text", text: "working" }] } });
    expect(linesEnded([])).toBe(false);
    expect(linesEnded([asst, end])).toBe(true);
    expect(linesEnded([asst, rec({ type: "system", subtype: "stop_hook_summary" })])).toBe(true);
    expect(linesEnded([asst, user("[Request interrupted by user]")])).toBe(true);
    expect(linesEnded([asst, user([{ type: "text", text: "[Request interrupted by user for tool use]" }])])).toBe(true);
    // skipped: bookkeeping, meta, compaction summary, a local command's output, other system records, a torn line
    expect(linesEnded([end, rec({ type: "file-history-snapshot" }), user("<system-reminder>x</system-reminder>", { isMeta: true }),
      user("This session is being continued", { isCompactSummary: true }), user("<local-command-stdout>done</local-command-stdout>"),
      rec({ type: "system", subtype: "away_summary" }), '{"type":"assistant","message":{"con'])).toBe(true);
    // open: a later prompt, Stop hook feedback, a task notification, a tool result, assistant output
    for (const open of [user("go on"), user("Stop hook feedback: keep going"), user("<task-notification><status>completed</status></task-notification>"),
      user([{ type: "tool_result", tool_use_id: "x", content: "ok" }]), asst]) expect(linesEnded([end, open])).toBe(false);
    // a tool result carrying the interrupt text ends it
    expect(linesEnded([asst, user([{ type: "tool_result", tool_use_id: "x", content: "no" }, { type: "text", text: "[Request interrupted by user for tool use]" }])])).toBe(true);
  });
});

describe("step 2: hung, quiet, exited", () => {
  test("Builder working, no output 31 min: hung is the decider's (U153), no Lead request; output 10 min ago: nothing", async () => {
    const t = setup();
    t.world.set(B2, { state: "working", out: T - 31 * MIN });
    await t.tick(T);
    expect(t.reqs("demo")).toEqual([]);
    const u = setup();
    u.world.set(B2, { state: "working", out: T - 10 * MIN });
    await u.tick(T);
    expect(u.reqs("demo")).toEqual([]);
  });

  test("quiet: working Builder silent 13 min: poked once, asks if stuck, no request; output then silent again: poked for the new episode", async () => {
    const t = setup();
    t.world.set(B2, { state: "working", out: T - 13 * MIN });
    await t.tick(T);
    // B2 has no members row: wake() cannot read it, so give it one, as add-member would.
    expect(t.pokes()).toEqual([]);
    t.s.db.run("INSERT INTO members (project, squad, role, suffix, wt, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', 'u2-sqlite-store-migrations-and', ?, ?, ?)", [B2, T, T]);
    await t.tick(T + MIN);
    expect(t.pokes().map((a) => [a.member, (a.payload as Row).text])).toEqual([[B2, QUIET_POKE_TEXT]]);
    await t.tick(T + 2 * MIN);
    expect(t.pokes().length).toBe(1);
    expect(t.reqs("demo")).toEqual([]);
    t.world.set(B2, { state: "working", out: T + 3 * MIN });
    await t.tick(T + 16 * MIN);
    expect(t.pokes().length).toBe(2);
  });

  test("quiet: silent 31 min still escalates as hung, with no quiet poke; quiet_nudge_min=20, silent 13 min: no poke", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 31 * MIN });
    await t.tick(T);
    expect(t.pokes()).toEqual([]);
    expect(t.reqs("_studio")).toEqual([]);   // U153: hung goes to the decider, not a request
    const u = setup();
    u.s.upsert("config", { project: "fx", file: "limits.conf", key: "quiet_nudge_min" }, { value: "20", observed_at: T });
    u.world.set(LEAD, { state: "working", out: T - 13 * MIN });
    await u.tick(T);
    expect(u.pokes()).toEqual([]);
  });

  test("quiet: working Lead silent 13 min: poked; the Studio is never quiet-poked", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 13 * MIN });
    t.world.set(STUDIO, { state: "working", out: T - 13 * MIN });
    await t.tick(T);
    expect(t.pokes().map((a) => a.member)).toEqual([LEAD]);
  });

  test("quiet: text typed 5 min ago holds the quiet poke for the full quiet time; silent past it: poked once", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 20 * MIN });
    noteTyped(t.s, "fx", "demo", LEAD, T - 5 * MIN);
    await t.tick(T);
    await t.tick(T + 6 * MIN);
    expect(t.pokes()).toEqual([]);
    await t.tick(T + 7 * MIN);
    expect(t.pokes().map((a) => [a.member, (a.payload as Row).text])).toEqual([[LEAD, QUIET_POKE_TEXT]]);
    await t.tick(T + 8 * MIN);
    expect(t.pokes()).toHaveLength(1);
  });

  test("quiet: a delivery row or a turn that began 5 min ago holds the quiet poke too", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 20 * MIN });
    t.s.db.run("INSERT INTO deliveries (project, squad, member, kind, text, tries, state, at) VALUES ('fx', 'demo', ?, 'chat', 'hi', 1, 'verified', ?)", [LEAD, T - 5 * MIN]);
    await t.tick(T);
    expect(t.pokes()).toEqual([]);
    const u = setup();
    u.world.set(LEAD, { state: "working", out: T - 20 * MIN, since: T - 5 * MIN });
    await u.tick(T);
    expect(u.pokes()).toEqual([]);
  });

  test("quiet: a wake just typed does not move the hung clock", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "working", out: T - 31 * MIN });
    for (const min of [20, 10, 1]) noteTyped(t.s, "fx", "demo", LEAD, T - min * MIN);
    await t.tick(T);
    expect(t.pokes()).toEqual([]);
    expect(leadVerdict(t.s, "fx", LEAD, T)).toEqual({ verdict: "hung", since: T - 31 * MIN });
  });

  test("quiet: an obsolete capacity wait cannot suppress the normal quiet poke", async () => {
    const t = setup();
    t.s.db.run("INSERT INTO members (project, squad, role, suffix, wt, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', 'u2-sqlite-store-migrations-and', ?, ?, ?)", [B2, T, T]);
    t.s.db.run("UPDATE units SET wait_until = ? WHERE slug = 'u2-sqlite-store-migrations-and'", [T + 600]);
    t.world.set(B2, { state: "working", out: T - 13 * MIN });
    await t.tick(T);
    expect(t.pokes()).toHaveLength(1);
    expect(t.s.db.query("SELECT wait_until FROM units WHERE slug = 'u2-sqlite-store-migrations-and'").get()).toEqual({ wait_until: null });
  });

  test("Lead idle with no agent terminal: no request and never poked (the decider starts it)", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", agents: 0, unread: 1 });
    await t.tick(T - 12 * MIN);
    await t.tick(T);
    await t.tick(T + MIN);
    expect(t.reqs("_studio")).toEqual([]);
    expect(t.pokes()).toEqual([]);
  });
  test("working with no agent terminal (a restart in flight): nothing", async () => {
    const t = setup();
    t.world.set(B2, { state: "working", agents: 0, out: T - 10 * MIN });
    await t.tick(T);
    expect(t.acted).toEqual([]);
  });
});

describe("obsolete capacity records", () => {
  test("an old park is retired immediately", async () => {
    const t = setup();
    const key = { project: "fx", subject: `demo.${B2NAME}`, kind: "park" };
    t.s.db.run("UPDATE units SET wait_until = ? WHERE slug = 'u2-sqlite-store-migrations-and'", [T + 5000]);
    t.s.upsert("episodes", key, { squad: "demo", started_at: T, ended_at: T + 5000, state: "parked", episode_key: "ek", source: "loop", observed_at: T });
    await t.tick(T);
    await t.tick(T + MIN);
    expect(t.s.db.query("SELECT wait_until FROM units WHERE slug = 'u2-sqlite-store-migrations-and'").get()).toEqual({ wait_until: null });
    expect(t.s.get("episodes", key)).toBeNull();
  });

  test("a usage-limited Builder keeps its at-limit guard after its obsolete wait is retired", async () => {
    const t = setup();
    t.s.db.run("UPDATE units SET wait_until = ? WHERE slug = 'u2-sqlite-store-migrations-and'", [T + 5000]);
    t.world.set(B2, { state: "working", out: T - 40 * MIN, limited: "-\t5-hour limit reached" });
    await t.tick(T);
    expect(t.acted).toEqual([]);
    expect(t.s.db.query("SELECT wait_until FROM units WHERE slug = 'u2-sqlite-store-migrations-and'").get()).toEqual({ wait_until: null });
  });
});

describe("capacity reset timestamps never schedule a Lead poke", () => {
  test.each([T - 60, T + 600])("an old unit wait at %s is discarded without a reset poke", async (until) => {
    const t = setup();
    t.s.db.run("UPDATE units SET wait_until = ? WHERE slug = 'u3-loop-daemon-skeleton-health'", [until]);
    await t.tick(T); await t.tick(T + MIN);
    expect(t.pokes().filter((a) => (a.payload as Row).reason === "acctwait")).toEqual([]);
    expect(t.s.db.query("SELECT wait_until FROM units WHERE slug = 'u3-loop-daemon-skeleton-health'").get()).toEqual({ wait_until: null });
  });
});

describe("cutover: the sweep's imported markers are honoured", () => {
  const sweepRow = (t: ReturnType<typeof setup>, subject: string, kind: string, set: Row) =>
    t.s.upsert("episodes", { project: "fx", subject, kind }, { squad: "demo", source: "sweep", observed_at: T, ...set });

  test("a sweep restart request for the same hang: no second request and no recheck alert (U153: hung is the decider's)", async () => {
    const t = setup();
    sweepRow(t, "demo.lead", "req", { started_at: T - 60, episode_key: `hung|${LEAD}|${(T - 31 * MIN) * 1000 + 417}`, state: "sent" });
    t.world.set(LEAD, { state: "working", out: T - 31 * MIN });
    await t.tick(T);
    expect(t.reqs("_studio")).toEqual([]);
    await t.tick(T + 5 * MIN);
    expect(t.alerts()).toEqual([]);
  });

  test("a sweep alert already raised for the episode: not raised again", async () => {
    const t = setup();
    const ep = `hung|${LEAD}|${(T - 31 * MIN) * 1000}`;
    sweepRow(t, "demo.lead", "req", { started_at: T - 10 * MIN, episode_key: ep, state: "sent" });
    sweepRow(t, "demo.lead", "alerted", { started_at: T, episode_key: `${ep}|recheck`, state: JSON.stringify([`${ep}|recheck`]) });
    t.world.set(LEAD, { state: "working", out: T - 31 * MIN });
    await t.tick(T);
    expect(t.acted).toEqual([]);
  });

  test("a sweep request and alert for an earlier hang: a new hang gets no request (U153)", async () => {
    const t = setup();
    const old = `hung|${LEAD}|${(T - 5 * 3600) * 1000 + 417}`;
    sweepRow(t, "demo.lead", "req", { started_at: T - 4 * 3600, episode_key: old, state: "sent" });
    sweepRow(t, "demo.lead", "alerted", { started_at: T - 4 * 3600, episode_key: `${old}|recheck`, state: JSON.stringify([`${old}|recheck`]) });
    t.world.set(LEAD, { state: "working", out: T - 31 * MIN });
    await t.tick(T);
    expect(t.reqs("_studio")).toEqual([]);
    expect(t.alerts()).toEqual([]);
  });

  test("a sweep quiet nudge for an earlier quiet spell: the new spell is nudged", async () => {
    const t = setup();
    sweepRow(t, "demo.lead.quiet", "poke", { started_at: T - 3 * 3600, episode_key: `quiet|${LEAD}|${(T - 4 * 3600) * 1000}`, count: 1, state: "poked" });
    t.world.set(LEAD, { state: "working", out: T - 13 * MIN });
    await t.tick(T);
    expect(t.pokes().map(t.text)).toEqual([expect.stringContaining("are you stuck?")]);
  });

  test("a sweep poke for an earlier unread spell: this spell is poked from the start", async () => {
    const t = setup();
    sweepRow(t, "demo.lead", "poke", { started_at: T - 5 * 3600, episode_key: `silent|${LEAD}|m0`, count: -1, state: "failed" });
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T - 10 * MIN);
    await t.tick(T);
    expect(t.pokes().map(t.text)).toEqual([expect.stringContaining("unread messages")]);
    expect(t.reqs("_studio")).toEqual([]);
  });

  test("a sweep poke that failed (n = -1) for the silent episode: request at once, no poke", async () => {
    const t = setup();
    sweepRow(t, "demo.lead", "poke", { started_at: T - 60, episode_key: `silent|${LEAD}|m1`, count: -1, state: "failed" });
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T - 10 * MIN);
    await t.tick(T);
    expect(t.pokes()).toEqual([]);
    expect(t.reqs("_studio").map(t.text)).toEqual([expect.stringContaining("not responding since")]);
  });

  test("a sweep poke one minute ago for the silent episode: no poke yet", async () => {
    const t = setup();
    sweepRow(t, "demo.lead", "poke", { started_at: T - 60, episode_key: `silent|${LEAD}|m1`, count: 1, state: "poked" });
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T - 10 * MIN);
    await t.tick(T);
    expect(t.pokes()).toEqual([]);
    expect(t.reqs("_studio")).toEqual([]);
  });
});

describe("not responding: the unread clock", () => {
  test("a turn that leaves the mail unread keeps the clock: poked 10 min after first sight", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    t.world.set(LEAD, { state: "working", out: T + 5 * MIN, unread: 1 });
    await t.tick(T + 5 * MIN);
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T + 8 * MIN);
    expect(t.pokes()).toEqual([]);
    await t.tick(T + 10 * MIN);
    expect(t.pokes().length).toBe(1);
  });

  test("poked twice across turns, the mail still unread: then the restart request", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    for (const m of [10, 15, 20]) {
      t.world.set(LEAD, { state: "idle", unread: 1 });
      await t.tick(T + m * MIN);
      t.world.set(LEAD, { state: "working", out: T + (m + 1) * MIN, unread: 1 });
      await t.tick(T + (m + 1) * MIN);
    }
    expect(t.pokes().length).toBe(2);
    expect(t.reqs("_studio").map(t.text)).toEqual([expect.stringContaining("not responding since")]);
  });

  test("studio-hung-agent-broken U2: the same Lead with the Studio gone: its card to the operator keeps today's text, no Restart Studio", async () => {
    const t = setup();
    t.world.delete(STUDIO);
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T);
    for (const m of [10, 15, 20]) {
      t.world.set(LEAD, { state: "idle", unread: 1 });
      await t.tick(T + m * MIN);
      t.world.set(LEAD, { state: "working", out: T + (m + 1) * MIN, unread: 1 });
      await t.tick(T + (m + 1) * MIN);
    }
    const lead = t.alerts().filter((a) => a.subject === "demo.lead");
    expect(lead.map(t.text)).toEqual([expect.stringMatching(/^lead of demo \(not responding since \d\d:\d\d\) — nobody above it can restart it$/)]);
    expect(lead[0]!.payload).toMatchObject({ title: "Agent broken", option: "look at it, then restart it by hand (restart-role.sh)" });
    expect((lead[0]!.payload as Row).fields).toBeUndefined();
  });

  test("a turn that reads some of the mail starts a new episode", async () => {
    const t = setup();
    t.world.set(LEAD, { state: "idle", unread: 2 });
    await t.tick(T);
    t.world.set(LEAD, { state: "working", out: T + 5 * MIN, unread: 1 });
    await t.tick(T + 5 * MIN);
    t.world.set(LEAD, { state: "idle", unread: 1 });
    await t.tick(T + 8 * MIN);
    await t.tick(T + 12 * MIN);
    expect(t.pokes()).toEqual([]);
    await t.tick(T + 18 * MIN);
    expect(t.pokes().length).toBe(1);
  });
});

describe("U64: a standing role that settles or exits soon after a start crashed", () => {
  const iso = (t: number) => new Date(t * 1000).toISOString();
  // A restart stamps members.started (squad-state set-member-model); since stays the first spawn, long before.
  const restart = (t: ReturnType<typeof setup>, wt: string, at: number) =>
    t.s.db.run("UPDATE members SET since = ?, started = ? WHERE project = 'fx' AND wt = ?", [iso(T - 3 * 3600), iso(at), wt]);
  const crashRow = (t: ReturnType<typeof setup>, key: string) => t.s.get("episodes", { project: "fx", subject: key, kind: "crash" });

  test("a start that lasts past the window ends the streak", async () => {
    const t = setup();
    t.s.upsert("episodes", { project: "fx", subject: "demo.lead", kind: "crash" }, { episode_key: "claude:sonnet", count: 2, started_at: T - 30 * MIN, state: "settled", source: "loop", observed_at: T - 30 * MIN });
    restart(t, LEAD, T);
    await t.tick(T + 11 * MIN);
    expect(crashRow(t, "demo.lead")).toMatchObject({ count: 0 });
    expect(t.acted).toEqual([]);
  });

  test("an agent that exits within the window is a crash with cause exited (after the spawn grace), and no request: the decider starts it", async () => {
    const t = setup();
    restart(t, THINKER, T);
    t.world.set(THINKER, { state: "idle", agents: 0 });
    await t.tick(T + 2 * MIN);
    expect(crashRow(t, "demo.thinker")).toBeNull();   // still in the spawn grace
    await t.tick(T + 6 * MIN);
    expect(crashRow(t, "demo.thinker")).toMatchObject({ state: "exited", count: 1, episode_key: "claude:opus" });
    expect(t.reqs("_studio")).toEqual([]);
  });

  test("the second and third crash cards name the member's row and the start that crashed, for alerts.ts to judge", async () => {
    for (const before of [1, 2]) {
      const t = setup();
      t.s.upsert("episodes", { project: "fx", subject: "demo.thinker", kind: "crash" }, { episode_key: "claude:opus", count: before, started_at: T - 30 * MIN, state: "exited", source: "loop", observed_at: T - 30 * MIN });
      restart(t, THINKER, T);
      t.world.set(THINKER, { state: "idle", agents: 0 });
      await t.tick(T + 6 * MIN);
      const cards = t.acted.filter((a) => a.kind === "alert" && String((a.payload as Row).text).includes("(crashed: "));
      const id = (t.s.db.query("SELECT id FROM members WHERE wt = ?").get(THINKER) as Row).id;
      expect(cards.map((a) => (a.payload as Row).fields)).toEqual([{ member_id: id, start_was: T, cause: "exited" }]);
    }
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

  test("idle 25 min: one nudge; 20 min later a second; 20 min after that one Lead request; later ticks file nothing new", async () => {
    const t = setup(); stale(t); t.world.set(B2, IDLE); t.sinceAll(T - 3600);
    await t.tick(T + 10 * MIN);
    expect(nudges(t)).toEqual([]);
    await t.tick(T + 25 * MIN);
    expect(nudges(t).length).toBe(1);
    expect(String((nudges(t)[0].payload as Row).text)).toContain('orch.sh ask demo "<question>"'); // no Run: the topic
    expect(t.reqs("demo")).toEqual([]);
    await t.tick(T + 26 * MIN);
    await t.tick(T + 46 * MIN);
    expect(nudges(t).length).toBe(2);
    expect(t.reqs("demo")).toEqual([]);
    await t.tick(T + 66 * MIN);
    expect(t.reqs("demo").map(t.text)).toEqual([expect.stringMatching(/^idle: builder-u2.* of demo has sat idle on unit u2-.* for 66 min with no PR, nudged 2 times with no new commit\. Last output: waiting for a go-ahead\./)]);
    await t.tick(T + 67 * MIN);
    await t.tick(T + 120 * MIN);
    expect(nudges(t).length).toBe(2);
    expect(t.reqs("demo").length).toBe(1);
  });

  test("a recorded waiting_on gets nothing", async () => {
    const t = setup(); stale(t); t.world.set(B2, IDLE); t.sinceAll(T - 3600);
    t.s.db.run("UPDATE units SET doc = ? WHERE builder_wt = ?", [JSON.stringify({ waiting_on: "squad x/u1" }), B2]);
    await t.tick(T + 25 * MIN); await t.tick(T + 60 * MIN);
    expect(nudges(t)).toEqual([]); expect(t.reqs("demo")).toEqual([]);
  });

  // ds-feedback-triage-plan U9: the Lead held the started unit on something outside the squad.
  test("a running hold gets no nudge and no Lead report; released, the nudges start again", async () => {
    const t = setup(); stale(t); t.world.set(B2, IDLE); t.sinceAll(T - 3600);
    t.s.db.run("UPDATE units SET doc = ? WHERE builder_wt = ?", [JSON.stringify({ running_hold: { why: "waits on vendor ticket" } }), B2]);
    for (const at of [T + MIN, T + 25 * MIN, T + 46 * MIN, T + 66 * MIN, T + 120 * MIN]) await t.tick(at);
    expect(nudges(t)).toEqual([]); expect(t.reqs("demo")).toEqual([]);
    t.s.db.run("UPDATE units SET doc = NULL WHERE builder_wt = ?", [B2]);
    t.world.set(B2, { ...IDLE, out: T + 120 * MIN }); t.sinceAll(T + 120 * MIN);
    await t.tick(T + 150 * MIN);
    expect(nudges(t).length).toBe(1);
  });

  test("U3: a Builder out of credits (its 402 row and a day's hold) gets no nudge, and its Lead no poke or report", async () => {
    const t = setup(); stale(t); t.sinceAll(T - 3600);
    t.world.set(B2, { ...IDLE, limited: "-\t◆ model failed: API error 402\t-\tcredits" });
    t.s.db.run("UPDATE members SET agent = 'muse', account = 'default', limited_until = ? WHERE wt = ?", [T + 86400, B2]);
    t.s.upsert("episodes", { project: "fx", subject: B2, kind: "limited" },
      { episode_key: "muse/default|◆ model failed: API error 402", state: "credits", started_at: T, ended_at: T + 86400, source: "loop", observed_at: T });
    for (const at of [T + 25 * MIN, T + 46 * MIN, T + 66 * MIN, T + 120 * MIN]) await t.tick(at);
    expect(t.pokes()).toEqual([]);
    expect(t.reqs("demo")).toEqual([]);
  });

  test("a Builder with an open PR gets nothing", async () => {
    const t = setup(); stale(t); t.world.set(B2, IDLE); t.sinceAll(T - 3600);
    t.s.db.run("UPDATE units SET pr = '77' WHERE builder_wt = ?", [B2]);
    await t.tick(T + 25 * MIN); await t.tick(T + 60 * MIN);
    expect(nudges(t)).toEqual([]); expect(t.reqs("demo")).toEqual([]);
  });

  test("a held unit's Builder gets the report straight away, with no nudge", async () => {
    const t = setup(); stale(t); t.world.set(B2, IDLE); t.sinceAll(T - 3600);
    t.s.db.run("UPDATE units SET hold = 1 WHERE builder_wt = ?", [B2]);
    await t.tick(T + MIN);
    expect(nudges(t)).toEqual([]);
    expect(t.reqs("demo").map(t.text)).toEqual([expect.stringContaining("(the unit is held)")]);
    await t.tick(T + 2 * MIN);
    expect(t.reqs("demo").length).toBe(1);
  });

  test("stale_min=0 does nothing", async () => {
    const t = setup(); stale(t); t.world.set(B2, IDLE); t.sinceAll(T - 3600);
    process.env.DS_SWEEP_STALE_MIN = "0";
    try { await t.tick(T + 25 * MIN); await t.tick(T + 60 * MIN); } finally { delete process.env.DS_SWEEP_STALE_MIN; }
    expect(nudges(t)).toEqual([]); expect(t.reqs("demo")).toEqual([]);
  });
});

describe("stall-checks U2: a question left in a terminal", () => {
  const Q = "I have two ways to do this.\n\nShall I go ahead with option B?";
  const stale = (t: ReturnType<typeof setup>) => {
    t.s.db.run("UPDATE units SET pr = NULL, hold = NULL, doc = NULL WHERE builder_wt = ?", [B2]);
    t.s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, since, observed_at, updated_at) VALUES ('fx', 'demo', ?, 'builder', 'u2', 'claude', 'running', ?, ?, ?)", [B2, new Date((T - 7200) * 1000).toISOString(), T, T]);
  };
  const chat = (t: ReturnType<typeof setup>, turns: Row[], wt = B2) => t.s.upsert("observed_chat", { project: "fx", wt }, { turns: JSON.stringify(turns), gone_at: null, updated_at: T });
  const ask = (text = Q, at = T) => [{ role: "user", text: "dev-studio brief", at: T - 600 }, { role: "assistant", text, at }];
  const nudges = (t: ReturnType<typeof setup>) => t.pokes().filter((a) => a.subject.split("|")[0] === B2 && String((a.payload as Row).text).includes("question in your terminal"));
  const idle = (out = T) => ({ state: "idle", agents: 1, out, said: "x" }) as Seen;
  const run = async (t: ReturnType<typeof setup>, turns: Row[], opts: { world?: Seen } = {}) => {
    stale(t); t.world.set(B2, opts.world ?? idle()); t.sinceAll(T - 3600); chat(t, turns);
    await t.tick(T + 4 * MIN);
  };

  test("a question turn gets one poke after empty_turn_min and none on later ticks", async () => {
    const t = setup(); stale(t); t.world.set(B2, idle()); t.sinceAll(T - 3600); chat(t, ask());
    await t.tick(T + 2 * MIN);
    expect(nudges(t)).toEqual([]);
    await t.tick(T + 4 * MIN);
    expect(nudges(t).length).toBe(1);
    expect(t.pokes().filter((a) => a.kind === "poke").length).toBe(1);
    expect(String((nudges(t)[0].payload as Row).text)).toContain('orch.sh ask demo "<question>"');
    await t.tick(T + 5 * MIN); await t.tick(T + 10 * MIN);
    expect(nudges(t).length).toBe(1);
    expect(t.reqs("demo")).toEqual([]);
    expect(t.s.db.query("SELECT payload FROM events WHERE kind = 'terminal_question'").all().length).toBe(1);
  });

  test("lettered options at the end of the turn count as a question", async () => {
    const t = setup();
    await run(t, ask("Which way?\n\nA) rebase\nB) merge"));
    expect(nudges(t).length).toBe(1);
  });

  test("a statement, a Lead, a newer user turn or a tool run at the end gets nothing", async () => {
    for (const turns of [ask("All done, the PR is open."), [...ask(), { role: "user", text: "go on", at: T + 60 }], [...ask(), { role: "assistant", text: "", tool: "3 tools", at: T + 30 }]]) {
      const t = setup(); await run(t, turns);
      expect(nudges(t)).toEqual([]);
    }
    const t = setup(); stale(t); t.world.set(LEAD, idle()); t.world.set(B2, idle()); t.sinceAll(T - 3600); chat(t, ask(), LEAD);
    await t.tick(T + 4 * MIN);
    expect(t.pokes().filter((a) => a.subject.split("|")[0] === LEAD)).toEqual([]);
  });

  test("a reply to the operator's board line gets nothing", async () => {
    const t = setup();
    await run(t, [{ role: "user", text: "why?", at: T - 60, from: "operator" }, { role: "assistant", text: Q, at: T }]);
    expect(nudges(t)).toEqual([]);
  });

  test("an open ask, unread mail, a working member and empty_turn_min 0 get nothing", async () => {
    let t = setup(); stale(t);
    t.s.db.run("INSERT INTO messages (project, squad, to_role, to_suffix, from_role, from_suffix, from_squad, from_project, from_member, subject, body, sent_at, key, kind, needs_reply) VALUES ('fx', 'demo', 'lead', '', 'builder', 'u2', 'demo', 'fx', ?, 'q', 'q', ?, 'ask-1', 'question', 1)", [B2, T]);
    t.s.db.run("INSERT OR IGNORE INTO members (project, squad, wt, role, suffix, agent, status, since, observed_at, updated_at) VALUES ('fx', 'demo', ?, 'lead', '', 'claude', 'running', ?, ?, ?)", [LEAD, new Date((T - 7200) * 1000).toISOString(), T, T]);
    t.world.set(B2, idle()); t.sinceAll(T - 3600); chat(t, ask());
    await t.tick(T + 4 * MIN);
    expect(nudges(t)).toEqual([]);
    t = setup(); await run(t, ask(), { world: { ...idle(), unread: 1 } });
    expect(nudges(t)).toEqual([]);
    t = setup(); await run(t, ask(), { world: { state: "working", agents: 1, out: T } });
    expect(nudges(t)).toEqual([]);
    t = setup(); process.env.DS_SWEEP_EMPTY_TURN_MIN = "0";
    try { await run(t, ask()); } finally { delete process.env.DS_SWEEP_EMPTY_TURN_MIN; }
    expect(nudges(t)).toEqual([]);
  });

  test("a second question turn within the hour sends the Lead one request", async () => {
    const t = setup(); await run(t, ask());
    expect(nudges(t).length).toBe(1);
    chat(t, [...ask(), { role: "user", text: "dev-studio loop poke", at: T + 5 * MIN }, { role: "assistant", text: "Still unsure: should I use B?", at: T + 8 * MIN }]);
    t.world.set(B2, idle(T + 8 * MIN));
    await t.tick(T + 12 * MIN);
    expect(nudges(t).length).toBe(2);
    expect(t.reqs("demo").map(t.text)).toEqual([expect.stringMatching(/^question in a terminal: builder-u2.* of demo .*First line: Still unsure: should I use B\?/)]);
    await t.tick(T + 13 * MIN);
    expect(t.reqs("demo").length).toBe(1);
  });

  test("a Tester's question turn is nudged too", async () => {
    const t = setup(); const TT = `${W}ds-dev-studio-tester-demo`;
    t.s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, since, observed_at, updated_at) VALUES ('fx', 'demo', ?, 'tester', '', 'claude', 'running', ?, ?, ?)", [TT, new Date((T - 7200) * 1000).toISOString(), T, T]);
    t.world.set(TT, idle()); t.sinceAll(T - 3600); chat(t, ask(), TT);
    await t.tick(T + 4 * MIN);
    expect(t.pokes().filter((a) => a.subject.split("|")[0] === TT).length).toBe(1);
  });
});

describe("U69: a nudge that cannot land", () => {
  test("a Builder with no member row is still reported stale_min later", async () => {
    const t = setup(); t.world.set(B2, { state: "idle", agents: 1, out: T, said: "x" }); t.sinceAll(T - 3600);
    t.s.db.run("UPDATE units SET pr = NULL, hold = NULL, doc = NULL WHERE builder_wt = ?", [B2]);
    await t.tick(T + 25 * MIN);
    expect(t.pokes().filter((a) => a.subject.split("|")[0] === B2)).toEqual([]);
    await t.tick(T + 46 * MIN);
    expect(t.reqs("demo").length).toBe(1);
  });
});

describe("U267: a stalled Builder escalates on progress, not output", () => {
  const IDLE = { state: "idle", agents: 1, out: T, said: "on it" } as Seen;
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

  test("a Builder that answers every nudge without committing is nudged twice, then reported once", async () => {
    const t = start();
    await t.tick(T + 25 * MIN); expect(t.nudges()).toHaveLength(1); t.answer(T + 25 * MIN);
    await t.tick(T + 46 * MIN); expect(t.nudges()).toHaveLength(2); t.answer(T + 46 * MIN);
    expect(t.reqs("demo")).toEqual([]);
    await t.tick(T + 67 * MIN);
    expect(t.reqs("demo").map(t.text)).toEqual([expect.stringMatching(/^idle: builder-u2.* of demo has sat idle on unit u2-.* for 20 min with no PR, nudged 2 times with no new commit\. Last output: on it\./)]);
    for (const m of [68, 90, 150, 300]) await t.tick(T + m * MIN);
    expect(t.nudges()).toHaveLength(2); expect(t.reqs("demo")).toHaveLength(1);
    expect(t.stalls().map((e) => [e.step, e.head, e.unit, e.member])).toEqual([
      ["poked", "abc123", expect.stringMatching(/^u2-/), B2], ["poked", "abc123", expect.stringMatching(/^u2-/), B2],
      ["reported", "abc123", expect.stringMatching(/^u2-/), B2]]);
  });

  test("a commit between nudges starts over at the first nudge", async () => {
    const t = start();
    await t.tick(T + 25 * MIN); t.answer(T + 25 * MIN);
    t.head.now = "def456";
    await t.tick(T + 46 * MIN); t.answer(T + 46 * MIN);
    expect(t.nudges()).toHaveLength(2);
    expect(t.s.get("episodes", { project: "fx", subject: "demo.builder-u2.idle", kind: "idle" })).toMatchObject({ state: "nudged", count: 1 });
    await t.tick(T + 67 * MIN); t.answer(T + 67 * MIN);
    expect(t.nudges()).toHaveLength(3); expect(t.reqs("demo")).toEqual([]);
    await t.tick(T + 88 * MIN);
    expect(t.reqs("demo")).toHaveLength(1);
    expect(t.stalls().map((e) => `${e.step}:${e.head}`)).toEqual(["poked:abc123", "poked:def456", "poked:def456", "reported:def456"]);
  });

  test("the head is read only for a due Builder", async () => {
    const t = start();
    await t.tick(T + 5 * MIN); await t.tick(T + 10 * MIN);
    expect(t.reads).toEqual([]);
    await t.tick(T + 25 * MIN);
    expect(t.reads).toEqual([B2]);
  });
});

describe("U152: an exited member is the decider's", () => {
  test("an exited Builder or Lead: no run-switch and no request file from liveness", async () => {
    const t = setup();
    t.world.set(B2, { state: "idle", agents: 0 }); t.world.set(LEAD, { state: "idle", agents: 0 });
    await t.tick(T);
    await t.tick(T + MIN);
    expect(t.acted.filter((a) => a.kind === "run-switch" || a.kind === "request.file")).toEqual([]);
  });
});

// builder-idle-no-pr-card U1: public-readiness-audit's U4 Builder read `working` for 3 h after its turn
// ended, its only open work a background `until ! pgrep -f …` loop that matched itself. Replayed here
// with T as 14:24, the minute its transcript last moved.
describe("U1: a Builder at its prompt with only a background command", () => {
  const CMD = 'until ! pgrep -f "review/review-unit.sh dev-studio" >/dev/null; do sleep 5; done';
  const use = (id: string, input: Row = {}) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input }] } });
  const res = (id: string, content = "ok") => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
  const say = (text: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
  const U4 = [use("a", { command: "git commit -q -m docs" }), res("a"),
    use("b", { command: CMD, run_in_background: true }), res("b", "Command running in background with ID: btp4sj13h. Output is being written to: /tmp/x/btp4sj13h.output"),
    say("The review is running. I'll wait for it to finish.")];
  const hm = (at: number) => { const d = new Date(at * 1000); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  function prompt(lines = U4, cpu: number | null = 0) {
    const t = setup();
    t.s.db.run("UPDATE units SET pr = NULL, hold = NULL, doc = NULL WHERE builder_wt = ?", [B2]);
    t.s.db.run("INSERT INTO members (project, squad, wt, role, suffix, agent, status, since, observed_at, updated_at) VALUES ('fx', 'demo', ?, 'builder', 'u2', 'claude', 'running', ?, ?, ?)", [B2, new Date((T - 7200) * 1000).toISOString(), T, T]);
    t.sinceAll(T - 7200);
    const path = join(temps[temps.length - 1], "b2.jsonl");
    writeFileSync(path, lines.join("\n") + "\n");
    t.s.upsert("observed_transcripts", { path }, { project: "fx", wt: B2, mtime: T, size: 1, observed_at: T });
    if (cpu !== null) t.s.upsert("observed_procs", { project: "fx", wt: B2 }, { procs: 3, rss_kb: 1, cpu_pct: cpu, observed_at: T });
    t.world.set(B2, { state: "working", agents: 1, out: T });
    // The terminal's output keeps moving (the U4 case: no quiet poke, no hung verdict); the transcript does not.
    const at = (m: number) => { t.world.set(B2, { ...t.world.get(B2)!, out: T + m * MIN }); return t.tick(T + m * MIN); };
    const nudges = () => t.pokes().filter((a) => a.subject.split("|")[0] === B2).map((a) => String((a.payload as Row).text));
    const episode = () => t.s.get("episodes", { project: "fx", subject: "demo.builder-u2.prompt", kind: "at-prompt" });
    const stalls = () => t.s.db.query("SELECT payload FROM events WHERE kind = 'builder_stall' ORDER BY id").all().map((r) => JSON.parse(String((r as Row).payload)));
    return { ...t, path, at, nudges, episode, stalls };
  }
  const NUDGE = `dev-studio loop: your turn ended at ${hm(T)} and only a background command is still running: \`${CMD}\`. If it is stuck, stop it. If the unit is done, open the PR. If you are waiting on something, say what with \`~/.dev-studio/bin/role/orch.sh ask demo "<question>"\` (your Lead answers).`;

  test("the U4 replay: nudge at 14:44, nudge at 15:04, the Lead's report at 15:24, then nothing", async () => {
    const t = prompt();
    await t.at(10);
    expect(t.nudges()).toEqual([]);
    expect(t.episode()).toBeNull();
    await t.at(20);
    expect(t.nudges()).toEqual([NUDGE]);
    expect(t.episode()).toMatchObject({ state: "open", started_at: T, ended_at: null });
    await t.at(21); await t.at(39);
    expect(t.nudges().length).toBe(1);
    await t.at(40);
    expect(t.nudges()).toEqual([NUDGE, NUDGE]);
    expect(t.reqs("demo")).toEqual([]);
    await t.at(60);
    expect(t.reqs("demo").map(t.text)).toEqual([`idle: builder-u2 of demo has sat at its prompt on unit u2-sqlite-store-migrations-and for 60 min (turn ended ${hm(T)}) with only a background command running (\`${CMD}\`) and no PR, nudged 2 times with no new commit. Wake it, stop the command, release the unit, or close it.\n`]);
    await t.at(61); await t.at(120);
    expect(t.nudges().length).toBe(2);
    expect(t.reqs("demo").length).toBe(1);
    expect(t.stalls().map((p) => [p.step, p.cause, p.since, p.command])).toEqual([
      ["poked", "at-prompt", T, CMD], ["poked", "at-prompt", T, CMD], ["reported", "at-prompt", T, CMD]]);
    expect(t.pokes().some((a) => (a.payload as Row).text === QUIET_POKE_TEXT)).toBe(false);
  });

  test("the command is redacted and cut to 80 characters", async () => {
    const long = `until curl -s -H "Authorization: Bearer abcdefghijklmnop1234" http://x/ready; do sleep 5; done; echo ${"x".repeat(60)}`;
    const t = prompt([use("b", { command: long, run_in_background: true }), res("b", "Command running in background with ID: bz9")]);
    await t.at(20);
    const cmd = /running: `(.*?)`\. If it is stuck/.exec(t.nudges()[0])?.[1] ?? "";
    expect(cmd.length).toBe(80);
    expect(cmd.endsWith("…")).toBe(true);
    expect(cmd).not.toContain("abcdefghijklmnop1234");
  });

  test("no nudge or episode: CPU 40 %, a review running, an open PR, an open foreground call, prompt_wait_min 0, no CPU row", async () => {
    const cases: [string, () => ReturnType<typeof prompt>][] = [
      ["cpu", () => prompt(U4, 40)],
      ["review", () => { const t = prompt(); t.s.upsert("observed_reviews", { project: "fx", squad: "demo", slug: "u2-sqlite-store-migrations-and" }, { wt: B2, state: "reviewing", since: T, observed_at: T }); return t; }],
      ["pr", () => { const t = prompt(); t.s.db.run("UPDATE units SET pr = '#9' WHERE builder_wt = ?", [B2]); return t; }],
      ["foreground", () => prompt([...U4, use("c", { command: "sleep 600" })])],
      ["off", () => { const t = prompt(); t.s.upsert("config", { project: "fx", file: "limits.conf", key: "prompt_wait_min" }, { value: "0", observed_at: T }); return t; }],
      ["no procs row", () => prompt(U4, null)],
    ];
    for (const [name, make] of cases) {
      const t = make();
      for (const m of [20, 40, 60, 80]) await t.at(m);
      expect([name, t.nudges(), t.reqs("demo"), t.episode()]).toEqual([name, [], [], null]);
    }
  });

  test("no background task, nothing open: not at its prompt", async () => {
    const t = prompt([use("a"), res("a"), say("done")]);
    for (const m of [20, 40, 60]) await t.at(m);
    expect(t.nudges()).toEqual([]);
    expect(t.episode()).toBeNull();
  });

  test("the episode ends when the transcript moves, and again when the unit gets a PR or the Builder stops working", async () => {
    const t = prompt();
    await t.at(20);
    expect(t.episode()).toMatchObject({ state: "open", started_at: T });
    t.s.upsert("observed_transcripts", { path: t.path }, { mtime: T + 25 * MIN });
    await t.at(25);
    expect(t.episode()).toMatchObject({ state: "cleared", started_at: T, ended_at: T + 25 * MIN });
    await t.at(44);
    expect(t.episode()).toMatchObject({ state: "cleared" });
    await t.at(45);
    expect(t.episode()).toMatchObject({ state: "open", started_at: T + 25 * MIN, ended_at: null });
    t.s.db.run("UPDATE units SET pr = '#9' WHERE builder_wt = ?", [B2]);
    await t.at(46);
    expect(t.episode()).toMatchObject({ state: "cleared", ended_at: T + 46 * MIN });

    const u = prompt();
    await u.at(20);
    u.world.set(B2, { ...u.world.get(B2)!, state: "idle" });
    await u.at(21);
    expect(u.episode()).toMatchObject({ state: "cleared", ended_at: T + 21 * MIN });
  });

  test("no quiet poke while the episode is open, past long_step_min too, with the terminal quiet", async () => {
    const t = prompt();
    for (const m of [20, 40, 61, 75, 95]) await t.tick(T + m * MIN);
    expect(t.episode()).toMatchObject({ state: "open" });
    expect(t.nudges()).toEqual([NUDGE, NUDGE]);
  });

  function blobRig() {
    const t = prompt();
    const at = "2026-10-01T10:00:00.000Z";
    const call = { type: "tool_use", id: "b", name: "Bash", input: { command: CMD, run_in_background: true } };
    const result = { type: "tool_result", tool_use_id: "b", content: "Command running in background with ID: bz9" };
    const started = [JSON.stringify({ type: "assistant", timestamp: at, message: { role: "assistant", content: [call] } }),
      JSON.stringify({ type: "user", message: { role: "user", content: [result] } })];
    const blob = (role: string, x: Row) => JSON.stringify({ type: "api-request-blob", message: { role, content: [x] } });
    const read = (...lines: string[]) => { writeFileSync(t.path, lines.join("\n") + "\n"); return openCalls(t.s, B2); };
    return { at, call, result, started, blob, read };
  }

  test("openCalls: an api-request-blob line that repeats the call keeps the job's since", () => {
    const { at, call, result, started, blob, read } = blobRig();
    expect(read(...started, blob("assistant", call), blob("user", result))?.background.map((b) => b.since)).toEqual([Date.parse(at) / 1000]);
  });

  test("openCalls: an api-request-blob line that repeats the result does not reopen a finished job", () => {
    const { result, started, blob, read } = blobRig();
    const notice = JSON.stringify({ type: "queue-operation", content: "<task-notification><task-id>bz9</task-id><status>completed</status></task-notification>" });
    expect(read(...started, notice, blob("user", result))?.background.length).toBe(0);
  });

  test("openCalls: api-request-blob lines alone open nothing", () => {
    const { call, result, blob, read } = blobRig();
    const alone = read(blob("assistant", call), blob("user", result));
    expect([alone?.foreground, alone?.background.length]).toEqual([false, 0]);
    expect(read(blob("assistant", call))?.foreground).toBe(false);
  });

  test("openCalls: one parse gives the foreground call and the open background tasks; stepOpen and foregroundOpen keep their answers", () => {
    const t = prompt();
    expect(openCalls(t.s, B2)).toEqual({ foreground: false, background: [{ id: "btp4sj13h", command: CMD, description: "", since: null }], ended: false, endedAt: null });
    expect(stepOpen(t.s, B2)).toBe(true);
    expect(foregroundOpen(t.s, B2)).toBe(false);
    writeFileSync(t.path, [...U4, use("c")].join("\n") + "\n");
    expect(openCalls(t.s, B2)?.foreground).toBe(true);
    expect(foregroundOpen(t.s, B2)).toBe(true);
    writeFileSync(t.path, [use("a"), res("a")].join("\n") + "\n");
    expect([stepOpen(t.s, B2), foregroundOpen(t.s, B2)]).toEqual([false, false]);
    expect(openCalls(t.s, "nobody")).toBeNull();
    expect([stepOpen(t.s, "nobody"), foregroundOpen(t.s, "nobody")]).toEqual([false, null]);
  });
});
