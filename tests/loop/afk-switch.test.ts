// afk-switch.test.ts — the AFK switch per project (`ds afk`, the `afk` request, the expiry reconciler, the
// watch tick's `AFK:` line): one open spell per project, ended at its time, never switched by a squad role.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { afkChange, afkOthers, recordDecision } from "../../bin/loop/squad/afk.ts";

const ROOT = join(import.meta.dir, "..", "..");
const DAY = 86400, HOUR = 3600;
const T = Date.UTC(2026, 11, 10, 18) / 1000;   // `--until` reads the host's local time: the runs below pin TZ=UTC
const roots: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "afk-")); roots.push(root);
  const store = open(root); stores.push(store);
  writeFileSync(join(root, ".loop-migrated"), "");   // a loop root: the tick reads loop.db rows
  store.upsert("projects", { label: "p" }, { observed_at: 1 });
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DS_|ORCA_|CLAUDE_PROJECT_DIR)/.test(k)));
  const run = (cmd: string[], at: number, env: Record<string, string> = {}) => {
    const r = Bun.spawnSync(cmd, { cwd: root, env: { ...clean, PWD: root, TZ: "UTC", DS_STATE_ROOT: root, DS_NOW: String(at), ...env } });
    return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
  };
  const ds = (a: string[], at = T, env?: Record<string, string>) => run([join(ROOT, "bin", "ds"), ...a], at, env);
  const spells = () => store.db.query("SELECT started_at, until_at, note, ended_at, ended_by FROM afk_spells ORDER BY id").all() as Row[];
  const loop = async () => {
    const all = await load<Fulfiller & Reconciler>(DIRS.fulfil);
    const fulfillers = all.filter((x) => x.kinds);
    const expiry = (await load<Reconciler>(DIRS.reconcilers)).filter((r) => r.name === "afk");
    const act = new LoopActuator({ orca: undefined as never, fulfillers });
    const l = new Loop(store, { observers: [], reconcilers: [...expiry, ...fulfillers] }, act, { projects: () => ["p"] });
    l.boot(T);
    return async (at: number) => { await l.tick(at); await act.drain(); };
  };
  return { root, store, ds, run, spells, loop };
}

test("on twice keeps one open spell with the new end time; the note stays unless given", () => {
  const f = setup();
  expect(f.ds(["afk", "p"])).toMatchObject({ code: 0, out: "AFK: off" });
  expect(f.ds(["afk", "p", "on", "--note", "ship the notes"]).out).toBe("AFK: the operator is away until Fri 2026-12-11 06:00 — note: ship the notes");
  expect(f.ds(["afk", "p", "on", "--for", "3d"], T + 60).code).toBe(0);
  expect(f.spells()).toEqual([{ started_at: T, until_at: T + 60 + 3 * DAY, note: "ship the notes", ended_at: null, ended_by: null }]);
  expect(f.ds(["afk", "p", "off"], T + 120).out).toBe("AFK: off");
  expect(f.spells()[0]).toMatchObject({ ended_at: T + 120, ended_by: "off" });
});

test("the end time: afk_hours, a clock time, a date, back; a past date and a wrong word are refused", () => {
  const f = setup();
  const until = (...a: string[]) => { expect(f.ds(["afk", "p", "on", ...a]).code).toBe(0); return f.spells().at(-1)!.until_at; };
  expect(until()).toBe(T + 12 * HOUR);
  f.store.upsert("config", { project: "p", file: "limits.conf", key: "afk_hours" }, { value: "2", observed_at: T });
  expect(until()).toBe(T + 2 * HOUR);
  expect(until("--until", "19:00")).toBe(T + HOUR);
  expect(until("--until", "08:00")).toBe(T + 14 * HOUR);
  expect(until("--until", "2026-12-14")).toBe(Date.UTC(2026, 11, 14) / 1000);
  expect(until("--until", "2026-12-14T09:30")).toBe(Date.UTC(2026, 11, 14, 9, 30) / 1000);
  expect(until("--until", "2026-12-10T18:01")).toBe(T + 60);   // later today
  expect(until("--until", "2026-12-14T09:30:00.000Z")).toBe(Date.UTC(2026, 11, 14, 9, 30) / 1000);
  expect(until("--until", "2026-12-14T09:30+02:00")).toBe(Date.UTC(2026, 11, 14, 7, 30) / 1000);
  expect(f.ds(["afk", "p", "on", "--until", "2026-12-14T09:00"], T, { TZ: "Europe/Brussels" }).code).toBe(0);   // no zone: the host's
  expect(f.spells().at(-1)!.until_at).toBe(Date.UTC(2026, 11, 14, 8) / 1000);
  expect(until("--until", "tomorrow")).toBe(T + 15 * HOUR);
  expect(until("--until", "back")).toBeNull();
  expect(until("--until", "keep")).toBeNull();   // the end the spell has: until back
  for (const bad of [["--until", "2026-12-01"], ["--until", "2026-12-10"], ["--until", "2026-13-01"], ["--until", "soon"], ["--until", "2026-12-10T18:00"], ["--until", "2026-12-10T19:00+02:00"], ["--until", "2026-12-14T24:00"], ["--until", "2026-12-32T09:00Z"], ["--until", "2027-02-30T09:00"], ["--until", "2026-12-14T9:00"], ["--for", "0h"], ["--for", "1d", "--until", "back"]])
    expect(f.ds(["afk", "p", "on", ...bad])).toMatchObject({ code: 2, out: "" });
  expect(f.ds(["afk", "p", "off", "--for", "1h"]).code).toBe(2);
  for (const a of [["on"], ["off"], []]) expect(f.ds(["afk", "nope", ...a]).code).toBe(2);
  expect(f.spells().length).toBe(1);
});

