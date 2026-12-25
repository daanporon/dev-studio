import { alias, apply, poll, targets, type Gh } from "../../bin/loop/observers/github.ts";
import { dependencyReasons, memberUnit } from "../../bin/loop/pause/pause-conditions.ts";
import pauseResume, { resumePrompt } from "../../bin/loop/reconcilers/pause-resume.ts";
import { expect, test } from "bun:test";
import { fixture } from "./pause-fixture.ts";
import { open } from "../../bin/loop/core/store.ts";
import { projection, type Prerequisite } from "../../bin/loop/pause/pause.ts";
import dependencyWaits from "../../bin/loop/reconcilers/dependency-waits.ts";
import pauseLifecycle from "../../bin/loop/fulfil/pause.ts";
import decider from "../../bin/loop/core/decide.ts";
import { open as question, answer } from "../../bin/loop/messages/questions.ts";

const refs: Prerequisite[] = [{ kind: "unit", project: "p", squad: "one", slug: "before" }, { kind: "pr", project: "p", ref: "repo/name#7" }];
function waitFixture() {
  const f = fixture();
  f.store.upsert("units", { project: "p", squad: "one", slug: "before" }, { status: "dispatched", updated_at: 1, observed_at: 1 });
  f.store.upsert("observed_prs", { project: "p", ref: "repo/name#7" }, { pr: 7, state: "OPEN", observed_at: 1 });
  return f;
}
test("dependency waits take no role turns across 100 ticks and a loop/store restart, then start once after all holds clear", async () => {
  const f = waitFixture();
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { hold: true });
  f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: refs });
  await f.tick(); f.checkpoint(); await f.tick();
  const calls = f.changes().length;
  for (let n = 0; n < 100; n++) { dependencyWaits.run(f.ctx()); await f.tick(); }
  expect(f.changes()).toHaveLength(calls);
  expect(f.delivered()).toHaveLength(1);
  f.store.close(); const store = open(f.root);
  try {
    store.upsert("units", { project: "p", squad: "one", slug: "before" }, { status: "done" });
    store.upsert("observed_prs", { project: "p", ref: "repo/name#7" }, { state: "MERGED" });
    const act = f.actuator();
    const tick = async () => {
      const c = { ...f.ctx(), store }; await f.observer.run(c); dependencyWaits.run(c); pauseResume.run(c);
      for (const a of pauseLifecycle.run(c) ?? []) await act.act(a, c);
      for (const a of decider.run(c) ?? []) await act.act(a, c); await act.drain();
    };
    await tick(); expect(projection(store, f.target).state).toBe("paused");
    expect(projection(store, f.target).sources).toMatchObject([{ remaining: ["unit hold: task"] }]);
    store.upsert("units", { project: "p", squad: "one", slug: "task" }, { hold: false });
    for (let n = 0; n < 3; n++) await tick();
    expect(f.starts).toHaveLength(1);
    expect(projection(store, f.target).state).toBe("active");
  } finally { store.close(); }
});

test("a prerequisite satisfied before checkpoint closure cancels the old close and keeps running work", async () => {
  const f = waitFixture(); f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: refs });
  await f.tick(); f.checkpoint();
  f.store.upsert("units", { project: "p", squad: "one", slug: "before" }, { status: "done" });
  f.store.upsert("observed_prs", { project: "p", ref: "repo/name#7" }, { state: "MERGED" });
  dependencyWaits.run(f.ctx()); await f.tick();
  expect(f.closed()).toHaveLength(0);
  expect(f.starts).toHaveLength(0);
  expect(f.agents()).toHaveLength(1);
});

test.each(["member", "squad", "project"] as const)("dependency release preserves a manual %s pause", async (scope) => {
  const f = waitFixture(); f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: refs });
  f.store.pause({ scope, ...f.target }); await f.tick(); f.checkpoint(); await f.tick();
  f.store.upsert("units", { project: "p", squad: "one", slug: "before" }, { status: "done" });
  f.store.upsert("observed_prs", { project: "p", ref: "repo/name#7" }, { state: "MERGED" });
  dependencyWaits.run(f.ctx()); await f.tick();
  expect(projection(f.store, f.target).state).toBe("paused");
  expect(projection(f.store, f.target).sources).toMatchObject([{ source: "manual", scope }]);
  expect(f.starts).toHaveLength(0);
});

