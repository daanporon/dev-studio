// studio-move.test.ts — U264: the Studio moved to another account on a limit. The limits reconciler
// (studio_move auto|ask|off, the studioReady guard, the hold, one move at a time) and the
// `studio-move` fulfiller (fulfil/studio.ts: only the Studio's own tab closed, studio-start on the
// pick, the new handle recorded, a failed start carded), on a temp copy of tests/fixtures/loop/state.
import { FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { contractObserver } from "../../bin/loop/observers/contract.ts";
import { orcaObserver } from "../../bin/loop/observers/orca.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Action, Actuator } from "../../bin/loop/core/plugins.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import { readNote } from "../../bin/lib/read-note.ts";
import { since } from "../../bin/loop/core/events.ts";
import { makeLimits, type Pick, type PickArgs } from "../../bin/loop/reconcilers/limits.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import studio, { claudePrompt } from "../../bin/loop/fulfil/studio.ts";
import pending from "../../bin/loop/fulfil/pending.ts";
import { fakeContract, type FakeContract } from "../../bin/loop/fakes/contract.ts";
import { adoptStudio, BACKEND_WANTED, UNLISTED_S, boardRestart, boardStart, cancelRestart, MOVE, RESTART_APPROVED, restartWish, START_WANTED, studioLive, studioReady, wantStudioBackend, wantStudioStart } from "../../bin/loop/squad/studio.ts";
import studioRec, { makeStudio } from "../../bin/loop/reconcilers/studio.ts";
import { setAccountEnabled } from "../../bin/loop/capacity/accounts.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
const SCREENS = join(ROOT, "tests", "fixtures", "loop", "screens");
const T = 1_792_144_800;
const ORCA_RECORDED = join(ROOT, "tests", "fixtures", "loop", "orca");
const STUDIO = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo/ds-fx-studio";
const OTHER: Pick = { agent: "claude", model: "sonnet", effort: "-", account: "acct-b", fallback: false };
const SAME: Pick = { agent: "claude", model: "sonnet", effort: "-", account: "acct-a", fallback: false };
const notice = readFileSync(join(SCREENS, "weekly-notice.txt"), "utf8");

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  delete process.env.DS_LOOP_STUDIO_MOVE_HOLD_S;
});

// The fixture project with its Studio adopted on term_s (acct-a), idle at an empty prompt, out of
// credits (the weekly notice on its worker screen), and a ds-loop pane beside it.
function rig(o: { draft?: string; out?: number; handle?: string | null } = {}): Store {
  const d = mkdtempSync(join(tmpdir(), "zzstudiomove-")); temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  rmSync(join(d, "fx", "loop", "limited.json"), { force: true });
  const s = open(d); stores.push(s); importJson(s, d, () => {});
  s.db.run("UPDATE requests SET done_at = ? WHERE project = 'fx' AND key LIKE 'file:fx/_studio/%'", [T]);
  for (const account of ["acct-a", "acct-b"]) s.upsert("observed_accounts", { agent: "claude", account }, { updated: String(T), observed_at: T });
  s.db.run("UPDATE observed_accounts SET limited_until = NULL WHERE agent = 'claude'");
  const handle = o.handle === undefined ? "term_s" : o.handle;
  s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { role: "studio", suffix: "", agent: "claude", model: "opus", account: "acct-a", handle, status: "running", observed_at: T, updated_at: T });
  const out = o.out ?? T - 900;
  for (const [h, title] of [["term_s", "claude"], ["term_l", "ds-loop briefing"]] as const)
    s.upsert("observed_terminals", { project: "fx", handle: h }, { wt: STUDIO, title, tail: h === "term_s" ? `│ ❯ ${o.draft ?? ""} │\n` : "", tail_at: T,
      doc: JSON.stringify({ identity: h === "term_s" ? "claude" : "codex", last_output_at: out, unread: 0 }), gone_at: null, observed_at: T });
  s.upsert("observed_workers", { project: "fx", wt: STUDIO }, { state: "idle", tail: notice, tail_at: T, since: T - 900, last_output_at: out, limited: null, gone_at: null, suspect: 0, observed_at: T });
  return s;
}
const conf = (s: Store, key: string, value: string) => s.upsert("config", { project: "fx", file: "limits.conf", key }, { value, observed_at: T });

// The reconciler alone: what it asks for, and the pick arguments it used.
function decider(s: Store, pick: Pick) {
  const got: Action[] = [], calls: PickArgs[] = [];
  const act: Actuator = { act: (a) => { got.push(a); } };
  const loop = new Loop(s, { observers: [], reconcilers: [makeLimits({ pick: (a) => { calls.push(a); return pick; } })] }, act, { projects: () => ["fx"] });
  return { got, calls, loop, moves: () => got.filter((a) => a.kind === "studio-move"), cards: () => got.filter((a) => a.kind === "alert") };
}

// The reconciler with the real actuator and fulfillers over a fake Orca.
function mover(s: Store, pick: Pick) {
  const orca = new FakeBackend();
  orca.agents = [{ wt: STUDIO, handle: "term_s", title: "claude" }, { wt: STUDIO, handle: "term_l", title: "ds-loop briefing" }];
  const act = new LoopActuator({ orca });
  const loop = new Loop(s, { observers: [], reconcilers: [makeLimits({ pick: () => pick })] }, act, { projects: () => ["fx"] });
  return { orca, tick: async (at: number) => { await loop.tick(at); await act.drain(); } };
}
const cardsIn = (s: Store, prefix: string) => {
  const f = join(s.root, "fx", "alerts.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Row[]).filter((a) => String(a.id).startsWith(prefix)) : [];
};
const studioMember = (s: Store) => s.db.query("SELECT * FROM members WHERE project = 'fx' AND squad = '_studio'").get() as Row;
const payloads = (s: Store, kind: string) => since(s, 0, { kinds: [kind] }).map((e) => JSON.parse(String(e.payload)));

describe("deciding a Studio move (limits.ts)", () => {
  test("AE3: auto, idle with an empty prompt and room elsewhere: one move to the pick, picked for the studio role, no card", async () => {
    const s = rig(), d = decider(s, OTHER);
    await d.loop.tick(T);
    expect(d.calls.map((c) => c.role)).toEqual(["studio"]);
    expect(d.moves()).toHaveLength(1);
    expect(d.moves()[0]).toMatchObject({ subject: MOVE, member: STUDIO, payload: { handle: "term_s", agent: "claude", account: "acct-b", model: "sonnet", from: "claude:acct-a" } });
    expect(d.cards()).toEqual([]);
  });

  test("U3: auto, a Studio on Claude's credit-balance 402 is moved off the held account like a limited one", async () => {
    const s = rig(), d = decider(s, OTHER);
    s.upsert("observed_workers", { project: "fx", wt: STUDIO }, { tail: readFileSync(join(ROOT, "tests", "fixtures", "credits", "claude-402.txt"), "utf8") });
    await d.loop.tick(T);
    expect(s.get("episodes", { project: "fx", subject: STUDIO, kind: "limited" })?.state).toBe("credits");
    expect(d.calls.map((c) => c.role)).toEqual(["studio"]);
    expect(d.moves()).toHaveLength(1);
    expect(d.moves()[0]).toMatchObject({ subject: MOVE, member: STUDIO, payload: { handle: "term_s", account: "acct-b", from: "claude:acct-a" } });
    expect(d.cards()).toEqual([]);
  });

  test("claude-login-ended U2: auto, a Studio whose login ended is moved off the held account; ask names it on the card", async () => {
    const login = readFileSync(join(ROOT, "tests", "fixtures", "login", "claude-login-ended.txt"), "utf8");
    // U3 adds the login-ended card (login-card.ts); only the Studio's own cards are asserted here.
    const own = (x: { cards(): Action[] }) => x.cards().filter((c) => !c.subject.startsWith("login."));
    const s = rig(), d = decider(s, OTHER);
    s.upsert("observed_workers", { project: "fx", wt: STUDIO }, { tail: login });
    await d.loop.tick(T);
    expect(s.get("episodes", { project: "fx", subject: STUDIO, kind: "limited" })?.state).toBe("login");
    expect(s.get("episodes", { project: "", subject: "login|claude/acct-a", kind: "account" })?.ended_at).toBe(T + 3600);
    expect(d.moves()).toHaveLength(1);
    expect(d.moves()[0]).toMatchObject({ subject: MOVE, member: STUDIO, payload: { handle: "term_s", account: "acct-b", from: "claude:acct-a" } });
    expect(own(d)).toEqual([]);
    const a = rig(), e = decider(a, OTHER);
    conf(a, "studio_move", "ask");
    a.upsert("observed_workers", { project: "fx", wt: STUDIO }, { tail: login });
    await e.loop.tick(T);
    expect(e.moves()).toEqual([]);
    expect(own(e)[0]!.payload).toMatchObject({ title: "Studio's login ended", option: "move it" });
    expect(String((own(e)[0]!.payload as Row).text)).toStartWith("Studio's account claude/acct-a: login ended");
  });

  test("U267: the loop's own picker on a project roster without a studio row moves it on the default row", async () => {
    const s = rig();
    importConfig(s, s.root, join(ROOT, "conventions"));
    expect(s.db.query("SELECT count(*) AS n FROM config WHERE project = 'fx' AND file = 'roles.conf' AND key = 'studio'").get()).toEqual({ n: 0 });
    const got: Action[] = [];
    const loop = new Loop(s, { observers: [], reconcilers: [makeLimits()] }, { act: (a) => { got.push(a); } }, { projects: () => ["fx"] });
    await loop.tick(T);
    const moves = got.filter((a) => a.kind === "studio-move");
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ subject: MOVE, member: STUDIO, payload: { handle: "term_s", agent: "claude", model: "opus", account: "acct-b", from: "claude:acct-a" } });
  });

  test("no second move while one is claimed or just made", async () => {
    const s = rig(), d = decider(s, OTHER);
    await d.loop.tick(T);
    const ep = d.moves()[0]!.episode;
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "action:studio-move" }, { episode_key: ep, state: "running", source: "loop", observed_at: T });
    await d.loop.tick(T + 60);
    expect(d.moves()).toHaveLength(1);
    // Settled, but the last try is within the settle window: still nothing.
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "action:studio-move" }, { state: "done", ended_at: T + 90, observed_at: T + 90 });
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:move" }, { episode_key: ep, state: "not moved", started_at: T + 90, ended_at: T + 90, source: "loop", observed_at: T + 90 });
    await d.loop.tick(T + 120);
    expect(d.moves()).toHaveLength(1);
    await d.loop.tick(T + 400);
    expect(d.moves()).toHaveLength(2);
  });

  test("busy or a typed line: no move and no card until the hold runs out, then the card names why", async () => {
    for (const [busy, why] of [[false, "text at the prompt"], [true, "busy: terminal output"]] as const) {
      process.env.DS_LOOP_STUDIO_MOVE_HOLD_S = "600";
      const s = rig(busy ? {} : { draft: "half a thought" }), d = decider(s, OTHER);
      const tick = async (at: number) => {
        if (busy) s.db.run("UPDATE observed_terminals SET doc = json_set(doc, '$.last_output_at', ?) WHERE handle = 'term_s'", [at - 10]);
        await d.loop.tick(at);
      };
      await tick(T + 1240);
      await tick(T + 1500);
      expect(d.got.filter((a) => a.kind === "studio-move" || a.kind === "alert")).toEqual([]);
      await tick(T + 1900);
      expect(d.moves()).toEqual([]);
      expect(d.cards()).toHaveLength(1);
      expect(String((d.cards()[0]!.payload as Row).text)).toContain(`now: ${why}`);
    }
  });

  test("no room anywhere: today's card, no move", async () => {
    const s = rig(), d = decider(s, { wait: T + 7200 });
    await d.loop.tick(T);
    expect(d.moves()).toEqual([]);
    expect(String((d.cards()[0]!.payload as Row).text)).toContain("every account is out until");
  });

  test("the pick is where it already runs: no move, no card", async () => {
    const s = rig(), d = decider(s, { ...SAME, model: "opus" });
    await d.loop.tick(T);
    expect(d.moves()).toEqual([]);
    expect(d.cards()).toEqual([]);
  });

  test("off, or no adopted handle: today's restart card, no move", async () => {
    for (const s of [(() => { const x = rig(); conf(x, "studio_move", "off"); return x; })(), rig({ handle: null })]) {
      const d = decider(s, OTHER);
      await d.loop.tick(T);
      expect(d.moves()).toEqual([]);
      expect(String((d.cards()[0]!.payload as Row).text)).toContain("restart it on claude:sonnet@acct-b");
    }
  });

  test("ask: a card with \"move it\"; once answered the Studio moves as in auto", async () => {
    const s = rig(); conf(s, "studio_move", "ask");
    const d = decider(s, OTHER);
    await d.loop.tick(T);
    expect(d.moves()).toEqual([]);
    expect(d.cards()[0]!.payload).toMatchObject({ option: "move it", fields: { move: true } });
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" }, { episode_key: "x", state: "approved", started_at: T + 30, ended_at: null, source: "board", observed_at: T + 30 });
    await d.loop.tick(T + 60);
    expect(d.moves()).toHaveLength(1);
    // The answer stands until a move is made (fulfil/studio.ts ends it), so a guard refusal tries again.
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" })!.ended_at).toBeNull();
  });

  test("ask: answered \"move it\" but it stays not ready: the held card still shows, once", async () => {
    const s = rig({ draft: "half a thought" }); conf(s, "studio_move", "ask");
    const m = mover(s, OTHER);
    await m.tick(T);
    expect(cardsIn(s, "loop-studio.limit-").map((c) => c.suggestion)).toEqual(["move it"]);
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" }, { episode_key: "x", state: "approved", started_at: T + 30, ended_at: null, source: "board", observed_at: T + 30 });
    await m.tick(T + 60);
    await m.tick(T + 700);
    await m.tick(T + 760);
    const held = cardsIn(s, "loop-studio.limit-").filter((c) => String(c.question).includes("now: text at the prompt"));
    expect(held).toHaveLength(1);
    expect(m.orca.of("terminal-close")).toEqual([]);
  });
});

