// pause-lifecycle.test.ts — pause and Resume for one member of a squad off Orca, on the contract fake
// (pause-fixture.ts, orca-backend-alternatives U17d): delivery, the checkpoint deadline, closure, generations,
// holds, Resume's one fresh start, capacity, and a pause racing a start. The cases that test only the Orca
// Run (its dispatch release, orca.sh's fence) are in pause-lifecycle-run.test.ts.
import pauseResume from "../../bin/loop/reconcilers/pause-resume.ts";
import { beforeAll, afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, GEN } from "./pause-fixture.ts";
import { acknowledge, clearDependency, journalPath, paused, projection } from "../../bin/loop/pause/pause.ts";
import pauseLifecycle from "../../bin/loop/fulfil/pause.ts";
import pending from "../../bin/loop/fulfil/pending.ts";
import member from "../../bin/loop/fulfil/member.ts";
import duplicate from "../../bin/loop/fulfil/duplicate.ts";
import { wake } from "../../bin/loop/pause/wake.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import picker from "../../bin/loop/core/decide.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { accountRows } from "../../bin/loop/db/import-json.ts";
import { git } from "../../bin/loop/io/worktrees.ts";
import { folderOf } from "../../bin/lib/account-dirs.ts";
import type { Row } from "../../bin/loop/core/store.ts";
import { open as question, answer } from "../../bin/loop/messages/questions.ts";
import { onTestEnd } from "./temp-roots.ts";

// U150: a transient refusal is tried again every 15 minutes (DS_LOOP_RETRY_S); these tests step
// a retry one tick at a time. The spacing itself is tested in actuator.test.ts ("refusals").
beforeAll(() => { process.env.DS_LOOP_RETRY_S = "1"; });
afterAll(() => { delete process.env.DS_LOOP_RETRY_S; });

type F = ReturnType<typeof fixture>;
// A loop over the fixture's store with its own actuator, as the loop's process runs it (the checkpoint
// deadline closes only on a tick whose process walk ran and read no live sub-agents: the fixture walks every tick).
function looped(f: F, o: { reconcilers?: Parameters<typeof Loop>[1]["reconcilers"]; act?: ReturnType<F["actuator"]> } = {}) {
  const act = o.act ?? f.actuator({ fulfillers: [pauseLifecycle] });
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: o.reconcilers ?? [pauseLifecycle] }, act, { projects: () => ["p"] });
  return { act, loop, tick: async (at: number) => { await loop.tick(at); await act.drain(); } };
}
const pauseClosed = (f: F) => (f.store.db.query("SELECT payload FROM events WHERE kind = 'pause_closed'").all() as { payload: string }[]).map((e) => JSON.parse(e.payload));
const failedLines = (f: F) => readFileSync(journalPath(f.store, f.target), "utf8").split("\n").filter((l) => l.includes("checkpoint failed"));

test("a busy role winding down makes no further backend calls", async () => {
  const f = fixture(); f.busy(true);
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  const calls = f.changes().length;
  for (let n = 0; n < 20; n++) await f.tick();
  expect(f.changes()).toHaveLength(calls);
  expect(f.delivered()).toHaveLength(1);
  expect(projection(f.store, f.target).state).toBe("pausing");
});

// U150 (the edited pause test): the three-idle-spells hold that waited forever is gone. Each idle
// spell before the deadline is one resend; CHECKPOINT_S after delivery the loop closes anyway and
// writes "checkpoint failed" in the role's journal.
test("a pause with no checkpoint closes 5 minutes after delivery, with the journal line (U150)", async () => {
  const f = fixture(); f.busy(true);
  const { loop, tick } = looped(f);
  f.store.pause({ scope: "member", ...f.target }); loop.boot(100);
  await tick(100);
  expect(f.delivered()).toHaveLength(1);
  for (let spell = 0; spell < 4; spell++) {
    f.busy(false); await tick(110 + spell * 20); await tick(111 + spell * 20);
    f.busy(true); await tick(112 + spell * 20);
  }
  expect(f.delivered()).toHaveLength(5);   // no cap of three
  f.busy(false); await tick(398);
  expect(projection(f.store, f.target).state).toBe("pausing");
  expect(f.closed()).toHaveLength(0);
  f.busy(true); await tick(400);       // past the deadline, but busy: not closed mid-step
  expect(f.closed()).toHaveLength(0);
  expect(projection(f.store, f.target).reason).toContain("closing once the agent is idle");
  f.busy(false); await tick(401);
  expect(f.closed()).toEqual([f.term]);
  expect(projection(f.store, f.target)).toMatchObject({ state: "paused" });
  expect(projection(f.store, f.target).reason).toContain("checkpoint failed");
  const generation = String((f.store.db.query("SELECT generation FROM pause_members").get() as { generation: string }).generation);
  expect(failedLines(f)).toHaveLength(1);
  expect(failedLines(f)[0]).toStartWith(`- 1970-01-01T00:06:41Z [keep] checkpoint failed ${generation}: no checkpoint within 5 minutes`);
  expect(pauseClosed(f).map((e) => e.checkpoint_failed)).toEqual([true]);
  await tick(402); await tick(1400);
  expect(f.closed()).toHaveLength(1);
  expect(failedLines(f)).toHaveLength(1);
});

test("an agent gone before acknowledgment becomes Paused without claiming a checkpoint", async () => {
  const f = fixture(); f.busy(true);
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  f.gone(); await f.tick();
  expect(projection(f.store, f.target)).toMatchObject({ state: "paused", checkpoint: null });
  expect(projection(f.store, f.target).reason).toContain("no fresh pause checkpoint");
  expect(f.closed()).toHaveLength(0);
});

test("a role becoming busy after observation is retained by the close safety check", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  // The agent turns busy after the tick's observation (its first listing), as the close re-reads the folder (the second).
  let lists = 0;
  f.hooks.before = (op) => { if (op === "terminal.list" && ++lists === 2) f.busy(true); };
  await f.tick();
  expect(f.closed()).toHaveLength(0);
  expect(projection(f.store, f.target).state).toBe("pausing");
  expect(f.live()).toEqual([f.term]);
  f.hooks.before = undefined; f.busy(false); await f.tick();
  expect(projection(f.store, f.target).state).toBe("paused");
});

test.each(["worker", "terminals", "identity", "agent state"])("missing or stale %s facts cannot authorize a close", async (fact) => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  const c = f.ctx(); await f.observer.run(c);
  const key = { project: "p", wt: f.wt }, worker = f.store.get("observed_workers", key)!;
  const meta = JSON.parse(String(worker.doc));
  if (fact === "worker") f.store.db.run("DELETE FROM observed_workers WHERE wt = ?", [f.wt]);
  if (fact === "terminals") f.store.upsert("observed_workers", key, { doc: { ...meta, terminals_seen_at: c.now - 1 } });
  if (fact === "identity") f.store.upsert("observed_terminals", { project: "p", handle: f.term }, { doc: {} });
  if (fact === "agent state") f.store.upsert("observed_workers", key, { doc: { ...meta, agent_states: ["unknown"] } });
  expect(pauseLifecycle.run(c)).toEqual([]);
  expect(f.closed()).toHaveLength(0);
  expect(projection(f.store, f.target).state).toBe("pausing");
  expect(projection(f.store, f.target).reason).toContain("cannot verify agent state");
});

