// pause-lifecycle-run.test.ts — the pause cases that test only the Orca Run, moved out of
// pause-lifecycle.test.ts when its fixture moved onto the contract fake (orca-backend-alternatives U17d).
// They go with that code in U18 (docs/backends/tests-to-delete.txt). Each needs a dispatch, which only an
// Orca Run has: the contract snapshot carries `dispatch: null`, so `pause-release` never runs off Orca.
//   - a late close whose dispatch release finishes on a later tick: the release. The late close and its
//     "checkpoint failed" line stay covered in pause-lifecycle.test.ts ("closes 5 minutes after delivery").
//   - a disappeared worktree's failed release, resume during the release, an absent agent's release, a
//     completed standing dispatch's release, a failed release, release_unknown and a fence failure that
//     quotes it: the dispatch release itself.
//   - the fence through the real adapter: orca.sh worker-resume and its `orchestration worker-start`.
//     The contract start's own fence stays covered in pause-lifecycle.test.ts ("a pause during a resumed start").
import { beforeAll, afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pauseResume from "../../bin/loop/reconcilers/pause-resume.ts";
import { open } from "../../bin/loop/core/store.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import pauseLifecycle from "../../bin/loop/fulfil/pause.ts";
import member from "../../bin/loop/fulfil/member.ts";
import decider from "../../bin/loop/core/decide.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import { acknowledge, journalPath, projection } from "../../bin/loop/pause/pause.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";
import { orcaObserver } from "../../bin/loop/observers/orca.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";

beforeAll(() => { process.env.DS_LOOP_RETRY_S = "1"; });
afterAll(() => { delete process.env.DS_LOOP_RETRY_S; });
const LIVE_S = process.env.DS_LOOP_LIVE_ACCOUNT_S;
afterEach(() => { if (LIVE_S === undefined) delete process.env.DS_LOOP_LIVE_ACCOUNT_S; else process.env.DS_LOOP_LIVE_ACCOUNT_S = LIVE_S; });
const walking = <F extends { orca: { procs: unknown } }>(f: F): F => { process.env.DS_LOOP_LIVE_ACCOUNT_S = "1"; f.orca.procs = []; return f; };

// One member of squad `one` in Orca Run `run_one`, its agent `term_one` in worktree `wt_one`.
function fixture(role = "builder", suffix = "task") {
  const root = tempRoot("pause-lifecycle-run-");
  const store = open(root); onTestEnd(() => store.close());
  const target = { project: "p", squad: "one", role, suffix };
  const path = join(root, "retained"); mkdirSync(path); writeFileSync(join(path, "unfinished"), "local changes");
  store.upsert("projects", { label: "p" }, { observed_at: 1 });
  store.upsert("squads", { project: "p", topic: "one" }, { status: "running", run_id: "run_one", repo: "path:/fake", lead_wt: "wt_lead", observed_at: 1, updated_at: 1 });
  store.upsert("members", target, { wt: "wt_one", status: "running", want: "running", agent: "claude", model: "opus", account: "a", observed_at: 1, updated_at: 1 });
  store.upsert("observed_worktrees", { project: "p", wt: "wt_one" }, { path, observed_at: 1 });
  store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "dispatched", builder_wt: "wt_one", tier: "hard", observed_at: 1, updated_at: 1 });
  const orca = new FakeBackend(); orca.agent("wt_one", "term_one", "claude");
  const observer = orcaObserver(orca.observer(
    () => (store.db.query("SELECT DISTINCT wt FROM members WHERE wt IS NOT NULL").all() as { wt: string }[])
      .map((m) => ({ worktreeId: m.wt, path: String(store.get("observed_worktrees", { project: "p", wt: m.wt })?.path ?? path) })),
    () => (store.db.query("SELECT * FROM members").all() as { wt: string; role: string; suffix: string }[])
      .map((m) => ({ squad: "one", role: m.role, suffix: m.suffix, wt: m.wt,
        terminals: orca.agents.filter((a) => a.wt === m.wt).map((a) => a.handle) }))));
  orca.spawn = true;
  // The process walk (U149): a member's agent runs while Orca has an agent terminal in its worktree.
  const walk = (c: TickCtx) => {
    for (const m of c.store.db.query("SELECT DISTINCT wt FROM members WHERE wt IS NOT NULL").all() as { wt: string }[]) {
      const up = orca.agents.some((a) => a.wt === m.wt) ? "running" : "none";
      c.store.upsert("observed_workers", { project: "p", wt: m.wt }, { walk: up, presence: up, account_at: c.now, observed_at: c.now });
    }
  };
  const act = new LoopActuator({ orca, fulfillers: [pauseLifecycle, member], pick: async () => ({ agent: "claude", model: "opus", account: "a", effort: null }) });
  let at = 10;
  const ctx = (): TickCtx => ({ store, project: "p", tick: at, now: at++, fired: [], poked: new Set() });
  const tick = async () => { const c = ctx(); await observer.run(c); walk(c); pauseResume.run(c); for (const a of await pauseLifecycle.run(c) ?? []) await act.act(a, c); for (const a of await decider.run(c) ?? []) await act.act(a, c); await act.drain(); };
  const checkpoint = () => {
    const row = store.get("pause_members", target)!;
    const file = journalPath(store, target); mkdirSync(join(root, "p", "journals"), { recursive: true });
    writeFileSync(file, `- checkpoint ${row.generation}: test green; unfinished local changes; branch feature; PR remote CI; continue implementation\n`);
    return acknowledge(store, target, String(row.generation), String(row.session), String(row.dispatch ?? "-"), file, at);
  };
  return { store, target, path, orca, act, tick, checkpoint, ctx, root, observer };
}