describe("U5: a Studio whose account is switched off", () => {
  // The rig's Studio on acct-a with no notice on screen: only the switch moves it.
  function off(mode?: string): Store {
    const s = rig();
    if (mode) conf(s, "studio_move", mode);
    s.upsert("observed_workers", { project: "fx", wt: STUDIO }, { tail: "❯ " });
    setAccountEnabled(s, { agent: "claude", account: "acct-a", enabled: false, by: "test" }, T - 60);
    return s;
  }

  test("auto: one move off it, with no stamp holding the account; switched on again, nothing more", async () => {
    const s = off(), d = decider(s, OTHER);
    await d.loop.tick(T);
    expect(s.get("episodes", { project: "fx", subject: STUDIO, kind: "limited" })).toMatchObject({ state: "disabled", episode_key: "claude/acct-a|account claude/acct-a is switched off" });
    expect(d.moves()).toHaveLength(1);
    expect(d.moves()[0]).toMatchObject({ subject: MOVE, member: STUDIO, payload: { handle: "term_s", account: "acct-b", from: "claude:acct-a" } });
    expect(d.cards()).toEqual([]);
    expect(studioMember(s).limited_until).toBeNull();
    expect(s.get("episodes", { project: "", subject: "limit|claude/acct-a", kind: "account" })).toBeNull();
    setAccountEnabled(s, { agent: "claude", account: "acct-a", enabled: true, by: "test" }, T + 30);
    s.db.run("DELETE FROM episodes WHERE project = 'fx' AND subject = ?", [MOVE]);   // no move in flight
    await d.loop.tick(T + 60);
    expect(d.moves()).toHaveLength(1);
    expect(s.get("episodes", { project: "fx", subject: STUDIO, kind: "limited" })!.state).toBe("closed");
  });

  test("ask: the \"move it\" card names the switch; off: the restart card, no move; mid-turn: nothing yet", async () => {
    const ask = off("ask"), d = decider(ask, OTHER);
    await d.loop.tick(T);
    expect(d.moves()).toEqual([]);
    expect(d.cards()[0]!.payload).toMatchObject({ title: "Studio's account switched off", option: "move it", fields: { move: true } });
    expect(String((d.cards()[0]!.payload as Row).text)).toStartWith("Studio's account claude/acct-a is switched off;");
    const no = off("off"), e = decider(no, OTHER);
    await e.loop.tick(T);
    expect(e.moves()).toEqual([]);
    expect(String((e.cards()[0]!.payload as Row).text)).toContain("restart it on claude:sonnet@acct-b");
    const busy = off(), f = decider(busy, OTHER);
    busy.upsert("observed_workers", { project: "fx", wt: STUDIO }, { state: "working" });
    await f.loop.tick(T);
    expect(f.moves()).toEqual([]);
    expect(f.cards()).toEqual([]);
  });
});

describe("moving the Studio (fulfil/studio.ts)", () => {
  test("closes only the Studio's tab, starts it on the pick briefed from its journal, records the new handle", async () => {
    const s = rig(), m = mover(s, OTHER);
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" }, { episode_key: "x", state: "approved", started_at: T - 5, ended_at: null, source: "board", observed_at: T - 5 });
    await m.tick(T);
    expect(m.orca.of("terminal-close").map((c) => c.args)).toEqual([["term_s"]]);
    expect(m.orca.of("terminal-close-worktree")).toEqual([]);
    expect(m.orca.agents.map((a) => a.handle)).toContain("term_l");
    const start = m.orca.of("studio-start");
    expect(start).toHaveLength(1);
    expect(start[0]!.args.slice(0, 4)).toEqual([STUDIO, "acct-b", "sonnet", "-"]);
    expect(start[0]!.args[5]).toContain("journal.sh fx studio studio briefing");
    expect(start[0]!.args[5]).toContain(readNote("claude"));
    const handle = String(studioMember(s).handle);
    expect(handle).toMatch(/^term_\d+$/);
    expect(studioMember(s)).toMatchObject({ account: "acct-b", agent: "claude", model: "sonnet", limited_until: null });
    expect(payloads(s, "studio_moved")).toEqual([{ handle, previous: "term_s", from: "claude:acct-a", to: "claude:acct-b", model: "sonnet", why: "limit" }]);
    // The old tab reads gone at once (the coordinator re-binds a Run it held; adoption won't keep it).
    expect(s.get("observed_terminals", { project: "fx", handle: "term_s" })!.gone_at).toBe(T);
    expect(s.get("observed_terminals", { project: "fx", handle: "term_l" })!.gone_at).toBeNull();
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" })!.ended_at).toBe(T);
    await m.tick(T + 60);
    expect(m.orca.of("terminal-close")).toHaveLength(1);
  });

  test("the guard is checked again right before the close: a line typed meanwhile closes nothing", async () => {
    const s = rig(), d = decider(s, OTHER);
    await d.loop.tick(T);
    const a = d.moves()[0]!;
    s.upsert("observed_terminals", { project: "fx", handle: "term_s" }, { tail: "│ ❯ wait │\n" });
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    const r = await studio.exec(a, { store: s, project: "fx", tick: 1, now: T + 5, fired: [], poked: new Set(), act });
    expect(r).toMatchObject({ done: true, result: "not moved: text at the prompt" });
    expect(orca.of("terminal-close")).toEqual([]);
    expect(studioMember(s).handle).toBe("term_s");
  });

  test("a replay never closes twice: after the close it only starts, after the start it does nothing", async () => {
    const s = rig(), d = decider(s, OTHER);
    await d.loop.tick(T);
    const a = d.moves()[0]!;
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    const x = { store: s, project: "fx", tick: 1, now: T + 5, fired: [], poked: new Set<string>(), act };
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:move" }, { episode_key: a.episode, state: "closed", started_at: T, source: "loop", observed_at: T });
    expect(await studio.exec(a, x)).toMatchObject({ done: true });
    expect(orca.of("terminal-close")).toEqual([]);
    expect(orca.of("studio-start")).toHaveLength(1);
    expect(await studio.exec(a, x)).toMatchObject({ done: true, result: "already started" });
    expect(orca.of("studio-start")).toHaveLength(1);
  });

  test("a handle that is no longer the Studio's, or a close that fails: nothing else is closed or started", async () => {
    const s = rig(), d = decider(s, OTHER);
    await d.loop.tick(T);
    const a = d.moves()[0]!;
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    const x = { store: s, project: "fx", tick: 1, now: T + 5, fired: [], poked: new Set<string>(), act };
    s.upsert("members", { id: studioMember(s).id }, { handle: "term_x" });
    expect(await studio.exec(a, x)).toMatchObject({ done: true, result: "not moved: term_s is no longer the Studio's terminal" });
    expect(orca.of("terminal-close")).toEqual([]);

    const s2 = rig(), d2 = decider(s2, OTHER);
    await d2.loop.tick(T);
    const o2 = new FakeBackend(); o2.closeFails.add("term_s");
    const r = await studio.exec(d2.moves()[0]!, { ...x, store: s2, act: new LoopActuator({ orca: o2 }) });
    expect(String((r as Row).result)).toContain("not moved:");
    expect(o2.of("studio-start")).toEqual([]);
    expect(studioMember(s2).handle).toBe("term_s");
    expect(payloads(s2, "studio_move_failed")).toMatchObject([{ handle: "term_s", step: "close" }]);
    expect(s2.get("episodes", { project: "fx", subject: MOVE, kind: "studio:move" })!.state).toBe("not moved");
  });

  test("a replay from \"closing\": a tab Orca no longer lists only starts; one still listed is guarded and closed once", async () => {
    for (const listed of [false, true]) {
      const s = rig(), d = decider(s, OTHER);
      await d.loop.tick(T);
      const a = d.moves()[0]!;
      const orca = new FakeBackend(); orca.agents = [{ wt: STUDIO, handle: "term_s", title: "claude" }];
      s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:move" }, { episode_key: a.episode, state: "closing", started_at: T, source: "loop", observed_at: T });
      if (!listed) s.upsert("observed_terminals", { project: "fx", handle: "term_s" }, { gone_at: T });
      expect(await studio.exec(a, { store: s, project: "fx", tick: 1, now: T + 5, fired: [], poked: new Set<string>(), act: new LoopActuator({ orca }) })).toMatchObject({ done: true });
      expect(orca.of("terminal-close")).toHaveLength(listed ? 1 : 0);
      expect(orca.of("studio-start")).toHaveLength(1);
    }
  });

  test("a replay from \"starting\" (a crash or a timed-out call): it records that start's tab, or waits, before starting again", async () => {
    const s = rig(), d = decider(s, OTHER);
    await d.loop.tick(T);
    const a = d.moves()[0]!;
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    const x = (now: number) => ({ store: s, project: "fx", tick: 1, now, fired: [], poked: new Set<string>(), act });
    s.upsert("observed_terminals", { project: "fx", handle: "term_s" }, { gone_at: T });
    s.upsert("members", { id: studioMember(s).id }, { handle: null });
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:move" }, { episode_key: a.episode, state: "starting", started_at: T, source: "loop", observed_at: T });
    // No new tab yet: the first start may still be running.
    expect(await studio.exec(a, x(T + 5))).toMatchObject({ wait: expect.any(String), at: T + 300 });
    expect(orca.of("studio-start")).toEqual([]);
    // That start's tab shows up: it becomes the Studio's, no second start.
    s.upsert("observed_terminals", { project: "fx", handle: "term_n" }, { wt: STUDIO, title: "claude", tail: "", tail_at: T + 9,
      doc: JSON.stringify({ identity: "claude", last_output_at: T + 9, unread: 0 }), gone_at: null, observed_at: T + 9 });
    expect(await studio.exec(a, x(T + 10))).toMatchObject({ done: true, result: "moved to claude:acct-b: term_n" });
    expect(orca.of("studio-start")).toEqual([]);
    expect(studioMember(s).handle).toBe("term_n");
    // With no tab past the window, it starts again.
    const s2 = rig(), d2 = decider(s2, OTHER);
    await d2.loop.tick(T);
    s2.upsert("observed_terminals", { project: "fx", handle: "term_s" }, { gone_at: T });
    s2.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:move" }, { episode_key: d2.moves()[0]!.episode, state: "starting", started_at: T, source: "loop", observed_at: T });
    expect(await studio.exec(d2.moves()[0]!, { ...x(T + 400), store: s2 })).toMatchObject({ done: true });
    expect(orca.of("studio-start")).toHaveLength(1);
  });

  test("a start that fails after the close: a card with the manual command, an event, no second close", async () => {
    const s = rig(), m = mover(s, OTHER);
    m.orca.fail("studio-start", { code: 1, out: "", err: "studio-start: the TUI never came up" });
    await m.tick(T);
    expect(m.orca.of("terminal-close")).toHaveLength(1);
    expect(payloads(s, "studio_move_failed")).toMatchObject([{ handle: "term_s", to: "claude:acct-b", step: "start" }]);
    const cards = cardsIn(s, `loop-${MOVE}-`);
    expect(cards).toHaveLength(1);
    expect(String(cards[0]!.question)).toContain("claude --model sonnet");
    await m.tick(T + 60);
    await m.tick(T + 600);
    expect(m.orca.of("terminal-close")).toHaveLength(1);
  });

  test("U270: a studio-start that never came up keeps its screen in a start_failed event; the card keeps only a pointer", async () => {
    const s = rig(), m = mover(s, OTHER);
    const failure = "claude on account acct-b never came up in wt_studio";
    const doc = { failure, worktree: "wt_studio", account: "acct-b", screen: "Error: ~/.claude.json is locked", orca: "exit 1" };
    m.orca.fail("studio-start", { code: 1, out: "", err: `orca adapter: ${failure}\norca adapter: start_failed ${JSON.stringify(doc)}\n` });
    await m.tick(T);
    expect(payloads(s, "start_failed")).toMatchObject([{ worktree: "wt_studio", account: "acct-b", screen: doc.screen }]);
    const id = (s.db.query("SELECT id FROM events WHERE kind = 'start_failed'").get() as { id: number }).id;
    const card = String(cardsIn(s, `loop-${MOVE}-`)[0]!.question);
    expect(card).toContain(`never came up in wt_studio (screen in event start_failed ${id})`);
    expect(card).not.toContain("start_failed {");
  });
});