test("plain shells are observed without being paused or closed as agents", async () => {
  const f = fixture(); f.gone();
  const sh = f.shell(f.path, "operator");
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(f.changes()).toHaveLength(0);
  expect(JSON.parse(String(f.store.get("observed_terminals", { project: "p", handle: sh })?.doc)).agent).toBe(false);
  expect(f.live()).toEqual([sh]);
});

test("restart keeps the pause's delivery time and continues when the role checkpoints", async () => {
  const f = fixture(); f.busy(true);
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  for (let n = 0; n < 3; n++) {
    f.busy(false); await f.tick();
    f.busy(true); await f.tick();
  }
  const { act, loop } = looped(f);
  loop.boot(100); await act.boot(f.store, 100);
  f.busy(false);
  await loop.tick(101); await loop.tick(102);
  expect(f.delivered()).toHaveLength(5);
  expect(f.store.db.query("SELECT delivered_at FROM pause_members").get()).toEqual({ delivered_at: 10 });
  f.checkpoint(); await loop.tick(103);
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(projection(f.store, f.target).reason).toContain("journal checkpoint verified");
  expect(f.closed()).toHaveLength(1);
});

test("journal checkpoint precedes terminal closure; resume writes only state then starts fresh once", async () => {
  const f = fixture();
  f.store.pause({ scope: "member", ...f.target });
  await f.tick();
  expect(f.delivered()).toHaveLength(1);
  expect(f.closed()).toHaveLength(0);
  f.checkpoint();
  await f.tick();
  expect(f.store.get("pause_members", f.target)?.state).toBe("paused");
  expect(readFileSync(join(f.path, "unfinished"), "utf8")).toBe("local changes");
  const calls = f.fake.calls.length;
  f.store.resume({ scope: "member", ...f.target });
  expect(f.fake.calls).toHaveLength(calls);
  expect(f.store.db.query("SELECT COUNT(*) n FROM requests").get()).toEqual({ n: 0 });
  await f.tick(); await f.tick();
  expect(f.starts).toHaveLength(1);
  expect(f.starts[0].cwd).toBe(f.path);
  expect(f.starts[0].line).not.toContain("--continue");    // a fresh session, not the old conversation
  expect(f.starts[0].line).toContain("journal");
  expect(f.store.get("pause_members", f.target)?.state).toBe("active");
  expect(f.store.get("pause_members", f.target)?.closed_at).toBeNull();
  expect(f.refused).toEqual([]);
});

test.each(["squad", "project"] as const)("%s Resume leaves an earlier resumed role's session alone", async (scope) => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.resume({ scope: "member", ...f.target }); await f.tick(); await f.tick();
  const active = f.store.get("pause_members", f.target)!;
  const resumed = f.starts[0].id;
  const other = { ...f.target, suffix: "other" }, otherPath = join(f.root, "other"); mkdirSync(otherPath);
  f.store.upsert("members", other, { wt: `local::${otherPath}`, gen: "g-other", status: "running", want: "running", want_result: "fresh", agent: "claude", model: "opus", account: "system", observed_at: 1, updated_at: 1 });
  f.store.upsert("units", { project: "p", squad: "one", slug: "other" }, { status: "dispatched", builder_wt: `local::${otherPath}`, observed_at: 1, updated_at: 1 });
  f.store.pause({ scope: "member", ...other }); await f.tick();
  expect(f.store.get("pause_members", other)?.state).toBe("paused");
  f.store.resume({ scope, project: "p", squad: "one" }); await f.tick(); await f.tick();
  expect(f.starts.filter((s) => s.cwd === f.path)).toHaveLength(1);
  expect(f.starts.filter((s) => s.cwd === otherPath)).toHaveLength(1);
  expect(f.live()).toEqual([resumed]);
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "active", generation: active.generation, closed_at: null });
  expect(f.store.resume({ scope, project: "p", squad: "one" }).changed).toBe(false);
});

test("dependency release cannot reopen an active role's historical pause row", async () => {
  const f = fixture();
  f.store.upsert("units", { project: "p", squad: "one", slug: "prerequisite" }, { status: "dispatched", observed_at: 1, updated_at: 1 });
  f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: [{ kind: "unit", project: "p", squad: "one", slug: "prerequisite" }] });
  const intent = f.store.db.query("SELECT * FROM pause_intents WHERE source = 'dependency'").get()!;
  await f.tick(); f.checkpoint(); await f.tick();
  f.store.resume({ scope: "member", ...f.target }); await f.tick(); await f.tick();
  const active = f.store.get("pause_members", f.target)!;
  // An old active row may still carry a closure timestamp from before this fix.
  f.store.upsert("pause_members", f.target, { closed_at: 10 });
  clearDependency(f.store, intent as Row, 30); await f.tick();
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "active", generation: active.generation });
  expect(f.starts).toHaveLength(1);
});

test.each(["member", "squad", "project"] as const)("%s pause and Resume leave a retired Builder and its unfinished work alone", async (scope) => {
  const f = fixture(); f.gone();
  f.store.want("member", String(f.store.get("members", f.target)!.id), "gone");
  if (scope === "member") {
    expect(() => f.store.pause({ scope, ...f.target })).toThrow("member");
    expect(() => f.store.resume({ scope, ...f.target })).toThrow("member");
  } else {
    expect(f.store.pause({ scope, project: "p", squad: "one" }).state).toBe("paused");
    await f.tick();
    expect(f.store.resume({ scope, project: "p", squad: "one" }).state).toBe("active");
    await f.tick(); await f.tick();
  }
  expect(f.store.get("pause_members", f.target)).toBeNull();
  expect(f.store.get("members", f.target)?.want).toBe("gone");
  expect(f.changes()).toHaveLength(0);
  expect(readFileSync(join(f.path, "unfinished"), "utf8")).toBe("local changes");
});

test("a retired role with no worktree cannot hold a squad in Pausing or Resuming", async () => {
  const f = fixture(); f.gone();
  f.store.want("member", String(f.store.get("members", f.target)!.id), "gone");
  rmSync(f.path, { recursive: true });
  f.store.pause({ scope: "squad", project: "p", squad: "one" }); await f.tick();
  expect(projection(f.store, { project: "p", squad: "one" }).state).toBe("paused");
  expect(f.store.get("pause_members", f.target)).toBeNull();
  f.store.resume({ scope: "squad", project: "p", squad: "one" }); await f.tick();
  expect(projection(f.store, { project: "p", squad: "one" }).state).toBe("active");
  expect(f.changes()).toHaveLength(0);
});

