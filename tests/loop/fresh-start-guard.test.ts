// fresh-start-guard.test.ts — orca-backend-alternatives U37: a contract start's sweep is Orca's fresh-start guard
// (bin/backend/orca.ts guardFreshStart) on tmux, herdr and orca-lite. One member on the contract fake
// (pause-fixture.ts) whose agent's process the walk no longer sees: the decider restarts it, and the start's sweep
// closes the old terminal only when no agent may be mid-turn there (actuator.ts contractStart, oldBusy), closes only
// terminals the loop made, and skips the busy check when a fresh walk found the agent gone (DS_START_OLD_GONE,
// squad/old-gone.ts contractGoneEnv).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./pause-fixture.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import picker from "../../bin/loop/core/decide.ts";
import pauseLifecycle from "../../bin/loop/fulfil/pause.ts";
import pending from "../../bin/loop/fulfil/pending.ts";
import { git } from "../../bin/loop/io/worktrees.ts";
import type { Row } from "../../bin/loop/core/store.ts";
import { contractGoneEnv } from "../../bin/loop/squad/old-gone.ts";

// A refused start is tried again on the next tick (U150's spacing, DS_LOOP_RETRY_S, is tested in actuator.test.ts).
const found = process.env.DS_LOOP_RETRY_S;
beforeAll(() => { process.env.DS_LOOP_RETRY_S = "1"; });
afterAll(() => { if (found === undefined) delete process.env.DS_LOOP_RETRY_S; else process.env.DS_LOOP_RETRY_S = found; });

type F = ReturnType<typeof fixture>;
const startCalls = (f: F) => f.store.db.query("SELECT retry_id, state, settled_at FROM orca_calls WHERE op = 'terminal.create' ORDER BY id").all() as Row[];
// The member's agent process is gone (the walk sees none), so the decider restarts it on the next tick.
function crashed(f: F) { f.stopAgent(); return f; }
async function ticks(f: F, n: number, until = () => false) { for (let i = 0; i < n && !until(); i++) await f.tick(); }

test("an idle old agent: closed, then one new session started", async () => {
  const f = crashed(fixture());
  await ticks(f, 4, () => f.starts.length > 0);
  expect(f.closed()).toEqual([f.term]);
  expect(f.of("terminal.create")).toHaveLength(1);
  expect(f.starts).toHaveLength(1);
  expect(startCalls(f).map((c) => c.state)).toEqual(["completed"]);
});

test("state native, the old agent mid-turn: refused agent_busy, nothing closed or made, the row kept; started after the turn", async () => {
  const f = crashed(fixture());
  f.busy(true);
  await f.tick(); await f.tick();
  expect(f.closed()).toEqual([]);
  expect(f.of("terminal.create")).toHaveLength(0);
  const [row] = startCalls(f);
  expect(startCalls(f)).toEqual([{ retry_id: row.retry_id, state: "busy", settled_at: null }]);
  expect(JSON.parse(String(f.store.get("orca_calls", { retry_id: row.retry_id })?.result)).busy).toContain(`terminal ${f.term}`);
  expect(f.store.get("episodes", { project: "p", subject: `member:${f.store.get("members", f.target)!.id}`, kind: "agent_busy" })?.state).toBe("waiting");
  f.busy(false);
  await ticks(f, 4, () => f.starts.length > 0);
  expect(f.closed()).toEqual([f.term]);
  expect(f.starts).toHaveLength(1);
  expect(startCalls(f)).toEqual([{ retry_id: row.retry_id, state: "completed", settled_at: expect.any(Number) }]);
  expect(f.fake.terms.get(f.starts[0].id)?.t.gen).toBe(String(row.retry_id));
});