test("a late close whose release finishes on a later tick still says checkpoint failed (U150)", async () => {
  const f = walking(fixture()); f.orca.dispatched("run_one", "wt_one", "term_one");
  const act = new LoopActuator({ orca: f.orca, fulfillers: [pauseLifecycle] });
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseLifecycle] }, act, { projects: () => ["p"] });
  const tick = async (at: number) => { await loop.tick(at); await act.drain(); };
  f.orca.agents[0].busy = true;
  f.store.pause({ scope: "member", ...f.target }); loop.boot(100); await tick(100);
  f.orca.fail("pause-release", { code: 1, out: "", err: "release unconfirmed" });
  f.orca.agents[0].busy = false; await tick(401);
  expect(f.orca.of("pause-close")).toHaveLength(1);
  expect(projection(f.store, f.target).state).toBe("pausing");
  for (let at = 402; at < 1400; at += 60) await tick(at);
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(projection(f.store, f.target).reason).toContain("checkpoint failed");
  expect(readFileSync(journalPath(f.store, f.target), "utf8").split("\n").filter((l) => l.includes("checkpoint failed"))).toHaveLength(1);
  const closed = f.store.db.query("SELECT payload FROM events WHERE kind = 'pause_closed'").all() as { payload: string }[];
  expect(closed.map((e) => JSON.parse(e.payload).checkpoint_failed)).toEqual([true]);
});

test("a disappeared worktree's failed dispatch release retries on fresh absence observations", async () => {
  const f = fixture(); f.orca.dispatched("run_one", "wt_one", "term_one");
  let gone = false;
  const observer = orcaObserver(f.orca.observer(
    () => gone ? [{ worktreeId: "unrelated" }] : [{ worktreeId: "wt_one", path: f.path }],
    () => [{ wt: "wt_one", squad: "one", role: "builder", suffix: "task", terminals: gone ? [] : ["term_one"] }]));
  const loop = new Loop(f.store, { observers: [observer], reconcilers: [pauseLifecycle] }, f.act, { projects: () => ["p"] });
  f.store.pause({ scope: "member", ...f.target }); loop.boot(10); await loop.tick(11);
  gone = true; f.orca.agents = [];
  f.orca.fail("pause-release", { code: 1, out: "", err: "temporary release failure" });
  await loop.tick(12); expect(projection(f.store, f.target).state).toBe("pausing");
  await loop.tick(13);
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(f.orca.of("pause-release")).toHaveLength(2);
  expect(f.store.get("observed_workers", { project: "p", wt: "wt_one" })).toMatchObject({ gone_at: 12, observed_at: 13 });
  expect(f.orca.of("pause-close")).toHaveLength(0);
});

