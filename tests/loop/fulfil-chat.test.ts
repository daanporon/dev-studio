// fulfil-chat.test.ts — KTD5/KTD6 (board chat): a `chat` request is typed into the member's own agent
// terminal only once memberReady() holds, oldest first, never while paused; it fails after
// chat_queue_min with the last why; an accepted send is a `chat` delivery that is verified or
// escalated (never resent); a chat to a non-hub member leaves one crew-chat.md line and sends no mail.
// Against the fake Orca on a copy of tests/fixtures/loop/state, like poke-verify.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller, type Picker } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { fakeContract } from "../../bin/loop/fakes/contract.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { alertGone } from "../../bin/loop/reconcilers/alerts.ts";
import { pause, resume } from "../../bin/loop/pause/pause.ts";
import { chatJson } from "../../bin/board/board-data.ts";
import { deliver } from "../../bin/loop/fulfil/poke.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const LEAD = `${WS}/ds-dev-studio-lead-demo`;
const STUDIO = `${WS}/ds-fx-studio`;
const B = `${WS}/ds-dev-studio-builder-u1-spike-loop-as-coordinator-demo`;
const SAYS = "dev-studio board, the operator says: ";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzchat-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
const reconcilers = [(await import("../../bin/loop/reconcilers/send-fail.ts")).default as Reconciler, ...fulfillers];
const picked: Picker = async () => ({ agent: "claude", model: "opus", effort: null, account: "acct-b" });
function rig(s: Store, orca = new FakeOrca(), bgSlots?: number) {
  const act = new LoopActuator({ orca, pick: picked, fulfillers: fulfillers.filter((f) => f.kinds), bgSlots });
  const loop = new Loop(s, { observers: [], reconcilers }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async (at: number) => { const r = await loop.tick(at); await act.drain(); return r; };
  return { orca, tick };
}

// What the observer would write for a member sitting at an empty prompt, quiet since `at - 60`.
const idleAt = (s: Store, wt: string, at: number) =>
  s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", since: at - 60, last_output_at: at - 60, tail: "│ ❯ │\n", tail_at: at - 30, unread: 0, gone_at: null, observed_at: at });
const working = (s: Store, wt: string, at: number) =>
  s.upsert("observed_workers", { project: "fx", wt }, { state: "working", last_output_at: at, observed_at: at });
function chat(s: Store, text: string, member = B, at = T): number {
  const id = Number(s.request("chat", { text, via: "board" }, { project: "fx", squad: "demo", member }).row.id);
  s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [at, id]);
  return id;
}
const req = (s: Store, id: number) => s.get("requests", { id }) as Row;
const result = (s: Store, id: number) => JSON.parse(String(req(s, id).result ?? "null"));
const typed = (o: FakeOrca) => o.of("poke").map((c) => c.args[1]);
const crewLog = (s: Store) => { const f = join(s.root, "fx", "crew-chat.md"); return existsSync(f) ? readFileSync(f, "utf8") : ""; };
const alerts = (s: Store) => {
  const f = join(s.root, "fx", "alerts.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((x) => String(x.id).startsWith("loop-deliver")) : [];
};

describe("chat fulfiller", () => {
  test("a fake token is typed as written but no event holds it", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    const tok = "ghp_" + "a1B2c3D4e5F6g7H8i9J0".repeat(2);
    chat(s, `use ${tok} for it`);
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}use ${tok} for it`]);
    const ev = JSON.stringify(s.db.query("SELECT * FROM events").all());
    expect(ev).not.toContain(tok);
    expect(ev).toContain("[redacted]");
  });

  test("a ready member gets the prefixed line in its own terminal, once", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    const id = chat(s, "use the fixture, not the shell");
    await tick(T);
    expect(orca.of("poke").map((c) => c.args[0])).toEqual([B]);
    expect(typed(orca)).toEqual([`${SAYS}use the fixture, not the shell`]);
    expect(req(s, id).done_at).toBe(T);
    expect(result(s, id)).toMatchObject({ ok: true, state: "turn started", delivered: "started", delivery: null });
    await tick(T + 5);
    expect(orca.of("poke").length).toBe(1);
  });

  test("mid-turn it stays queued with the why, then is typed once the prompt is empty", async () => {
    const s = imported(), { orca, tick } = rig(s);
    working(s, B, T);
    const id = chat(s, "hold on");
    await tick(T);
    expect(req(s, id).done_at).toBeNull();
    expect(result(s, id)).toEqual({ state: "queued", why: "busy: working", since: T });
    // still mid-turn, Claude's working marker on the screen: the why changes, nothing typed
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "idle", last_output_at: T + 8, tail: "✢ Booping… (2s)\n│ ❯ │\n  ⏵⏵ bypass permissions on · esc to interrupt\n", tail_at: T + 9 });
    await tick(T + 10);
    expect(result(s, id)).toEqual({ state: "queued", why: "busy: working on screen", since: T });
    expect(orca.of("poke").length).toBe(0);
    idleAt(s, B, T + 120);
    await tick(T + 120);
    expect(typed(orca)).toEqual([`${SAYS}hold on`]);
    expect(req(s, id).done_at).toBe(T + 120);
  });

  test("output alone does not hold a chat to a Claude member; a Codex member keeps the quiet window", async () => {
    const s = imported(), { orca, tick } = rig(s);
    // the pane printed 5 s ago, the transcript is 5 min old, the screen read after the print is an empty prompt
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "idle", last_output_at: T - 5, tail: "│ ❯ │\n", tail_at: T - 2, unread: 0, gone_at: null, observed_at: T });
    s.upsert("observed_transcripts", { path: "/x/b.jsonl" }, { project: "fx", wt: B, mtime: T - 300, observed_at: T });
    s.db.run("UPDATE members SET agent = 'codex' WHERE project = 'fx' AND wt = ?", [B]);
    const id = chat(s, "codex waits");
    await tick(T);
    expect(result(s, id)).toEqual({ state: "queued", why: "busy: terminal output", since: T });
    s.db.run("UPDATE members SET agent = 'claude' WHERE project = 'fx' AND wt = ?", [B]);
    await tick(T + 1);
    expect(typed(orca)).toEqual([`${SAYS}codex waits`]);
  });

  test("a member Orca still reads working after an Esc is typed into once its screen and transcript agree (studio-hung-agent-broken U4)", async () => {
    const s = imported(), { orca, tick } = rig(s);
    const transcript = (turn: string) => s.upsert("observed_transcripts", { path: join(ROOT, "tests", "fixtures", "liveness", `${turn}.jsonl`) },
      { project: "fx", wt: B, mtime: T - 300, observed_at: T });
    // Orca `working` (Esc runs no Stop hook), quiet for a minute, an empty prompt read since, the turn still open
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "working", last_output_at: T - 60, tail: "│ ❯ │\n", tail_at: T - 30, unread: 0, gone_at: null, observed_at: T });
    transcript("open");
    const id = chat(s, "are you there?");
    await tick(T);
    expect(result(s, id)).toEqual({ state: "queued", why: "busy: working", since: T });
    // the newest transcript record is the Esc: the line goes in
    s.db.run("DELETE FROM observed_transcripts WHERE wt = ?", [B]);
    transcript("interrupted");
    await tick(T + 10);
    expect(typed(orca)).toEqual([`${SAYS}are you there?`]);
    expect(req(s, id).done_at).toBe(T + 10);
  });

  test("an accepted send is a chat delivery: verified once working, never resent", async () => {
    const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
    orca.pokes.set(B, [3]);
    idleAt(s, B, T);
    const id = chat(s, "ping");
    await tick(T);
    expect(result(s, id)).toMatchObject({ ok: true, state: "sent", delivered: "accepted" });
    const d = s.db.query("SELECT id, kind, state, request FROM deliveries").get() as Row;
    expect(d).toMatchObject({ kind: "chat", state: "accepted", request: id });
    expect(result(s, id).delivery).toBe(d.id);
    await tick(T + 5);
    expect(orca.of("poke").length).toBe(1);
    working(s, B, T + 10);
    await tick(T + 10);
    expect((s.db.query("SELECT state FROM deliveries").get() as Row).state).toBe("verified");
    expect(orca.of("poke").length).toBe(1);
  });

  test("an accepted send never taken is one alert after a minute, without a resend", async () => {
    const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
    orca.pokes.set(B, [3, 3]);
    idleAt(s, B, T - 100);
    chat(s, "ping");
    for (let t = T; t <= T + 70; t += 10) await tick(t);
    expect(orca.of("poke").length).toBe(1);
    expect((s.db.query("SELECT state FROM deliveries").get() as Row).state).toBe("escalated");
    expect(alerts(s).length).toBe(1);
  });

  describe("a usage limit holds the chat (role-limit-restart U3)", () => {
    const limited = (s: Store, until: number, state = "dialog") =>
      s.upsert("episodes", { project: "fx", subject: B, kind: "limited" }, { squad: "demo", started_at: T - 60, ended_at: until, count: 1, state, episode_key: "claude/acct-a|limit", source: "loop", observed_at: T });
    const hhmm = (at: number) => { const d = new Date(at * 1000); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

    test("is queued with the reset in its why and not typed", async () => {
      const s = imported(), { orca, tick } = rig(s);
      idleAt(s, B, T); limited(s, T + 3600);
      const id = chat(s, "carry on");
      await tick(T);
      expect(result(s, id)).toEqual({ state: "queued", why: `waiting for the usage limit (resets ${hhmm(T + 3600)})` });
      expect(typed(orca)).toEqual([]);
    });

    test("stays queued past chat_queue_min while the limit holds, then is typed after it ends with a fresh clock", async () => {
      const s = imported(), { orca, tick } = rig(s);
      limited(s, T + 3 * 3600, "weekly");
      const id = chat(s, "carry on");
      idleAt(s, B, T); await tick(T);
      idleAt(s, B, T + 3000); await tick(T + 3000);
      expect(req(s, id).done_at).toBeNull();
      expect(result(s, id).why).toContain("waiting for the usage limit");
      // limit_cleared: the episode closes. A busy member then waits chat_queue_min from now, not from the first tick.
      s.upsert("episodes", { project: "fx", subject: B, kind: "limited" }, { state: "closed" });
      working(s, B, T + 4 * 3600); await tick(T + 4 * 3600);
      expect(result(s, id)).toMatchObject({ state: "queued", since: T + 4 * 3600 });
      expect(req(s, id).done_at).toBeNull();
      idleAt(s, B, T + 4 * 3600 + 120); await tick(T + 4 * 3600 + 120);
      expect(typed(orca).length).toBe(1);
      expect(req(s, id).done_at).not.toBeNull();
    });

    test("a member moved to another account (episode closed) gets it at once", async () => {
      const s = imported(), { orca, tick } = rig(s);
      limited(s, T + 3600); s.upsert("episodes", { project: "fx", subject: B, kind: "limited" }, { state: "closed" });
      idleAt(s, B, T);
      chat(s, "hello");
      await tick(T);
      expect(typed(orca).length).toBe(1);
    });

    test("pool and credits episodes keep the ready check's path", async () => {
      for (const state of ["pool", "credits"]) {
        const s = imported(), { orca, tick } = rig(s);
        limited(s, T + 3600, state); idleAt(s, B, T);
        chat(s, "hello");
        await tick(T);
        expect(typed(orca).length).toBe(1);
      }
    });
  });

  test("never ready: fails after chat_queue_min with the last why", async () => {
    const s = imported(), { orca, tick } = rig(s);
    working(s, B, T);
    const id = chat(s, "are you there");
    await tick(T);
    await tick(T + 29 * 60);
    expect(req(s, id).done_at).toBeNull();
    await tick(T + 30 * 60);
    expect(req(s, id).done_at).not.toBeNull();
    expect(result(s, id)).toMatchObject({ ok: false });
    expect(result(s, id).error).toContain("never ready: busy: working");
    expect(orca.of("poke").length).toBe(0);
  });

  test("queued chats to one member are typed together, each done with the same state", async () => {
    const s = imported(), { orca, tick } = rig(s);
    working(s, B, T);
    const one = chat(s, "first"), two = chat(s, "second");
    await tick(T);
    expect(result(s, one)).toEqual({ state: "queued", why: "busy: working", since: T });
    expect(result(s, two)).toEqual({ state: "queued", why: "goes with the earlier message" });
    idleAt(s, B, T + 200);
    await tick(T + 200);
    expect(typed(orca)).toEqual([`${SAYS}first\n\nsecond`]);
    expect([req(s, one).done_at, req(s, two).done_at]).toEqual([T + 200, T + 200]);
    expect(result(s, one)).toEqual({ ok: true, state: "turn started", delivered: "started", delivery: null, batch: [one, two] });
    expect(result(s, two)).toEqual({ ok: true, state: "turn started", delivered: "started", delivery: null, with: one });
    expect(crewLog(s).trim().split("\n").map((l) => l.replace(/^.*: /, ""))).toEqual(["first", "second"]);
  });

  test("three queued chats all go in one batch", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    const ids = [chat(s, "a"), chat(s, "b"), chat(s, "c")];
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}a\n\nb\n\nc`]);
    expect(result(s, ids[0]).batch).toEqual(ids);
  });

  test("a loop message filed between two chats is not jumped", async () => {
    const s = imported(), { orca, tick } = rig(s);
    working(s, B, T);
    const one = chat(s, "first");
    s.request("poke", { text: "loop says" }, { project: "fx", squad: "demo", member: B });
    const two = chat(s, "second");
    await tick(T);
    expect(result(s, two)).toEqual({ state: "queued", why: "an earlier message waits" });
    s.db.run("UPDATE requests SET done_at = NULL WHERE kind = 'poke'");   // still waiting when the member is next ready
    idleAt(s, B, T + 200);
    await tick(T + 200);
    expect(typed(orca).filter((l) => String(l).startsWith(SAYS))).toEqual([`${SAYS}first`]);
    expect(result(s, one).batch).toBeUndefined();
    expect(req(s, two).done_at).toBeNull();
  });

  test("the batch stops before a chat that would pass 2000 characters", async () => {
    const s = imported(), { orca, tick } = rig(s);
    working(s, B, T);
    chat(s, "x".repeat(1500));
    const two = chat(s, "y".repeat(600)), three = chat(s, "short");
    await tick(T);
    expect(result(s, two).why).toBe("an earlier message waits");
    expect(result(s, three).why).toBe("an earlier message waits");
    idleAt(s, B, T + 200);
    await tick(T + 200);
    expect(typed(orca)).toEqual([`${SAYS}${"x".repeat(1500)}`]);
    idleAt(s, B, T + 400);
    await tick(T + 400);
    expect(typed(orca)[1]).toBe(`${SAYS}${"y".repeat(600)}\n\nshort`);
  });

  test("a paused member's chat stays queued and is never typed", async () => {
    const s = imported(), { orca, tick } = rig(s);
    pause(s, { scope: "squad", project: "fx", squad: "demo" }, {}, T - 10);
    idleAt(s, B, T);
    const id = chat(s, "while paused");
    await tick(T);
    await tick(T + 60);
    expect(orca.of("poke").length).toBe(0);
    expect(req(s, id).done_at).toBeNull();
    expect(result(s, id)).toEqual({ state: "queued", why: "paused" });
  });

  test("time spent paused does not count toward chat_queue_min", async () => {
    const s = imported(), { orca, tick } = rig(s);
    pause(s, { scope: "squad", project: "fx", squad: "demo" }, {}, T - 10);
    const id = chat(s, "after the pause");
    await tick(T);
    resume(s, { scope: "squad", project: "fx", squad: "demo" }, T + 40 * 60);
    working(s, B, T + 40 * 60);
    await tick(T + 40 * 60 + 5);
    expect(req(s, id).done_at).toBeNull();
    expect(result(s, id)).toEqual({ state: "queued", why: "busy: working", since: T + 40 * 60 + 5 });
    idleAt(s, B, T + 41 * 60);
    await tick(T + 41 * 60);
    expect(typed(orca)).toEqual([`${SAYS}after the pause`]);
  });

  test("a Studio chat goes to its adopted handle only, behind studioReady", async () => {
    const s = imported(), { orca, tick } = rig(s);
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND key LIKE 'file:fx/_studio/%'", [T]);
    s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { role: "studio", suffix: "", agent: "claude", handle: "term_s1", status: "running", observed_at: T, updated_at: T });
    const term = (lastOut: number, tail = "│ ❯ │\n") => s.upsert("observed_terminals", { project: "fx", handle: "term_s1" },
      { wt: STUDIO, title: "claude", tail, tail_at: lastOut + 5, doc: JSON.stringify({ agent: true, identity: "claude", last_output_at: lastOut, unread: 0 }), observed_at: T, gone_at: null });
    term(T - 10, "│ ❯ │\n  ⏵⏵ bypass permissions on · esc to interrupt\n");
    const id = Number(s.request("chat", { text: "morning", via: "board" }, { project: "fx", squad: "_studio", member: STUDIO }).row.id);
    s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [T, id]);
    await tick(T);
    expect(result(s, id)).toEqual({ state: "queued", why: "busy: working on screen", since: T });
    expect(orca.of("poke-terminal").length).toBe(0);
    // the turn ended and the pane printed again 5 s ago: screen noise alone does not hold a Claude Studio
    term(T + 5);
    await tick(T + 10);
    expect(orca.of("poke-terminal").map((c) => c.args)).toEqual([["term_s1", `${SAYS}morning`]]);
    expect(orca.of("poke").length).toBe(0);
    expect(result(s, id)).toMatchObject({ ok: true, state: "sent" });
    expect(crewLog(s)).toBe("");
  });

  test("a Studio at its usage limit holds the chat with the reset time, and types it once the episode ends", async () => {
    const s = imported(), { orca, tick } = rig(s);
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND key LIKE 'file:fx/_studio/%'", [T]);
    s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { role: "studio", suffix: "", agent: "claude", handle: "term_s1", status: "running", observed_at: T, updated_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: "term_s1" },
      { wt: STUDIO, title: "claude", tail: "│ ❯ │\n", tail_at: T - 20, doc: JSON.stringify({ agent: true, identity: "claude", last_output_at: T - 30, unread: 0 }), observed_at: T, gone_at: null });
    const key = { project: "fx", subject: STUDIO, kind: "limited" };
    s.upsert("episodes", key, { squad: "_studio", started_at: T - 60, ended_at: T + 3600, count: 1, state: "dialog", episode_key: "claude/acct-a|limit", source: "loop", observed_at: T });
    const id = Number(s.request("chat", { text: "morning", via: "board" }, { project: "fx", squad: "_studio", member: STUDIO }).row.id);
    s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [T, id]);
    const d = new Date((T + 3600) * 1000), hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    await tick(T);
    expect(result(s, id)).toEqual({ state: "queued", why: `waiting for the usage limit (resets ${hhmm})` });
    expect(orca.of("poke-terminal").length).toBe(0);
    s.upsert("episodes", key, { state: "closed" });
    await tick(T + 10);
    expect(orca.of("poke-terminal").map((c) => c.args)).toEqual([["term_s1", `${SAYS}morning`]]);
  });

  test("a chat is typed after an ended turn while subagents still write the transcript, member and Studio", async () => {
    const s = imported(), { orca, tick } = rig(s);
    // ended-bookkeeping.jsonl: the turn ended at T-60; the mtime is inside chat_quiet_s.
    const path = join(ROOT, "tests", "fixtures", "liveness", "ended-bookkeeping.jsonl");
    const writing = (wt: string) => s.upsert("observed_transcripts", { path }, { project: "fx", wt, mtime: T - 2, entrypoint: "cli", observed_at: T });
    idleAt(s, B, T);
    writing(B);
    chat(s, "still there?");
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}still there?`]);
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND key LIKE 'file:fx/_studio/%'", [T]);
    s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { role: "studio", suffix: "", agent: "claude", handle: "term_s1", status: "running", observed_at: T, updated_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: "term_s1" },
      { wt: STUDIO, title: "claude", tail: "│ ❯ │\n", tail_at: T - 20, doc: JSON.stringify({ agent: true, identity: "claude", last_output_at: T - 30, unread: 0 }), observed_at: T, gone_at: null });
    writing(STUDIO);
    s.request("chat", { text: "morning", via: "board" }, { project: "fx", squad: "_studio", member: STUDIO });
    await tick(T + 1);
    expect(orca.of("poke-terminal").map((c) => c.args)).toEqual([["term_s1", `${SAYS}morning`]]);
  });

  test("queued Studio chats are typed together too", async () => {
    const s = imported(), { orca, tick } = rig(s);
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND key LIKE 'file:fx/_studio/%'", [T]);
    s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { role: "studio", suffix: "", agent: "claude", handle: "term_s1", status: "running", observed_at: T, updated_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: "term_s1" },
      { wt: STUDIO, title: "claude", tail: "│ ❯ │\n", tail_at: T - 20, doc: JSON.stringify({ agent: true, identity: "claude", last_output_at: T - 30, unread: 0 }), observed_at: T, gone_at: null });
    const [one, two] = ["morning", "and the PRs?"].map((text) => Number(s.request("chat", { text, via: "board" }, { project: "fx", squad: "_studio", member: STUDIO }).row.id));
    await tick(T);
    expect(orca.of("poke-terminal").map((c) => c.args)).toEqual([["term_s1", `${SAYS}morning\n\nand the PRs?`]]);
    expect(result(s, one)).toEqual({ ok: true, state: "sent", delivered: "sent", batch: [one, two] });
    expect(result(s, two)).toEqual({ ok: true, state: "sent", delivered: "sent", with: one });
  });

  // A Studio seated and quiet for 10 s, its next poke-terminal calls refused with code 75 `activity: paused`.
  function studioFailing(refusals: number) {
    const s = imported(), { orca, tick } = rig(s);
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND key LIKE 'file:fx/_studio/%'", [T]);
    s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { role: "studio", suffix: "", agent: "claude", handle: "term_s1", status: "running", observed_at: T, updated_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: "term_s1" },
      { wt: STUDIO, title: "claude", tail: "│ ❯ │\n", tail_at: T - 20, doc: JSON.stringify({ agent: true, identity: "claude", last_output_at: T - 30, unread: 0 }), observed_at: T, gone_at: null });
    for (let i = 0; i < refusals; i++) orca.fail("poke-terminal", { code: 75, out: "", err: "activity: paused" });
    const id = Number(s.request("chat", { text: "morning", via: "board" }, { project: "fx", squad: "_studio", member: STUDIO }).row.id);
    s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [T, id]);
    return { s, orca, tick, id };
  }
  const cards = (s: Store) => {
    const f = join(s.root, "fx", "alerts.json");
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((x) => String(x.id).startsWith("sweep-send-fail")) : [];
  };

  test("a Studio chat quiet for 10 s is typed; a refused send shows why and flags failing", async () => {
    const { s, orca, tick, id } = studioFailing(1);
    await tick(T);
    expect(req(s, id).done_at).toBeNull();
    expect(result(s, id)).toEqual({ state: "queued", why: "send failed: activity: paused", failing: true, failed_since: T, retry_at: T + 30 });
    expect(orca.of("poke-terminal").length).toBe(1);
  });

  test("the third failed send in a row raises one card, and a send that works clears it", async () => {
    const { s, orca, tick, id } = studioFailing(3);
    const H = 60;
    await tick(T); await tick(T + H);
    expect(cards(s).length).toBe(0);
    await tick(T + 2 * H);                       // the third refusal ends the tick; the reconciler sees it next tick
    await tick(T + 2 * H + 10);
    expect(cards(s).length).toBe(1);
    expect(String(cards(s)[0].title)).toBe("Can't type into _studio: activity: paused");
    expect(result(s, id)).toEqual({ state: "queued", why: "send failed: activity: paused", failing: true, failed_since: T, retry_at: T + 2 * H + 30 });
    await tick(T + 2 * H + 20);
    expect(cards(s).length).toBe(1);
    expect(alertGone(s, "fx", cards(s)[0], T + 2 * H + 20)).toBe(false);
    await tick(T + 3 * H);                       // the refusals are used up: this send works
    expect(orca.of("poke-terminal").length).toBe(4);
    expect(result(s, id)).toMatchObject({ ok: true, state: "sent" });
    expect(alertGone(s, "fx", cards(s)[0], T + 3 * H)).toBe("typing into the member works again");   // the alerts reconciler then removes it
  });

  test("a member whose driver says failed is queued as send failed, failing", async () => {
    const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
    orca.pokes.set(B, [1]);
    idleAt(s, B, T);
    const id = chat(s, "ping");
    await tick(T);
    expect(result(s, id)).toEqual({ state: "queued", why: "send failed: terminal send failed", failing: true, failed_since: T, retry_at: T + 30 });
  });

  // A failed send (board-chat retry): the cause is kept, the next try is 30 s later, Send now brings it forward.
  const refuse = (orca: FakeOrca, why: string, times = 1) => { for (let i = 0; i < times; i++) orca.fail("poke", { code: 1, out: "", err: `orca adapter: poke: terminal send failed for ${B}: ${why}` }); };
  function failingRig(why: string, times = 1) {
    const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
    refuse(orca, why, times);
    idleAt(s, B, T);
    return { s, orca, tick, id: chat(s, "first") };
  }

  test("a failed send is tried again after 30 s, and its cause reaches the result", async () => {
    const { s, orca, tick, id } = failingRig("runtime_error: pty write failed");
    await tick(T);
    expect(result(s, id)).toMatchObject({ why: "send failed: terminal send failed: runtime_error: pty write failed", retry_at: T + 30 });
    await tick(T + 10);
    expect(orca.of("poke").length).toBe(1);
    await tick(T + 30);
    expect(orca.of("poke").length).toBe(2);
    expect(result(s, id)).toMatchObject({ ok: true });
  });

  test("Send all now on a later chat tries the failing one at once, and both are typed", async () => {
    const { s, orca, tick, id } = failingRig("runtime_error: pty write failed");
    await tick(T);
    const two = chat(s, "second", B, T + 2);
    await tick(T + 3);
    s.request("chat-now", { chat: two }, { project: "fx", squad: "demo", member: B });
    await tick(T + 5);
    expect(typed(orca).at(-1)).toBe(`${SAYS}first\n\nsecond`);
    expect(req(s, id).done_at).toBe(T + 5);
    expect(req(s, two).done_at).toBe(T + 5);
  });

  test("a send still failing after chat_queue_min fails with its cause, and the next chat is typed", async () => {
    const { s, orca, tick, id } = failingRig("runtime_error: gone", 2);
    await tick(T);
    const two = chat(s, "second", B, T + 2);
    idleAt(s, B, T + 1800);
    await tick(T + 1800);
    expect(result(s, id)).toEqual({ ok: false, error: "never sent: terminal send failed: runtime_error: gone" });
    await tick(T + 1801);
    expect(typed(orca).at(-1)).toBe(`${SAYS}second`);
    expect(req(s, two).done_at).toBe(T + 1801);
  });

  test("a long busy wait does not count toward the failing clock", async () => {
    const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
    working(s, B, T);
    const id = chat(s, "first");
    await tick(T);
    refuse(orca, "runtime_error: gone");
    idleAt(s, B, T + 1740);
    await tick(T + 1740);
    expect(req(s, id).done_at).toBeNull();
    expect(result(s, id)).toMatchObject({ failing: true, since: T, failed_since: T + 1740 });
  });

  test("terminal_not_found (fixable) also gets the 30 s try", async () => {
    const { s, tick, id } = failingRig("terminal_not_found: no terminal");
    await tick(T);
    expect(result(s, id).retry_at).toBe(T + 30);
    expect(s.db.query("SELECT next_at FROM episodes WHERE kind = 'action:chat'").get()).toEqual({ next_at: T + 30 });
  });

  test("a permanent cause keeps the refusal path: no 30 s try", async () => {
    const { s, orca, tick, id } = failingRig("recorded terminal no longer resolves");
    await tick(T);
    expect(result(s, id).ok).toBe(false);
    expect(result(s, id).error).toContain("not sent: terminal send failed: recorded terminal no longer resolves");
    await tick(T + 30);
    expect(orca.of("poke").length).toBe(1);
  });

  test("a builder chat leaves one crew-chat line and no mail; a Lead chat leaves none", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    idleAt(s, LEAD, T);
    chat(s, "to the builder");
    chat(s, "to the lead", LEAD);
    await tick(T);
    expect(orca.of("poke").length).toBe(2);
    const lines = crewLog(s).split("\n").filter(Boolean);
    expect(lines).toEqual([`- 2027-01-15T08:00:00Z operator → demo/builder-u1-spike-loop-as-coordinator: to the builder`]);
    expect(orca.calls.filter((c) => /^(send|reply|ask|inbox)/.test(c.op)).length).toBe(0);
  });

  test("the store refuses a chat without text", () => {
    const s = imported();
    expect(() => s.requestAny("chat", { via: "board" }, { project: "fx", squad: "demo", member: B })).toThrow(/payload\.text/);
    expect(s.db.query("SELECT COUNT(*) AS n FROM requests WHERE kind = 'chat'").get()).toEqual({ n: 0 });
  });

  test("U19: a multi-line chat is typed whole in one poke, the crew line flattened; another control character fails", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    const id = chat(s, "two\nlines\n\tindented");
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}two\nlines\n\tindented`]);
    expect(result(s, id)).toMatchObject({ ok: true });
    expect(crewLog(s)).toContain("operator → demo/builder-u1-spike-loop-as-coordinator: two ↵ lines ↵ indented\n");
    const bad = chat(s, "bell\u0007", B, T + 1);
    await tick(T + 2);
    expect(typed(orca)).toHaveLength(1);
    expect(result(s, bad)).toMatchObject({ ok: false });
  });

  // chat-multiline-send-fails U2: one count rule (code points of the trimmed text) and an error that names its rule.
  test("U2: a ~400-character message with blank lines is typed whole in one poke, line breaks kept", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    const text = Array.from({ length: 4 }, (_, i) => `paragraph ${i + 1}: ` + "word ".repeat(18).trim()).join("\n\n");
    expect(text.length).toBeGreaterThan(380);
    const id = chat(s, text);
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}${text}`]);
    expect(result(s, id)).toMatchObject({ ok: true });
  });

  test("U2: 2000 characters pass, 2001 fail naming 2001, an emoji counts one, a bell names its line", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    const ok = chat(s, "x".repeat(2000));
    await tick(T);
    expect(result(s, ok)).toMatchObject({ ok: true });
    idleAt(s, B, T + 100);
    const emoji = chat(s, "😀".repeat(2000), B, T + 100);
    await tick(T + 101);
    expect(result(s, emoji)).toMatchObject({ ok: true });
    idleAt(s, B, T + 200);
    const over = chat(s, "x".repeat(2001), B, T + 200);
    await tick(T + 201);
    expect(result(s, over)).toEqual({ ok: false, error: "a chat is at most 2000 characters; this one has 2001" });
    const bell = chat(s, "ok\nfine\nbe\u0007ll", B, T + 202);
    await tick(T + 203);
    expect(result(s, bell)).toEqual({ ok: false, error: "a chat may hold line breaks and tabs, but no other control character (line 3)" });
    expect(typed(orca)).toHaveLength(2);
  });
});

// U19: the board's key strip. A `keys` request {keys, via: "board"} presses named keys with no Enter added,
// through the member's driver (the adapter's `keys` by worktree) or the Studio's adopted handle, even while
// the member works; a stale press or a gone terminal fails at once, never retried; a paused member's waits.
describe("board keys", () => {
  function press(s: Store, keys: string[], member = B, at = T, squad = "demo"): number {
    const id = Number(s.request("keys", { keys, via: "board" }, { project: "fx", squad, member }).row.id);
    s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [at, id]);
    return id;
  }

  test("Escape reaches a working member at once as its byte, with no Enter", async () => {
    const s = imported(), { orca, tick } = rig(s);
    working(s, B, T);
    const id = press(s, ["Escape"]);
    await tick(T);
    expect(orca.of("keys").map((c) => c.args)).toEqual([[B, "\x1b"]]);
    expect(result(s, id)).toEqual({ ok: true, state: "sent", keys: ["Escape"] });
    expect(req(s, id).done_at).toBe(T);
  });

  test("arrows and a digit pick in a menu, in order, in one send", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    press(s, ["Down", "Down", "Enter"]);
    await tick(T);
    press(s, ["2"], B, T + 1);
    await tick(T + 1);
    expect(orca.of("keys").map((c) => c.args[1])).toEqual(["\x1b[B\x1b[B\r", "2"]);
  });

  test("a press filed over a minute ago or to a gone terminal fails; one to a paused member waits and goes stale; nothing is pressed", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    const stale = press(s, ["Escape"], B, T - 61);
    await tick(T);
    expect(result(s, stale)).toEqual({ ok: false, error: "not pressed: filed 61 s ago" });
    pause(s, { scope: "squad", project: "fx", squad: "demo" }, {}, T);
    const held = press(s, ["Escape"], B, T + 1);
    await tick(T + 1);
    expect(req(s, held).done_at).toBeNull();
    resume(s, { scope: "squad", project: "fx", squad: "demo" }, T + 2);
    await tick(T + 70);
    expect(result(s, held)).toEqual({ ok: false, error: "not pressed: filed 69 s ago" });
    s.upsert("observed_workers", { project: "fx", wt: B }, { gone_at: T + 70 });
    const gone = press(s, ["Escape"], B, T + 71);
    await tick(T + 71);
    expect(result(s, gone)).toEqual({ ok: false, error: "no live terminal" });
    expect(orca.of("keys")).toHaveLength(0);
  });

  test("a refused press fails once with the adapter's error and is not pressed again", async () => {
    const s = imported(), { orca, tick } = rig(s);
    working(s, B, T);
    orca.fail("keys", { code: 1, out: "", err: "no such terminal" });
    const id = press(s, ["Escape"]);
    await tick(T);
    await tick(T + 5);
    expect(orca.of("keys")).toHaveLength(1);
    expect(result(s, id)).toMatchObject({ ok: false });
    expect(String(result(s, id).error)).toContain("no such terminal");
  });

  test("Clear (a draft) presses C-c only while that text is still at the prompt of an idle member", async () => {
    const s = imported(), { orca, tick } = rig(s);
    const clear = async (at: number, draft: string) => {
      const id = Number(s.request("keys", { keys: ["C-c"], via: "board", draft }, { project: "fx", squad: "demo", member: B }).row.id);
      s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [at, id]);
      await tick(at);
      return result(s, id);
    };
    const at = (t: number, tail: string) => { idleAt(s, B, t); s.upsert("observed_workers", { project: "fx", wt: B }, { tail }); };
    at(T, "│ ❯ something else │\n");
    expect(await clear(T, "half typed")).toEqual({ ok: false, error: "not cleared: the text at the prompt changed" });
    at(T + 1, "│ ❯ │\n");
    expect(await clear(T + 1, "half typed")).toEqual({ ok: false, error: "not cleared: the prompt is empty" });
    at(T + 2, "│ ❯ half typed │\n");
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "working" });
    expect(await clear(T + 2, "half typed")).toEqual({ ok: false, error: "not cleared: busy: working" });
    expect(orca.of("keys")).toHaveLength(0);
    at(T + 3, "│ ❯ half typed │\n");
    expect(await clear(T + 3, "half typed")).toMatchObject({ ok: true, state: "sent" });
    // The stored screen is still the one the first Clear was pressed on.
    expect(await clear(T + 4, "half typed")).toEqual({ ok: false, error: "not cleared: the screen was not read since the last Clear" });
    expect(orca.of("keys").map((c) => c.args)).toEqual([[B, "\x03"]]);
  });

  test("the Studio's keys go to its adopted handle, also while it works", async () => {
    const s = imported(), { orca, tick } = rig(s);
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND key LIKE 'file:fx/_studio/%'", [T]);
    s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { role: "studio", suffix: "", agent: "claude", handle: "term_s1", status: "running", observed_at: T, updated_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: "term_s1" }, { wt: STUDIO, title: "claude", tail: "│ ❯ │\n  esc to interrupt\n", tail_at: T,
      doc: JSON.stringify({ agent: true, identity: "claude", last_output_at: T, unread: 0 }), observed_at: T, gone_at: null });
    const id = press(s, ["Escape"], STUDIO, T, "_studio");
    await tick(T);
    expect(orca.of("keys").map((c) => c.args)).toEqual([["term_s1", "\x1b"]]);
    expect(result(s, id)).toMatchObject({ ok: true, state: "sent" });
  });
});

describe("chat with images", () => {
  const N1 = "0123456789abcdef.png", N2 = "fedcba9876543210.jpg";
  const put = (s: Store, ...names: string[]) => {
    const dir = join(s.root, "fx", "chat-files", "demo");
    mkdirSync(dir, { recursive: true });
    for (const n of names) writeFileSync(join(dir, n), "x");
    return (n: string) => join(dir, n);
  };
  const withFiles = (s: Store, text: string, files: string[]) => {
    const id = Number(s.request("chat", { text, via: "board", files }, { project: "fx", squad: "demo", member: B }).row.id);
    s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [T, id]);
    return id;
  };
  const MARK = "[images attached; open each with your file-reading tool: ";

  test("one and two files end the line with their absolute paths", async () => {
    const s = imported(), { orca, tick } = rig(s), p = put(s, N1, N2);
    idleAt(s, B, T);
    withFiles(s, "look", [N1]);
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}look ${MARK}${p(N1)}]`]);
    const id2 = withFiles(s, "both", [N1, N2]);
    idleAt(s, B, T + 60);
    await tick(T + 60);
    expect(typed(orca)[1]).toBe(`${SAYS}both ${MARK}${p(N1)}, ${p(N2)}]`);
    expect(req(s, id2).done_at).not.toBeNull();
    expect(crewLog(s)).toContain("(+2 images)");
  });

  test("an image-only request types the line with no text", async () => {
    const s = imported(), { orca, tick } = rig(s), p = put(s, N1);
    idleAt(s, B, T);
    withFiles(s, "", [N1]);
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}${MARK}${p(N1)}]`]);
  });

  test("a file gone, a bad name and more than 4 fail with the reason and type nothing", async () => {
    const s = imported(), { orca, tick } = rig(s);
    put(s, N1);
    idleAt(s, B, T);
    const gone = withFiles(s, "x", [N2]);
    await tick(T);
    expect(result(s, gone)).toMatchObject({ ok: false });
    expect(String(result(s, gone).error)).toContain(`image ${N2} was removed before it was sent`);
    const bad = withFiles(s, "x", ["../../x.png"]);
    await tick(T + 1);
    expect(result(s, bad).ok).toBe(false);
    const many = withFiles(s, "x", [N1, N1, N1, N1, N1]);
    await tick(T + 2);
    expect(String(result(s, many).error)).toContain("at most 4");
    expect(typed(orca)).toEqual([]);
  });

  // markdown-file-upload-support U1 (D6): text files and PDFs follow the images under their own mark.
  const FMARK = "[files attached; read each with your file-reading tool: ";
  const M1 = "1111111111111111-spec.md", P1 = "2222222222222222.pdf";
  test("two files and an image type the images mark, then the files mark", async () => {
    const s = imported(), { orca, tick } = rig(s), p = put(s, N1, M1, P1);
    idleAt(s, B, T);
    withFiles(s, "read these", [M1, N1, P1]);
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}read these ${MARK}${p(N1)}] ${FMARK}${p(M1)}, ${p(P1)}]`]);
    expect(crewLog(s)).toContain("(+1 image) (+2 files)");
  });

  test("a files-only request types the files mark alone; a gone file says file", async () => {
    const s = imported(), { orca, tick } = rig(s), p = put(s, M1);
    idleAt(s, B, T);
    withFiles(s, "", [M1]);
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}${FMARK}${p(M1)}]`]);
    const gone = withFiles(s, "x", [P1]);
    idleAt(s, B, T + 60);
    await tick(T + 60);
    expect(String(result(s, gone).error)).toContain(`file ${P1} was removed before it was sent`);
  });

  test("a batch carries every chat's files in one suffix and stops before more than 4 or a missing one", async () => {
    const s = imported(), { orca, tick } = rig(s), p = put(s, N1, N2, M1);
    working(s, B, T);
    withFiles(s, "a", [M1, N1]);
    withFiles(s, "", [N2]);
    const over = withFiles(s, "c", [N1, N2]);
    await tick(T);
    expect(result(s, over).why).toBe("an earlier message waits");
    idleAt(s, B, T + 100);
    await tick(T + 100);
    expect(typed(orca)).toEqual([`${SAYS}a ${MARK}${p(N1)}, ${p(N2)}] ${FMARK}${p(M1)}]`]);
    expect(req(s, over).done_at).toBeNull();
    const gone = withFiles(s, "d", [P1]);
    idleAt(s, B, T + 200);
    await tick(T + 200);
    expect(typed(orca)[1]).toBe(`${SAYS}c ${MARK}${p(N1)}, ${p(N2)}]`);
    expect(req(s, gone).done_at).toBeNull();
  });

  // studio-chat-queued-busy U4: Cancel and Send now.
  const control = (s: Store, kind: "chat-cancel" | "chat-now", chatId: number) =>
    Number(s.request(kind, { chat: chatId }, { project: "fx", squad: "demo", member: B }).row.id);

  test("Cancel finishes a waiting chat as cancelled and types nothing; an already typed one is left", async () => {
    const s = imported(), { orca, tick } = rig(s);
    working(s, B, T);
    const id = chat(s, "never mind");
    await tick(T);
    const c = control(s, "chat-cancel", id);
    await tick(T + 1);
    expect(req(s, id).done_at).not.toBeNull();
    expect(result(s, id)).toEqual({ ok: false, state: "cancelled" });
    expect(result(s, c)).toMatchObject({ ok: true, state: "cancelled" });
    idleAt(s, B, T + 100);
    await tick(T + 100);
    expect(typed(orca)).toEqual([]);
    // a typed chat: the control does nothing to it
    const t = chat(s, "typed", B, T + 100);
    await tick(T + 101);
    expect(typed(orca)).toEqual([`${SAYS}typed`]);
    const c2 = control(s, "chat-cancel", t);
    await tick(T + 102);
    expect(result(s, t)).toMatchObject({ ok: true, state: "turn started" });
    expect(result(s, c2)).toMatchObject({ state: "already done" });
  });

  test("Cancel while a batch is being typed answers already done and leaves the chats to finish as sent", async () => {
    const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
    idleAt(s, B, T);
    const one = chat(s, "first"), two = chat(s, "second");
    const run = orca.run.bind(orca);
    let cancel = 0;
    orca.run = async (op, args, via) => {
      if (op === "poke") {
        cancel = control(s, "chat-cancel", two);
        const a = { project: "fx", squad: "demo", member: B, kind: "chat-cancel", payload: { chat: two, request: cancel } };
        await fulfillers.find((f) => f.name === "chat")!.exec!(a as never, { store: s, now: T } as never);
      }
      return run(op, args, via);
    };
    await tick(T);
    expect(result(s, cancel)).toMatchObject({ ok: true, state: "already done" });
    expect(result(s, two)).toMatchObject({ ok: true, state: "turn started", with: one });
  });

  test("U2: Dismiss marks a failed or cancelled send dismissed and leaves a queued or sent one alone", async () => {
    const s = imported(), { tick } = rig(s);
    working(s, B, T);
    const failed = chat(s, "x".repeat(2001));
    await tick(T);
    const queued = chat(s, "waiting", B, T + 1);
    await tick(T + 1);
    const dismiss = (id: number) => Number(s.request("chat-dismiss", { chat: id }, { project: "fx", squad: "demo", member: B }).row.id);
    expect(req(s, queued).done_at).toBeNull();
    const dq = dismiss(queued), df = dismiss(failed);
    await tick(T + 2);
    expect(result(s, failed)).toMatchObject({ ok: false, dismissed_at: T + 2 });
    expect(result(s, df)).toMatchObject({ ok: true, state: "dismissed" });
    expect(result(s, dq)).toMatchObject({ ok: false });   // a still-queued send is not dismissable (it has Cancel)
    expect(result(s, queued)).not.toHaveProperty("dismissed_at");
  });

  test("Send now skips the quiet window only: a transcript written 6 s ago holds a plain chat, not a `now` one", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    s.upsert("observed_transcripts", { path: "/x/b.jsonl" }, { project: "fx", wt: B, mtime: T - 6, observed_at: T });
    const plain = chat(s, "plain");
    await tick(T);
    expect(result(s, plain)).toMatchObject({ state: "queued", why: "busy: transcript" });
    expect(typed(orca)).toEqual([]);
    control(s, "chat-now", plain);
    await tick(T + 1);
    await tick(T + 2);
    expect(typed(orca)).toEqual([`${SAYS}plain`]);
  });

  test("Send now on the newest flags the earlier ones, so the batch skips the quiet window", async () => {
    const s = imported(), { orca, tick } = rig(s);
    idleAt(s, B, T);
    s.upsert("observed_transcripts", { path: "/x/b.jsonl" }, { project: "fx", wt: B, mtime: T - 6, observed_at: T });
    const one = chat(s, "one"), two = chat(s, "two");
    await tick(T);
    expect(typed(orca)).toEqual([]);
    control(s, "chat-now", two);
    await tick(T + 1);
    expect([one, two].map((id) => JSON.parse(String(req(s, id).payload)).now)).toEqual([true, true]);
    await tick(T + 2);
    expect(typed(orca)).toEqual([`${SAYS}one\n\ntwo`]);
  });

  test("Send now still waits for the screen read, the prompt and a working marker", async () => {
    const s = imported(), { orca, tick } = rig(s);
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "idle", last_output_at: T - 6, tail: "│ ❯ half typed │\n", tail_at: T - 5, unread: 0, gone_at: null, observed_at: T });
    const id = chat(s, "now please");
    control(s, "chat-now", id);
    await tick(T);
    await tick(T + 1);
    expect(result(s, id)).toMatchObject({ state: "queued", why: "text at the prompt" });
    s.upsert("observed_workers", { project: "fx", wt: B }, { tail: "│ ❯ │\n", tail_at: T + 1 });
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "working", last_output_at: T + 2 });
    await tick(T + 3);
    expect(typed(orca)).toEqual([]);
    idleAt(s, B, T + 10);
    await tick(T + 10);
    expect(typed(orca)).toEqual([`${SAYS}now please`]);
  });
  // chat-duplicate-messages-glitch U1: the request says "typing" while the poke is awaited.
  describe("typing state", () => {
    const midPoke = (orca: FakeOrca, s: Store, ids: number[], during?: () => Promise<unknown>) => {
      const seen: any[] = [];
      orca.answer = async (c: any) => {
        if (c.op !== "poke") return undefined;
        seen.push(ids.map((i) => result(s, i)));
        await during?.();
        if (seen.length > 1) return undefined;
        seen.push(ids.map((i) => result(s, i)));
        return undefined;
      };
      return seen;
    };

    test("a leader and a batched follower read typing during the poke, and a tick leaves the follower alone", async () => {
      const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
      working(s, B, T);
      const one = chat(s, "first"), two = chat(s, "second");
      await tick(T);
      idleAt(s, B, T + 200);
      const chatRun = fulfillers.find((f) => f.name === "chat")!, seen = midPoke(orca, s, [one, two], async () => { chatRun.run!({ store: s, now: T + 201 } as any); });
      await tick(T + 200);
      expect(seen[0][0]).toMatchObject({ state: "typing", at: T + 200, since: T, batch: [one, two] });
      expect(seen[0][1]).toEqual({ state: "typing", at: T + 200, with: one });
      expect(seen[1][1]).toEqual({ state: "typing", at: T + 200, with: one });   // the tick during the poke did not rewrite it
      expect(result(s, two)).toMatchObject({ with: one, ok: true });
    });

    test("a failed poke puts the row back to queued, failing, and the failing clock survives two failures", async () => {
      const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
      idleAt(s, B, T);
      for (let i = 0; i < 2; i++) orca.fail("poke", { code: 1, out: "", err: `orca adapter: poke: terminal send failed for ${B}: runtime_error: gone` });
      const id = chat(s, "first");
      const seen = midPoke(orca, s, [id]);
      await tick(T);
      expect(seen[0][0]).toMatchObject({ state: "typing" });
      expect(result(s, id)).toMatchObject({ state: "queued", failing: true, failed_since: T });
      idleAt(s, B, T + 1800);
      await tick(T + 1800);
      expect(result(s, id)).toEqual({ ok: false, error: "never sent: terminal send failed: runtime_error: gone" });
    });

    test("a poke that throws leaves the chat queued, not typing", async () => {
      const s = imported(), orca = new FakeOrca(), { tick } = rig(s, orca);
      idleAt(s, B, T);
      const id = chat(s, "first");
      orca.answer = async (c: any) => { if (c.op === "poke") throw new Error("boom"); return undefined; };
      await tick(T);
      expect(result(s, id)).toMatchObject({ state: "queued", failing: true });
      expect(String(result(s, id).why)).toContain("boom");
    });
  });
});

// message-delivery-status-mismatch U1: Add to turn (`live`) types into a working Claude member's running turn.
describe("Add to turn", () => {
  const control = (s: Store, kind: "chat-now" | "chat-live", chatId: number) =>
    Number(s.request(kind, { chat: chatId }, { project: "fx", squad: "demo", member: B }).row.id);
  const WORKING = readFileSync(join(ROOT, "tests", "fixtures", "member-ready", "claude-working.txt"), "utf8");
  // A Claude member mid-turn, its screen read `ago` s before `at`: the working marker above an empty prompt.
  const midTurn = (s: Store, at: number, ago = 2) =>
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "working", last_output_at: at - 1, tail: WORKING, tail_at: at - ago, unread: 0, gone_at: null, observed_at: at });
  function liveChat(s: Store, text: string, at = T): number {
    const id = chat(s, text, B, at);
    s.upsert("requests", { id }, { payload: JSON.stringify({ text, via: "board", live: true }) });
    return id;
  }
  // The member's transcript: `lines` as JSON records.
  function transcript(s: Store, lines: Row[], mtime: number) {
    const f = join(s.root, "b.jsonl");
    writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    s.upsert("observed_transcripts", { path: f }, { project: "fx", wt: B, mtime, observed_at: mtime });
  }
  const iso = (t: number) => new Date(t * 1000).toISOString();
  const delivery = (s: Store) => s.db.query("SELECT kind, state FROM deliveries").get() as Row;

  test("a live chat to a working Claude member on Orca with a fresh screen is typed and reads added to turn", async () => {
    const s = imported(), { orca, tick } = rig(s);
    orca.pokes.set(B, [3]);
    midTurn(s, T);
    const id = liveChat(s, "also check the docs");
    await tick(T);
    expect(typed(orca)).toEqual([`${SAYS}also check the docs`]);
    expect(result(s, id)).toMatchObject({ ok: true, state: "added to turn", live: true });
    expect(delivery(s)).toEqual({ kind: "chat-live", state: "accepted" });
    // A plain chat to the same member waits.
    const plain = chat(s, "plain", B, T + 1);
    midTurn(s, T + 1);
    await tick(T + 1);
    expect(result(s, plain)).toMatchObject({ state: "queued", why: "busy: working" });
  });

  test("a stale screen or text at the prompt keeps it queued with that why", async () => {
    const s = imported(), { orca, tick } = rig(s);
    midTurn(s, T, 20);
    const id = liveChat(s, "later");
    await tick(T);
    expect(result(s, id)).toMatchObject({ state: "queued", why: "screen not read in the last 8 s" });
    s.upsert("observed_workers", { project: "fx", wt: B }, { tail: WORKING.replace(/^❯ *$/m, "❯ half typed"), tail_at: T + 1 });
    await tick(T + 2);
    expect(result(s, id)).toMatchObject({ state: "queued", why: "text at the prompt" });
    expect(typed(orca)).toEqual([]);
  });

  test("a Codex member waits like a plain chat and says why", async () => {
    const s = imported(), { orca, tick } = rig(s);
    midTurn(s, T);
    s.db.run("UPDATE members SET agent = 'codex' WHERE project = 'fx' AND wt = ?", [B]);
    const id = liveChat(s, "codex");
    await tick(T);
    expect(result(s, id)).toMatchObject({ state: "queued", why: "busy: working · add to turn reaches only a Claude member, not codex" });
    // Idle but printed 5 s ago: a Codex member keeps the plain chat's quiet window.
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "idle", last_output_at: T - 5, tail: "│ ❯ │\n", tail_at: T - 2 });
    await tick(T + 1);
    expect(result(s, id).why).toBe("busy: terminal output · add to turn reaches only a Claude member, not codex");
    expect(typed(orca)).toEqual([]);
  });

  test("a Claude member on a side host waits like a plain chat and says why, and its chat has no live_ok", async () => {
    const s = imported(), { orca, tick } = rig(s);
    midTurn(s, T);
    s.db.run("UPDATE members SET host = 'box' WHERE project = 'fx' AND wt = ?", [B]);
    const id = liveChat(s, "far away");
    await tick(T);
    expect(result(s, id)).toMatchObject({ state: "queued", why: "busy: working · add to turn does not reach a member on a side host" });
    expect(typed(orca)).toEqual([]);
    expect((chatJson({ project: "fx", topic: "demo", wt: B }, s.root) as any).live_ok).toBe(false);
  });

  // A Claude member of the demo squad, moved to `backend`: a local worktree whose terminal is on a fake contract backend.
  async function offOrcaMember(backend: string) {
    const s = imported();
    // A started squad's backend is written once (migration 0054): close it to move it, as a respawn would.
    const status = (s.db.query("SELECT status FROM squads WHERE project = 'fx' AND topic = 'demo'").get() as Row).status;
    s.db.run("UPDATE squads SET status = 'closed' WHERE project = 'fx' AND topic = 'demo'");
    s.db.run("UPDATE squads SET backend = ? WHERE project = 'fx' AND topic = 'demo'", [backend]);
    s.db.run("UPDATE squads SET status = ? WHERE project = 'fx' AND topic = 'demo'", [status]);
    const path = join(s.root, "member-wt"), wt = `local::${path}`;
    mkdirSync(path);
    // turn_confirm none: what herdr and tmux answer, and Orca's receipt for text typed into a turn already running.
    const fake = fakeContract({ turn_confirm: "none" }, { name: backend, now: () => T });
    const made = await fake.call("terminal.create", { cwd: path, env: { DS_GEN: "g0" }, label: "builder" });
    if (!made.ok) throw new Error("fake create");
    s.upsert("members", { project: "fx", squad: "demo", wt }, { role: "builder", suffix: "off", agent: "claude", model: "opus", account: "acct-a", handle: made.terminal.id, gen: "g0", status: "running", observed_at: T, updated_at: T });
    const orca = new FakeOrca();
    const act = new LoopActuator({ orca, pick: picked, fulfillers: fulfillers.filter((f) => f.kinds), backends: () => ({ backend: fake, caps: fake.caps }) });
    const loop = new Loop(s, { observers: [], reconcilers }, act, { projects: () => ["fx"] });
    loop.boot(T);
    const tick = async (at: number) => { await loop.tick(at); await act.drain(); };
    const screen = (at: number, tail = WORKING) => {
      s.upsert("observed_workers", { project: "fx", wt }, { state: "working", last_output_at: at - 1, tail, tail_at: at - 2, unread: 0, gone_at: null, suspect: 0, observed_at: at });
      s.upsert("observed_terminals", { project: "fx", handle: made.terminal.id }, { wt, title: "demo/builder", tail, tail_at: at - 2,
        doc: JSON.stringify({ identity: "claude", agent: true, gen: "g0", last_output_at: at - 1, unread: 0 }), gone_at: null, observed_at: at });
    };
    const file = (text: string, live: boolean, at = T) => {
      const id = Number(s.request("chat", { text, via: "board", ...(live ? { live: true } : {}) }, { project: "fx", squad: "demo", member: wt }).row.id);
      s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [at, id]);
      return id;
    };
    const sent = () => fake.calls.filter((c) => c.op === "terminal.send").map((c) => (c.req as Row).text);
    return { s, wt, orca, tick, screen, file, sent };
  }

  for (const backend of ["herdr", "tmux", "orca-lite"]) {
    test(`a live chat to a working Claude member on ${backend} is typed, reads added to turn, then taken within seconds`, async () => {
      const r = await offOrcaMember(backend);
      r.screen(T);
      const id = r.file("also check the docs", true);
      await r.tick(T);
      expect(r.sent()).toEqual([`${SAYS}also check the docs`]);
      expect(r.orca.of("poke").length).toBe(0);
      expect(result(r.s, id)).toMatchObject({ ok: true, state: "added to turn", live: true });
      const f = join(r.s.root, "off.jsonl");
      writeFileSync(f, JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt: `${SAYS}also check the docs`, commandMode: "prompt" }, timestamp: iso(T + 1) }) + "\n");
      r.s.upsert("observed_transcripts", { path: f }, { project: "fx", wt: r.wt, mtime: T + 1, observed_at: T + 1 });
      r.screen(T + 3);
      await r.tick(T + 3);
      expect(delivery(r.s)).toEqual({ kind: "chat-live", state: "verified" });
      expect(result(r.s, id)).toMatchObject({ state: "taken", live: true });
    });
  }

  test("a menu or text at the prompt on a herdr member's screen still holds a live chat", async () => {
    const r = await offOrcaMember("herdr");
    r.screen(T, WORKING.replace(/^❯ *$/m, "❯ half typed"));
    const id = r.file("later", true);
    await r.tick(T);
    expect(result(r.s, id)).toMatchObject({ state: "queued", why: "text at the prompt" });
    r.screen(T + 2, "What do you want to do?\n  1. Stop and wait for limit to reset\n│ ❯ │\n");
    await r.tick(T + 2);
    expect(result(r.s, id).state).toBe("queued");
    expect(result(r.s, id).why).toBe("a menu is open");
    expect(r.sent()).toEqual([]);
  });

  test("a plain chat's delivery off Orca gets its first look after 1 s, another poke's keeps 30 s", async () => {
    const r = await offOrcaMember("herdr");
    for (const kind of ["chat", "chat-live", "poke"]) deliver(r.s, { project: "fx", squad: "demo", member: r.wt, kind, text: "x" }, T);
    expect(r.s.db.query("SELECT kind, verify_at - at AS wait FROM deliveries ORDER BY id").all()).toEqual([{ kind: "chat", wait: 1 }, { kind: "chat-live", wait: 1 }, { kind: "poke", wait: 30 }]);
  });

  test("live_ok: a local Claude member on herdr, tmux or orca-lite has it, a Codex member has not", async () => {
    for (const backend of ["herdr", "tmux", "orca-lite"]) {
      const r = await offOrcaMember(backend);
      expect([backend, (chatJson({ project: "fx", topic: "demo", wt: r.wt }, r.s.root) as any).live_ok]).toEqual([backend, true]);
      r.s.db.run("UPDATE members SET agent = 'codex' WHERE project = 'fx' AND wt = ?", [r.wt]);
      expect((chatJson({ project: "fx", topic: "demo", wt: r.wt }, r.s.root) as any).live_ok).toBe(false);
    }
  });

  test("a live chat to the Studio waits like a plain one and says why", async () => {
    const s = imported(), { orca, tick } = rig(s);
    s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND key LIKE 'file:fx/_studio/%'", [T]);
    s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { role: "studio", suffix: "", agent: "claude", handle: "term_s1", status: "running", observed_at: T, updated_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: "term_s1" }, { wt: STUDIO, title: "claude", tail: "│ ❯ │\n  ⏵⏵ bypass permissions on · esc to interrupt\n", tail_at: T - 1,
      doc: JSON.stringify({ agent: true, identity: "claude", last_output_at: T - 2, unread: 0 }), observed_at: T, gone_at: null });
    const id = Number(s.request("chat", { text: "morning", via: "board", live: true }, { project: "fx", squad: "_studio", member: STUDIO }).row.id);
    s.db.run("UPDATE requests SET created_at = ? WHERE id = ?", [T, id]);
    await tick(T);
    expect(result(s, id)).toMatchObject({ state: "queued", why: "busy: working on screen · add to turn does not reach the Studio" });
    expect(orca.of("poke-terminal").length).toBe(0);
  });

  test("a queued_command carrying the line in the transcript turns the result taken", async () => {
    const s = imported(), { orca, tick } = rig(s);
    orca.pokes.set(B, [3]);
    midTurn(s, T);
    const id = liveChat(s, "look at\nthe docs");
    await tick(T);
    expect(result(s, id).state).toBe("added to turn");
    transcript(s, [
      { type: "queue-operation", operation: "enqueue", content: `${SAYS}look at\nthe docs`, timestamp: iso(T + 1) },
    ], T + 1);
    await tick(T + 5);
    expect(delivery(s).state).toBe("accepted");
    transcript(s, [
      { type: "attachment", attachment: { type: "queued_command", prompt: `❯ ${SAYS}look at\nthe  docs`, commandMode: "prompt" }, timestamp: iso(T + 6) },
    ], T + 6);
    await tick(T + 10);
    expect(delivery(s)).toEqual({ kind: "chat-live", state: "verified" });
    expect(result(s, id)).toMatchObject({ state: "taken", live: true });
    expect(alerts(s)).toEqual([]);
  });

  test("not taken: no alert while the member is still in its turn; one after CHAT_TAKE_S once the turn ends, never a resend", async () => {
    const s = imported(), { orca, tick } = rig(s);
    orca.pokes.set(B, [3, 3]);
    midTurn(s, T);
    liveChat(s, "ping");
    await tick(T);
    // A long model step: Orca reads it working, nothing new in the transcript.
    for (let t = T + 10; t <= T + 90; t += 10) await tick(t);
    expect([delivery(s).state, alerts(s)]).toEqual(["accepted", []]);
    // Orca's state lags at idle but a Bash call has no result yet: still in the turn.
    const call = { type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "make" } }] }, timestamp: iso(T + 1) };
    transcript(s, [call], T + 1);
    s.upsert("observed_workers", { project: "fx", wt: B }, { state: "idle", since: T + 95 });
    await tick(T + 100);
    expect([delivery(s).state, alerts(s)]).toEqual(["accepted", []]);
    // The call ended and the turn with it, with no take: one alert.
    transcript(s, [call, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] }, timestamp: iso(T + 105) }], T + 105);
    await tick(T + 110);
    expect(delivery(s).state).toBe("escalated");
    expect(alerts(s)).toHaveLength(1);
    expect(JSON.stringify(alerts(s))).toContain("Chat not taken");
    expect(orca.of("poke").length).toBe(1);
  });

  test("a live chat flags the member's earlier plain and Send now chats, typed in one line, oldest first", async () => {
    const s = imported(), { orca, tick } = rig(s);
    orca.pokes.set(B, [3]);
    working(s, B, T);
    const one = chat(s, "one", B, T - 20), two = chat(s, "two", B, T - 10);
    control(s, "chat-now", two);
    await tick(T);
    expect(typed(orca)).toEqual([]);
    midTurn(s, T + 1);
    const three = liveChat(s, "three", T + 1);
    await tick(T + 1);
    await tick(T + 2);
    expect([one, two, three].map((id) => JSON.parse(String(req(s, id).payload)).live)).toEqual([true, true, true]);
    expect(typed(orca)).toEqual([`${SAYS}one\n\ntwo\n\nthree`]);
    expect([one, two, three].map((id) => result(s, id).state)).toEqual(["added to turn", "added to turn", "added to turn"]);
    // Taken: the one chat-live delivery (the leader's) turns every chat of its batch taken.
    expect((s.db.query("SELECT COUNT(*) AS n FROM deliveries WHERE kind = 'chat-live'").get() as Row).n).toBe(1);
    transcript(s, [{ type: "attachment", attachment: { type: "queued_command", prompt: `${SAYS}one\n\ntwo\n\nthree` }, timestamp: iso(T + 4) }], T + 4);
    await tick(T + 8);
    expect(delivery(s)).toEqual({ kind: "chat-live", state: "verified" });
    expect([one, two, three].map((id) => result(s, id).state)).toEqual(["taken", "taken", "taken"]);
  });

  test("chat-live on a waiting chat, with no new text, does the same; one already typed answers already done", async () => {
    const s = imported(), { orca, tick } = rig(s);
    orca.pokes.set(B, [3]);
    midTurn(s, T);
    const one = chat(s, "one", B, T - 20), two = chat(s, "two", B, T - 10);
    await tick(T);
    expect(typed(orca)).toEqual([]);
    const c = control(s, "chat-live", two);
    await tick(T + 1);
    midTurn(s, T + 2);
    await tick(T + 2);
    expect(typed(orca)).toEqual([`${SAYS}one\n\ntwo`]);
    expect(result(s, c)).toMatchObject({ ok: true });
    expect(result(s, one).state).toBe("added to turn");
    const again = control(s, "chat-live", two);
    await tick(T + 3);
    expect(result(s, again)).toMatchObject({ state: "already done" });
  });
});

// message-delivery-status-mismatch U3: a chat the loop holds back for a slot before its first try says why.
describe("a chat held back for a loop slot", () => {
  const SLOTS = "the loop is busy; this goes when a slot is free";

  test("a never-tried chat shows the busy why with no give-up clock, on its row and in the board's chat panel", async () => {
    const s = imported(), { orca, tick } = rig(s, new FakeOrca(), 0);
    idleAt(s, B, T);
    const id = chat(s, "hello");
    await tick(T);
    expect(typed(orca)).toEqual([]);
    expect(result(s, id)).toEqual({ state: "queued", why: SLOTS });
    const send = (chatJson({ project: "fx", topic: "demo", wt: B }, s.root) as any).sends.find((x: Row) => x.id === id);
    expect(send).toMatchObject({ state: "queued", why: SLOTS, gives_up_at: null });
  });

  test("its own agent's running action is the other why; once a slot is free it is typed", async () => {
    const s = imported(), orca = new FakeOrca();
    idleAt(s, B, T);
    const id = chat(s, "hello");
    const chatF = fulfillers.find((f) => f.name === "chat")!;
    await chatF.heldBack!({ project: "fx", squad: "demo", member: B, subject: `req:${id}`, kind: "chat", episode: `req:${id}`, payload: { text: "hello", request: id } },
      { store: s, now: T, tick: 1, project: "", fired: [], poked: new Set(), act: null as never }, "busy");
    expect(result(s, id)).toEqual({ state: "queued", why: "another action for this agent is running" });
    const { tick } = rig(s, orca);
    await tick(T + 1);
    expect(typed(orca)).toEqual([`${SAYS}hello`]);
  });

  test("a chat already queued with a since, failing or typing is left exactly as it was", async () => {
    const s = imported(), { orca, tick } = rig(s, new FakeOrca(), 0);
    idleAt(s, B, T);
    const was = [
      { state: "queued", why: "agent is working", since: T - 100 },
      { state: "queued", why: "send failed: pty write failed", failing: true, failed_since: T - 50, retry_at: T + 30 },
      { state: "typing", at: T - 5, since: T - 200 },
    ];
    const ids = was.map((r, i) => { const id = chat(s, `m${i}`, [B, LEAD, STUDIO][i]); s.upsert("requests", { id }, { result: JSON.stringify(r) }); return id; });
    await tick(T);
    expect(typed(orca)).toEqual([]);
    ids.forEach((id, i) => expect(result(s, id)).toEqual(was[i]));
  });
});