test("state none: output within the quiet window refuses agent_busy; once quiet the start goes on", async () => {
  const f = fixture();
  f.fake.caps.state = "none";
  crashed(f);
  const printed = () => { f.fake.terms.get(f.term)!.last = f.now(); };
  f.hooks.before = (op) => { if (op === "terminal.list") printed(); };   // still printing as each start lists
  await f.tick(); await f.tick();
  expect(f.closed()).toEqual([]);
  expect(f.of("terminal.create")).toHaveLength(0);
  expect(startCalls(f).map((c) => c.state)).toEqual(["busy"]);
  expect(f.of("agent.state").filter((r) => r.id === f.term)).toEqual([]);
  f.hooks.before = undefined;
  f.setNow(f.now() + 30);                                             // past chat_quiet_s (10 s)
  await ticks(f, 4, () => f.starts.length > 0);
  expect(f.closed()).toEqual([f.term]);
  expect(f.starts).toHaveLength(1);
});

test("an agent.state read that fails counts as busy: refused, nothing closed", async () => {
  const f = crashed(fixture());
  // Only the start's read fails (it comes right after the start's list); the observer's reads answer.
  let listed = false;
  f.hooks.before = (op) => { if (op === "terminal.list") listed = true; else if (op === "agent.state" && listed) { listed = false; f.fail("agent.state", "pane unreadable"); } };
  await f.tick(); await f.tick();
  expect(f.closed()).toEqual([]);
  expect(f.of("terminal.create")).toHaveLength(0);
  expect(startCalls(f).map((c) => c.state)).toEqual(["busy"]);
  expect(String(JSON.parse(String(f.store.get("orca_calls", { retry_id: startCalls(f)[0].retry_id })?.result)).busy)).toContain("pane unreadable");
});

test("DS_START_OLD_GONE (a fresh walk finds no agent): the old terminal is closed although it reads working", async () => {
  const f = crashed(fixture());
  f.busy(true);
  f.walkVerb(true);
  await ticks(f, 4, () => f.starts.length > 0);
  expect(f.closed()).toEqual([f.term]);
  expect(f.starts).toHaveLength(1);
  expect(startCalls(f).map((c) => c.state)).toEqual(["completed"]);
  expect(f.refused).toEqual([]);
  // The flag only steers the guard: neither the stored request nor the new terminal carries it.
  const stored = JSON.parse(String(f.store.get("orca_calls", { retry_id: startCalls(f)[0].retry_id })?.payload ?? "{}"));
  expect(JSON.stringify(stored)).not.toContain("DS_START_OLD_GONE");
  expect(f.fake.terms.get(f.starts[0].id)?.env.DS_START_OLD_GONE).toBeUndefined();
});

test("a fresh walk that fails or still finds an agent sets no flag: the working agent refuses the start", async () => {
  for (const kind of ["fails", "running"] as const) {
    const f = crashed(fixture());
    f.busy(true);
    f.walkVerb(true);
    // The observer's walk saw no agent; right after it the start's own walk fails, or sees one in the folder
    // (Claude run by hand in an operator's shell).
    const run = f.observer.run.bind(f.observer);
    f.observer.run = async (c) => {
      const r = await run(c);
      if (kind === "fails") f.failWalk(true);
      else f.fake.terms.get(f.shell(f.path))!.lines.push("$ claude --model opus");
      return r;
    };
    await f.tick();
    expect({ kind, closed: f.closed(), created: f.of("terminal.create").length }).toEqual({ kind, closed: [], created: 0 });
    expect({ kind, states: startCalls(f).map((c) => c.state) }).toEqual({ kind, states: ["busy"] });
  }
});

test("an operator's shell in the folder (no gen) is never closed, idle or not", async () => {
  const f = crashed(fixture()), shell = f.shell(f.path), other = f.shell(f.path, "busy shell");
  f.busy(true, other);
  await ticks(f, 4, () => f.starts.length > 0);
  expect(f.closed()).toEqual([f.term]);
  expect(f.live()).toEqual(expect.arrayContaining([shell, other]));
  expect(f.starts).toHaveLength(1);
});