test("resume during post-close dispatch release still starts one fresh session", async () => {
  const f = fixture(); f.orca.dispatched("run_one", "wt_one", "term_one");
  f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  f.orca.after = (c) => {
    if (c.op === "pause-release") f.store.resume({ scope: "member", ...f.target });
  };
  await f.tick(); await f.tick(); await f.tick();
  expect(f.orca.started).toHaveLength(1);
  expect(projection(f.store, f.target).state).toBe("active");
});

test("an absent agent releases its live dispatch before becoming Paused", async () => {
  const f = fixture(); f.orca.dispatched("run_one", "wt_one", "term_one"); f.orca.agents = [];
  f.store.pause({ scope: "member", ...f.target }); await f.tick();
  expect(f.orca.of("pause-release")).toHaveLength(1);
  expect(f.orca.dispatches).toHaveLength(0);
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(projection(f.store, f.target).reason).toContain("no fresh pause checkpoint");
});

test("a completed standing dispatch is released after its checkpoint and terminal closure", async () => {
  const f = fixture("lead", ""); f.orca.dispatched("run_one", "wt_one", "term_one", { status: "completed" });
  f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  expect(f.orca.of("pause-release")).toHaveLength(1);
  expect(f.orca.dispatches).toHaveLength(0);
  expect(projection(f.store, f.target).state).toBe("paused");
  f.store.resume({ scope: "member", ...f.target }); await f.tick(); expect(f.orca.started).toHaveLength(1);
});

test("a release failure that is not release_unknown keeps Pausing and retries without another close", async () => {
  const f = fixture(); f.orca.dispatched("run_one", "wt_one", "term_one");
  f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  f.orca.fail("pause-release", { code: 1, out: "", err: "release unconfirmed" });
  await f.tick(); expect(projection(f.store, f.target).state).toBe("pausing");
  expect(projection(f.store, f.target).reason).toContain("dispatch release pending");
  await f.tick(); expect(projection(f.store, f.target).state).toBe("paused");
  expect(f.orca.of("pause-close")).toHaveLength(1);
});

// U150: the live pause-release storm: a dispatch whose recorded terminal no longer resolves cannot be
// released, and the pause waited on it forever. Now it is recorded once as release unknown (one
// `refusals` row, one event) and the pause finishes; the release is never tried again.
test("a release whose recorded terminal no longer resolves is recorded once as unknown and never retried (U150)", async () => {
  const f = fixture(); f.orca.dispatched("run_one", "wt_one", "term_one");
  const act = new LoopActuator({ orca: f.orca, fulfillers: [pauseLifecycle] });
  const loop = new Loop(f.store, { observers: [f.observer], reconcilers: [pauseLifecycle] }, act, { projects: () => ["p"] });
  const tick = async (at: number) => { await loop.tick(at); await act.drain(); };
  f.store.pause({ scope: "member", ...f.target }); loop.boot(100); await tick(100); f.checkpoint();
  // orca.sh pause-release's answer once it walked every dispatch, with Orca's live release_unknown text.
  const live = `pause: dispatch release unknown: {"dispatch": "ctx_one", "state": "release_unknown", "lastError": "The recorded terminal no longer resolves; whether its process is gone cannot be proven."}\npause: release_unknown only; every other dispatch released\n`;
  f.orca.answer = (c) => (c.op === "pause-release" ? { code: 1, out: "", err: live } : undefined);
  await tick(101);
  expect(f.orca.of("pause-close")).toHaveLength(1);
  expect(f.orca.of("pause-release")).toHaveLength(1);
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(projection(f.store, f.target).reason).toContain("dispatch release unknown");
  for (let at = 102; at < 2100; at += 60) await tick(at);
  expect(f.orca.of("pause-release")).toHaveLength(1);
  expect(f.store.db.query("SELECT kind, class, count FROM refusals").all()).toEqual([{ kind: "pause-release", class: "unknown", count: 1 }]);
  expect(f.store.db.query("SELECT count(*) n FROM events WHERE kind = 'refusal'").get()).toEqual({ n: 1 });
  const closed = f.store.db.query("SELECT payload FROM events WHERE kind = 'pause_closed'").all() as { payload: string }[];
  expect(closed.map((e) => JSON.parse(e.payload).release)).toEqual(["unknown"]);
});