test("twenty retired rows, including historical pause rows, cost no pause inspection, release or start", async () => {
  const f = fixture(); f.gone();
  f.store.want("member", String(f.store.get("members", f.target)!.id), "gone");
  for (let n = 1; n < 20; n++) {
    const target = { ...f.target, suffix: `retired-${n}` };
    f.store.upsert("members", target, { wt: `local::${join(f.root, `retired-${n}`)}`, want: "gone", status: "gone", observed_at: 1, updated_at: 1 });
    f.store.upsert("pause_members", target, { generation: `old-${n}`, state: ["pausing", "paused", "resuming"][n % 3], requested_at: 1, closed_at: 2 });
  }
  expect(f.store.pause({ scope: "project", project: "p" }).state).toBe("paused");
  for (let n = 0; n < 3; n++) await f.tick();
  expect(f.store.resume({ scope: "project", project: "p" }).state).toBe("active");
  for (let n = 0; n < 3; n++) await f.tick();
  expect(f.changes()).toHaveLength(0);
  expect(f.store.db.query("SELECT COUNT(*) n FROM pause_members").get()).toEqual({ n: 19 });
  expect(f.store.db.query("SELECT COUNT(*) n FROM members WHERE want = 'gone'").get()).toEqual({ n: 20 });
});

test("an unexpectedly gone role wanted running is still paused and resumed", async () => {
  const f = fixture(); f.gone();
  f.store.upsert("members", f.target, { status: "gone", want: "running", want_result: "fresh" });
  f.store.pause({ scope: "member", ...f.target });
  expect(f.store.get("pause_members", f.target)?.state).toBe("pausing");
  await f.tick(); expect(f.store.get("pause_members", f.target)?.state).toBe("paused");
  f.store.resume({ scope: "member", ...f.target }); await f.tick(); await f.tick();
  expect(f.starts).toHaveLength(1);
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "active", closed_at: null });
});

test.each(["resume", "dependency"] as const)("%s clears a retired slot's pause history before its next occupant checkpoints", async (release) => {
  const f = fixture();
  if (release === "dependency") {
    f.store.upsert("units", { project: "p", squad: "one", slug: "prerequisite" }, { status: "dispatched", observed_at: 1, updated_at: 1 });
    f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: [{ kind: "unit", project: "p", squad: "one", slug: "prerequisite" }] });
  } else f.store.pause({ scope: "squad", project: "p", squad: "one" });
  await f.tick(); f.checkpoint(); await f.tick();
  const old = f.store.get("pause_members", f.target)!;
  f.store.want("member", String(f.store.get("members", f.target)!.id), "gone");
  const calls = f.changes().length;
  if (release === "dependency") clearDependency(f.store, f.store.db.query("SELECT * FROM pause_intents WHERE source = 'dependency'").get() as Row, 30);
  else f.store.resume({ scope: "squad", project: "p", squad: "one" });
  await f.tick();
  expect(f.changes()).toHaveLength(calls);
  expect(f.store.get("members", f.target)?.want).toBe("gone");
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "active", closed_at: null, checkpoint: null,
    checkpoint_hash: null, session: null, dispatch: null, terminals: null, delivered_at: null, task_completed: 0 });
  expect(readFileSync(String(old.checkpoint), "utf8")).toContain(`checkpoint ${old.generation}:`);
  expect(f.store.get("pause_members", f.target)?.generation).not.toBe(old.generation);
  f.store.upsert("members", f.target, { want: "running", want_result: "fresh" });
  const next = f.agent(f.path);
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  expect(f.delivered()).toHaveLength(2);
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "pausing", acknowledged_at: null, closed_at: null, session: next });
  f.checkpoint(); await f.tick();
  expect(f.closed().filter((id) => id === next)).toHaveLength(1);
  f.store.resume({ scope: "member", ...f.target }); await f.tick(); await f.tick();
  expect(f.starts).toHaveLength(1);
});

test("a new pause generation exposes no old checkpoint while retaining the journal", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  const old = f.store.get("pause_members", f.target)!;
  f.store.resume({ scope: "member", ...f.target }); await f.tick();
  expect(projection(f.store, f.target).checkpoint).toBe(old.checkpoint);
  await f.tick();
  const resumed = f.starts[0].id;
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  expect(projection(f.store, f.target)).toMatchObject({ state: "pausing", checkpoint: null, session: resumed });
  expect(readFileSync(String(old.checkpoint), "utf8")).toContain(`checkpoint ${old.generation}:`);
});

test("retirement after completed placement clears old metadata once and retains the journal", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  const old = f.store.get("pause_members", f.target)!;
  f.store.resume({ scope: "member", ...f.target }); await f.tick();
  expect(projection(f.store, f.target).checkpoint).toBe(old.checkpoint);
  f.store.want("member", String(f.store.get("members", f.target)!.id), "gone");
  const calls = f.changes().length; await f.tick();
  const retired = f.store.get("pause_members", f.target)!;
  expect(retired).toMatchObject({ state: "active", closed_at: null, checkpoint: null, checkpoint_hash: null,
    session: null, dispatch: null, terminals: null, delivered_at: null, acknowledged_at: null, task_completed: 0 });
  await f.tick();
  expect(f.store.get("pause_members", f.target)?.generation).toBe(retired.generation);
  expect(f.changes()).toHaveLength(calls);
  expect(readFileSync(String(old.checkpoint), "utf8")).toContain(`checkpoint ${old.generation}:`);
  f.store.upsert("members", f.target, { want: "running", want_result: "fresh" });
  expect(projection(f.store, f.target)).toMatchObject({ state: "active", checkpoint: null, session: null, dispatch: null, delivered_at: null });
});

test.each([false, true])("retirement after Resume clears the old placement before slot reuse (queued=%s)", async (queued) => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.resume({ scope: "member", ...f.target });
  if (queued) pauseResume.run(f.ctx());
  f.store.want("member", String(f.store.get("members", f.target)!.id), "gone");
  const calls = f.changes().length;
  await f.tick(); await f.tick();
  expect(f.changes()).toHaveLength(calls);
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "active", closed_at: null });
  f.store.upsert("members", f.target, { want: "running", want_result: "fresh" });
  const next = f.agent(f.path);
  expect(paused(f.store, f.target)).toBe(false);
  await f.tick(); expect(f.starts).toHaveLength(0);
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  expect(f.delivered()).toHaveLength(2);
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "pausing", session: next, acknowledged_at: null });
});

test("retirement plus Resume racing terminal closure cannot restore a retired placement", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  f.hooks.after = (op, _r, ok) => {
    if (op === "terminal.close" && ok) {
      f.store.want("member", String(f.store.get("members", f.target)!.id), "gone");
      f.store.resume({ scope: "squad", project: "p", squad: "one" });
    }
  };
  await f.tick();
  expect(f.store.get("members", f.target)?.want).toBe("gone");
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "active", closed_at: null });
  await f.tick(); expect(f.starts).toHaveLength(0);
});