test("all prerequisites and the explicit blocking ruling must clear; already satisfied waits are unnecessary", () => {
  const f = waitFixture();
  f.store.upsert("units", { project: "p", squad: "one", slug: "before" }, { status: "done" });
  expect(() => f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: [refs[0]] })).toThrow("already satisfied");
  question(f.store, "p", "one", { id: "ruling", unit: "task", asker: "lead", blocking: true, question: "Approve work?" });
  f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: refs });
  dependencyWaits.run(f.ctx()); expect(projection(f.store, f.target).state).toBe("pausing");
  f.store.upsert("observed_prs", { project: "p", ref: "repo/name#7" }, { state: "MERGED" });
  dependencyWaits.run(f.ctx()); expect(projection(f.store, f.target).state).toBe("pausing");
  answer(f.store, "p", "one", "ruling", "approved", "terminal");
  dependencyWaits.run(f.ctx()); expect(projection(f.store, f.target).state).toBe("active");
});

test.each(["missing", "stale", "cancelled", "closed"])("%s prerequisites never cause speculative resume", (kind) => {
  const f = waitFixture(); f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: refs });
  f.store.upsert("observed_prs", { project: "p", ref: "repo/name#7" }, { state: "MERGED" });
  if (kind === "missing") f.store.db.run("DELETE FROM units WHERE slug = 'before'");
  else if (kind === "stale") { f.store.upsert("units", { project: "p", squad: "one", slug: "before" }, { status: "done" }); f.store.upsert("observed_prs", { project: "p", ref: "repo/name#7" }, { gone_at: 10 }); }
  else if (kind === "closed") { f.store.upsert("units", { project: "p", squad: "one", slug: "before" }, { status: "done" }); f.store.upsert("observed_prs", { project: "p", ref: "repo/name#7" }, { state: "CLOSED" }); }
  else f.store.upsert("units", { project: "p", squad: "one", slug: "before" }, { status: "cancelled" });
  dependencyWaits.run(f.ctx()); expect(projection(f.store, f.target).state).toBe("pausing");
});

test("a tracked prerequisite PR merge satisfies a unit even before unit completion reconciliation", () => {
  const f = waitFixture(); f.store.upsert("units", { project: "p", squad: "one", slug: "before" }, { pr: "8" });
  f.store.upsert("observed_prs", { project: "p", ref: "one/before" }, { pr: 8, state: "OPEN", observed_at: 1 });
  f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: [refs[0]] });
  f.store.upsert("observed_prs", { project: "p", ref: "one/before" }, { state: "MERGED" });
  dependencyWaits.run(f.ctx()); expect(projection(f.store, f.target).state).toBe("active");
});

// U119: dependency waits read the right facts.
const pr7 = { project: "p", ref: "repo/name#7" };
function prWait(row: Record<string, unknown>) {
  const f = waitFixture();
  f.store.upsert("observed_github", { repo: "repo/name" }, { ok_at: 1, observed_at: 1 });
  f.store.upsert("observed_prs", pr7, row);
  f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: [refs[1]] });
  return f;
}
test("a prerequisite PR the open page dropped is asked for how it ended, whichever unit owns it", () => {
  const f = prWait({ gone_at: 5 });
  const t = targets(f.store, 10, () => null);
  expect(t.lookup.has("p|repo/name#7")).toBe(true);
  expect(t.tracked.get("repo/name")).toEqual([7]);
  expect(t.repos.get("repo/name")?.has("p")).toBe(true);
  // The answer: a final MERGED row releases the wait with no unit owning the PR.
  f.store.upsert("observed_prs", pr7, { state: "MERGED", gone_at: null });
  dependencyWaits.run(f.ctx()); expect(projection(f.store, f.target).state).toBe("active");
});
test("a prerequisite PR already final, still listed open, or never read is not asked", () => {
  for (const row of [{ state: "CLOSED", gone_at: 5 }, { state: "MERGED", gone_at: 5 }, { state: "OPEN", gone_at: null }, { gone_at: 5, detail: "missing" }]) {
    expect(targets(prWait(row).store, 10, () => null).lookup.size).toBe(0);
  }
  const f = prWait({ gone_at: 5 }); f.store.upsert("observed_github", { repo: "repo/name" }, { ok_at: null });
  const t = targets(f.store, 10, () => null);
  expect(t.lookup.size).toBe(0); expect(t.repos.has("repo/name")).toBe(true);
});
test("a closed unmerged prerequisite stays unresolved", () => {
  const f = prWait({ state: "CLOSED", gone_at: null });
  dependencyWaits.run(f.ctx()); expect(projection(f.store, f.target).state).toBe("pausing");
});