describe("configurable-role-elevation U3: the Studio moves back up", () => {
  const TOP: Pick = { agent: "claude", model: "opus", effort: "-", account: "acct-b", fallback: false, rung: 1 };
  const LOW: Pick = { agent: "claude", model: "sonnet", effort: "-", account: "acct-a", fallback: true, rung: 2 };
  const ROW = "claude opus ondemand - claude:sonnet -";
  // The rig's Studio, not limited (no notice on screen), on rung 2 of its ladder (sonnet on acct-a), its
  // studio row `row` (column 8 `up` by default) and studio_move `mode` (auto by default).
  function low(o: { row?: string; mode?: string; model?: string; draft?: string } = {}): Store {
    const s = rig(o.draft ? { draft: o.draft } : {});
    s.upsert("observed_workers", { project: "fx", wt: STUDIO }, { tail: "❯ " });
    s.upsert("members", { project: "fx", squad: "_studio", wt: STUDIO }, { model: o.model ?? "sonnet" });
    s.upsert("config", { project: "fx", file: "roles.conf", key: "studio" }, { value: o.row ?? `${ROW} up`, observed_at: T });
    if (o.mode) conf(s, "studio_move", o.mode);
    return s;
  }
  const upCards = (d: ReturnType<typeof decider>) => d.cards().filter((a) => a.subject === "studio.up");

  test("the default stay: no move, no card", async () => {
    const s = low({ row: ROW }), d = decider(s, TOP);
    await d.loop.tick(T);
    expect(d.moves()).toEqual([]);
    expect(d.cards()).toEqual([]);
  });

  test("up with auto: one move from rung 2 to rung 1 when ready, why back-up, picked for the studio role; no card", async () => {
    const s = low(), d = decider(s, TOP);
    await d.loop.tick(T);
    expect(d.calls.map((c) => [c.role, c.limited])).toEqual([["studio", undefined]]);
    expect(d.moves()).toHaveLength(1);
    expect(d.moves()[0]).toMatchObject({ subject: MOVE, member: STUDIO, payload: { handle: "term_s", agent: "claude", account: "acct-b", model: "opus",
      from: "claude:acct-a", why: "back-up", notice: "moving back up to opus" } });
    expect(d.cards()).toEqual([]);
  });

  test("not ready (text at the prompt, or busy): it waits with no time limit and never posts the held card", async () => {
    process.env.DS_LOOP_STUDIO_MOVE_HOLD_S = "600";
    const s = low({ draft: "half a thought" }), d = decider(s, TOP);
    for (const at of [T, T + 700, T + 1900, T + 7200]) await d.loop.tick(at);
    expect(d.moves()).toEqual([]);
    expect(d.cards()).toEqual([]);
    s.upsert("observed_terminals", { project: "fx", handle: "term_s" }, { tail: "│ ❯  │\n" });
    await d.loop.tick(T + 7300);
    expect(d.moves()).toHaveLength(1);
  });

  test("at most once per fallback_return_min: the studio:up marker holds the next one; 0 never moves", async () => {
    const s = low(), d = decider(s, TOP);
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:up" }, { episode_key: "x", state: "started", started_at: T, ended_at: T, source: "loop", observed_at: T });
    await d.loop.tick(T + 400);
    expect(d.moves()).toEqual([]);
    await d.loop.tick(T + 15 * 60 + 1);
    expect(d.moves()).toHaveLength(1);
    const z = low(), e = decider(z, TOP);
    conf(z, "fallback_return_min", "0");
    await e.loop.tick(T);
    expect(e.moves()).toEqual([]);
  });

  test("ask: one \"move it\" card on studio.up (move_up); once approved it moves as in auto; off: nothing", async () => {
    const s = low({ mode: "ask" }), d = decider(s, TOP);
    await d.loop.tick(T);
    await d.loop.tick(T + 60);
    expect(d.moves()).toEqual([]);
    expect(upCards(d)).toHaveLength(1);
    expect(upCards(d)[0]!.payload).toMatchObject({ card: "studio_move_up", option: "move it", fields: { move: true, move_up: true, acts_on_answer: true } });
    expect(String((upCards(d)[0]!.payload as Row).text)).toContain("claude:opus@acct-b");
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:up-approved" }, { episode_key: "x", state: "approved", started_at: T + 90, ended_at: null, source: "board", observed_at: T + 90 });
    await d.loop.tick(T + 120);
    expect(d.moves()).toHaveLength(1);
    expect(d.moves()[0]!.payload).toMatchObject({ why: "back-up" });
    const off = low({ mode: "off" }), e = decider(off, TOP);
    await e.loop.tick(T);
    expect(e.moves()).toEqual([]);
    expect(e.cards()).toEqual([]);
  });

  test("ask: the card and the approval clear once the move is no longer owed", async () => {
    const s = low({ mode: "ask" }), m = mover(s, TOP);
    await m.tick(T);
    expect(cardsIn(s, "loop-studio.up-")).toHaveLength(1);
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:up-approved" }, { episode_key: "x", state: "approved", started_at: T + 30, ended_at: null, source: "board", observed_at: T + 30 });
    s.upsert("config", { project: "fx", file: "roles.conf", key: "studio" }, { value: ROW });
    await m.tick(T + 60);
    expect(cardsIn(s, "loop-studio.up-")).toEqual([]);
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:up-approved" })!.ended_at).toBe(T + 60);
    expect(m.orca.of("terminal-close")).toEqual([]);
    // Owed again on the same place and rung: a new card, not the cleared one's key.
    s.upsert("config", { project: "fx", file: "roles.conf", key: "studio" }, { value: `${ROW} up` });
    await m.tick(T + 120);
    await m.tick(T + 180);
    expect(cardsIn(s, "loop-studio.up-")).toHaveLength(1);
  });

  test("a limited Studio takes the limit move, and its studio:approved is not cleared by the move-up", async () => {
    const s = low({ mode: "ask" });
    s.upsert("observed_workers", { project: "fx", wt: STUDIO }, { tail: notice });
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" }, { episode_key: "x", state: "approved", started_at: T - 5, ended_at: null, source: "board", observed_at: T - 5 });
    const d = decider(s, OTHER);
    await d.loop.tick(T);
    expect(d.moves()).toHaveLength(1);
    expect(d.moves()[0]!.payload).toMatchObject({ why: "limit", account: "acct-b" });
    expect(upCards(d)).toEqual([]);
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" })!.ended_at).toBeNull();
  });

  test("no move: rung 1 full (the pick stays on rung 2), an unplaceable Studio, rungs that differ only in effort, a Studio on rung 1", async () => {
    const cases: [Store, Pick][] = [
      [low(), LOW],
      [low({ model: "haiku" }), TOP],
      [low({ row: "claude opus ondemand high claude:opus:low - up", model: "opus" }), { ...TOP, rung: 1 }],
      [low({ model: "opus" }), TOP],
    ];
    for (const [s, p] of cases) {
      const d = decider(s, p);
      await d.loop.tick(T);
      expect(d.moves()).toEqual([]);
      expect(d.cards()).toEqual([]);
    }
  });

  test("moved back up: the new tab on the pick, studio_moved why back-up, studio:up stamped, studio:up-approved ended", async () => {
    const s = low({ mode: "ask" }), m = mover(s, TOP);
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:up-approved" }, { episode_key: "x", state: "approved", started_at: T - 5, ended_at: null, source: "board", observed_at: T - 5 });
    await m.tick(T);
    expect(m.orca.of("terminal-close").map((c) => c.args)).toEqual([["term_s"]]);
    const start = m.orca.of("studio-start");
    expect(start).toHaveLength(1);
    expect(start[0]!.args.slice(0, 3)).toEqual([STUDIO, "acct-b", "opus"]);
    expect(start[0]!.args[5]).toContain("moved back up from claude:acct-a to claude:acct-b");
    expect(payloads(s, "studio_moved")).toMatchObject([{ previous: "term_s", from: "claude:acct-a", to: "claude:acct-b", model: "opus", why: "back-up" }]);
    expect(studioMember(s)).toMatchObject({ account: "acct-b", model: "opus" });
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:up" })).toMatchObject({ state: "started", started_at: T });
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:up-approved" })!.ended_at).toBe(T);
  });

  test("the started move-up ends only studio:up-approved, never the limit path's studio:approved", async () => {
    const s = low({ mode: "ask" }), d = decider(s, TOP);
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:up-approved" }, { episode_key: "x", state: "approved", started_at: T - 5, ended_at: null, source: "board", observed_at: T - 5 });
    await d.loop.tick(T);
    const a = d.moves()[0]!;
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" }, { episode_key: "y", state: "approved", started_at: T, ended_at: null, source: "board", observed_at: T });
    const orca = new FakeBackend(), act = new LoopActuator({ orca });
    expect(await studio.exec(a, { store: s, project: "fx", tick: 1, now: T + 5, fired: [], poked: new Set<string>(), act })).toMatchObject({ done: true });
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:up-approved" })!.ended_at).toBe(T + 5);
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" })!.ended_at).toBeNull();
  });
});

// The broken Studio's card as liveness.ts files it, stood in observed_alerts the way the observer keeps it.
const card = (s: Store, handle = "term_s") => s.upsert("observed_alerts", { project: "fx", id: "loop-_studio-x" },
  { doc: JSON.stringify({ id: "loop-_studio-x", title: "Studio not responding", kind: "agent_broken", restart: true, handle, options: ["Restart Studio", "It's fine"] }), observed_at: T });
// The Studio reconciler with the real actuator and fulfillers over a fake Orca.
function restarter(s: Store) {
  const orca = new FakeBackend();
  orca.agents = [{ wt: STUDIO, handle: "term_s", title: "claude" }, { wt: STUDIO, handle: "term_l", title: "ds-loop briefing" }];
  const act = new LoopActuator({ orca });
  const loop = new Loop(s, { observers: [], reconcilers: [studioRec] }, act, { projects: () => ["fx"] });
  return { orca, tick: async (at: number) => { await loop.tick(at); await act.drain(); } };
}
const approval = (s: Store) => s.get("episodes", { project: "fx", subject: MOVE, kind: RESTART_APPROVED });

describe("studio-hung-agent-broken U2: the operator's Restart Studio", () => {
  const x = (s: Store, act = new LoopActuator({ orca: new FakeBackend() })) => ({ store: s, project: "fx", tick: 1, now: T, fired: [], poked: new Set<string>(), act });
  const answer = (s: Store, said?: string) => studio.exec({ project: "fx", squad: null, member: null, subject: "req:1", kind: "dismiss", episode: "req:1",
    payload: { id: "loop-_studio-x", ...(said === undefined ? {} : { answer: said }) } }, x(s));
  test("answered Restart Studio while it is not ready: one restart on its own account and model, its tab closed once, the approval ended", async () => {
    const s = rig({ draft: "half a thought" }), r = restarter(s);
    expect(studioReady(s, "fx", T).ready).toBe(false);
    card(s);
    expect(await answer(s, " restart studio ")).toMatchObject({ done: true });
    expect(approval(s)).toMatchObject({ state: "approved", ended_at: null, source: "board", result: "term_s" });
    expect(payloads(s, "studio_move_approved")).toEqual([{ alert: "loop-_studio-x", why: "restart", handle: "term_s" }]);
    await r.tick(T + 10);
    expect(r.orca.of("terminal-close").map((c) => c.args)).toEqual([["term_s"]]);
    const start = r.orca.of("studio-start");
    expect(start).toHaveLength(1);
    expect(start[0]!.args.slice(0, 4)).toEqual([STUDIO, "acct-a", "opus", "-"]);
    expect(start[0]!.args[5]).toContain("the operator restarted it from the board");
    const handle = String(studioMember(s).handle);
    expect(handle).toMatch(/^term_\d+$/);
    expect(studioMember(s)).toMatchObject({ account: "acct-a", agent: "claude", model: "opus" });
    expect(payloads(s, "studio_moved")).toEqual([{ handle, previous: "term_s", from: "claude:acct-a", to: "claude:acct-a", model: "opus", why: "restart" }]);
    expect(approval(s)).toMatchObject({ state: "ended", ended_at: T + 10 });
    await r.tick(T + 400);
    expect(r.orca.of("terminal-close")).toHaveLength(1);
    expect(r.orca.of("studio-start")).toHaveLength(1);
  });

  test("a restart whose close fails: nothing started, the approval ended, one Needs-you Studio move failed card", async () => {
    const s = rig({ draft: "half a thought" }), r = restarter(s);
    r.orca.closeFails.add("term_s");
    card(s);
    await answer(s, "Restart Studio");
    await r.tick(T + 10);
    expect(r.orca.of("studio-start")).toEqual([]);
    expect(approval(s)).toMatchObject({ state: "ended" });
    const cards = cardsIn(s, "loop-studio.move-");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ title: "Studio move failed", kind: "restart_failed" });
    expect(String(cards[0]!.question)).toContain("could not close the Studio's tab term_s to restart it");
    await r.tick(T + 400);
    expect(r.orca.of("terminal-close")).toHaveLength(1);
  });

  test("a restart whose own claim ended without move() ending it: the approval is ended, nothing filed again", async () => {
    const s = rig({ draft: "half a thought" });
    card(s);
    await answer(s, "Restart Studio");
    const ep = `restart|term_s@${approval(s)!.started_at}`;
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "action:studio-move" }, { episode_key: ep, state: "failed", started_at: T, ended_at: T + 5, source: "loop", observed_at: T + 5 });
    const ctx = { store: s, project: "fx", tick: 1, now: T + 10, fired: [], poked: new Set() } as never;
    expect(studioRec.run(ctx).filter((y) => y.kind === "studio-move")).toEqual([]);
    expect(approval(s)).toMatchObject({ state: "ended", ended_at: T + 10 });
  });

  test("a replay of the restart closes nothing: after the close it only starts, after the start it does nothing", async () => {
    const s = rig({ draft: "half a thought" });
    card(s);
    await answer(s, "Restart Studio");
    const a = studioRec.run({ store: s, project: "fx", tick: 1, now: T + 5, fired: [], poked: new Set() } as never).find((y) => y.kind === "studio-move")!;
    expect(a.payload).toMatchObject({ handle: "term_s", agent: "claude", account: "acct-a", model: "opus", why: "restart" });
    const orca = new FakeBackend(), ex = x(s, new LoopActuator({ orca }));
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:move" }, { episode_key: a.episode, state: "closed", started_at: T, source: "loop", observed_at: T });
    expect(await studio.exec(a, ex)).toMatchObject({ done: true });
    expect(orca.of("terminal-close")).toEqual([]);
    expect(orca.of("studio-start")).toHaveLength(1);
    expect(await studio.exec(a, ex)).toMatchObject({ done: true, result: "already started" });
    expect(orca.of("terminal-close")).toEqual([]);
    expect(orca.of("studio-start")).toHaveLength(1);
  });

  test("It's fine, Dismiss or any other answer only clears the card: no approval, no move", async () => {
    for (const said of ["It's fine", undefined, "restarted it myself"]) {
      const s = rig(), r = restarter(s);
      card(s);
      expect(await answer(s, said)).toMatchObject({ done: true });
      expect(s.db.query("SELECT 1 FROM observed_alerts WHERE project = 'fx' AND id = 'loop-_studio-x'").get()).toBeNull();
      expect(approval(s)).toBeNull();
      await r.tick(T + 10);
      expect(r.orca.of("terminal-close")).toEqual([]);
      expect(r.orca.of("studio-start")).toEqual([]);
    }
  });

  test("an approval for a terminal that is no longer the Studio's ends with no move; a limit card's \"move it\" files no restart", async () => {
    const s = rig(), r = restarter(s);
    card(s, "term_old");
    await answer(s, "Restart Studio");
    await r.tick(T + 10);
    expect(r.orca.of("terminal-close")).toEqual([]);
    expect(approval(s)).toMatchObject({ state: "ended", ended_at: T + 10 });
    const u = rig(), ru = restarter(u);
    u.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:approved" }, { episode_key: "x", state: "approved", started_at: T - 5, ended_at: null, source: "board", observed_at: T - 5 });
    await ru.tick(T + 10);
    expect(ru.orca.of("terminal-close")).toEqual([]);
  });
});