test("a superseded member cannot restore Resuming over its retired replacement during closure", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  const old = f.store.get("members", f.target)!;
  f.hooks.after = (op, _r, ok) => {
    if (op === "terminal.close" && ok) {
      f.store.upsert("members", { project: "p", squad: "one", wt: `local::${join(f.root, "replacement")}` }, { role: "builder", suffix: "task", want: "gone", status: "gone", observed_at: 20, updated_at: 20 });
      f.store.resume({ scope: "squad", project: "p", squad: "one" });
    }
  };
  await f.tick();
  expect(f.store.get("members", { id: old.id })?.want).not.toBe("gone");
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "active", closed_at: null });
  await f.tick(); expect(f.starts).toHaveLength(0);
});

test.each(["member", "squad", "project"] as const)("%s Resume retries a failed fresh start once with a new generation", async (scope) => {
  const saved = process.env.DS_LOOP_SEND_TRIES;
  process.env.DS_LOOP_SEND_TRIES = "1";
  try {
    const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
    f.store.resume({ scope: "member", ...f.target });
    const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseResume, picker, pauseLifecycle, member] }, f.act, { projects: () => ["p"] });
    let at = 100; loop.boot(at);
    const tick = async () => { await loop.tick(at++); await f.act.drain(); };
    f.fail("terminal.create", "start unavailable");
    await tick(); await tick();
    const failed = f.store.get("pause_members", f.target)!;
    expect(projection(f.store, f.target)).toMatchObject({ state: "resuming", retryable: true });
    expect(projection(f.store, f.target).reason).toContain("start unavailable");
    expect(projection(f.store, { project: "p", squad: scope === "squad" ? "one" : undefined }).retryable).toBe(true);
    await tick(); expect(f.of("terminal.create")).toHaveLength(1);
    const retry = { scope, ...f.target };
    expect(f.store.resume(retry).changed).toBe(true);
    expect(f.store.get("pause_members", f.target)?.generation).not.toBe(failed.generation);
    expect(f.store.resume(retry).changed).toBe(false);
    await tick(); await tick(); await tick();
    expect(f.of("terminal.create")).toHaveLength(2);
    expect(f.starts).toHaveLength(1);
    expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "active", closed_at: null });
    expect(projection(f.store, f.target).retryable).toBe(false);
  } finally {
    if (saved === undefined) delete process.env.DS_LOOP_SEND_TRIES; else process.env.DS_LOOP_SEND_TRIES = saved;
  }
});

// Off Orca the agent's terminal is found by its generation and worktree (DS_GEN, DS_WT), not ORCA_TERMINAL_HANDLE.
test("the delivered checkpoint command writes the loop's state root before acknowledgment", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick();
  const instruction = String(f.delivered()[0].text);
  const command = instruction.split("acknowledge ONLY with: ")[1].split(". This is not worker_done")[0];
  const env: Record<string, string | undefined> = { ...process.env, DS_GEN: GEN, DS_WT: f.path, DS_STATE_ROOT: "/invalid-state-root", BACKEND: "/nonexistent-backend" };
  delete env.ORCA_TERMINAL_HANDLE; delete env.DS_MEMBER;
  const result = Bun.spawnSync(["bash", "-c", command], { env });
  expect(result.exitCode).toBe(0);
  const row = f.store.get("pause_members", f.target)!;
  expect(readFileSync(String(row.checkpoint), "utf8")).toContain(`checkpoint ${row.generation}:`);
  expect(row.acknowledged_at).not.toBeNull();
  await f.tick(); expect(projection(f.store, f.target).state).toBe("paused");
});

test("busy local commands keep Pausing after acknowledgment; remote CI does not block closure", async () => {
  const f = fixture(); f.busy(true);
  f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  for (let n = 0; n < 4; n++) await f.tick();
  expect(f.closed()).toHaveLength(0);
  expect(f.delivered()).toHaveLength(1);
  expect(projection(f.store, f.target)).toMatchObject({ state: "pausing", reason: "checkpoint recorded; agent or local commands still busy" });
  f.busy(false); await f.tick();
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(readFileSync(String(projection(f.store, f.target).checkpoint), "utf8")).toContain("PR remote CI");
});

test("stale, foreign and wrong-journal acknowledgments cannot close a session", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick();
  const row = f.store.get("pause_members", f.target)!;
  expect(() => acknowledge(f.store, f.target, "old", f.term, "-", "bad", 20)).toThrow("stale");
  expect(() => acknowledge(f.store, f.target, String(row.generation), "foreign", "-", "bad", 20)).toThrow("foreign");
  expect(() => acknowledge(f.store, f.target, String(row.generation), f.term, "foreign", "bad", 20)).toThrow("foreign");
  expect(() => acknowledge(f.store, f.target, String(row.generation), f.term, "-", "bad", 20)).toThrow("journal");
  await f.tick(); expect(f.closed()).toHaveLength(0);
});

test("repeat pause keeps its generation; Resume during Pausing cancels a late acknowledgment", async () => {
  const f = fixture(); const first = f.store.pause({ scope: "member", ...f.target }); await f.tick();
  expect(f.store.pause({ scope: "member", ...f.target })).toMatchObject({ generation: first.generation, changed: false });
  f.checkpoint(); f.store.resume({ scope: "member", ...f.target }); await f.tick();
  expect(f.agents().map((a) => a.id)).toContain(f.term);
  expect(f.starts).toHaveLength(0);
  expect(() => acknowledge(f.store, f.target, String(first.generation), f.term, "-", "bad", 20)).toThrow("stale");
});

test("partial terminal close retries remaining terminals and preserves an unrelated shell", async () => {
  const f = fixture(); const two = f.agent(f.path, "g0");
  const sh = f.shell(f.path, "operator shell");
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  f.checkpoint();
  f.closeFails.add(f.term); await f.tick();
  expect(projection(f.store, f.target).state).toBe("pausing");
  f.closeFails.clear(); await f.tick();
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(f.closed().filter((id) => id === two)).toHaveLength(1);
  expect(f.live()).toEqual([sh]);
});

test("changed checkpoint or stale observations keep Pausing", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  writeFileSync(String(projection(f.store, f.target).checkpoint), "checkpoint removed");
  await f.tick(); expect(f.closed()).toHaveLength(0);
  f.checkpoint();
  const c = f.ctx();
  for (const a of pauseLifecycle.run(c) ?? []) await f.act.act(a, c);
  expect(f.closed()).toHaveLength(0);
  await f.tick(); expect(projection(f.store, f.target).state).toBe("paused");
});

test("a new session cannot be closed using the old session checkpoint", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  f.gone(f.term); f.agent(f.path); await f.tick();
  expect(f.closed()).toHaveLength(0);
  expect(projection(f.store, f.target).reason).toContain("session changed");
});

test("resume during a close await fences later closes and fresh-starts once", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  f.hooks.after = (op, _r, ok) => { if (op === "terminal.close" && ok) f.store.resume({ scope: "member", ...f.target }); };
  await f.tick(); await f.tick();
  expect(f.starts).toHaveLength(1);
  expect(projection(f.store, f.target).state).toBe("active");
});

