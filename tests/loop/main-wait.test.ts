// main-wait.test.ts — a unit that waits on a red main (`ext_deps` = `main:<owner>/<repo>`, bin/loop/squad/main-wait.ts):
// its Builder is paused while main is red and starts again at the first green reading after the wait began, once.
// The runs are made-up `episodes` rows, as observers/main-health.ts writes them; no card exists unless a case raises one.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { readyUnits } from "../../bin/commands/units.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { projection } from "../../bin/loop/pause/pause.ts";
import dependencyWaits from "../../bin/loop/reconcilers/dependency-waits.ts";
import { resumePrompt } from "../../bin/loop/reconcilers/pause-resume.ts";
import { depsDone, extDepCards, ready, readyLine } from "../../bin/loop/reconcilers/ready.ts";
import { restUnits } from "../../bin/loop/squad/at-rest.ts";
import { extProblem, parseExtRef } from "../../bin/loop/squad/ext-ref.ts";
import { queuedWhy } from "../../bin/loop/squad/queued-builder.ts";
import { HEALTH_KIND, mainInterval, mainState, READ_KIND } from "../../bin/loop/squad/main-wait.ts";
import { MIN, mainRedFixture, run, T } from "./main-red-fixture.ts";
import { fixture } from "./pause-fixture.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";

const REPO = "acme/app", MAIN = `main:${REPO}`;
const DAY = 24 * 60 * MIN;

type Spell = { stage?: string };
/** What the loop read of the repo's workflows at `at`: one row per workflow, `seen` false for one that was never green. */
function reads(s: Store, at: number, workflows: Record<string, { ok: boolean; seen?: boolean; spell?: Spell }>, repo = REPO) {
  s.upsert("episodes", { project: "", subject: repo, kind: READ_KIND }, { count: 0, source: "loop", observed_at: at });
  for (const [id, w] of Object.entries(workflows))
    s.upsert("episodes", { project: "", subject: `${repo}|${id}`, kind: HEALTH_KIND }, { count: 0, source: "loop", observed_at: at,
      result: JSON.stringify({ name: id, branch: "main", seen: w.seen ?? true, last: { id: 1, sha: "c0ffee", at, ok: w.ok },
        spell: w.ok ? null : { run: 1, sha: "c0ffee", at, twice: false, project: null, ...w.spell } }) });
}
const red = (s: Store, at: number, spell?: Spell) => reads(s, at, { tests: { ok: false, spell } });
const green = (s: Store, at: number) => reads(s, at, { tests: { ok: true } });

/** The Builder of unit `task`, which its Lead put on wait on main at `since`. */
function waiting(since = 5) {
  const f = fixture();
  const doc = { slug: "task", ext_deps: [MAIN], wait_on: { [MAIN]: "red checks" }, main_since: { [MAIN]: since } };
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { ext_deps: JSON.stringify([MAIN]), doc: JSON.stringify(doc) });
  const unit = () => f.store.get("units", { project: "p", squad: "one", slug: "task" })!;
  return { ...f, unit, deps: () => JSON.parse(String(unit().ext_deps ?? "[]")) as string[], doc: () => JSON.parse(String(unit().doc)) as Row,
    waits: () => dependencyWaits.run(f.ctx()), state: () => projection(f.store, f.target).state,
    sources: () => projection(f.store, f.target).sources.filter((x) => x.source === "dependency"),
    prompt: () => resumePrompt(f.store, f.store.get("members", { project: "p", squad: "one", role: "builder", suffix: "task" })!, f.store.get("pause_members", f.target)!) };
}

test("one failed run with no card yet pauses the Builder and frees its seat, and the green reading starts it again once", async () => {
  const f = waiting(); await f.tick(); red(f.store, 8); f.waits();
  expect(f.state()).toBe("pausing");
  expect(f.sources()[0].remaining).toEqual([`prerequisite unresolved: a red main (${REPO})`]);
  await f.tick(); f.checkpoint(); await f.tick(); f.waits(); await f.tick();
  expect(f.state()).toBe("paused");
  expect(f.closed()).toEqual([f.term]);
  expect(f.starts).toHaveLength(0);
  green(f.store, f.now()); f.waits();
  expect(f.state()).toBe("resuming");
  for (let n = 0; n < 3; n++) await f.tick();
  expect(f.starts).toHaveLength(1);
  expect(f.starts[0].cwd).toBe(f.path);
});