describe("Studio menu U2: Restart Studio from the board, now or when idle", () => {
  const prompt = (s: Store, draft = "") => s.upsert("observed_terminals", { project: "fx", handle: "term_s" }, { tail: `│ ❯ ${draft} │\n` });
  const x = (s: Store, orca = new FakeBackend()) => ({ store: s, project: "fx", tick: 1, now: T, fired: [], poked: new Set<string>(), act: new LoopActuator({ orca }) });
  const run = (s: Store, at: number) => studioRec.run({ store: s, project: "fx", tick: 1, now: at, fired: [], poked: new Set() } as never).filter((y) => y.kind === "studio-move");
  const claim = (s: Store, episode: string, state: string, ended: number | null) =>
    s.upsert("episodes", { project: "fx", subject: MOVE, kind: "action:studio-move" }, { episode_key: episode, state, started_at: T, ended_at: ended, source: "loop", observed_at: T });

  test("a restart asked by `ds restart` tells the new Studio that command restarted it", async () => {
    const s = rig(), r = restarter(s);
    expect(boardRestart(s, "fx", T, "now", "command")).toBe("wanted");
    await r.tick(T + 10);
    const start = r.orca.of("studio-start");
    expect(start).toHaveLength(1);
    expect(start[0]!.args[5]).toContain("the operator restarted it with `ds restart`, on claude:acct-a");
  });

  test("an idle restart on a working Studio files no move; the first idle moment restarts it once, on its own account and model", async () => {
    const s = rig({ draft: "half a thought" }), r = restarter(s);
    expect(boardRestart(s, "fx", T, "idle")).toBe("wanted");
    expect(approval(s)).toMatchObject({ state: "approved", ended_at: null, source: "board", episode_key: `board@${T}` });
    expect(restartWish(s, "fx")).toMatchObject({ handle: "term_s", mode: "idle", source: "header", at: T });
    expect(payloads(s, "studio_move_approved")).toEqual([{ why: "restart", handle: "term_s", mode: "idle", source: "header" }]);
    await r.tick(T + 10);
    await r.tick(T + 60);
    expect(r.orca.of("terminal-close")).toHaveLength(0);
    expect(r.orca.of("studio-start")).toHaveLength(0);
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:move" })).toBeNull();
    expect(approval(s)!.ended_at).toBeNull();
    prompt(s);
    await r.tick(T + 120);
    expect(r.orca.of("terminal-close").map((c) => c.args)).toEqual([["term_s"]]);
    const start = r.orca.of("studio-start");
    expect(start).toHaveLength(1);
    expect(start[0]!.args.slice(0, 4)).toEqual([STUDIO, "acct-a", "opus", "-"]);
    expect(start[0]!.args[5]).toContain("the operator restarted it from the board, on claude:acct-a");
    expect(start[0]!.args[5]).not.toContain("not responding");
    expect(approval(s)).toMatchObject({ state: "ended", ended_at: T + 120 });
    await r.tick(T + 400);
    expect(r.orca.of("terminal-close")).toHaveLength(1);
    expect(r.orca.of("studio-start")).toHaveLength(1);
  });

  test("an idle try that finds the Studio busy again before the close keeps the tab and the wish; the next idle moment restarts it", async () => {
    const s = rig();
    boardRestart(s, "fx", T, "idle");
    const [a] = run(s, T + 5);
    expect(a!.episode).toBe(`restart|term_s@${T}|${T + 5}`);
    expect(a!.payload).toMatchObject({ handle: "term_s", why: "restart", by: "header", mode: "idle" });
    prompt(s, "typing again");
    const orca = new FakeBackend();
    expect(await studio.exec(a!, x(s, orca))).toMatchObject({ done: true, result: expect.stringContaining("not moved") });
    expect(orca.of("terminal-close")).toHaveLength(0);
    expect(s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:move" })).toMatchObject({ state: "not moved", result: "busy" });
    claim(s, a!.episode, "done", T + 6);
    expect(run(s, T + 10)).toHaveLength(0);
    expect(approval(s)!.ended_at).toBeNull();
    prompt(s);
    const r = restarter(s);
    await r.tick(T + 300);
    expect(r.orca.of("terminal-close").map((c) => c.args)).toEqual([["term_s"]]);
    expect(r.orca.of("studio-start")).toHaveLength(1);
    expect(approval(s)).toMatchObject({ state: "ended", ended_at: T + 300 });
  });

  test("Restart now upgrades a waiting idle restart: the busy Studio is restarted at once, on the same wish", async () => {
    const s = rig({ draft: "half a thought" }), r = restarter(s);
    expect(boardRestart(s, "fx", T, "idle")).toBe("wanted");
    expect(boardRestart(s, "fx", T + 1, "idle")).toBe("waiting");
    expect(boardRestart(s, "fx", T + 2, "now")).toBe("upgraded");
    expect(restartWish(s, "fx")).toMatchObject({ handle: "term_s", mode: "now", at: T, key: `board@${T}` });
    expect(payloads(s, "studio_restart_upgraded")).toEqual([{ handle: "term_s", source: "header" }]);
    expect(boardRestart(s, "fx", T + 3, "now")).toBe("restarting");
    expect(boardRestart(s, "fx", T + 3, "idle")).toBe("restarting");
    await r.tick(T + 10);
    expect(r.orca.of("terminal-close").map((c) => c.args)).toEqual([["term_s"]]);
    expect(r.orca.of("studio-start")).toHaveLength(1);
    expect(approval(s)).toMatchObject({ state: "ended" });
  });

  test("the card's Restart Studio upgrades a waiting idle restart too, and its restart says the Studio was not responding", async () => {
    const s = rig({ draft: "half a thought" }), r = restarter(s);
    boardRestart(s, "fx", T, "idle");
    card(s);
    await studio.exec({ project: "fx", squad: null, member: null, subject: "req:1", kind: "dismiss", episode: "req:1", payload: { id: "loop-_studio-x", answer: "Restart Studio" } }, x(s));
    expect(approval(s)).toMatchObject({ episode_key: `board@${T}`, started_at: T, result: "term_s", ended_at: null });
    expect(restartWish(s, "fx")).toMatchObject({ mode: "now", source: "alert" });
    await r.tick(T + 10);
    expect(r.orca.of("terminal-close")).toHaveLength(1);
    expect(r.orca.of("studio-start")[0]!.args[5]).toContain("the operator restarted it from the board (it was not responding)");
  });

  test("Cancel restart before any move ends the wish and nothing restarts; with nothing waiting it is refused", async () => {
    const s = rig({ draft: "half a thought" }), r = restarter(s);
    boardRestart(s, "fx", T, "idle");
    expect(cancelRestart(s, "fx", T + 5)).toBe("cancelled");
    expect(approval(s)).toMatchObject({ state: "cancelled", ended_at: T + 5 });
    expect(payloads(s, "studio_restart_cancelled")).toEqual([{ handle: "term_s", episode: `board@${T}` }]);
    expect(cancelRestart(s, "fx", T + 6)).toBe("none");
    prompt(s);
    await r.tick(T + 200);
    expect(r.orca.of("terminal-close")).toHaveLength(0);
    expect(r.orca.of("studio-start")).toHaveLength(0);
  });

  test("Cancel restart after a move was filed but before its claim: the move closes nothing; after the claim Cancel is refused", async () => {
    const s = rig();
    boardRestart(s, "fx", T, "idle");
    const [a] = run(s, T + 5);
    expect(cancelRestart(s, "fx", T + 6)).toBe("cancelled");
    const orca = new FakeBackend();
    expect(await studio.exec(a!, x(s, orca))).toMatchObject({ done: true, result: "not moved: the restart was cancelled" });
    expect(orca.of("terminal-close")).toHaveLength(0);
    expect(orca.of("studio-start")).toHaveLength(0);
    const u = rig();
    boardRestart(u, "fx", T, "idle");
    const [b] = run(u, T + 5);
    claim(u, b!.episode, "running", null);
    expect(cancelRestart(u, "fx", T + 6)).toBe("claimed");
    expect(boardRestart(u, "fx", T + 6, "now")).toBe("restarting");
    expect(approval(u)!.ended_at).toBeNull();
    const n = rig();
    boardRestart(n, "fx", T, "now");
    expect(cancelRestart(n, "fx", T + 1)).toBe("claimed");
  });

  test("a Studio gone while its restart waits ends the wish; one with no terminal or already moving files none", () => {
    const s = rig({ draft: "half a thought" });
    boardRestart(s, "fx", T, "idle");
    s.db.run("UPDATE members SET status = 'gone', handle = NULL WHERE project = 'fx' AND squad = '_studio'");
    expect(run(s, T + 10)).toHaveLength(0);
    expect(approval(s)).toMatchObject({ state: "ended", ended_at: T + 10 });
    const none = rig({ handle: null });
    expect(boardRestart(none, "fx", T, "now")).toBe("not running");
    expect(approval(none)).toBeNull();
    const busy = rig();
    wantStudioStart(busy, "fx", { agent: "claude", account: "acct-a", model: "opus", effort: "-" } as never, T - 1);
    expect(boardRestart(busy, "fx", T, "now")).toBe("busy");
    expect(approval(busy)).toBeNull();
  });
});

// U52a (project-start): a Studio off Orca (dispatcher.json studio_backend tmux, a `local::` studio_wt) is closed
// by its own terminal id and started through the contract driver on the fake tmux; a shell beside it stays.
describe("U52a: start and restart a Studio off Orca", () => {
  const env = ["DS_ORCA_DATA", "DS_CLAUDE_SYSTEM_JSON_DIR", "DS_LOOP_STUDIO_PROMPT_S", "DS_STATE_ROOT", "DS_LOOP_BG_TIMEOUT_S", "DS_LOOP_SEND_TRIES", "DS_LOOP_RETRY_S"] as const;
  const saved = Object.fromEntries(env.map((k) => [k, process.env[k]]));
  afterEach(() => { for (const k of env) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });

  // The fake tmux, its Claude prompt shown once a launch line is typed (prompt: false keeps a bare shell).
  function tmux(prompt = true) {
    const fake = fakeContract({}, { name: "tmux", now: () => T });
    const backend = { caps: fake.caps, call: (async (op: string, req: { id?: string; text?: string }) => {
      const r = await fake.call(op as never, req as never);
      if (prompt && op === "terminal.send" && String(req.text ?? "").startsWith("exec bash")) fake.terms.get(req.id!)!.lines.push("╭───╮", "│ ❯ │", "╰───╯");
      return r;
    }) as FakeContract["call"] };
    return { fake, act: new LoopActuator({ orca: new FakeBackend(), fulfillers: [], backends: () => ({ backend, caps: fake.caps }) }) };
  }

  // The fixture project with its Studio on tmux in a temp folder: the Studio's terminal (DS_GEN g0, adopted,
  // idle at an empty prompt) and an operator's shell beside it.
  async function offRig(prompt = true) {
    const s = rig(), dir = mkdtempSync(join(tmpdir(), "zzstudiooff-")); temps.push(dir);
    mkdirSync(join(dir, "orca", "claude-profiles", "acct-b", "home"), { recursive: true });
    mkdirSync(join(dir, "orca", "claude-profiles", "acct-a", "home"), { recursive: true });
    process.env.DS_ORCA_DATA = join(dir, "orca");
    process.env.DS_STATE_ROOT = dirname(s.db.filename);   // the launch line reads this loop.db's accounts table
    process.env.DS_CLAUDE_SYSTEM_JSON_DIR = join(dir, "orca");
    const path = join(dir, "studio"); mkdirSync(path);
    const wt = `local::${path}`, proj = s.get("projects", { label: "fx" })!;
    s.upsert("projects", { label: "fx" }, { studio_wt: wt, doc: JSON.stringify({ ...JSON.parse(String(proj.doc ?? "{}")), studio_backend: "tmux" }), observed_at: T });
    const t = tmux(prompt);
    const old = await t.fake.call("terminal.create", { cwd: path, env: { DS_GEN: "g0" }, label: "studio", group: "_studio" });
    const shell = await t.fake.call("terminal.create", { cwd: path, label: "shell" });
    if (!old.ok || !shell.ok) throw new Error("fake create");
    s.db.run("DELETE FROM members WHERE project = 'fx' AND squad = '_studio'");
    s.upsert("members", { project: "fx", squad: "_studio", wt }, { role: "studio", suffix: "", agent: "claude", model: "opus", account: "acct-a", handle: old.terminal.id, gen: "g0", status: "running", observed_at: T, updated_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: old.terminal.id }, { wt, title: "_studio/studio", tail: "│ ❯  │\n", tail_at: T,
      doc: JSON.stringify({ identity: null, gen: "g0", last_output_at: T - 900, unread: 0 }), gone_at: null, observed_at: T });
    s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", tail: notice, tail_at: T, since: T - 900, last_output_at: T - 900, limited: null, gone_at: null, suspect: 0, observed_at: T });
    return { s, ...t, wt, path, old: old.terminal.id, shell: shell.terminal.id };
  }
  const move = (r: { s: Store; act: LoopActuator; old: string }, p: Row, episode = "e1") => studio.exec({ project: "fx", squad: null, member: null, subject: MOVE, kind: "studio-move", episode,
    payload: { handle: r.old, agent: "claude", model: "opus", effort: "-", ...p } }, { store: r.s, project: "fx", tick: 1, now: T + 10, fired: [], poked: new Set<string>(), act: r.act });
  const ops = (f: FakeContract, op: string) => f.calls.filter((c) => c.op === op).map((c) => c.req as Row);

  test("a restart closes only the Studio's terminal, starts one new Studio with the Studio's launch line, and records it", async () => {
    const r = await offRig();
    const res = await move(r, { account: "acct-a", from: "claude:acct-a", why: "restart" });
    const m = studioMember(r.s), handle = String(m.handle);
    expect(res).toEqual({ done: true, result: `moved to claude:acct-a: ${handle}` });
    expect(ops(r.fake, "terminal.close").map((c) => c.id)).toEqual([r.old]);
    expect(ops(r.fake, "terminal.create")).toHaveLength(3);   // the rig's two, then the new Studio's
    expect([...r.fake.terms.keys()].sort()).toEqual([r.shell, handle].sort());
    const made = r.fake.terms.get(handle)!;
    expect(made.t).toMatchObject({ cwd: r.path, label: "studio", group: "_studio" });
    expect(made.env).toMatchObject({ DS_BACKEND: "tmux", DS_WT: r.path, DS_MEMBER: "fx/_studio/studio" });
    expect(m).toMatchObject({ gen: made.env.DS_GEN, account: "acct-a", model: "opus" });
    const typed = String(ops(r.fake, "terminal.send").at(-1)!.text), file = /^exec bash '(.*)'$/.exec(typed)![1]!;
    const line = readFileSync(file, "utf8");
    expect(line).toContain("--model opus");
    expect(line).not.toContain("--effort");
    expect(line).toContain("--settings");
    expect(line.replace(/\\/g, "")).toContain("the operator restarted it from the board");
    expect(payloads(r.s, "studio_moved")).toEqual([{ handle, previous: r.old, from: "claude:acct-a", to: "claude:acct-a", model: "opus", why: "restart" }]);
    expect(await move(r, { account: "acct-a", from: "claude:acct-a", why: "restart" })).toMatchObject({ done: true, result: "already started" });
    expect(ops(r.fake, "terminal.create")).toHaveLength(3);
  });

  test("an account move gives one new Studio on the picked account in the same folder; the shell stays", async () => {
    const r = await offRig();
    expect(studioReady(r.s, "fx", T + 10).ready).toBe(true);
    expect(await move(r, { account: "acct-b", from: "claude:acct-a" })).toMatchObject({ done: true });
    const m = studioMember(r.s), made = r.fake.terms.get(String(m.handle))!;
    expect(m).toMatchObject({ account: "acct-b" });
    expect(made.t.cwd).toBe(r.path);
    expect(readFileSync(/^exec bash '(.*)'$/.exec(String(ops(r.fake, "terminal.send").at(-1)!.text))![1]!, "utf8")).toContain(join("claude-profiles", "acct-b", "home"));
    expect(r.fake.terms.has(r.shell)).toBe(true);
    expect(r.fake.terms.has(r.old)).toBe(false);
  });

  test("a move to an account `ds account add` made launches on its row's folder", async () => {
    const r = await offRig(), folder = join(r.path, "..", "ds", "acct-d");
    mkdirSync(folder, { recursive: true });
    r.s.upsert("accounts", { agent: "claude", account: "acct-d" }, { label: "d", source: "ds", config_dir: folder, observed_at: T });
    await move(r, { account: "acct-d", from: "claude:acct-a" });
    const typed = String(ops(r.fake, "terminal.send").at(-1)!.text);
    const line = readFileSync(/^exec bash '(.*)'$/.exec(typed)![1]!, "utf8");
    expect(line).toContain(`CLAUDE_CONFIG_DIR=${folder}`);
    expect(line).not.toContain("claude-profiles");
  });

  test("a replay after the start began gets that terminal back: no second Studio", async () => {
    const r = await offRig();
    expect(await move(r, { account: "acct-a", from: "claude:acct-a", why: "restart" })).toMatchObject({ done: true });
    const first = String(studioMember(r.s).handle);
    r.s.upsert("episodes", { project: "fx", subject: MOVE, kind: "studio:move" }, { episode_key: "e1", state: "starting", observed_at: T });
    expect(await move(r, { account: "acct-a", from: "claude:acct-a", why: "restart" })).toEqual({ done: true, result: `moved to claude:acct-a: ${first}` });
    expect(ops(r.fake, "terminal.create")).toHaveLength(3);
    expect(ops(r.fake, "terminal.close")).toHaveLength(1);
  });

  test("a Studio whose Claude prompt never shows is closed again and carded; the shell stays", async () => {
    process.env.DS_LOOP_STUDIO_PROMPT_S = "1";
    const r = await offRig(false);
    const res = await move(r, { account: "acct-a", from: "claude:acct-a", why: "restart" }) as { result: string };
    expect(res.result).toMatch(/^closed, not started: Claude's prompt did not show on its terminal within 1s$/);
    expect([...r.fake.terms.keys()]).toEqual([r.shell]);
    expect(ops(r.fake, "terminal.close")).toHaveLength(2);
    const cards = cardsIn(r.s, "loop-studio.move-");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ title: "Studio move failed" });
    expect(studioMember(r.s).handle).toBeNull();
  });

  test("U53: a first start (why start) closes nothing and starts one Studio with the launch line; the shell stays", async () => {
    const r = await offRig();
    await r.fake.call("terminal.close", { cwd: r.path, id: r.old });
    r.s.db.run("UPDATE members SET handle = NULL, gen = NULL WHERE project = 'fx' AND squad = '_studio'");
    r.s.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = 'fx' AND handle = ?", [T, r.old]);
    const closes = ops(r.fake, "terminal.close").length;
    const res = await studio.exec({ project: "fx", squad: null, member: null, subject: MOVE, kind: "studio-move", episode: "s1",
      payload: { agent: "claude", account: "acct-a", model: "opus", effort: "-", from: "claude:acct-a", why: "start" } },
    { store: r.s, project: "fx", tick: 1, now: T + 10, fired: [], poked: new Set<string>(), act: r.act });
    const m = studioMember(r.s), handle = String(m.handle);
    expect(res).toEqual({ done: true, result: `moved to claude:acct-a: ${handle}` });
    expect(ops(r.fake, "terminal.close")).toHaveLength(closes);
    expect([...r.fake.terms.keys()].sort()).toEqual([r.shell, handle].sort());
    const made = r.fake.terms.get(handle)!;
    expect(made.env).toMatchObject({ DS_BACKEND: "tmux", DS_WT: r.path, DS_MEMBER: "fx/_studio/studio" });
    expect(m).toMatchObject({ gen: made.env.DS_GEN, account: "acct-a", model: "opus" });
    const file = /^exec bash '(.*)'$/.exec(String(ops(r.fake, "terminal.send").at(-1)!.text))![1]!;
    expect(readFileSync(file, "utf8").replace(/\\/g, "")).toContain("the operator started the project with `ds up`");
    expect(payloads(r.s, "studio_moved")).toEqual([{ handle, previous: null, from: "claude:acct-a", to: "claude:acct-a", model: "opus", why: "start" }]);
  });

  // U37: the fresh-start guard is the squad sweep's; a Studio start sweeps nothing, so a loop terminal mid-turn in
  // its folder neither blocks it nor is closed.
  test("U37: a Studio start beside a loop terminal mid-turn closes nothing and starts one Studio, no agent_busy", async () => {
    const r = await offRig();
    await r.fake.call("terminal.close", { cwd: r.path, id: r.old });
    r.s.db.run("UPDATE members SET handle = NULL, gen = NULL WHERE project = 'fx' AND squad = '_studio'");
    r.s.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = 'fx' AND handle = ?", [T, r.old]);
    const other = await r.fake.call("terminal.create", { cwd: r.path, env: { DS_GEN: "g9" }, label: "studio", group: "_studio" });
    if (!other.ok) throw new Error("fake create");
    r.fake.setState(other.terminal.id, "working");
    const closes = ops(r.fake, "terminal.close").length;
    const res = await studio.exec({ project: "fx", squad: null, member: null, subject: MOVE, kind: "studio-move", episode: "s1",
      payload: { agent: "claude", account: "acct-a", model: "opus", effort: "-", from: "claude:acct-a", why: "start" } },
    { store: r.s, project: "fx", tick: 1, now: T + 10, fired: [], poked: new Set<string>(), act: r.act });
    const handle = String(studioMember(r.s).handle);
    expect(res).toEqual({ done: true, result: `moved to claude:acct-a: ${handle}` });
    expect(ops(r.fake, "terminal.close")).toHaveLength(closes);
    expect([...r.fake.terms.keys()].sort()).toEqual([r.shell, other.terminal.id, handle].sort());
    expect(ops(r.fake, "agent.state")).toEqual([]);
  });

  // A Studio that is down on tmux, its Start Studio pressed on the board, the loop ticking on the fake tmux. Its last
  // terminal's row is gone.
  async function pressed(prompt: boolean) {
    const r = await offRig(prompt);
    await r.fake.call("terminal.close", { cwd: r.path, id: r.old });
    r.s.db.run("UPDATE members SET handle = NULL, status = 'gone' WHERE project = 'fx' AND squad = '_studio'");
    r.s.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = 'fx' AND handle = ?", [T, r.old]);
    expect(studioLive(r.s, "fx", T + 5).state).toBe("down");
    expect(boardStart(r.s, "fx", T + 5, { source: "header" })).toBe("wanted");
    const state = (at: number) => studioLive(r.s, "fx", at).state;
    const loopOn = (act: LoopActuator) => new Loop(r.s, { observers: [], reconcilers: [studioRec, pending] }, act, { projects: () => ["fx"] });
    return { ...r, state, loopOn };
  }

  test("a start from the board that fails: starting while it runs, then down with Start Studio working again", async () => {
    process.env.DS_LOOP_STUDIO_PROMPT_S = "1";
    const r = await pressed(false), act = new LoopActuator({ orca: new FakeBackend(), backends: () => ({ backend: r.fake, caps: r.fake.caps }) });
    expect(r.state(T + 5)).toBe("starting");
    await r.loopOn(act).tick(T + 10);
    expect(r.state(T + 11)).toBe("starting");
    await act.drain();
    expect(payloads(r.s, "studio_move_failed")).toHaveLength(1);
    expect(r.state(T + 12)).toBe("down");
    expect(boardStart(r.s, "fx", T + 12, { source: "header" })).toBe("wanted");
  });

  test("a start that never answers is given up: down, not starting for ever", async () => {
    Object.assign(process.env, { DS_LOOP_BG_TIMEOUT_S: "1", DS_LOOP_SEND_TRIES: "2", DS_LOOP_RETRY_S: "60" });
    const r = await pressed(true);
    const hung = { caps: r.fake.caps, call: (async (op: string, req: unknown) => op === "terminal.create" ? new Promise(() => {}) : r.fake.call(op as never, req as never)) as FakeContract["call"] };
    const act = new LoopActuator({ orca: new FakeBackend(), backends: () => ({ backend: hung, caps: r.fake.caps }) }), loop = r.loopOn(act);
    const seen: string[] = [];
    for (let at = T + 10; at < T + 1000 && seen.at(-1) !== "down"; at += 61) {
      await loop.tick(at); await act.drain();
      seen.push(r.state(at + 1));
    }
    expect(seen[0]).toBe("starting");
    expect(seen.at(-1)).toBe("down");
  }, 20_000);

  test("claudePrompt: Claude's input row, boxed or not; a shell's `> ` continuation is not one", () => {
    expect(claudePrompt("╭──╮\n│ ❯ │\n╰──╯")).toBe(true);
    expect(claudePrompt("❯ ")).toBe(true);
    expect(claudePrompt("│ > hello │")).toBe(true);
    expect(claudePrompt("$ exec bash '/x'\n> ")).toBe(false);
    expect(claudePrompt("user@host:~$ ")).toBe(false);
  });
});