test("a fence failure that quotes release_unknown text is a retry, not an unknown release (U150)", async () => {
  const f = fixture(); f.orca.dispatched("run_one", "wt_one", "term_one");
  f.store.pause({ scope: "member", ...f.target }); await f.tick(); f.checkpoint();
  f.orca.fail("pause-release", { code: 1, out: "", err: `pause: dispatch fence failed: {"state": "release_unknown", "lastError": "The recorded terminal no longer resolves"}` });
  await f.tick();
  expect(projection(f.store, f.target).state).toBe("pausing");
  expect(projection(f.store, f.target).reason).toContain("dispatch release pending: pause: dispatch fence failed");
  expect(f.store.db.query("SELECT count(*) n FROM refusals WHERE class = 'unknown'").get()).toEqual({ n: 0 });
});

test("the fence lets a launched start bind after a pause, through the real adapter", async () => {
  const f = fixture(), log = join(f.root, "log"), go = join(f.root, "go"), waiting = join(f.root, "waiting"), shim = join(f.root, "orca");
  writeFileSync(shim, `#!/usr/bin/env bash
printf '%s\n' "$*" >> "${log}"
case "$1 $2" in
  "terminal create") echo '{"result":{"terminal":{"handle":"term_new"}}}' ;;
  "terminal wait") : > "${waiting}"; until [ -e "${go}" ]; do sleep 0.02; done; echo '{"result":{"ok":true}}' ;;
  "terminal list") echo '{"result":{"terminals":[]}}' ;;
  "orchestration request-show") echo '{"result":{"state":"absent"}}' ;;
  "orchestration worker-start") echo '{"result":{"dispatchId":"ctx_one"}}' ;;
  *) echo '{"result":{}}' ;;
esac
`); chmodSync(shim, 0o755);
  const a = { project: "p", squad: "one", member: "wt_one", subject: "start", kind: "member", episode: "want:1", payload: { id: f.store.get("members", f.target)!.id } };
  const env = { ...process.env, ...f.act.childActivity(f.store, a), DS_ORCA_CLI_BIN_DIR: f.root, PATH: `${f.root}:${process.env.PATH}`, DS_ORCA_DATA: join(f.root, "data"), DS_CLAUDE_HOME: join(f.root, "home"), DS_ORCA_RETRY_REQUEST: "rq_fence", DS_WORKER_START_RETRIES: "1" };
  const p = Bun.spawn(["bash", join(import.meta.dir, "../../bin/backend/orca.sh"), "worker-resume", "run_one", "wt_one", "spec", "opus", "-", "claude", "-", "builder"], { env, stdout: "pipe", stderr: "pipe" });
  while (!existsSync(waiting)) await Bun.sleep(10);
  f.store.pause({ scope: "member", ...f.target });
  writeFileSync(go, "");
  expect(await p.exited).toBe(0);
  const calls = readFileSync(log, "utf8");
  expect(calls.match(/terminal create/g)).toHaveLength(1);
  expect(calls).toContain("orchestration worker-start --terminal term_new");
});