test("a met wait leaves the unit in the tick that releases it, and a later red run does not pause the Builder again", async () => {
  const f = waiting(); await f.tick(); red(f.store, 8); f.waits();
  green(f.store, f.now()); f.waits();
  expect(f.sources()).toHaveLength(0);
  expect(f.deps()).toEqual([]);
  expect(f.doc()).toEqual({ slug: "task" });
  expect((f.store.db.query("SELECT payload FROM events WHERE kind = 'main_wait_met'").all() as Row[]).map((r) => JSON.parse(String(r.payload)))).toEqual([{ unit: "task", refs: [MAIN] }]);
  red(f.store, f.now()); f.waits(); f.waits();
  expect(f.sources()).toHaveLength(0);
});

test.each(["fix", "wait", "done"])("the wait holds while main is red, with the operator's card answered %s", async (stage) => {
  const f = waiting(); await f.tick(); red(f.store, 8, { stage }); f.waits(); f.waits();
  expect(f.sources()).toHaveLength(1);
  expect(f.deps()).toEqual([MAIN]);
  green(f.store, f.now()); f.waits();
  expect(f.sources()).toHaveLength(0);
});

test("a workflow the operator ignores, or one that was never green, holds nobody", async () => {
  const f = waiting(); await f.tick(); red(f.store, 8); f.waits();
  expect(f.sources()).toHaveLength(1);
  reads(f.store, f.now(), { tests: { ok: false, spell: { stage: "ignore" } }, nightly: { ok: false, seen: false } }); f.waits();
  expect(f.sources()).toHaveLength(0);
  expect(f.deps()).toEqual([]);
});

test("every counted workflow has to be green", async () => {
  const f = waiting(); await f.tick(); red(f.store, 8); f.waits();
  reads(f.store, f.now(), { tests: { ok: true }, lint: { ok: false } }); f.waits();
  expect(f.sources()).toHaveLength(1);
  reads(f.store, f.now(), { tests: { ok: true }, lint: { ok: true } }); f.waits();
  expect(f.sources()).toHaveLength(0);
});

test("a green reading from before the wait neither ends it nor pauses the Builder", async () => {
  const f = waiting(9); await f.tick(); green(f.store, 9); f.waits();
  expect(f.deps()).toEqual([MAIN]);
  expect(f.sources()).toHaveLength(0);
  red(f.store, 10); f.waits();
  expect(f.sources()).toHaveLength(1);
});

test("a second wait keeps the Builder paused after main is green, without main", async () => {
  const f = waiting(); await f.tick(); red(f.store, 8);
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { deps: JSON.stringify(["base"]) });
  f.store.upsert("units", { project: "p", squad: "one", slug: "base" }, { status: "planned", observed_at: 1, updated_at: 1 });
  f.waits();
  expect(f.sources()[0].remaining).toHaveLength(2);
  green(f.store, f.now()); f.waits();
  expect(f.deps()).toEqual([]);
  expect(f.sources()[0].remaining.join()).not.toContain(REPO);
  red(f.store, f.now()); f.waits();
  expect(f.sources()[0].remaining).toHaveLength(1);
});

const RESUMED = `waited on a red main (${REPO}). The workflows this wait counts passed their newest run on main. Ignored workflows, `
  + "ones that never passed and checks that run only on pull requests are not counted. Merge the default branch into your branch "
  + "and run your failed check again; if it still fails because of main, tell your Lead.";

test.each([
  ["every workflow green", {}],
  ["an ignored workflow still red", { nightly: { ok: false, spell: { stage: "ignore" } } }],
])("the resumed Builder reads what the wait counted, with %s", async (_, others) => {
  const f = waiting(); await f.tick(); red(f.store, 8); f.waits();
  reads(f.store, f.now(), { tests: { ok: true }, ...others }); f.waits();
  expect(f.prompt()).toContain(RESUMED);
  expect(f.prompt()).not.toContain("Main is green again");
  expect(f.prompt()).not.toContain("which has merged");
});

test("a wait taken off by hand while main is red says so", async () => {
  const f = waiting(); await f.tick(); red(f.store, 8); f.waits();
  f.store.upsert("units", { project: "p", squad: "one", slug: "task" }, { ext_deps: null, doc: JSON.stringify({ slug: "task" }) }); f.waits();
  expect(f.sources()).toHaveLength(0);
  expect(f.prompt()).toContain("That wait has ended, but main is not green now");
});