// U54 (project-start): `ds up fx --backend herdr` on a project whose Studio runs on tmux. The new Studio starts on the
// fake herdr in the new folder, the old one is closed on the fake tmux, and the project switches: dispatcher.json,
// default_backend, the `_studio` row carried with its account history.
describe("U54: moving a project's Studio to another backend (why backend)", () => {
  const env = ["DS_ORCA_DATA", "DS_CLAUDE_SYSTEM_JSON_DIR"] as const;
  const saved = Object.fromEntries(env.map((k) => [k, process.env[k]]));
  afterEach(() => { for (const k of env) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });

  function fake(name: string, crash: { close: number }) {
    const f = fakeContract({}, { name, now: () => T });
    const backend = { caps: f.caps, call: (async (op: string, req: { id?: string; text?: string }) => {
      if (op === "terminal.close" && crash.close > 0) { crash.close--; throw new Error("the loop died mid-close"); }
      const r = await f.call(op as never, req as never);
      if (op === "terminal.send" && String(req.text ?? "").startsWith("exec bash")) f.terms.get(req.id!)!.lines.push("╭───╮", "│ ❯ │", "╰───╯");
      return r;
    }) as FakeContract["call"] };
    return { f, backend };
  }

  async function rigMove(o: { crash?: number } = {}) {
    const s = rig(), dir = mkdtempSync(join(tmpdir(), "zzstudiobackend-")); temps.push(dir);
    mkdirSync(join(dir, "orca", "claude-profiles", "acct-a", "home"), { recursive: true });
    process.env.DS_ORCA_DATA = join(dir, "orca");
    process.env.DS_CLAUDE_SYSTEM_JSON_DIR = join(dir, "orca");
    const oldPath = join(dir, "studio"), newPath = join(dir, "studio-herdr"); mkdirSync(oldPath); mkdirSync(newPath);
    const wt = `local::${oldPath}`, newWt = `local::${newPath}`, proj = s.get("projects", { label: "fx" })!;
    s.upsert("projects", { label: "fx" }, { studio_wt: wt, doc: JSON.stringify({ ...JSON.parse(String(proj.doc ?? "{}")), studio_backend: "tmux" }), observed_at: T });
    s.db.run("UPDATE squads SET status = 'closed' WHERE project = 'fx'");
    const crash = { close: o.crash ?? 0 }, tm = fake("tmux", crash), hd = fake("herdr", crash);
    const act = new LoopActuator({ orca: new FakeBackend(), fulfillers: [], backends: (name) => name === "herdr" ? { backend: hd.backend, caps: hd.f.caps } : { backend: tm.backend, caps: tm.f.caps } });
    const old = await tm.f.call("terminal.create", { cwd: oldPath, env: { DS_GEN: "g0" }, label: "studio", group: "_studio" });
    if (!old.ok) throw new Error("fake create");
    s.db.run("DELETE FROM members WHERE project = 'fx' AND squad = '_studio'");
    s.upsert("members", { project: "fx", squad: "_studio", wt }, { role: "studio", suffix: "", agent: "claude", model: "opus", account: "acct-a", limited_until: T + 3600,
      handle: old.terminal.id, gen: "g0", status: "running", observed_at: T, updated_at: T });
    s.upsert("observed_terminals", { project: "fx", handle: old.terminal.id }, { wt, title: "_studio/studio", tail: "│ ❯  │\n", tail_at: T,
      doc: JSON.stringify({ identity: null, gen: "g0", last_output_at: T - 900, unread: 0 }), gone_at: null, observed_at: T });
    const id = studioMember(s).id;
    const episode = wantStudioBackend(s, "fx", { backend: "herdr", provider: "git", wt: newWt }, T);
    return { s, act, tmux: tm.f, herdr: hd.f, wt, newWt, newPath, old: old.terminal.id, id, episode };
  }
  type R = Awaited<ReturnType<typeof rigMove>>;
  const actions = (r: R) => studioRec.run({ store: r.s, project: "fx", tick: 1, now: T + 5, fired: [], poked: new Set<string>() } as never)
    .filter((a) => a.kind === "studio-move");
  const go = (r: R, a: Action) => studio.exec(a, { store: r.s, project: "fx", tick: 1, now: T + 10, fired: [], poked: new Set<string>(), act: r.act });
  const ops = (f: FakeContract, op: string) => f.calls.filter((c) => c.op === op).map((c) => c.req as Row);
  const disp = (r: R) => JSON.parse(readFileSync(join(r.s.root, "fx", "dispatcher.json"), "utf8"));
  const wish = (r: R) => r.s.get("episodes", { project: "fx", subject: MOVE, kind: BACKEND_WANTED });

  test("the wish becomes one studio-move, why backend, on the Studio's own pick and handle", async () => {
    const r = await rigMove(), a = actions(r);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ episode: r.episode, member: r.wt, payload: { handle: r.old, agent: "claude", account: "acct-a", model: "opus", why: "backend", backend: "herdr", provider: "git", wt: r.newWt } });
  });

  test("tmux to herdr: one new Studio on herdr in the new folder, the old one closed on tmux, the project switched, account history kept", async () => {
    const r = await rigMove();
    const res = await go(r, actions(r)[0]!) as { result: string };
    const m = studioMember(r.s), handle = String(m.handle);
    expect(res.result).toBe(`moved to herdr: ${handle}`);
    expect([...r.herdr.terms.keys()]).toEqual([handle]);
    expect(r.herdr.terms.get(handle)!.env).toMatchObject({ DS_BACKEND: "herdr", DS_WT: r.newPath, DS_MEMBER: "fx/_studio/studio" });
    expect(ops(r.tmux, "terminal.close").map((c) => c.id)).toEqual([r.old]);
    expect([...r.tmux.terms.keys()]).toEqual([]);
    expect(m).toMatchObject({ id: r.id, wt: r.newWt, account: "acct-a", limited_until: T + 3600, model: "opus", gen: r.herdr.terms.get(handle)!.env.DS_GEN });
    expect(disp(r)).toMatchObject({ studio_backend: "herdr", studio_wt: r.newWt });
    expect(r.s.get("projects", { label: "fx" })).toMatchObject({ studio_wt: r.newWt });
    expect(r.s.get("config", { project: "fx", file: "limits.conf", key: "default_backend" })).toBeNull();
    expect(payloads(r.s, "studio_moved")).toEqual([expect.objectContaining({ handle, previous: r.old, why: "backend", backend: "herdr", was: "tmux", wt: r.newWt, old_wt: r.wt })]);
    expect(wish(r)).toMatchObject({ state: "ended" });
    expect(await go(r, actions(r)[0] ?? { project: "fx", squad: null, member: null, subject: MOVE, kind: "studio-move", episode: r.episode,
      payload: { agent: "claude", account: "acct-a", why: "backend", backend: "herdr", wt: r.newWt } })).toMatchObject({ done: true, result: "already started" });
    expect(ops(r.herdr, "terminal.create")).toHaveLength(1);
  });

  test("a crash between the start and the close: the replay starts nothing more and closes the old one: exactly one Studio", async () => {
    const r = await rigMove(), a = actions(r)[0]!, upsert = r.s.upsert.bind(r.s);
    // The loop dies as it records the close step: the new Studio runs, the old one too.
    r.s.upsert = ((t: string, k: Row, set: Row) => { if (set.state === "closing") throw new Error("the loop died"); return upsert(t, k, set); }) as Store["upsert"];
    await expect(go(r, a)).rejects.toThrow("the loop died");
    r.s.upsert = upsert;
    expect(r.s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:move" })).toMatchObject({ state: "begun" });
    expect(r.herdr.terms.size + r.tmux.terms.size).toBe(2);
    expect(existsSync(join(r.s.root, "fx", "dispatcher.json")) ? disp(r).studio_backend : undefined).not.toBe("herdr");
    expect(await go(r, a)).toMatchObject({ done: true });
    expect(ops(r.tmux, "terminal.close").map((c) => c.id)).toEqual([r.old]);
    expect(ops(r.herdr, "terminal.create")).toHaveLength(1);
    expect(r.herdr.terms.size + r.tmux.terms.size).toBe(1);
    expect(studioMember(r.s)).toMatchObject({ id: r.id, wt: r.newWt, handle: [...r.herdr.terms.keys()][0] });
  });

  test("a close that fails: the project still switches to the new Studio, and one card names the old terminal to close", async () => {
    const r = await rigMove({ crash: 1 });
    expect(await go(r, actions(r)[0]!)).toMatchObject({ done: true });
    expect(disp(r)).toMatchObject({ studio_backend: "herdr", studio_wt: r.newWt });
    const cards = cardsIn(r.s, "loop-studio.move-");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ title: "Old Studio still open" });
    expect(JSON.stringify(cards[0])).toContain(r.old);
  });

  test("a crash right after the start: the replay gets that terminal back from the ledger, no second Studio", async () => {
    const r = await rigMove(), a = actions(r)[0]!, upsert = r.s.upsert.bind(r.s);
    // The loop dies as it records the new terminal: the step stays "starting", nothing closed or switched.
    r.s.upsert = ((t: string, k: Row, set: Row) => { if (set.state === "begun") throw new Error("the loop died"); return upsert(t, k, set); }) as Store["upsert"];
    await expect(go(r, a)).rejects.toThrow("the loop died");
    r.s.upsert = upsert;
    expect(r.s.get("episodes", { project: "fx", subject: MOVE, kind: "studio:move" })).toMatchObject({ state: "starting" });
    expect(ops(r.tmux, "terminal.close")).toEqual([]);
    const first = [...r.herdr.terms.keys()][0]!;
    expect(await go(r, a)).toEqual({ done: true, result: `moved to herdr: ${first}` });
    expect(ops(r.herdr, "terminal.create")).toHaveLength(1);
    expect(ops(r.tmux, "terminal.close").map((c) => c.id)).toEqual([r.old]);
    expect(disp(r)).toMatchObject({ studio_backend: "herdr", studio_wt: r.newWt });
    expect(studioMember(r.s)).toMatchObject({ id: r.id, wt: r.newWt, handle: first });
    expect(r.s.db.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'studio_moved'").get()).toMatchObject({ n: 1 });
  });

  test("a paused squad: not moved, naming it; nothing started, closed or switched", async () => {
    const r = await rigMove();
    const topic = String((r.s.db.query("SELECT topic FROM squads WHERE project = 'fx' ORDER BY topic LIMIT 1").get() as Row).topic);
    r.s.db.run("UPDATE squads SET status = 'suspended' WHERE project = 'fx' AND topic = ?", [topic]);
    const res = await go(r, actions(r)[0]!) as { result: string };
    expect(res.result).toContain(`squad ${topic} is still open on tmux (a paused squad counts)`);
    expect(ops(r.herdr, "terminal.create")).toEqual([]);
    expect(ops(r.tmux, "terminal.close")).toEqual([]);
    expect(studioMember(r.s)).toMatchObject({ wt: r.wt, handle: r.old });
    expect(disp(r)).not.toHaveProperty("studio_backend", "herdr");
    expect(wish(r)).toMatchObject({ state: "ended" });
    expect(actions(r)).toEqual([]);
  });
});