test("parent pause blocks member resume; cascading resume clears earlier role pauses", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.pause({ scope: "squad", project: "p", squad: "one" });
  expect(() => f.store.resume({ scope: "member", ...f.target })).toThrow("squad");
  f.store.pause({ scope: "project", project: "p" });
  expect(() => f.store.resume({ scope: "squad", project: "p", squad: "one" })).toThrow("project");
  f.store.resume({ scope: "project", project: "p" }); await f.tick(); await f.tick();
  expect(f.starts).toHaveLength(1);
  expect(projection(f.store, { project: "p" }).state).toBe("active");
});

test("resume waits visibly for capacity and never recreates a missing retained worktree", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  rmSync(f.path, { recursive: true }); f.store.resume({ scope: "member", ...f.target }); await f.tick();
  expect(projection(f.store, f.target)).toMatchObject({ state: "resuming" });
  expect(projection(f.store, f.target).reason).toContain("retained worktree missing");
  expect(f.starts).toHaveLength(0);
  expect(f.of("terminal.create")).toHaveLength(0);
});

test.each(["account", "slot"])("resuming without a free %s waits and starts only after capacity returns", async (capacity) => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  const act = f.actuator({ slots: capacity === "slot" ? 0 : 1,
    pick: async () => capacity === "account" ? { wait: 100 } : { agent: "claude", model: "opus", account: "system", effort: null } });
  f.store.resume({ scope: "member", ...f.target });
  const c = f.ctx(); pauseResume.run(c); for (const a of pauseLifecycle.run(c) ?? []) await act.act(a, c);
  for (const a of member.run(c) ?? []) await act.act(a, c);
  expect(projection(f.store, f.target).state).toBe("resuming");
  expect(f.starts).toHaveLength(0);
  await f.tick(); await f.tick(); expect(f.starts).toHaveLength(1);
});

test("a merged unit stays finished while a standing role shown done resumes fresh", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.want("member", String(f.store.get("members", f.target)!.id), "running", { payload: { why: "start", prompt: "old queued restart" } });
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "done" });
  f.store.resume({ scope: "member", ...f.target }); await f.tick(); expect(f.starts).toHaveLength(0);
  const lead = fixture("lead", ""); lead.store.pause({ scope: "member", ...lead.target }); await lead.tick(); lead.checkpoint(); await lead.tick();
  lead.store.upsert("observed_workers", { project: "p", wt: lead.wt }, { state: "done", observed_at: 1 });
  lead.store.resume({ scope: "member", ...lead.target }); await lead.tick(); expect(lead.starts).toHaveLength(1);
});

test("explicit Resume clears intent but retains a human unit hold until released", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { hold: true });
  f.store.resume({ scope: "member", ...f.target }); await f.tick();
  expect(projection(f.store, f.target)).toMatchObject({ state: "resuming", sources: [] });
  expect(f.starts).toHaveLength(0);
  expect(f.store.get("units", { project: "p", squad: "one", slug: "task" })?.hold).toBe(1);
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { hold: false });
  await f.tick(); expect(f.starts).toHaveLength(1);
});

test("a member wanted stopped while paused gets no fresh session on resume and keeps the wish (U151)", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  const m = f.store.get("members", { project: "p", squad: "one", role: f.target.role, suffix: f.target.suffix })!;
  f.store.want("member", String(m.id), "stopped", { by: "op" });
  f.store.resume({ scope: "member", ...f.target }); await f.tick(); await f.tick();
  expect(f.starts).toHaveLength(0);
  expect(f.store.get("members", { id: m.id })?.want).toBe("stopped");
  expect(projection(f.store, f.target)).toMatchObject({ state: "active" });
});

test("a stopped wish keeps the resume overlay while an earlier start still runs (U151)", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  const m = f.store.get("members", { project: "p", squad: "one", role: f.target.role, suffix: f.target.suffix })!;
  f.store.want("member", String(m.id), "stopped", { by: "op" });
  f.store.db.run(`INSERT INTO episodes (project, subject, kind, episode_key, state, source, started_at, observed_at) VALUES ('p', 'member:${m.id}', 'action:member', 'want:1', 'running', 'loop', 1, 1)`);
  f.store.resume({ scope: "member", ...f.target }); pauseResume.run(f.ctx());
  expect(projection(f.store, f.target)).toMatchObject({ state: "resuming", reason: "resolving earlier start before settling the stopped wish" });
  f.store.db.run(`UPDATE episodes SET state = 'done' WHERE subject = 'member:${m.id}'`);
  pauseResume.run(f.ctx());
  expect(projection(f.store, f.target)).toMatchObject({ state: "active" });
  expect(f.store.get("members", { id: m.id })?.want).toBe("stopped");
});

test.each(["hold", "ruling"])("a %s added after resume queuing fences the start until released", async (gate) => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.resume({ scope: "member", ...f.target }); pauseResume.run(f.ctx());
  if (gate === "hold") f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { hold: true });
  else question(f.store, "p", "one", { id: "ruling", unit: "task", asker: "lead", blocking: true, question: "Approve work?" });
  await f.tick(); expect(f.starts).toHaveLength(0);
  expect(projection(f.store, f.target).reason).toContain(gate === "hold" ? "unit hold" : "blocking ruling");
  if (gate === "hold") f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { hold: false });
  else answer(f.store, "p", "one", "ruling", "approved", "terminal");
  await f.tick(); await f.tick(); expect(f.starts).toHaveLength(1);
});

test("past the checkpoint deadline an idle agent with live sub-agents is not closed until they end (U150)", async () => {
  const f = fixture();
  const { loop, tick } = looped(f);
  const subs = (v: string | null) => f.store.db.run("UPDATE observed_workers SET sub_agents = ?", [v]);
  f.store.pause({ scope: "member", ...f.target }); loop.boot(100);
  await tick(100);
  expect(f.delivered()).toHaveLength(1);
  const observe = f.observer.run.bind(f.observer);
  let helpers: string | null = '[{"agent":"claude"}]';
  f.observer.run = async (ctx) => { await observe(ctx); subs(helpers); };
  await tick(500);
  expect(f.closed()).toHaveLength(0);
  expect(projection(f.store, f.target).reason).toContain("no live sub-agents");
  helpers = null; f.failWalk(true); await tick(501);       // no walk this tick: its old columns prove nothing
  expect(f.closed()).toHaveLength(0);
  f.failWalk(false); await tick(502);
  expect(f.closed()).toHaveLength(1);
  expect(projection(f.store, f.target).reason).toContain("checkpoint failed");
});

test("an agent gone by itself past the checkpoint deadline is not said to be closed by the loop (U150)", async () => {
  const f = fixture(); f.busy(true);
  const { loop, tick } = looped(f);
  f.store.pause({ scope: "member", ...f.target }); loop.boot(100);
  await tick(100);
  expect(f.delivered()).toHaveLength(1);
  f.gone(); await tick(500);
  expect(f.closed()).toHaveLength(0);
  expect(projection(f.store, f.target)).toMatchObject({ state: "paused", reason: "agent already absent; no fresh pause checkpoint obtained" });
  expect(existsSync(journalPath(f.store, f.target)) && readFileSync(journalPath(f.store, f.target), "utf8").includes("checkpoint failed")).toBe(false);
  expect(pauseClosed(f).map((e) => e.checkpoint_failed)).toEqual([undefined]);
});