test("a planned unit starts only on a green reading from after its wait began", () => {
  const f = waiting(9), key = { project: "p", squad: "one", slug: "task" };
  f.store.upsert("units", key, { status: "planned", builder_wt: null });
  const free = () => depsDone(f.store, "p", [f.unit() as never])(f.unit() as never);
  green(f.store, 9); expect(free()).toBe(false);
  red(f.store, 10); expect(free()).toBe(false);
  f.waits(); expect(f.deps()).toEqual([MAIN]);
  green(f.store, f.now()); expect(free()).toBe(true);
  f.waits(); expect(f.deps()).toEqual([]);
});

test("a planned unit gets its Builder, and keeps a queued one, only on a green reading from after its wait began", () => {
  const f = waiting(9), key = { project: "p", squad: "one", slug: "task" };
  f.store.upsert("units", key, { status: "planned", builder_wt: null });
  f.store.upsert("members", f.target, { status: "gone", want: null, wt: null });
  const line = () => readyLine(f.store, "p", f.now()).map((u) => u.slug);
  const wished = () => f.store.db.query("SELECT * FROM members WHERE role = 'builder' AND want = 'running' AND status = 'wanted'").all() as Row[];
  green(f.store, 9); ready(f.ctx());
  expect(line()).toEqual([]); expect(wished()).toHaveLength(0);
  green(f.store, 10); ready(f.ctx());
  expect(line()).toEqual(["task"]); expect(wished()).toHaveLength(1);
  expect(queuedWhy(f.store, wished()[0], true, f.now())).toBeNull();
  green(f.store, 9);
  expect(queuedWhy(f.store, wished()[0], true, f.now())).toBe("not ready");
});

test("only the runs of the repo a unit waits on count", () => {
  const f = waiting(5);
  green(f.store, 10);
  for (const other of ["acme/app2", "acme/lib"]) reads(f.store, 10, { tests: { ok: false } }, other);
  expect(mainState(f.store, REPO, 5)).toBe("green");
  expect(mainState(f.store, "acme/app2", 5)).toBe("red");
  expect(mainState(f.store, "acme/lib", 5)).toBe("red");
});

test("a main the loop has not read for three intervals gets the cannot-read card, one it reads does not", () => {
  const f = waiting(T), old = T + 3 * mainInterval();
  red(f.store, T);
  expect(extProblem(f.store, "p", MAIN, old, T)).toBeNull();
  expect(extProblem(f.store, "p", MAIN, old + 1, T)).toBe("unreadable");
  const cards = (now: number) => JSON.stringify(extDepCards(f.store, "p", now));
  expect(cards(old)).not.toContain(REPO);
  const card = cards(old + 5 * MIN);
  expect(card).toContain(`main of ${REPO}, which the loop has not read for 20 minutes`);
  expect(card).not.toMatch(/ticket|merged|no such unit/i);
  green(f.store, old + 6 * MIN);
  expect(extProblem(f.store, "p", MAIN, old + 7 * MIN, T)).toBeNull();
});

test("a main that was never read counts from when the wait began", () => {
  const f = waiting(T);
  expect(mainState(f.store, REPO, T)).toBe("not read yet");
  expect(extProblem(f.store, "p", MAIN, T + 3 * mainInterval(), T)).toBeNull();
  expect(extProblem(f.store, "p", MAIN, T + DAY, T)).toBe("unreadable");
});

test("a squad whose only work waits on a red main is not told it is at rest, unless the loop cannot read main", () => {
  const f = waiting(T); red(f.store, T + 1);
  const rest = (t: number) => restUnits(f.store, f.store.get("squads", { project: "p", topic: "one" })!, [f.unit()], t, () => false);
  expect(rest(T + 10)).toEqual([]);
  expect(rest(T + DAY).map((u) => u.why)).toEqual([`ext dep ${MAIN} (main is red)`]);
});