describe("U53: ds up's first start of the Studio (why start)", () => {
  // The Studio reconciler with the real actuator and fulfillers over a fake Orca, as restarter() above.
  function starter(s: Store) {
    const orca = new FakeBackend();
    orca.agents = [{ wt: STUDIO, handle: "term_l", title: "ds-loop briefing" }];
    const act = new LoopActuator({ orca });
    const loop = new Loop(s, { observers: [], reconcilers: [studioRec] }, act, { projects: () => ["fx"] });
    return { orca, tick: async (at: number) => { await loop.tick(at); await act.drain(); } };
  }
  // The fixture project whose Studio is not running: no handle, its tab gone, only the ds-loop pane left.
  function fresh(): Store {
    const s = rig({ handle: null });
    s.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = 'fx' AND handle = 'term_s'", [T]);
    return s;
  }
  const wish = (s: Store) => s.get("episodes", { project: "fx", subject: MOVE, kind: START_WANTED });

  test("one studio-move on the wish's pick: studio-start once, briefed as started by ds up, nothing closed, the wish ended", async () => {
    const s = fresh(), r = starter(s);
    expect(wantStudioStart(s, "fx", { account: "acct-b", model: "sonnet", effort: "high" }, T)).toBe(`start@${T}`);
    await r.tick(T + 10);
    expect(r.orca.of("terminal-close")).toEqual([]);
    const start = r.orca.of("studio-start");
    expect(start).toHaveLength(1);
    expect(start[0]!.args.slice(0, 4)).toEqual([STUDIO, "acct-b", "sonnet", "high"]);
    expect(start[0]!.args[5]).toContain("the operator started the project with `ds up`");
    const handle = String(studioMember(s).handle);
    expect(handle).toMatch(/^term_\d+$/);
    expect(payloads(s, "studio_moved")).toEqual([{ handle, previous: null, from: "claude:acct-b", to: "claude:acct-b", model: "sonnet", why: "start" }]);
    expect(wish(s)).toMatchObject({ state: "ended", ended_at: T + 10 });
    await r.tick(T + 400);
    expect(r.orca.of("studio-start")).toHaveLength(1);
  });

  test("no pick in the wish: the default account and the roster's model, as studio-start's dashes", async () => {
    const s = fresh(), r = starter(s);
    wantStudioStart(s, "fx", {}, T);
    await r.tick(T + 10);
    expect(r.orca.of("studio-start")[0]!.args.slice(0, 4)).toEqual([STUDIO, "-", "-", "-"]);
    expect(studioMember(s)).toMatchObject({ account: null });
  });

  test("a Studio already running in the worktree: the wish ends with no start and no close", async () => {
    const s = rig(), r = starter(s);
    wantStudioStart(s, "fx", { account: "acct-a" }, T);
    await r.tick(T + 10);
    expect(r.orca.of("studio-start")).toEqual([]);
    expect(r.orca.of("terminal-close")).toEqual([]);
    expect(wish(s)).toMatchObject({ state: "running", ended_at: T + 10 });
  });

  test("a project whose Studio worktree the loop does not know yet: it waits, then starts once it is known", async () => {
    const s = fresh(), r = starter(s);
    s.upsert("projects", { label: "fx" }, { studio_wt: null, observed_at: T });
    wantStudioStart(s, "fx", { account: "acct-a" }, T);
    await r.tick(T + 10);
    expect(r.orca.of("studio-start")).toEqual([]);
    expect(wish(s)).toMatchObject({ ended_at: null });
    s.upsert("projects", { label: "fx" }, { studio_wt: STUDIO, observed_at: T });
    await r.tick(T + 20);
    expect(r.orca.of("studio-start")).toHaveLength(1);
  });

  test("a start that fails: one Studio start failed card with the manual command, the wish ended, never tried again", async () => {
    const s = fresh(), r = starter(s);
    r.orca.fail("studio-start", { code: 1, out: "", err: "studio-start: the TUI never came up" });
    wantStudioStart(s, "fx", { account: "acct-a", model: "opus" }, T);
    await r.tick(T + 10);
    expect(payloads(s, "studio_move_failed")).toMatchObject([{ handle: null, to: "claude:acct-a", step: "start" }]);
    const cards = cardsIn(s, `loop-${MOVE}-`);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ title: "Studio start failed" });
    expect(String(cards[0]!.question)).toContain("claude --model opus");
    expect(wish(s)).toMatchObject({ state: "ended" });
    await r.tick(T + 60);
    await r.tick(T + 600);
    expect(r.orca.of("studio-start")).toHaveLength(1);
    expect(r.orca.of("terminal-close")).toEqual([]);
  });
});