for (const project of ["p", "pr-project"]) {
  test.each(["MERGED", "OPEN", "CLOSED"])(`a %s prerequisite stays observed without an open squad on its repo (${project})`, async (state) => {
    const f = waitFixture(), key = { project, ref: "repo/name#7" };
    f.store.upsert("projects", { label: project }, { observed_at: 1 });
    f.store.upsert("squads", { project, topic: "finished" }, { repo: "path:/pr-repo", status: "closed", updated_at: 1, observed_at: 1 });
    f.store.upsert("observed_github", { repo: "repo/name" }, { ok_at: 1, observed_at: 1 });
    f.store.upsert("observed_prs", key, { repo: "repo/name", pr: 7, state: "OPEN", gone_at: null, observed_at: 1 });
    f.store.pause({ scope: "member", ...f.target }, { source: "dependency", prerequisites: [{ kind: "pr", ...key }] });
    const queries: string[] = [];
    const gh: Gh = async (query) => {
      queries.push(query);
      const page = { pullRequests: { nodes: [], pageInfo: { hasNextPage: false } } };
      const node = { number: 7, state, isDraft: false, mergedAt: state === "MERGED" ? "2026-11-06T00:00:00Z" : null };
      return { code: 0, stderr: "", stdout: JSON.stringify({ data: {
        [alias("waiting/repo")]: page,
        [alias("repo/name")]: { ...page, pullRequests: { ...page.pullRequests, nodes: state === "OPEN" ? [node] : [] },
          ...(query.includes("pr7:") ? { pr7: node } : {}) },
      } }) };
    };
    const resolve = () => ({ owner: "waiting", name: "repo" });
    const first = targets(f.store, 10, resolve);
    expect(first.repos.get("repo/name")?.has(project)).toBe(true);
    expect(first.lookup.size).toBe(0);
    await poll(gh, [...first.repos.keys()], first.tracked).then((p) => apply(f.store, first, p, 10));
    dependencyWaits.run(f.ctx());
    expect(projection(f.store, f.target).state).toBe("pausing");
    expect(f.store.get("observed_prs", key)?.gone_at).toBe(state === "OPEN" ? null : 10);

    const second = targets(f.store, 20, resolve);
    expect(second.tracked.get("repo/name") ?? []).toEqual(state === "OPEN" ? [] : [7]);
    await poll(gh, [...second.repos.keys()], second.tracked).then((p) => apply(f.store, second, p, 20));
    dependencyWaits.run(f.ctx());
    expect(f.store.get("observed_prs", key)?.state).toBe(state);
    expect(projection(f.store, f.target).state).toBe(state === "MERGED" ? "active" : "pausing");
    expect(queries).toHaveLength(2);
    expect(queries[0]).not.toContain("pr7:");
    if (state === "OPEN") {
      expect(targets(f.store, 30, resolve).repos.get("repo/name")?.has(project)).toBe(true);
      f.store.resume({ scope: "member", ...f.target });
    }
    expect(targets(f.store, 30, resolve).repos.has("repo/name")).toBe(false);
  });
}
// A started unit whose Lead recorded a wait on a GitHub PR (wait-on --ext-dep).
const extWait = (...refs: string[]) => {
  const f = fixture();
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { ext_deps: JSON.stringify(refs), updated_at: 1, observed_at: 1 });
  const row = (v: Record<string, unknown>) => f.store.upsert("observed_prs", { project: "p", ref: "acme/app#12" }, { pr: 12, repo: "acme/app", observed_at: 1, ...v });
  const state = () => { dependencyWaits.run(f.ctx()); return projection(f.store, f.target).state; };
  return { ...f, row, state };
};
test("a started unit that waits on a PR is asked about, paused once the PR is read as open, and released on the merge", () => {
  const f = extWait("acme/app#12");
  expect(targets(f.store, 10, () => null).ext.has("p|acme/app#12")).toBe(true);
  expect(targets(f.store, 10, () => null).repos.get("acme/app")?.has("p")).toBe(true);
  expect(f.state()).toBe("active");                          // not read yet: it may be merged already
  f.row({ state: "OPEN" }); expect(f.state()).toBe("pausing");
  expect(projection(f.store, f.target).sources).toMatchObject([{ source: "dependency", remaining: [expect.stringContaining("acme/app#12")] }]);
  f.row({ state: "CLOSED" }); expect(f.state()).toBe("pausing");
  f.row({ state: "OPEN" }); expect(f.state()).toBe("pausing");   // reopened
  f.row({ state: "MERGED" }); expect(f.state()).toBe("active");
});
test("a started unit waiting on a PR already merged is never paused; a closed or missing one is", () => {
  const m = extWait("acme/app#12"); m.row({ state: "MERGED" }); expect(m.state()).toBe("active");
  const c = extWait("acme/app#12"); c.row({ state: "CLOSED" }); expect(c.state()).toBe("pausing");
  const n = extWait("acme/app#12"); n.row({ state: null, detail: "missing" }); expect(n.state()).toBe("pausing");
});
test("a PR not read yet does not hold back the pause for an unfinished unit, and joins it", () => {
  const f = extWait("two/peer", "acme/app#12");
  f.store.upsert("units", { project: "p", squad: "two", slug: "peer" }, { status: "dispatched", updated_at: 1, observed_at: 1 });
  expect(f.state()).toBe("pausing");
  expect(f.state()).toBe("pausing");                         // the next tick takes the PR along
  f.store.upsert("units", { project: "p", squad: "two", slug: "peer" }, { status: "done" });
  expect(f.state()).toBe("pausing");                         // the PR still counts
  f.row({ state: "MERGED" }); expect(f.state()).toBe("active");
});