test("one tick closes a spell past its end; a 5-day spell and one until back stay on after four days", async () => {
  const f = setup(), tick = await f.loop();
  f.ds(["afk", "p", "on", "--for", "8h"]);
  await tick(T + 8 * HOUR);
  expect(f.spells()[0]).toMatchObject({ ended_at: T + 8 * HOUR, ended_by: "time" });
  expect(f.ds(["afk", "p"], T + 9 * HOUR).out).toBe("AFK: off");
  for (const how of [["--for", "5d"], ["--until", "back"]]) {
    f.ds(["afk", "p", "on", ...how], T + 9 * HOUR);
    await tick(T + 9 * HOUR + 4 * DAY);
    expect(f.spells().at(-1)).toMatchObject({ ended_at: null });
    expect(f.ds(["afk", "p"], T + 9 * HOUR + 4 * DAY).out).toStartWith("AFK: the operator is away ");
    f.ds(["afk", "p", "off"], T + 9 * HOUR + 4 * DAY);
  }
});

test("a spell past its end reads off before any tick, and a new `on` starts a new spell", () => {
  const f = setup();
  f.ds(["afk", "p", "on", "--for", "1h"]);
  expect(f.ds(["afk", "p"], T + HOUR).out).toBe("AFK: off");
  f.ds(["afk", "p", "on", "--for", "1h"], T + 2 * HOUR);
  expect(f.spells().map((s) => s.ended_by)).toEqual(["time", null]);
});

test("a squad role is refused, through ds nudge too; the Studio passes", () => {
  const f = setup();
  const builder = { DS_MEMBER: "p/one/builder-x" };
  for (const a of [["afk", "p", "on"], ["afk", "p", "off"], ["nudge", "afk", "--project", "p", "--json", '{"on":true}']]) {
    const r = f.ds(a, T, builder);
    expect(r.code).toBe(2);
    expect(r.err).toContain("squad role");
  }
  expect(f.spells()).toEqual([]);
  expect(f.ds(["afk", "p"], T, builder).code).toBe(0);
  expect(f.ds(["afk", "p", "on"], T, { DS_MEMBER: "p/_studio/studio" }).code).toBe(0);
});

test("a role known only by its worktree is refused too", () => {
  const f = setup();
  f.store.upsert("squads", { project: "p", topic: "one" }, { status: "running", repo: "path:/fake", lead_wt: "wt_lead", observed_at: 1, updated_at: 1 });
  f.store.upsert("members", { project: "p", squad: "one", role: "builder", suffix: "x" }, { wt: f.root, status: "running", observed_at: 1, updated_at: 1 });
  expect(f.ds(["afk", "p", "on"], T, { CLAUDE_PROJECT_DIR: f.root }).code).toBe(2);   // no DS_MEMBER: the session folder names the role
  expect(f.spells()).toEqual([]);
});

test("the board's `afk` request switches it on and off", async () => {
  const f = setup(), tick = await f.loop();
  f.store.request("afk", { on: true, until: "back", note: "away" }, { project: "p", by: "board" });
  await tick(T);
  expect(f.spells()).toEqual([{ started_at: T, until_at: null, note: "away", ended_at: null, ended_by: null }]);
  f.store.request("afk", { on: false }, { project: "p", by: "board" });
  await tick(T + 1);
  expect(f.spells()[0]).toMatchObject({ ended_at: T + 1, ended_by: "off" });
});

test("a Lead's and a Thinker's tick print one AFK line while it is on, a Builder's none", () => {
  const f = setup();
  f.store.upsert("squads", { project: "p", topic: "one" }, { status: "running", repo: "path:/fake", lead_wt: "wt_lead", observed_at: 1, updated_at: 1 });
  for (const [role, suffix] of [["lead", ""], ["thinker", ""], ["builder", "x"]])
    f.store.upsert("members", { project: "p", squad: "one", role, suffix }, { wt: `wt_${role}`, status: "running", observed_at: 1, updated_at: 1 });
  const tick = (role: string) => f.run([join(ROOT, "bin", "lib", "watch.sh"), "--worktree", "1"], T + 60, { DS_MEMBER: `p/one/${role}` }).out;
  const lines = (role: string) => tick(role).split("\n").filter((l) => l.startsWith("AFK:"));
  expect(lines("thinker")).toEqual([]);
  f.ds(["afk", "p", "on", "--until", "back", "--note", "one\ntwo"]);
  expect(lines("thinker")).toEqual(["AFK: the operator is away with no end time (since Thu 2026-12-10 18:00) — note: one two"]);
  expect(lines("lead").length).toBe(1);
  expect(lines("builder-x")).toEqual([]);
});