test("the Lead's red-main message names the command that waits for it", async () => {
  const f = mainRedFixture([{ project: "p", topic: "one", repo: REPO }]);
  onTestEnd(() => { f.s.close(); rmSync(f.dir, { recursive: true, force: true }); });
  f.set(REPO, [run(1, "success", T - 60)]); await f.tick(T);
  f.set(REPO, [run(2, "failure", T + 5 * MIN)]); await f.tick(T + 6 * MIN);
  f.set(REPO, [run(3, "failure", T + 60 * MIN), run(2, "failure", T + 5 * MIN)]); await f.tick(T + 61 * MIN);
  const bodies = (f.s.db.query("SELECT body FROM messages WHERE to_role = 'lead'").all() as Row[]).map((r) => String(r.body));
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain("wait-on <unit> main --why");
});

/** A squad's state file with a loop.db behind it, and `squad-state.sh` run on it. */
function stateFile(o: { repo?: string | null; units?: Row[] } = {}) {
  const root = tempRoot("main-wait-"), file = join(root, "p", "squads", "one.json");
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  writeFileSync(file, JSON.stringify({ topic: "one", repo: "path:/app", status: "running", members: [], units: o.units ?? [{ slug: "task", status: "dispatched" }], waiting_on_you: [] }));
  const s = open(root); onTestEnd(() => s.close()); importJson(s, root, () => {}); writeFileSync(join(root, ".loop-migrated"), "");
  if (o.repo !== null) s.upsert("config", { project: "p", file: "github", key: "repo:path:/app" }, { value: o.repo ?? REPO, observed_at: 1 });
  const cmd = (...args: string[]) => {
    const p = Bun.spawnSync(["bun", join(import.meta.dir, "../../bin/loop/squad/squad-state.ts"), file, ...args], { env: { ...process.env, DS_STATE_ROOT: root } });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  const unit = (slug = "task") => (JSON.parse(readFileSync(file, "utf8")).units as Row[]).find((u) => u.slug === slug)!;
  return { s, root, file, cmd, unit };
}

test("wait-on main is stored as the main of the squad's repo, with when the wait began, and wait-off takes both away", () => {
  const f = stateFile(), from = Math.floor(Date.now() / 1000);
  expect(f.cmd("wait-on", "task", "main", "--why", "red checks")).toMatchObject({ code: 0 });
  expect(f.unit()).toMatchObject({ ext_deps: [MAIN], wait_on: { [MAIN]: "red checks" } });
  expect(Number((f.unit().main_since as Row | undefined)?.[MAIN] ?? 0)).toBeGreaterThanOrEqual(from);
  expect(f.cmd("wait-off", "task", "main")).toMatchObject({ code: 0 });
  expect(f.unit().ext_deps ?? []).toEqual([]);
  expect(f.unit().main_since).toBeUndefined();
});

test.each([
  ["no reading yet", (_: Store) => {}, `has not read main of ${REPO} yet`],
  ["none red", (s: Store) => reads(s, 10, { tests: { ok: true }, nightly: { ok: false, spell: { stage: "ignore" } }, new: { ok: false, seen: false } }), `reads no workflow red on main of ${REPO}`],
  ["one red", (s: Store) => reads(s, 10, { tests: { ok: false }, lint: { ok: true } }), `reads these workflows red on main of ${REPO}: tests.`],
])("wait-on main prints what it follows, with %s, and again when repeated", (_, seed, line) => {
  const f = stateFile(); seed(f.s);
  for (let n = 0; n < 2; n++) {
    const got = f.cmd("wait-on", "task", "main", "--why", "red checks");
    expect(got.code).toBe(0);
    expect(got.out).toContain(line);
    expect(got.out).toContain("checks that run only on pull requests");
    expect(got.out).toContain(`squad-state.sh ${f.file} wait-on task --ext-dep <owner/repo#n> --why "<why>"`);
  }
  expect(f.cmd("wait-off", "task", "main")).toMatchObject({ code: 0, out: "" });
});

test("a later write or a repeated wait-on leaves when the wait began as it was", () => {
  const f = stateFile({ units: [{ slug: "task", status: "dispatched", ext_deps: [MAIN], main_since: { [MAIN]: 5 } }] });
  expect(f.cmd("set-unit-tier", "task", "hard")).toMatchObject({ code: 0 });
  expect(f.cmd("wait-on", "task", "main", "--why", "red checks")).toMatchObject({ code: 0 });
  expect(f.unit()).toMatchObject({ tier: "hard", main_since: { [MAIN]: 5 } });
});

test("ext-deps-status, ready-units and ds units hold a unit until a green reading from after its wait began", () => {
  const f = stateFile({ units: [{ slug: "task", status: "planned", ext_deps: [MAIN], main_since: { [MAIN]: 100 } }] });
  const says = () => [f.cmd("ext-deps-status", "task").out.trim(), f.cmd("ready-units").out.trim(), readyUnits(f.s, "p", [f.unit()], [], "one").join()];
  red(f.s, 101); expect(says()).toEqual([`${MAIN}\tred`, "", ""]);
  green(f.s, 100); expect(says()).toEqual([`${MAIN}\tnot read yet`, "", ""]);
  green(f.s, 101); expect(says()).toEqual([`${MAIN}\tgreen`, "task", "task"]);
});

test("a plan with a unit that waits on main can be handed to the Lead", () => {
  const f = stateFile({ units: [] }), plan = join(f.root, "p", "squads", "plan.md");
  writeFileSync(plan, "U1 — Needs a green main — deps: none — ext-deps: main — Tier: standard\n");
  const p = Bun.spawnSync([join(import.meta.dir, "../../bin/role/approve-handoff.sh"), f.file, plan, "local::/lead"], { env: { ...process.env, DS_STATE_ROOT: f.root, ORCH: "true" } });
  expect(p.stderr.toString()).not.toContain("does not know this squad's GitHub repo");
  expect(p.exitCode).toBe(0);
});

test("another repo's main is named in full, and a squad whose repo is not known is told to name it", () => {
  const f = stateFile({ repo: null });
  const no = f.cmd("wait-on", "task", "main", "--why", "red checks");
  expect(no.code).not.toBe(0);
  expect(no.err).toContain("does not know this squad's GitHub repo yet");
  expect(f.cmd("wait-on", "task", "--ext-dep", "main:acme/lib", "--why", "red checks")).toMatchObject({ code: 0 });
  expect(f.unit().ext_deps).toEqual(["main:acme/lib"]);
});

test("a plan line can wait on main, and a re-run gives a met wait back to a planned unit only", () => {
  const f = stateFile({ units: [] }), plan = join(f.root, "p", "squads", "plan.md");
  writeFileSync(plan, "U1 — Needs a green main — deps: none — ext-deps: main — Tier: standard\n");
  expect(f.cmd("register-plan", plan)).toMatchObject({ code: 0 });
  const slug = String((JSON.parse(readFileSync(f.file, "utf8")).units as Row[])[0].slug);
  expect(f.unit(slug).ext_deps).toEqual([MAIN]);
  f.cmd("drop-ext-dep", slug, "main");
  f.cmd("register-plan", plan);
  expect(f.unit(slug).ext_deps).toEqual([MAIN]);
  f.cmd("drop-ext-dep", slug, "main"); f.cmd("set-unit-status", slug, "dispatched");
  f.cmd("register-plan", plan);
  expect(f.unit(slug).ext_deps ?? []).toEqual([]);
});

test("a squad's own unit named main is still that unit", () => {
  const f = stateFile({ units: [{ slug: "task", status: "dispatched" }, { slug: "main", status: "planned" }] });
  expect(f.cmd("wait-on", "task", "main", "--why", "needs it")).toMatchObject({ code: 0 });
  expect(f.unit().deps).toEqual(["main"]);
  expect(f.unit().ext_deps ?? []).toEqual([]);
});

test("the reference takes main and main:<owner>/<repo>, and nothing that only looks like them", () => {
  expect(parseExtRef("main", "linear", REPO)).toEqual({ kind: "main", repo: REPO, text: MAIN });
  expect(parseExtRef("main:acme/lib")).toEqual({ kind: "main", repo: "acme/lib", text: "main:acme/lib" });
  expect(parseExtRef("main")).toBeNull();
  expect(parseExtRef("main:acme")).toBeNull();
});

test("the board shows a red main, never something missing", () => {
  const f = stateFile(), now = Math.floor(Date.now() / 1000);
  f.cmd("wait-on", "task", "main", "--why", "red checks");
  const board = () => JSON.stringify(buildBoard("p", "", f.root));
  red(f.s, now + 5);
  expect(board()).toContain(`a red main (${REPO})`);
  expect(board()).not.toMatch(/"status":"missing"|\(missing\)|· missing/);
});