test("a target with no worktree and an unmatched slug gets no unit, so no unrelated hold shows", () => {
  const f = waitFixture();
  f.store.upsert("units", { project: "p", squad: "one", slug: "other" }, { hold: true, builder_wt: "", updated_at: 1, observed_at: 1 });
  const t = { project: "p", squad: "one", role: "builder", suffix: "nomatch", member: "" };
  expect(memberUnit(f.store, t)).toBeNull();
  expect(dependencyReasons(f.store, t, [])).toEqual([]);
  expect(memberUnit(f.store, { ...t, suffix: "other" })?.slug).toBe("other");
});
test("a worktree matches its unit only when the target has one", () => {
  const f = waitFixture();
  f.store.upsert("units", { project: "p", squad: "one", slug: "mine" }, { builder_wt: "wt_x", updated_at: 1, observed_at: 1 });
  expect(memberUnit(f.store, { project: "p", squad: "one", role: "builder", suffix: "nomatch", member: "wt_x" })?.slug).toBe("mine");
});

// A Lead's hold without --pr on the started unit `task` (its Builder idle on the project's only seat), and the unit
// `next` whose Builder waits for one. `held(null)` lifts the hold; `wants(false)` takes `next` out of the line.
function heldFixture() {
  const f = fixture();
  f.store.upsert("config", { project: "p", file: "limits.conf", key: "max_builders" }, { value: "1", observed_at: 1 });
  const held = (hold: Record<string, unknown> | null, slug = "task") => {
    const doc = JSON.parse(String(f.store.get("units", { project: "p", squad: "one", slug })?.doc ?? "{}"));
    f.store.upsert("units", { project: "p", squad: "one", slug }, { doc: JSON.stringify({ ...doc, running_hold: hold ?? undefined }) });
  };
  const wants = (on: boolean, slug = "next") => {
    f.store.upsert("units", { project: "p", squad: "one", slug }, { status: "planned", builder_wt: "", deps: "[]", doc: JSON.stringify({ slug }), observed_at: 1, updated_at: 1 });
    f.store.upsert("members", { project: "p", squad: "one", role: "builder", suffix: slug }, { status: on ? "waiting" : "gone", want: on ? "running" : "gone", want_at: 1, observed_at: 1, updated_at: 1 });
  };
  const paused = (suffix = "task") => projection(f.store, { ...f.target, suffix }).state;
  return { ...f, held, wants, paused };
}
const HOLD = { why: "main is broken" };