// afk-all-projects: `all` is the same switch on every project, in one transaction, with no spell of its own.
const byProject = (f: ReturnType<typeof setup>) =>
  f.store.db.query("SELECT project, started_at, until_at, note, ended_at, ended_by FROM afk_spells ORDER BY project, id").all() as Row[];

test("ds afk all: every project gets the same end and note, one already on keeps its spell; off ends them all", () => {
  const f = setup();
  for (const p of ["q", "r"]) f.store.upsert("projects", { label: p }, { observed_at: 1 });
  expect(f.ds(["afk", "all"])).toMatchObject({ code: 0, out: "p: AFK: off\nq: AFK: off\nr: AFK: off" });
  f.ds(["afk", "r", "on", "--for", "8h", "--note", "old"]);
  const on = f.ds(["afk", "all", "on", "--for", "3d", "--note", "trip"], T + 60);
  expect(on.code).toBe(0);
  expect(on.out.split("\n")).toEqual(["p", "q", "r"].map((p) => `${p}: AFK: the operator is away until Sun 2026-12-13 18:01 — note: trip`));
  expect(byProject(f)).toEqual(["p", "q", "r"].map((project) =>
    ({ project, started_at: project === "r" ? T : T + 60, until_at: T + 60 + 3 * DAY, note: "trip", ended_at: null, ended_by: null })));
  expect(f.ds(["afk", "q", "off"], T + 90).code).toBe(0);
  expect([afkOthers(f.store, "p", T + 100), afkOthers(f.store, "q", T + 100), afkOthers(f.store, "p", T + 4 * DAY)]).toEqual([1, 2, 0]);   // board.json afk.others
  f.store.upsert("units", { project: "q", squad: "one", slug: "u1" }, { status: "dispatched", observed_at: T, updated_at: T });
  recordDecision(f.store, { project: "q", squad: "one", question: "q-x", seq: null, asker: "thinker", risk: "medium", why: "a test", unit: "u1" }, T + 100);
  afkChange(f.store, "q", "one", "q-x", "the other way", "ds", T + 101);
  expect(f.ds(["afk", "all", "off"], T + 120).out).toBe("p: AFK: off\nq: AFK: off\nr: AFK: off\nmerge held: q/one/u1 — waits on q-x (changed, not settled)");
  expect(byProject(f).map((s) => [s.project, s.ended_at, s.ended_by])).toEqual([["p", T + 120, "off"], ["q", T + 90, "off"], ["r", T + 120, "off"]]);
});

test("ds afk all: a past date, keeping one end or a squad role changes no project; 'all' is no project label", () => {
  const f = setup();
  f.store.upsert("projects", { label: "q" }, { observed_at: 1 });
  f.ds(["afk", "q", "on", "--until", "back"]);
  const before = byProject(f);
  for (const bad of [["--until", "2026-12-01"], ["--until", "keep"], ["--for", "0h"]])
    expect(f.ds(["afk", "all", "on", ...bad])).toMatchObject({ code: 2, out: "" });
  for (const a of [["on"], ["off"]]) {
    const r = f.ds(["afk", "all", ...a], T, { DS_MEMBER: "p/one/thinker" });
    expect(r.code).toBe(2);
    expect(r.err).toContain("squad role");
  }
  expect(byProject(f)).toEqual(before);
  f.store.upsert("projects", { label: "all" }, { observed_at: 1 });   // a project that is called that is never switched by name
  expect(f.ds(["afk", "all", "on", "--for", "1h"]).out.split("\n").map((l) => l.split(":")[0])).toEqual(["p", "q"]);
  expect(byProject(f).map((s) => s.project)).toEqual(["p", "q"]);
});

test("the board's `afk` request with scope all switches every project, and a refused one none", async () => {
  const f = setup(), tick = await f.loop();
  f.store.upsert("projects", { label: "q" }, { observed_at: 1 });
  const bad = f.store.request("afk", { on: true, until: "2026-12-01", scope: "all" }, { project: "p", by: "board" }).row.id;
  await tick(T);
  expect(JSON.parse(String(f.store.get("requests", { id: bad })!.result))).toMatchObject({ ok: false, error: expect.stringContaining("in the past") });
  expect(byProject(f)).toEqual([]);
  f.store.request("afk", { on: true, until: "back", note: "away", scope: "all" }, { project: "p", by: "board" });
  await tick(T + 1);
  expect(byProject(f).map((s) => [s.project, s.until_at, s.note, s.ended_at])).toEqual([["p", null, "away", null], ["q", null, "away", null]]);
  f.store.request("afk", { on: false, scope: "all" }, { project: "p", by: "board" });
  await tick(T + 2);
  expect(byProject(f).map((s) => [s.project, s.ended_at])).toEqual([["p", T + 2], ["q", T + 2]]);
});