test("an already absent role records missing checkpoint honestly and resumes from its old journal", async () => {
  const f = fixture(); f.gone(); f.store.pause({ scope: "member", ...f.target }); await f.tick();
  expect(projection(f.store, f.target).reason).toContain("no fresh pause checkpoint");
  expect(f.delivered()).toHaveLength(0);
  f.store.resume({ scope: "member", ...f.target }); await f.tick();
  expect(f.starts[0].line).toContain("no fresh pause checkpoint");
});

test("a resuming role receives no ordinary wake before its one fresh session exists", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.resume({ scope: "member", ...f.target });
  expect(wake(f.ctx(), f.wt, "ordinary repair", "test", "resume-wait").status).toBe("skipped:paused");
  await f.tick(); expect(f.starts).toHaveLength(1);
});

test("a queued fresh start cannot target a superseded member row", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.resume({ scope: "member", ...f.target });
  const ctx = f.ctx(); await f.observer.run(ctx); pauseResume.run(ctx);
  const queued = picker.run(ctx)![0];
  f.store.upsert("members", { project: "p", squad: "one", wt: `local::${join(f.root, "new")}` }, { role: "builder", suffix: "task", observed_at: 20, updated_at: 20 });
  await f.act.act(queued, ctx); await f.act.drain();
  expect(f.starts).toHaveLength(0);
});

test("resumed roles use the real tier/phase/account picker and its start reservation", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  // The picked account's login folder, under this test's root (a contract start runs in it: CLAUDE_CONFIG_DIR).
  const env = { DS_STATE_ROOT: process.env.DS_STATE_ROOT, DS_ORCA_DATA: process.env.DS_ORCA_DATA };
  onTestEnd(() => { for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  process.env.DS_STATE_ROOT = f.root; process.env.DS_ORCA_DATA = join(f.root, "orca");
  copyFileSync(join(import.meta.dir, "../fixtures/loop/accounts.tsv"), join(f.root, "accounts.tsv"));
  importConfig(f.store, f.root, join(import.meta.dir, "../../conventions"));
  for (const r of accountRows(f.root)) f.store.upsert(r.table, r.key, r.set);
  const home = folderOf(f.root, "claude", "acct-a"); mkdirSync(home, { recursive: true });
  writeFileSync(join(home, ".claude.json"), "{}\n");
  f.store.resume({ scope: "member", ...f.target });
  const act = f.actuator({ pick: undefined });
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseResume, picker, pauseLifecycle, member] }, act, { projects: () => ["p"] });
  f.setNow(1_800_000_001);
  loop.boot(1_800_000_000); await loop.tick(1_800_000_001); await act.drain();
  expect(f.starts).toHaveLength(1);
  expect(f.starts[0].line).toContain(home);
  const row = f.store.get("members", f.target)!;
  expect(row.account).toBe("acct-a");
  expect(f.store.get("picks", { member: row.id })).toMatchObject({ tier: "hard", phase: "build", slot: 1 });
  await loop.tick(1_800_000_002); await act.drain(); expect(f.starts).toHaveLength(1);
});

// U118: the pause decision belongs before the launch. A start that has gone out finishes, and the
// normal pause path winds its agent down; one that has not starts nothing. Off Orca a start is one
// `terminal.create` call (its retry id the new terminal's DS_GEN) and the launch typed into it.
const pick = async () => ({ agent: "claude", model: "opus", account: "system", effort: null });
const startCalls = (f: F) => f.store.db.query("SELECT retry_id, state FROM orca_calls WHERE op = 'terminal.create' ORDER BY id").all() as Row[];
const deliveries = (f: F) => f.store.db.query("SELECT COUNT(*) AS n FROM deliveries").get();
// The member's worktree, as the start recorded it: the folder its launch ran in.
const startedWt = (f: F, n = 0) => `local::${f.starts[n].cwd}`;
// Holds every start call in flight until released: `inflight` counts the calls waiting.
function hold(f: F) {
  let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
  const h = { inflight: 0, release: () => open() };
  f.hooks.before = async (op) => { if (op === "terminal.create") { h.inflight++; await gate; h.inflight--; } };
  return h;
}
// A contract start makes its worktree before its call: wait (at most 5s) until the held call is out.
async function settled(h: { inflight: number }) {
  for (let n = 0; n < 500 && !h.inflight; n++) await new Promise((r) => setTimeout(r, 10));
}
// A role with no worktree yet and a wish to start, in a squad whose repo is a real git repository
// (a contract start makes the role's worktree from it).
async function unplaced(f: F) {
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
  return Number(m.id);
}
// U152: a model write while the start call is out keeps the call's retry id and args: one session,
// one start call, and no later call under a new retry id beside it.
test("a model write between start sent and settled gives one session, then the new model (U152)", async () => {
  const f = fixture(), id = await unplaced(f), held = hold(f);
  const act = f.actuator({ pick: async (_s, _m, o) => ({ agent: "claude", model: o.model ?? "opus", account: "system", effort: null }) });
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseResume, picker, pauseLifecycle, member] }, act, { projects: () => ["p"] });
  const partial = () => loop.tick(f.ctx().now);                     // a tick that does not wait for its background start
  await partial(); await partial(); await settled(held);
  expect(held.inflight).toBe(1);
  f.store.want("member", String(id), "running", { payload: { prompt: "build", model: "sonnet" }, rearm: true });
  expect(JSON.parse(String(f.store.get("members", { id })!.want_payload))).toMatchObject({ model: "sonnet" });
  await partial(); await partial();                                  // the start's claim is the lock: nothing beside it
  expect(held.inflight).toBe(1);
  held.release(); await act.drain();
  f.hooks.before = undefined;
  expect(f.starts).toHaveLength(1);
  expect(f.starts[0].line).toContain("--model opus");               // the call ran what it first asked for
  expect(new Set(startCalls(f).map((c) => c.retry_id)).size).toBe(1);
  const wt = startedWt(f);
  expect(f.store.get("members", { id })).toMatchObject({ status: "running", wt, model: "opus", want_result: null });
  const tick = async () => { await loop.tick(f.ctx().now); await act.drain(); };
  await tick(); await tick(); await tick();
  expect(f.starts.map((s) => s.cwd)).toEqual([f.starts[0].cwd, f.starts[0].cwd]);   // one switch, into the same worktree
  expect(f.starts[1].line).toContain("sonnet");
  expect(f.agents().filter((a) => a.cwd === f.starts[0].cwd)).toHaveLength(1);       // the old session closed first
  expect(f.store.get("members", { id })).toMatchObject({ model: "sonnet", want_result: "fresh" });
});