test("a held Builder gives up its seat to a waiting unit and starts again once the hold is lifted", async () => {
  const f = heldFixture(); await f.tick(); f.held(HOLD); f.wants(true);
  dependencyWaits.run(f.ctx());
  expect(projection(f.store, f.target)).toMatchObject({ state: "pausing", sources: [{ remaining: ["unit held: task"] }] });
  f.wants(false);                                   // the waiting unit has its own seat by now; this one stays off
  await f.tick(); f.checkpoint(); await f.tick();
  for (let n = 0; n < 5; n++) { dependencyWaits.run(f.ctx()); await f.tick(); }
  expect(f.paused()).toBe("paused");
  expect(f.starts).toHaveLength(0);
  f.held(null); dependencyWaits.run(f.ctx());
  expect(f.paused()).toBe("resuming");
  for (let n = 0; n < 3; n++) await f.tick();
  expect(f.starts).toHaveLength(1);
  expect(f.starts[0].cwd).toBe(f.path);
});

test("the resumed Builder reads why it was held, not that a wait merged", async () => {
  const f = heldFixture(); await f.tick(); f.held(HOLD); f.wants(true);
  dependencyWaits.run(f.ctx()); f.held(null); dependencyWaits.run(f.ctx());
  const text = resumePrompt(f.store, f.store.get("members", { project: "p", squad: "one", role: "builder", suffix: "task" })!, f.store.get("pause_members", f.target)!);
  expect(text).toContain("Your Lead held this unit (main is broken) and another unit needed your seat; the hold is lifted");
  expect(text).not.toContain("which has merged");
});

test("a Builder of two held units starts again when either hold is lifted, and reads which hold still stands", async () => {
  const f = heldFixture(); await f.tick(); f.held(HOLD); f.wants(true);
  const other = (hold: object | null) => f.store.upsert("units", { project: "p", squad: "one", slug: "other" }, { status: "dispatched", builder_wt: f.wt, doc: JSON.stringify(hold ? { running_hold: hold } : {}), observed_at: 1, updated_at: 1 });
  const paused = () => projection(f.store, f.target).sources.filter((s) => s.source === "dependency").length;
  other(HOLD); dependencyWaits.run(f.ctx());
  expect(paused()).toBe(1);
  dependencyWaits.run(f.ctx());
  expect(paused()).toBe(1);
  other(null); dependencyWaits.run(f.ctx());
  expect(paused()).toBe(0);
  const text = resumePrompt(f.store, f.store.get("members", { project: "p", squad: "one", role: "builder", suffix: "task" })!, f.store.get("pause_members", f.target)!);
  expect(text).toContain("the hold on task still stands: leave that unit alone until your Lead lifts it");
  expect(text).not.toContain("the hold is lifted");
});