describe("post-reboot-system-check U3: the Studio not running card and its Start Studio", () => {
  // The fixture project after a reboot: its Studio member gone with no handle, no terminal and no worker left in the
  // Studio worktree, which is a real folder (a temp dir) unless `folder: false`. The studio roster row picks opus, high.
  function down(o: { folder?: boolean } = {}) {
    const s = rig({ handle: null });
    const dir = mkdtempSync(join(tmpdir(), "zzstudiowt-")); temps.push(dir);
    const path = o.folder === false ? join(dir, "gone") : dir;
    const wt = `0a1b2c3d-0000-4000-8000-00000000d3a0::${path}`;
    s.db.run("UPDATE projects SET studio_wt = ? WHERE label = 'fx'", [wt]);
    s.db.run("UPDATE members SET wt = ?, status = 'gone' WHERE project = 'fx' AND squad = '_studio'", [wt]);
    s.upsert("observed_workers", { project: "fx", wt }, { state: "idle", gone_at: T - 3600, observed_at: T });
    s.upsert("config", { project: "fx", file: "roles.conf", key: "studio" }, { value: "claude opus ondemand high", observed_at: T });
    const orca = new FakeBackend();
    const act = new LoopActuator({ orca });
    const loop = new Loop(s, { observers: [], reconcilers: [studioRec] }, act, { projects: () => ["fx"] });
    return { s, wt, path, orca, tick: async (at: number) => { await loop.tick(at); await act.drain(); } };
  }
  type Card = { id: string; title: string; question: string; start?: boolean; options?: string[]; kind?: string };
  const cards = (s: Store): Card[] => {
    const f = join(s.root, "fx", "alerts.json");
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Card[]).filter((a) => a.id.startsWith("sweep-studio.start-")) : [];
  };
  // Stands the card in observed_alerts as the observer keeps it, then answers it the way the board does.
  const press = (s: Store, card: Card, said: string) => {
    s.upsert("observed_alerts", { project: "fx", id: card.id }, { doc: JSON.stringify(card), observed_at: T });
    return studio.exec({ project: "fx", squad: null, member: null, subject: "req:1", kind: "dismiss", episode: "req:1", payload: { id: card.id, answer: said } },
      { store: s, project: "fx", tick: 1, now: T + 200, fired: [], poked: new Set<string>(), act: new LoopActuator({ orca: new FakeBackend() }) });
  };
  const wish = (s: Store) => s.get("episodes", { project: "fx", subject: MOVE, kind: START_WANTED });
  // What the observer sees once the start opened its tab: a claude terminal in the Studio worktree.
  const seen = (s: Store, wt: string, handle: string) => s.upsert("observed_terminals", { project: "fx", handle },
    { wt, title: "claude", doc: JSON.stringify({ identity: "claude" }), gone_at: null, observed_at: T });

  test("(a) a gone Studio gets one Studio not running card after the wait, none before it, never a second", async () => {
    const r = down();
    await r.tick(T);
    await r.tick(T + 60);
    expect(cards(r.s)).toEqual([]);
    await r.tick(T + 130);
    const c = cards(r.s);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ title: "Studio not running", kind: "studio_start", start: true, options: ["Start Studio", "Not now"] });
    expect(c[0]!.question).toContain("The fx Studio is not running (last seen ");
    await r.tick(T + 200);
    await r.tick(T + 900);
    expect(cards(r.s).map((x) => x.id)).toEqual([c[0]!.id]);
  });

  describe("the gap after a move, before a listing has seen the new terminal", () => {
    // A restart that finished at T+10: the old tab's row is gone, the member holds a handle no listing has seen.
    function moved() {
      const r = down();
      r.s.db.run("UPDATE members SET handle = 'term_new', status = NULL, updated_at = ? WHERE project = 'fx' AND squad = '_studio'", [T + 10]);
      return r;
    }
    const listed = (s: Store, at: number) => adoptStudio(s, "fx", at);
    test("after a finished restart: starting, Start Studio answers already, Restart is busy, no Studio not running card", async () => {
      const r = moved();
      expect(studioLive(r.s, "fx", T + 20).state).toBe("starting");
      expect(boardStart(r.s, "fx", T + 20, { source: "header" })).toBe("already");
      expect(boardRestart(r.s, "fx", T + 20, "now")).toBe("busy");
      expect(wish(r.s)).toBeNull();
      for (const at of [T + 20, T + 150, T + 300]) await r.tick(at);
      expect(cards(r.s).length).toBe(0);
    });
    test("a start wish already open files nothing while the handle is unlisted, and ends as running once it is listed", async () => {
      const r = moved();
      wantStudioStart(r.s, "fx", {}, T + 15, "board");
      await r.tick(T + 20);
      expect(r.orca.of("studio-start").length).toBe(0);
      expect(wish(r.s)?.ended_at).toBeNull();
      seen(r.s, r.wt, "term_new");
      await r.tick(T + 40);
      expect(r.orca.of("studio-start").length).toBe(0);
      expect(wish(r.s)).toMatchObject({ state: "running", ended_at: T + 40 });
    });
    test("after the listing: running", () => {
      const r = moved();
      seen(r.s, r.wt, "term_new");
      listed(r.s, T + 40);
      expect(studioLive(r.s, "fx", T + 40).state).toBe("running");
    });
    test("a listing without the new tab releases the handle: down, and Start Studio works again", () => {
      const r = moved();
      listed(r.s, T + 40);
      expect(studioMember(r.s).handle).toBeNull();
      expect(studioLive(r.s, "fx", T + 40).state).toBe("down");
      expect(boardStart(r.s, "fx", T + 40, { source: "header" })).toBe("wanted");
    });
    test("a Studio that died (its row stamped gone_at) is down at once", () => {
      const r = moved();
      r.s.upsert("observed_terminals", { project: "fx", handle: "term_new" }, { wt: r.wt, gone_at: T + 15, observed_at: T + 15 });
      expect(studioLive(r.s, "fx", T + 20).state).toBe("down");
      expect(boardStart(r.s, "fx", T + 20, { source: "header" })).toBe("wanted");
    });
    // tmux counts its pane ids from %0 again once its server restarts, so the id a move records may still name an
    // earlier terminal's row.
    function reused(row: { gen?: string; gone: number | null }, gen: string | null = "g-new") {
      const r = moved();
      r.s.db.run("UPDATE members SET gen = ? WHERE project = 'fx' AND squad = '_studio'", [gen]);
      r.s.upsert("observed_terminals", { project: "fx", handle: "term_new" },
        { wt: r.wt, title: "_studio/studio", doc: JSON.stringify({ identity: null, gen: row.gen ?? null }), gone_at: row.gone, observed_at: T - 900 });
      return r;
    }
    for (const [name, row, gen] of [
      ["a gone row of another generation", { gen: "g-old", gone: T - 900 }, "g-new"],
      ["a row of another generation that went gone while the move ran", { gen: "g-old", gone: T + 12 }, "g-new"],
      ["a gone row with no generation, gone before the move", { gone: T - 900 }, "g-new"],
      ["a gone row, no generation on either, gone the second the move recorded the handle", { gone: T + 10 }, null],
    ] as const) {
      test(`the new terminal's id is a reused one (${name}): still starting, no second start`, async () => {
        const r = reused(row, gen);
        expect(studioLive(r.s, "fx", T + 20).state).toBe("starting");
        expect(boardStart(r.s, "fx", T + 20, { source: "header" })).toBe("already");
        expect(boardRestart(r.s, "fx", T + 20, "now")).toBe("busy");
        wantStudioStart(r.s, "fx", {}, T + 15, "up");
        await r.tick(T + 20);
        expect(r.orca.of("studio-start").length).toBe(0);
        expect(studioLive(r.s, "fx", T + 10 + UNLISTED_S - 1).state).toBe("starting");
      });
    }
    test("a reused id no listing ever sees: the gap ends after UNLISTED_S", () => {
      const r = reused({ gen: "g-old", gone: T - 900 });
      expect(studioLive(r.s, "fx", T + 10 + UNLISTED_S).state).toBe("down");
    });
    test("a Studio that died (its own generation's row stamped gone_at) is down at once", () => {
      const r = reused({ gen: "g-new", gone: T + 10 });
      expect(studioLive(r.s, "fx", T + 20).state).toBe("down");
      expect(boardStart(r.s, "fx", T + 20, { source: "header" })).toBe("wanted");
    });
    test("no listing ever comes: the gap ends after UNLISTED_S", () => {
      const r = moved();
      expect(studioLive(r.s, "fx", T + 10 + UNLISTED_S - 1).state).toBe("starting");
      expect(studioLive(r.s, "fx", T + 10 + UNLISTED_S).state).toBe("down");
    });
  });

  describe("a terminal listing from before the move", () => {
    // The real observer on a Studio that held term_old. `list(during)` runs one tick of it: the listing is answered
    // with the tabs as they are, and `during` runs before the answer reaches the observer.
    type Rig = { s: Store; list: (at: number, during?: () => void, tick?: number) => Promise<void>; tabs: (...handles: string[]) => void; fresh: string; old: string };
    async function onOrca(): Promise<Rig> {
      const r = down(), o = FakeOrca.recorded(ORCA_RECORDED);
      r.s.db.run("UPDATE members SET handle = 'term_old', status = 'running' WHERE project = 'fx' AND squad = '_studio'");
      o.worktrees.push({ ...structuredClone(o.worktrees[0]!), worktreeId: r.wt, path: r.path, isArchived: false });
      const tabs = (...handles: string[]) => { o.tabs = handles.map((handle) => ({ handle, worktreeId: r.wt, title: "claude", agentIdentity: "claude", connected: true, writable: true })); };
      let hook: (() => void) | undefined;
      const real = o.terminals.bind(o);
      o.terminals = async () => { const l = await real(); hook?.(); return l; };
      const obs = orcaObserver(o);
      const list = async (at: number, during?: () => void, tick = at) => {
        hook = during;
        await obs.run({ store: r.s, project: "fx", tick, now: at, fired: [], poked: new Set() });
      };
      return { s: r.s, list, tabs, fresh: "term_new", old: "term_old" };
    }
    async function onContract(): Promise<Rig> {
      const r = down(), wt = `local::${r.path}`;
      const fake = fakeContract({ state: "none" }, { name: "tmux", now: () => T });
      const ids: Record<string, string> = {};
      for (const [name, gen] of [["term_old", "g1"], ["term_new", "g2"]] as const) {
        const c = await fake.call("terminal.create", { cwd: r.path, label: "studio", env: { DS_GEN: gen } });
        if (!c.ok) throw new Error(c.error.message);
        ids[name] = c.terminal.id;
      }
      const all = new Map(fake.terms);
      const tabs = (...handles: string[]) => { fake.terms.clear(); for (const h of handles) fake.terms.set(h, all.get(h)!); };
      const doc = JSON.parse(String(r.s.get("projects", { label: "fx" })?.doc ?? "{}"));
      r.s.upsert("projects", { label: "fx" }, { studio_wt: wt, doc: JSON.stringify({ ...doc, studio_backend: "tmux" }), observed_at: T });
      r.s.db.run("UPDATE members SET wt = ?, handle = ?, gen = 'g1', status = 'running' WHERE project = 'fx' AND squad = '_studio'", [wt, ids.term_old!]);
      let hook: (() => void) | undefined;
      const backend = { ...fake, call: (async (op, req) => { const a = await fake.call(op, req); if (op === "terminal.list") hook?.(); return a; }) as typeof fake.call };
      const obs = contractObserver({ backends: () => ({ backend, caps: fake.caps }), walk: async () => [] });
      const list = async (at: number, during?: () => void, tick = at) => {
        hook = during;
        await obs.run({ store: r.s, project: "fx", tick, now: at, fired: [], poked: new Set() });
      };
      return { s: r.s, list, tabs, fresh: ids.term_new!, old: ids.term_old! };
    }
    const record = (x: Rig, handle: string | null) => () => {
      x.s.db.run("UPDATE members SET handle = ?, status = NULL, updated_at = ? WHERE project = 'fx' AND squad = '_studio'", [handle, T + 10]);
    };

    for (const [name, make] of [["Orca", onOrca], ["a contract backend", onContract]] as const) {
      describe(name, () => {
        // The listing is under way, without the new tab, when the move records it.
        async function raced() {
          const x = await make();
          x.tabs();
          await x.list(T + 20, record(x, x.fresh));
          return x;
        }
        test("keeps the handle the move recorded during it: starting, Start Studio answers already", async () => {
          const x = await raced();
          expect(studioMember(x.s).handle).toBe(x.fresh);
          expect(payloads(x.s, "studio_released").length).toBe(0);
          expect(studioLive(x.s, "fx", T + 20).state).toBe("starting");
          expect(boardStart(x.s, "fx", T + 20, { source: "header" })).toBe("already");
        });
        test("the next listing with the new tab: running", async () => {
          const x = await raced();
          x.tabs(x.fresh);
          await x.list(T + 40);
          expect(studioMember(x.s).handle).toBe(x.fresh);
          expect(studioLive(x.s, "fx", T + 40).state).toBe("running");
        });
        test("the next listing without it: released, down", async () => {
          const x = await raced();
          await x.list(T + 40);
          expect(studioMember(x.s).handle).toBeNull();
          expect(payloads(x.s, "studio_released")).toMatchObject([{ previous: x.fresh }]);
          expect(studioLive(x.s, "fx", T + 40).state).toBe("down");
        });
        test("a listing that still shows the closed tab does not adopt it back", async () => {
          const x = await make();
          x.tabs(x.old);
          await x.list(T + 20, record(x, null));
          expect(studioMember(x.s).handle).toBeNull();
          expect(payloads(x.s, "studio_adopted").length).toBe(0);
        });
        test("a Studio that really quit is released at the first listing that misses it", async () => {
          const x = await make();
          x.tabs();
          await x.list(T + 20);
          expect(studioMember(x.s).handle).toBeNull();
          expect(payloads(x.s, "studio_released")).toMatchObject([{ previous: x.old }]);
        });
      });
    }

    test("Orca: the listing is shared per tick, so a move recorded before this project reads it is kept too", async () => {
      const x = await onOrca();
      x.tabs(x.old);
      await x.list(T + 20, undefined, 7);
      expect(studioMember(x.s).handle).toBe("term_old");
      record(x, "term_new")();
      await x.list(T + 25, undefined, 7);
      expect(studioMember(x.s).handle).toBe("term_new");
    });
  });

  describe("Start Studio outside the card (header, chat, Doctor)", () => {
    const press2 = (s: Store, source: "header" | "doctor" = "header") => boardStart(s, "fx", T + 200, { source });
    test("a down Studio gets one board start on the roster's pick and one studio-move why start; a second press files nothing", async () => {
      const r = down();
      expect(studioLive(r.s, "fx")).toEqual({ state: "down", others: [] });
      expect(press2(r.s, "doctor")).toBe("wanted");
      expect(payloads(r.s, "studio_start_wanted")).toEqual([{ source: "doctor", episode: `start@${T + 200}`, wt: r.wt }]);
      expect(studioLive(r.s, "fx").state).toBe("starting");
      expect(press2(r.s)).toBe("already");
      await r.tick(T + 210);
      expect(r.orca.of("studio-start")).toHaveLength(1);
      expect(payloads(r.s, "studio_moved")).toMatchObject([{ why: "start" }]);
    });
    test("a running Studio refuses", () => {
      const r = down();
      seen(r.s, r.wt, "term_up");
      r.s.db.run("UPDATE members SET handle = 'term_up', status = NULL WHERE project = 'fx' AND squad = '_studio'");
      expect(studioLive(r.s, "fx").state).toBe("running");
      expect(press2(r.s)).toBe("already");
      expect(wish(r.s)).toBeNull();
    });
    test("an open restart or backend wish refuses", () => {
      for (const kind of [RESTART_APPROVED, BACKEND_WANTED]) {
        const r = down();
        r.s.upsert("episodes", { project: "fx", subject: MOVE, kind }, { source: "test", state: "wanted", started_at: T, ended_at: null, observed_at: T });
        expect(press2(r.s)).toBe("already");
        expect(wish(r.s)).toBeNull();
        expect(studioLive(r.s, "fx").state).toBe("starting");
      }
    });
    test("a studio-move claim in flight (a limit move) refuses", () => {
      const r = down();
      r.s.upsert("episodes", { project: "fx", subject: MOVE, kind: "action:studio-move" }, { source: "loop", state: "running", episode_key: "limit@1", started_at: T, ended_at: null, observed_at: T });
      expect(press2(r.s)).toBe("already");
      expect(wish(r.s)).toBeNull();
    });
    test("a missing folder refuses and says so; a project under removal files nothing", () => {
      const r = down({ folder: false });
      expect(studioLive(r.s, "fx").state).toBe("no-folder");
      expect(press2(r.s)).toBe("no worktree");
      expect(wish(r.s)).toBeNull();
      const q = down();
      q.s.db.run("INSERT INTO requests (key, kind, payload, created_at) VALUES ('rm-fx', 'remove-project', ?, ?)", [JSON.stringify({ label: "fx" }), T]);
      expect(press2(q.s)).toBe("removing");
      expect(wish(q.s)).toBeNull();
    });
    const adopt = (s: Store): Card[] => {
      const f = join(s.root, "fx", "alerts.json");
      return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts as Card[]).filter((a) => a.id.startsWith("sweep-studio.adopt-")) : [];
    };
    // A live worker row in the Studio worktree and only the ds-loop pane open there: nothing to adopt.
    function unadopted(o: { folder?: boolean } = {}) {
      const r = down(o);
      r.s.upsert("observed_workers", { project: "fx", wt: r.wt }, { state: "idle", gone_at: null, observed_at: T });
      r.s.upsert("observed_terminals", { project: "fx", handle: "term_loop" }, { wt: r.wt, title: "ds-loop briefing", doc: "{}", gone_at: null, observed_at: T });
      return r;
    }
    test("no candidate and the folder there: the not-adopted card offers Start Studio, and the press is taken", async () => {
      const r = unadopted();
      expect(studioLive(r.s, "fx")).toEqual({ state: "down", others: ["ds-loop briefing"] });
      for (const at of [T, T + 130, T + 260]) await r.tick(at);
      const c = adopt(r.s);
      expect(c).toHaveLength(1);
      expect(c[0]).toMatchObject({ kind: "studio_start", start: true, options: ["Start Studio", "Not now"] });
      expect(await press(r.s, c[0]!, "Start Studio")).toMatchObject({ done: true });
      expect(wish(r.s)).toMatchObject({ state: "wanted", source: "board" });
    });
    test("no folder: the not-adopted card has no button", async () => {
      const r = unadopted({ folder: false });
      for (const at of [T, T + 130, T + 260]) await r.tick(at);
      for (const c of adopt(r.s)) expect(c.start).toBeUndefined();
    });
    test("a standing card of the old form is cleared and raised again with the button", async () => {
      const r = unadopted();
      for (const at of [T, T + 130, T + 260]) await r.tick(at);
      r.s.db.run("UPDATE episodes SET episode_key = ? WHERE project = 'fx' AND subject = 'studio.adopt'", [`adopt|${r.wt}`]);
      expect(adopt(r.s)).toHaveLength(1);
      for (const at of [T + 400, T + 530, T + 660]) await r.tick(at);
      expect(adopt(r.s)).toMatchObject([{ start: true }]);
      expect(r.s.get("episodes", { project: "fx", subject: "studio.adopt" })!.episode_key).toStartWith(`adopt|start|${r.wt}|`);
    });
  });

  test("(b)+(d) Start Studio files one board start and one studio-move why start in its worktree; the adopted Studio clears the card", async () => {
    const r = down();
    await r.tick(T);
    await r.tick(T + 130);
    const [c] = cards(r.s);
    expect(await press(r.s, c!, "Start Studio")).toMatchObject({ done: true });
    expect(wish(r.s)).toMatchObject({ state: "wanted", ended_at: null, source: "board", result: JSON.stringify({ model: "opus", effort: "high" }) });
    expect(payloads(r.s, "studio_start_wanted")).toEqual([{ source: "alert", alert: c!.id, episode: `start@${T + 200}`, wt: r.wt }]);
    // A second press (the card is already resolved) files nothing more.
    await press(r.s, c!, "Start Studio");
    expect(r.s.db.query("SELECT COUNT(*) AS n FROM episodes WHERE project = 'fx' AND subject = ? AND kind = ?").get(MOVE, START_WANTED)).toEqual({ n: 1 });
    await r.tick(T + 210);
    const start = r.orca.of("studio-start");
    expect(start).toHaveLength(1);
    expect(start[0]!.args.slice(0, 4)).toEqual([r.wt, "-", "opus", "high"]);
    expect(start[0]!.args[5]).toContain("the operator started it from the board (it was not running)");
    expect(r.orca.of("terminal-close")).toEqual([]);
    const handle = String(studioMember(r.s).handle);
    expect(payloads(r.s, "studio_moved")).toMatchObject([{ handle, previous: null, why: "start" }]);
    expect(wish(r.s)).toMatchObject({ state: "ended" });
    seen(r.s, r.wt, handle);
    await r.tick(T + 240);
    await r.tick(T + 600);
    expect(cards(r.s)).toEqual([]);
    expect(r.orca.of("studio-start")).toHaveLength(1);
  });

  test("(d) a Studio started by hand while the card stands clears it; a claude terminal with no worker row never gets one", async () => {
    const r = down();
    await r.tick(T);
    await r.tick(T + 130);
    expect(cards(r.s)).toHaveLength(1);
    seen(r.s, r.wt, "term_h");
    await r.tick(T + 160);
    await r.tick(T + 900);
    expect(cards(r.s)).toEqual([]);
    const q = down();
    seen(q.s, q.wt, "term_q");
    for (const at of [T, T + 130, T + 600]) await q.tick(at);
    expect(cards(q.s)).toEqual([]);
    expect(q.orca.of("studio-start")).toEqual([]);
  });

  test("an Orca leftover worker row with no terminals gets one start card, no adopt card; Start Studio files one start", async () => {
    const r = down();
    r.s.upsert("observed_workers", { project: "fx", wt: r.wt }, { state: "done", gone_at: null, observed_at: T });
    const adopt = () => (existsSync(join(r.s.root, "fx", "alerts.json")) ? (JSON.parse(readFileSync(join(r.s.root, "fx", "alerts.json"), "utf8")).alerts as Card[]) : []).filter((a) => a.id.startsWith("sweep-studio.adopt-"));
    await r.tick(T);
    await r.tick(T + 60);
    expect(cards(r.s)).toEqual([]);
    await r.tick(T + 130);
    await r.tick(T + 900);
    const c = cards(r.s);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ title: "Studio not running", start: true, options: ["Start Studio", "Not now"] });
    expect(adopt()).toEqual([]);
    await press(r.s, c[0]!, "Start Studio");
    expect(wish(r.s)).toMatchObject({ state: "wanted", source: "board" });
    await r.tick(T + 210);
    expect(r.orca.of("studio-start")).toHaveLength(1);
  });

  test("Not now only clears the card: no start, and no card again until the Studio is lost anew", async () => {
    const r = down();
    await r.tick(T);
    await r.tick(T + 130);
    await press(r.s, cards(r.s)[0]!, "Not now");
    expect(wish(r.s)).toBeNull();
    await r.tick(T + 400);
    await r.tick(T + 900);
    expect(cards(r.s)).toEqual([]);
    expect(r.orca.of("studio-start")).toEqual([]);
  });

  test("(c) a running Studio, or a project being removed, gets no card", async () => {
    const run = rig(), o = new FakeBackend(), act = new LoopActuator({ orca: o });
    const loop = new Loop(run, { observers: [], reconcilers: [studioRec] }, act, { projects: () => ["fx"] });
    for (const at of [T, T + 130, T + 600]) { await loop.tick(at); await act.drain(); }
    expect(cards(run)).toEqual([]);
    const r = down();
    r.s.db.run("INSERT INTO requests (key, kind, payload, created_at) VALUES ('rm-fx', 'remove-project', ?, ?)", [JSON.stringify({ label: "fx" }), T]);
    for (const at of [T, T + 130, T + 600]) await r.tick(at);
    expect(cards(r.s)).toEqual([]);
  });

  test("a missing worktree: the card has no Start Studio, names ds up, and files nothing", async () => {
    const r = down({ folder: false });
    await r.tick(T);
    await r.tick(T + 130);
    const c = cards(r.s);
    expect(c).toHaveLength(1);
    expect(c[0]!.title).toBe("Studio not running");
    expect(c[0]!.question).toContain(`its worktree ${r.path} is gone. Run ds up fx on the host`);
    expect(c[0]!.options ?? []).toEqual([]);
    expect(c[0]!.start).toBeUndefined();
    await press(r.s, c[0]!, "Start Studio");
    expect(wish(r.s)).toBeNull();
    await r.tick(T + 400);
    expect(r.orca.of("studio-start")).toEqual([]);
  });

  test("a board start whose worktree went before startStudio ran: no studio-move, the wish ended as no worktree", async () => {
    const r = down();
    wantStudioStart(r.s, "fx", {}, T, "board");
    rmSync(r.path, { recursive: true, force: true });
    await r.tick(T + 10);
    expect(r.orca.of("studio-start")).toEqual([]);
    expect(wish(r.s)).toMatchObject({ state: "no worktree", ended_at: T + 10 });
    expect(payloads(r.s, "studio_start_refused")).toEqual([{ episode: `start@${T}`, why: "the Studio worktree is gone", path: r.path }]);
  });

  test("the worktree gone between the card and the press: no START_WANTED, studio_start_refused, the card again without its button", async () => {
    const r = down();
    await r.tick(T);
    await r.tick(T + 130);
    const [c] = cards(r.s);
    rmSync(r.path, { recursive: true, force: true });
    expect(await press(r.s, c!, "Start Studio")).toMatchObject({ done: true });
    expect(wish(r.s)).toBeNull();
    expect(payloads(r.s, "studio_start_refused")).toEqual([{ why: "the Studio worktree is gone", path: r.path }]);
    for (const at of [T + 210, T + 220, T + 230]) await r.tick(at);
    const again = cards(r.s);
    expect(again).toHaveLength(1);
    expect(again[0]!.question).toContain("Run ds up fx on the host");
    expect(again[0]!.options ?? []).toEqual([]);
    expect(r.orca.of("studio-start")).toEqual([]);
  });
});