test("a prompt-only edit mid-start of a wish naming a model alias is what the start ran: no switch (U152)", async () => {
  const f = fixture(), id = await unplaced(f);
  f.store.want("member", String(id), "running", { payload: { prompt: "build", model: "sonnet" }, rearm: true });
  const held = hold(f);
  const act = f.actuator({ pick: async (_s, _m, o) => ({ agent: "claude", model: o.model === "sonnet" ? "claude-sonnet-9" : "opus", account: "system", effort: null }) });
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseResume, picker, pauseLifecycle, member] }, act, { projects: () => ["p"] });
  await loop.tick(f.ctx().now); await loop.tick(f.ctx().now); await settled(held);
  expect(held.inflight).toBe(1);
  f.store.want("member", String(id), "running", { payload: { why: "start", prompt: "build more", model: "sonnet" }, rearm: true });   // why "start" = none
  held.release(); await act.drain();
  for (let i = 0; i < 3; i++) { await loop.tick(f.ctx().now); await act.drain(); }
  expect(f.starts).toHaveLength(1);
  expect(f.store.get("members", { id })).toMatchObject({ model: "claude-sonnet-9", want_result: "fresh" });
});

// U152: a walk that read the worktree while the restart was out (no agent yet) is older than the
// start: the decide after the start settles reads it starting, never a second start.
test("a walk taken while a restart is out does not make the decide start it again (U152)", async () => {
  const f = fixture();
  f.gone();                                                          // dead; the new agent shows up later
  f.hooks.after = async (op) => { if (op === "terminal.create") await f.observer.run(f.ctx()); };
  await f.tick();
  expect(f.of("terminal.create")).toHaveLength(1);
  expect(await picker.run(f.ctx())).toEqual([]);
});

// The started agent winds down the normal way: one pause instruction to it, closed once it checkpoints.
async function winds(f: F, id: string) {
  await f.tick();
  expect(f.delivered().at(-1)?.id).toBe(id);
  expect(f.closed().filter((c) => c === id)).toHaveLength(0);
  f.checkpoint(); await f.tick();
  expect(f.closed().at(-1)).toBe(id);
  expect(f.store.get("pause_members", f.target)?.state).toBe("paused");
}

test("a pause during a fresh start: one recorded agent, no brief, wound down with a checkpoint", async () => {
  const f = fixture(), id = await unplaced(f);
  f.hooks.before = (op) => { if (op === "terminal.create") f.store.pause({ scope: "member", ...f.target }); };
  await f.tick();
  f.hooks.before = undefined;
  expect(f.store.get("members", { id })?.wt).toBe(startedWt(f));
  expect(deliveries(f)).toEqual({ n: 0 });
  expect(f.store.get("pause_members", f.target)?.state).toBe("pausing");
  await winds(f, f.starts[0].id);
  expect(f.starts).toHaveLength(1);
});

test("a pause during a resumed start: one recorded agent, no brief, wound down with a checkpoint", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.hooks.before = (op) => { if (op === "terminal.create") f.store.pause({ scope: "member", ...f.target }); };
  f.store.resume({ scope: "member", ...f.target }); await f.tick();
  f.hooks.before = undefined;
  expect(f.starts).toHaveLength(1);
  expect(deliveries(f)).toEqual({ n: 0 });
  expect(f.store.get("pause_members", f.target)?.state).toBe("pausing");
  await winds(f, f.starts[0].id);
  expect(f.starts).toHaveLength(1);
});

test("a pause before the launch starts nothing, reaches Paused honestly, and Resume gives one session", async () => {
  const f = fixture(), id = await unplaced(f);
  f.store.pause({ scope: "member", ...f.target });
  await f.tick(); await f.tick();
  expect(f.starts).toHaveLength(0);
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "paused", reason: "no agent or worktree existed; nothing to checkpoint", closed_at: null });
  expect(projection(f.store, f.target)).toMatchObject({ state: "paused", reason: "no agent or worktree existed; nothing to checkpoint" });
  f.store.resume({ scope: "member", ...f.target });
  await f.tick(); await f.tick(); await f.tick();
  expect(f.starts).toHaveLength(1);
  expect(f.store.get("members", { id })?.wt).toBe(startedWt(f));
  expect(f.store.get("pause_members", f.target)?.state).toBe("active");
});

test("a wish on a placed member waits out a pause without a launch", async () => {
  const f = fixture(), m = f.store.get("members", f.target)!;
  f.store.pause({ scope: "member", ...f.target });
  f.store.want("member", String(m.id), "running", { payload: { prompt: "build" } });
  await f.tick();
  expect(f.starts).toHaveLength(0);
  expect(startCalls(f)).toEqual([]);
});

test("a squad that has fully paused stops saying it awaits a checkpoint", async () => {
  const f = fixture(); f.store.pause({ scope: "squad", project: "p", squad: "one" });
  await f.tick();
  expect(projection(f.store, { project: "p", squad: "one" })).toMatchObject({ state: "pausing", reason: "awaiting journal checkpoint" });
  f.checkpoint(); await f.tick();
  expect(projection(f.store, { project: "p", squad: "one" })).toMatchObject({ state: "paused", reason: null });
});

// A start whose call went out but never answered (the loop killed mid-call), then a pause, then a
// loop restart: the restarted actuator's boot settles the row as absent, and pending.ts replays it
// under the same retry id. `died`: where the loop died: as `terminal.create` went out (nothing made, the
// launch not yet happened), once it answered (the terminal of the start's generation made), or once the
// launch line was typed (the row notes `typed`).
async function crashed(f: F, died: "create" | "made" | "typed" = "create") {
  const first = new Loop(f.store, { observers: [f.observer], reconcilers: [picker] }, f.act, { projects: () => ["p"] });
  const op = died === "typed" ? "terminal.send" : "terminal.create";
  await new Promise<void>((sent) => {
    const die = (o: string) => { if (o !== op) return; sent(); return new Promise<never>(() => {}); };
    if (died === "create") f.hooks.before = die; else f.hooks.after = die;
    void first.tick(f.ctx().now);
  });
  f.hooks.before = undefined; f.hooks.after = undefined;
  f.store.pause({ scope: "member", ...f.target });
  const act = f.actuator({ pick }), at = f.ctx().now;
  await act.boot(f.store, at);
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseLifecycle, pending, picker] }, act, { projects: () => ["p"] });
  loop.boot(at);
  return async () => { await loop.tick(f.ctx().now); await act.drain(); };
}

// U35: past the launch the replay finishes whatever the pause says (the fence is off, as on Orca), in the
// terminal its first run made: one agent, typed once, which the pause then winds down.
test.each(["made", "typed"] as const)("a crash after the launch (%s) replays under its retry id during a pause: no second agent", async (died) => {
  const f = fixture(), id = await unplaced(f), tick = await crashed(f, died);
  await tick();
  expect(startCalls(f)).toHaveLength(1);
  expect(startCalls(f)[0].state).toBe("completed");
  expect(f.of("terminal.create")).toHaveLength(1);
  expect(f.starts).toHaveLength(1);
  expect(f.store.get("members", { id })?.wt).toBe(startedWt(f));
  expect(deliveries(f)).toEqual({ n: 0 });
  expect(f.store.get("pause_members", f.target)?.state).toBe("pausing");
  // Wound down as `winds` does, on the restarted loop (the dead run's actuator never drains).
  await tick();
  expect(f.delivered().at(-1)?.id).toBe(f.starts[0].id);
  f.checkpoint(); await tick();
  expect(f.closed().at(-1)).toBe(f.starts[0].id);
  expect(f.store.get("pause_members", f.target)?.state).toBe("paused");
  expect(f.starts).toHaveLength(1);
});