test("a held Builder keeps its seat with --pr, with nobody waiting, with a free seat, while it works, or paused by hand", async () => {
  const keeps = async (set: (f: ReturnType<typeof heldFixture>) => void) => {
    const f = heldFixture(); await f.tick(); f.held(HOLD); f.wants(true); set(f);
    dependencyWaits.run(f.ctx());
    return projection(f.store, f.target).sources.filter((s) => s.source === "dependency").length;
  };
  expect(await keeps(() => {})).toBe(1);
  expect(await keeps((f) => f.held({ ...HOLD, pr: "repo/name#7" }))).toBe(0);
  expect(await keeps((f) => f.held(null))).toBe(0);
  expect(await keeps((f) => f.wants(false))).toBe(0);
  expect(await keeps((f) => f.store.upsert("config", { project: "p", file: "limits.conf", key: "max_builders" }, { value: "2" }))).toBe(0);
  expect(await keeps((f) => f.store.upsert("observed_workers", { project: "p", wt: f.wt }, { state: "working" }))).toBe(0);
  expect(await keeps((f) => f.store.upsert("observed_workers", { project: "p", wt: f.wt }, { state: "waiting" }))).toBe(0);
  expect(await keeps((f) => f.store.pause({ scope: "member", ...f.target }))).toBe(0);
  // The same Builder also builds a started unit that is not held.
  expect(await keeps((f) => f.store.upsert("units", { project: "p", squad: "one", slug: "other" }, { status: "dispatched", builder_wt: f.wt, doc: "{}", observed_at: 1, updated_at: 1 }))).toBe(0);
});

test("one waiting unit takes one held Builder off its seat, two take two", async () => {
  const f = heldFixture(); await f.tick(); f.held(HOLD); f.wants(true);
  f.store.upsert("config", { project: "p", file: "limits.conf", key: "max_builders" }, { value: "2" });
  f.store.upsert("units", { project: "p", squad: "one", slug: "also" }, { status: "dispatched", builder_wt: "wt_also", doc: JSON.stringify({ running_hold: HOLD }), observed_at: 1, updated_at: 1 });
  f.store.upsert("members", { project: "p", squad: "one", role: "builder", suffix: "also" }, { wt: "wt_also", status: "running", observed_at: 1, updated_at: 1 });
  f.store.upsert("observed_workers", { project: "p", wt: "wt_also" }, { state: "idle", presence: "running", started_at: 1, observed_at: 1 });
  const off = () => ["task", "also"].filter((s) => f.paused(s) !== "active").length;
  dependencyWaits.run(f.ctx()); dependencyWaits.run(f.ctx());
  expect(off()).toBe(1);
  f.wants(true, "later"); dependencyWaits.run(f.ctx());
  expect(off()).toBe(2);
});

// A parked follow-up started by the loop's own Builder start (the member fulfiller), not by squad-state.
async function parkedStart() {
  const f = fixture();
  const unit = () => f.store.get("units", { project: "p", squad: "one", slug: "task" })!;
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "planned", hold: 1, doc: JSON.stringify({ slug: "task", hold: true, hold_by: "parked", hold_reason: "later" }) });
  f.stopAgent();
  f.store.upsert("members", f.target, { status: "wanted" });
  f.store.want("member", String(f.store.get("members", f.target)!.id), "running", { payload: { why: "start", unit: "task", prompt: "go" } });
  await f.tick(); await f.tick();
  return { ...f, unit };
}

test("a Builder start takes a parked unit's hold off", async () => {
  const f = await parkedStart();
  expect(f.starts).toHaveLength(1);
  expect(f.unit()).toMatchObject({ status: "dispatched", hold: 0 });
  expect(JSON.parse(String(f.unit().doc))).toEqual({ slug: "task", hold: false });
});

test("a started parked unit waits on a PR under a running hold and resumes once both are over", async () => {
  const f = await parkedStart();
  const held = (running_hold?: Record<string, unknown>) => f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { doc: JSON.stringify({ ...JSON.parse(String(f.unit().doc)), running_hold }) });
  held({ why: "waits on an outside PR" });
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { ext_deps: JSON.stringify(["acme/app#12"]), updated_at: 1, observed_at: 1 });
  const pr = (state: string) => f.store.upsert("observed_prs", { project: "p", ref: "acme/app#12" }, { pr: 12, repo: "acme/app", state, observed_at: 1 });
  const member = () => projection(f.store, { ...f.target, suffix: "task" });
  pr("OPEN"); dependencyWaits.run(f.ctx());
  expect(member().state).toBe("pausing");
  await f.tick(); f.checkpoint(); await f.tick();
  expect(member().state).toBe("paused");
  pr("MERGED"); held(undefined);
  dependencyWaits.run(f.ctx()); await f.tick(); await f.tick();
  expect(member()).toMatchObject({ state: "active", sources: [] });
  expect(f.starts).toHaveLength(2);
});