// A start that died once its create answered: the replay finds its own terminal (DS_GEN its retry id) and is past
// the launch, so the guard does not stop it, as the fence does not (U35).
test("a replay that finds its own terminal skips the guard", async () => {
  const f = fixture();
  const repo = join(f.root, "repo"); mkdirSync(repo);
  for (const a of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"]]) {
    const g = await git(["-C", repo, ...a]);
    if (g.code !== 0) throw new Error(g.err);
  }
  f.store.upsert("squads", { project: "p", topic: "one" }, { repo: `path:${repo}` });
  const m = f.store.get("members", f.target)!;
  f.gone();
  f.store.upsert("members", { id: m.id }, { wt: null });
  f.store.want("member", String(m.id), "running", { payload: { prompt: "build" } });
  const pick = async () => ({ agent: "claude", model: "opus", account: "system", effort: null });
  const first = new Loop(f.store, { observers: [f.observer], reconcilers: [picker] }, f.act, { projects: () => ["p"] });
  await new Promise<void>((sent) => {
    f.hooks.after = (op) => { if (op !== "terminal.create") return; sent(); return new Promise<never>(() => {}); };
    void first.tick(f.ctx().now);
  });
  f.hooks.after = undefined;
  const made = f.of("terminal.create")[0];
  // An older loop terminal in the new folder, its agent mid-turn: before the launch it would refuse the start.
  const old = f.agent(String(made.cwd), "g0"); f.stopAgent(old); f.busy(true, old);
  const act = f.actuator({ pick }), at = f.ctx().now;
  await act.boot(f.store, at);
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseLifecycle, pending, picker] }, act, { projects: () => ["p"] });
  loop.boot(at);
  await loop.tick(f.ctx().now); await act.drain();
  expect(startCalls(f).map((c) => c.state)).toEqual(["completed"]);
  expect(f.of("terminal.create")).toHaveLength(1);
  expect(f.starts).toHaveLength(1);
  expect(f.of("agent.state").filter((r) => r.id === old)).toEqual([]);
});

// The flag needs both walks to agree the agent is gone, on this host: the observed walk `none` and a fresh one
// that succeeds and finds none. A side host's member never gets it (its processes are not this host's).
test("contractGoneEnv: the flag only on this host, only when the observed and the fresh walk both find none", async () => {
  const f = crashed(fixture());
  f.busy(true);
  await f.tick();                                                      // the observer records walk none; the restart is refused busy
  f.walkVerb(true);
  const orca = { run: async (op: string, args: string[]) => { calls.push(op); return f.act.orca.run(op, args); } }, calls: string[] = [];
  const m = () => f.store.get("members", f.target)!;
  expect(f.store.get("observed_workers", { project: "p", wt: f.wt })?.walk).toBe("none");
  expect(await contractGoneEnv(f.store, orca as never, m())).toEqual({ DS_START_OLD_GONE: "1" });
  expect(await contractGoneEnv(f.store, orca as never, { ...m(), host: "side1" })).toBeUndefined();
  f.failWalk(true);
  expect(await contractGoneEnv(f.store, orca as never, m())).toBeUndefined();
  f.failWalk(false);
  f.store.upsert("observed_workers", { project: "p", wt: f.wt }, { walk: "unknown" });
  expect(await contractGoneEnv(f.store, orca as never, m())).toBeUndefined();
  expect(calls).toEqual(["agent-accounts", "agent-accounts"]);        // the side host and an unknown walk ask nothing
});

test("herdr says idle but the screen shows a turn running: refused agent_busy; started once the screen is quiet", async () => {
  const f = fixture();
  f.store.db.run("UPDATE squads SET backend = 'herdr'");
  crashed(f);
  const x = f.fake.terms.get(f.term)!;
  x.state = "idle";
  x.lines.push("✻ Thinking… (esc to interrupt)");
  await f.tick(); await f.tick();
  expect(f.closed()).toEqual([]);
  expect(startCalls(f).map((c) => c.state)).toEqual(["busy"]);
  x.lines.pop();
  f.setNow(f.now() + 30);
  await ticks(f, 4, () => f.starts.length > 0);
  expect(f.closed()).toEqual([f.term]);
  expect(f.starts).toHaveLength(1);
});