test("a pausing role waits for a crashed start before it reaches Paused", async () => {
  const f = fixture(); await unplaced(f); const tick = await crashed(f, "made");
  const c = f.ctx(); await f.observer.run(c); await pauseLifecycle.run(c);
  expect(f.store.get("pause_members", f.target)).toMatchObject({ state: "pausing", reason: "resolving in-flight start before checkpoint" });
  await tick();
  expect(f.starts).toHaveLength(1);
});

// U35: before the launch the contract start's own fence refuses the replay, as Orca's adapter refuses its
// create: nothing is made, the row stays unsettled under its retry id, and the role reaches Paused. The
// start after the resume is that row's replay: one session, its terminal's DS_GEN the first retry id.
test("a crash before the launch: the fence refuses the replay, the role reaches Paused, Resume gives one session", async () => {
  const f = fixture(), id = await unplaced(f), tick = await crashed(f);
  const [first] = startCalls(f);
  await tick();
  expect(f.of("terminal.create")).toHaveLength(0);                 // the first run died as its create went out
  expect(f.starts).toHaveLength(0);
  expect(startCalls(f)).toEqual([{ retry_id: first.retry_id, state: "fenced" }]);
  expect(f.store.get("orca_calls", { retry_id: first.retry_id })?.settled_at).toBeNull();
  await tick(); await tick();
  expect(f.store.get("pause_members", f.target)?.state).toBe("paused");
  expect(f.of("terminal.create")).toHaveLength(0);
  f.store.resume({ scope: "member", ...f.target });
  await tick(); await tick();
  expect(f.starts).toHaveLength(1);
  expect(startCalls(f)).toEqual([{ retry_id: first.retry_id, state: "completed" }]);
  expect(f.fake.terms.get(f.starts[0].id)?.t.gen).toBe(String(first.retry_id));
  expect(f.store.get("members", { id })?.wt).toBe(startedWt(f));
});

// U35: a restart sweeps the old terminals out of the member's folder before its create, and each close
// passes the fence first, as each `terminal close` passes Orca's: a pause that lands after the first close
// keeps the other terminal, and nothing is made until the resume. (U37: the sweep closes only the loop's own
// terminals, so the other one is an earlier start's, with its own `gen`.)
test("a pause mid-sweep keeps the other old terminals and makes nothing until the resume", async () => {
  const f = fixture(), extra = f.agent(f.path, "g0");
  f.stopAgent(extra);
  f.stopAgent();                                                     // the agent's process is gone: a restart
  f.hooks.after = (op) => { if (op === "terminal.close") f.store.pause({ scope: "member", ...f.target }); };
  await f.tick();
  f.hooks.after = undefined;
  expect(f.closed()).toHaveLength(1);
  expect(f.live().filter((x) => [f.term, extra].includes(x))).toHaveLength(1);
  expect(f.of("terminal.create")).toHaveLength(0);
  expect(startCalls(f).map((c) => c.state)).toEqual(["fenced"]);
  f.store.resume({ scope: "member", ...f.target });
  for (let i = 0; i < 4 && !f.starts.length; i++) await f.tick();
  expect(f.closed()).toHaveLength(2);
  expect(f.of("terminal.create")).toHaveLength(1);
  expect(f.starts).toHaveLength(1);
  expect(startCalls(f).map((c) => c.state)).toEqual(["completed"]);
});

// A second agent in the member's folder (the newest), and the duplicate guard asked to close the first.
function second(f: F, row: Row) {
  const newest = f.agent(f.path, "g0");
  f.store.upsert("observed_workers", { project: "p", wt: f.wt }, { state: "waiting", observed_at: 1 });
  f.store.upsert("pause_members", f.target, { generation: "g1", state: "active", requested_at: 1, session: f.term, terminals: JSON.stringify([f.term]), ...row });
  const act = f.actuator({ fulfillers: [duplicate] });
  return act.act({ project: "p", squad: "one", member: f.wt, subject: `duplicate:${f.term}`, kind: "duplicate", episode: f.term, payload: { wt: f.wt, handle: f.term, newest, first: null } }, f.ctx());
}

test("the duplicate guard never closes a session a pause recorded", async () => {
  const f = fixture(); await second(f, {});
  expect(f.closed()).toHaveLength(0);
  expect(f.store.db.query("SELECT COUNT(*) AS n FROM events WHERE kind = 'duplicate_agent_closed'").get()).toEqual({ n: 0 });
  const cards = JSON.parse(readFileSync(join(f.root, "p", "alerts.json"), "utf8")).alerts as Row[];
  expect(cards.filter((c) => c.kind === "duplicate_agent")).toHaveLength(1);
});

test("the duplicate guard leaves a session that checkpointed before a real Resume", async () => {
  const f = fixture();
  f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  f.store.resume({ scope: "member", ...f.target });
  const { generation, state, requested_at, session, terminals } = f.store.get("pause_members", f.target)!;
  expect(session).toBe(f.term);
  await second(f, { generation, state, requested_at, session, terminals });
  expect(f.closed()).toHaveLength(0);
});

test("the duplicate guard closes a session no pause recorded", async () => {
  const f = fixture(); await second(f, { session: "term_other", terminals: JSON.stringify(["term_other"]) });
  expect(f.closed()).toEqual([f.term]);
});

test("a paused unfinished role resumes on the first tick with room without a capacity deadline", async () => {
  const f = fixture(); f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  let room = false;
  const act = f.actuator({ pick: async () => room ? { agent: "claude", model: "opus", account: "system", effort: null } : { wait: 10000 } });
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseResume, picker, pending, pauseLifecycle, member] }, act, { projects: () => ["p"] });
  loop.boot(30); f.store.resume({ scope: "member", ...f.target });
  await loop.tick(30); await act.drain();
  const held = f.store.get("pause_members", f.target);
  expect(held?.reason).toBe("no account free; awaiting fresh placement");
  for (let at = 31; at < 35; at++) { await loop.tick(at); await act.drain(); }
  expect(f.store.get("pause_members", f.target)).toEqual(held);
  const m = f.store.get("members", f.target)!;
  expect(m.want_result).toBeNull(); expect(m.status).not.toBe("waiting");
  expect(f.store.get("episodes", { project: "p", subject: `member:${m.id}`, kind: "action:member" })).toBeNull();
  expect(f.starts).toHaveLength(0);
  room = true; await loop.tick(35); await act.drain(); await loop.tick(36); await act.drain();
  expect(f.starts).toHaveLength(1);
  expect(f.store.get("pause_members", f.target)?.state).toBe("active");
});