describe("limit-reached U4: a limited Studio moves off Claude's limit menu and restarts on an account with room", () => {
  const menu = readFileSync(join(SCREENS, "dialog-weekly-u22.txt"), "utf8");
  // The Studio sits mid-draft (never ready) with its worker's screen showing `tail`.
  const onScreen = (s: Store, tail: string) => s.upsert("observed_workers", { project: "fx", wt: STUDIO }, { state: "idle", tail, tail_at: T, observed_at: T });

  test("limit menu on screen: one move at once, why limit, flagged menu, no studioReady hold", async () => {
    const s = rig({ draft: "half a thought" }); onScreen(s, menu);
    const d = decider(s, OTHER);
    await d.loop.tick(T);
    expect(d.moves()).toHaveLength(1);
    expect(d.moves()[0]).toMatchObject({ subject: MOVE, member: STUDIO, payload: { handle: "term_s", account: "acct-b", from: "claude:acct-a", why: "limit", menu: true } });
  });

  test("the same Studio on a plain busy screen still holds for studioReady", async () => {
    const s = rig({ draft: "half a thought" });
    const d = decider(s, OTHER);
    await d.loop.tick(T);
    expect(d.moves()).toEqual([]);
  });

  test("a menu move goes through the actuator although the prompt holds a draft", async () => {
    const s = rig({ draft: "half a thought" }); onScreen(s, menu);
    const m = mover(s, OTHER);
    await m.tick(T);
    expect(m.orca.of("terminal-close").map((c) => c.args)).toEqual([["term_s"]]);
    expect(m.orca.of("studio-start")).toHaveLength(1);
    expect(payloads(s, "studio_moved")[0]).toMatchObject({ why: "limit", to: "claude:acct-b" });
  });

  describe("Restart", () => {
    const limited = (s: Store) => s.upsert("episodes", { project: "fx", subject: STUDIO, kind: "limited" },
      { state: "weekly", episode_key: "claude/acct-a|weekly", started_at: T - 60, ended_at: T + 7200, source: "loop", observed_at: T });
    const restart = (s: Store, pick: Pick) => {
      const calls: PickArgs[] = [], orca = new FakeBackend();
      orca.agents = [{ wt: STUDIO, handle: "term_s", title: "claude" }, { wt: STUDIO, handle: "term_l", title: "ds-loop briefing" }];
      const act = new LoopActuator({ orca });
      const loop = new Loop(s, { observers: [], reconcilers: [makeStudio({ pick: (a) => { calls.push(a); return pick; } })] }, act, { projects: () => ["fx"] });
      return { orca, calls, tick: async (at: number) => { await loop.tick(at); await act.drain(); } };
    };

    test("a limited Studio restarts on the limit path's pick", async () => {
      const s = rig({ draft: "half a thought" }); limited(s);
      const r = restart(s, OTHER);
      expect(boardRestart(s, "fx", T, "now")).toBe("wanted");
      await r.tick(T + 10);
      expect(r.calls[0]).toMatchObject({ role: "studio", limited: { agent: "claude", account: "acct-a", until: T + 7200 } });
      expect(r.orca.of("studio-start")[0]!.args.slice(0, 4)).toEqual([STUDIO, "acct-b", "sonnet", "-"]);
      expect(payloads(s, "studio_moved")[0]).toMatchObject({ from: "claude:acct-a", to: "claude:acct-b", why: "restart" });
    });

    test("every account full: no move, the wish ends", async () => {
      const s = rig({ draft: "half a thought" }); limited(s);
      const r = restart(s, { wait: T + 7200 });
      boardRestart(s, "fx", T, "now");
      await r.tick(T + 10);
      expect(r.orca.of("terminal-close")).toEqual([]);
      expect(r.orca.of("studio-start")).toEqual([]);
      expect(approval(s)!.ended_at).not.toBeNull();
    });

    test("a Studio that is not limited restarts on its own account and never asks the picker", async () => {
      const s = rig({ draft: "half a thought" });
      const r = restart(s, OTHER);
      boardRestart(s, "fx", T, "now");
      await r.tick(T + 10);
      expect(r.calls).toEqual([]);
      expect(r.orca.of("studio-start")[0]!.args.slice(0, 4)).toEqual([STUDIO, "acct-a", "opus", "-"]);
    });
  });
});
