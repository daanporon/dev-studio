// afk-hours.test.ts — AFK follows the operator's working hours (`afk_working_hours`, bin/loop/squad/afk-hours.ts):
// the `afk` reconciler on a fixed clock, one test per row of the plan's Behaviour table for mon-fri@09:00-18:00,
// then a clock-change night, a bad value, two projects, and a squad role refused on every route that sets the key.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { hoursAt, parseHours, type Hours } from "../../bin/loop/squad/afk-hours.ts";

const ROOT = join(import.meta.dir, "..", "..");
const HOURS = "mon-fri@09:00-18:00";
// December 2026 in UTC (the reconciler runs in this process, on TZ=UTC): Mon 14, Tue 15, Wed 16, Fri 18, Sat 19, Mon 21.
const at = (day: number, h: number, m = 0) => Date.UTC(2026, 11, day, h, m) / 1000;
const roots: string[] = [], stores: Store[] = [];
const tz = process.env.TZ;
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  process.env.TZ = tz;
  delete process.env.DS_LIMIT_AFK_WORKING_HOURS;
});

async function setup(projects = ["p"], o: { tz?: string; start?: number } = {}) {
  process.env.TZ = o.tz ?? "UTC";
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "afk-hours-")); roots.push(root);
  const store = open(root); stores.push(store);
  writeFileSync(join(root, ".loop-migrated"), "");
  for (const p of projects) store.upsert("projects", { label: p }, { observed_at: 1 });
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DS_|ORCA_|CLAUDE_PROJECT_DIR)/.test(k)));
  const ds = (a: string[], t: number, env: Record<string, string> = {}) => {
    const r = Bun.spawnSync([join(ROOT, "bin", "ds"), ...a], { cwd: root, env: { ...clean, PWD: root, TZ: process.env.TZ!, DS_STATE_ROOT: root, DS_NOW: String(t), ...env } });
    return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
  };
  const spells = (p = "p") => store.db.query("SELECT started_at, until_at, note, started_by, ended_at, ended_by FROM afk_spells WHERE project = ? ORDER BY id").all(p) as Row[];
  const all = await load<Fulfiller & Reconciler>(DIRS.fulfil);
  const fulfillers = all.filter((x) => x.kinds);
  const afk = (await load<Reconciler>(DIRS.reconcilers)).filter((r) => r.name === "afk");
  const act = new LoopActuator({ orca: undefined as never, fulfillers });
  const l = new Loop(store, { observers: [], reconcilers: [...afk, ...fulfillers] }, act, { projects: () => projects });
  l.boot(o.start ?? at(14, 8));
  const tick = async (t: number) => { await l.tick(t); await act.drain(); };
  const hours = (v: string, t: number) => expect(ds(["host", "set", "local", "afk_working_hours", v], t)).toMatchObject({ code: 0 });
  return { store, ds, spells, tick, hours };
}

const sched = (from: number, until: number | null, end: Partial<Row> = {}) =>
  ({ started_at: from, until_at: until, note: null, started_by: "schedule", ended_at: null, ended_by: null, ...end });

test("Tue 18:00: off, then on until Wed 09:00", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 10));
  await f.tick(at(15, 17, 59));
  expect(f.spells()).toEqual([]);
  await f.tick(at(15, 18));
  expect(f.spells()).toEqual([sched(at(15, 18), at(16, 9))]);
  expect(f.ds(["afk", "p"], at(15, 18, 30)).out).toBe([
    "AFK: the operator is away until Wed 2026-12-16 09:00 (outside working hours)",
    `Working hours: ${HOURS} (every project, on this host's clock) — AFK next comes on Wed 2026-12-16 18:00`,
  ].join("\n"));
  await f.tick(at(16, 9));
  expect(f.spells()).toEqual([sched(at(15, 18), at(16, 9), { ended_at: at(16, 9), ended_by: "time" })]);
});

test("Fri 18:00: on until Mon 09:00, the one spell all weekend", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 10));
  await f.tick(at(18, 18));
  await f.tick(at(19, 12));
  await f.tick(at(20, 23));
  expect(f.spells()).toEqual([sched(at(18, 18), at(21, 9))]);
});

test("I'm back Tue 20:00: off, and on again Wed 18:00", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 10));
  await f.tick(at(15, 18));
  expect(f.ds(["afk", "p", "off"], at(15, 20)).out.split("\n")).toEqual([
    "AFK: off", `Working hours: ${HOURS} (every project, on this host's clock) — AFK next comes on Wed 2026-12-16 18:00`,
  ]);
  for (const t of [at(15, 20, 1), at(15, 23), at(16, 8, 59), at(16, 17, 59)]) await f.tick(t);
  expect(f.spells()).toHaveLength(1);
  await f.tick(at(16, 18));
  expect(f.spells()[1]).toEqual(sched(at(16, 18), at(17, 9)));
});

test("I'm back Sat 11:00: on again Mon 18:00, not Sat or Sun", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 10));
  await f.tick(at(18, 18));
  expect(f.ds(["afk", "p", "off"], at(19, 11)).code).toBe(0);
  for (const t of [at(19, 18), at(20, 18), at(21, 9), at(21, 17, 59)]) await f.tick(t);
  expect(f.spells()).toHaveLength(1);
  await f.tick(at(21, 18));
  expect(f.spells()[1]).toEqual(sched(at(21, 18), at(22, 9)));
});

test("I'm back Tue 17:30: on again Tue 18:00", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 10));
  expect(f.ds(["afk", "p", "on"], at(15, 12)).code).toBe(0);
  expect(f.ds(["afk", "p", "off"], at(15, 17, 30)).code).toBe(0);
  await f.tick(at(15, 18));
  expect(f.spells()[1]).toEqual(sched(at(15, 18), at(16, 9)));
});

test("Go AFK 8h at Tue 15:00: runs to 23:00, then a new spell until Wed 09:00 in the same tick", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 10));
  expect(f.ds(["afk", "p", "on", "--for", "8h"], at(15, 15)).code).toBe(0);
  await f.tick(at(15, 18));
  expect(f.spells()).toHaveLength(1);
  await f.tick(at(15, 23));
  expect(f.spells()).toEqual([
    { started_at: at(15, 15), until_at: at(15, 23), note: null, started_by: "ds", ended_at: at(15, 23), ended_by: "time" },
    sched(at(15, 23), at(16, 9)),
  ]);
});

test("Go AFK until Fri 12:00 on Monday: ends Fri 12:00, on again Fri 18:00", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 8));
  expect(f.ds(["afk", "p", "on", "--until", "2026-12-18T12:00"], at(14, 10)).code).toBe(0);
  expect(f.ds(["afk", "p"], at(14, 10)).out.split("\n")[1]).toBe(
    `Working hours: ${HOURS} (every project, on this host's clock) — AFK next comes on Fri 2026-12-18 18:00`);
  for (const t of [at(14, 18), at(16, 18), at(18, 12), at(18, 17, 59)]) await f.tick(t);
  expect(f.spells()).toEqual([{ started_at: at(14, 10), until_at: at(18, 12), note: null, started_by: "ds", ended_at: at(18, 12), ended_by: "time" }]);
  await f.tick(at(18, 18));
  expect(f.spells()[1]).toEqual(sched(at(18, 18), at(21, 9)));
});

test("Go AFK until back: the working hours never end it", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 8));
  expect(f.ds(["afk", "p", "on", "--until", "back"], at(14, 10)).code).toBe(0);
  for (const t of [at(14, 18), at(15, 9), at(15, 18), at(19, 12), at(21, 9)]) await f.tick(t);
  expect(f.spells()).toEqual([{ started_at: at(14, 10), until_at: null, note: null, started_by: "ds", ended_at: null, ended_by: null }]);
  expect(f.ds(["afk", "p"], at(21, 9)).out.split("\n")[1]).toBe(
    `Working hours: ${HOURS} (every project, on this host's clock) — this spell has no end time: the working hours never end it`);
});

test("Go AFK on a schedule spell: it becomes the operator's spell, with their end", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 8));
  await f.tick(at(15, 18));
  expect(f.ds(["afk", "p", "on", "--for", "2h", "--note", "dinner"], at(15, 19)).out.split("\n")).toEqual([
    "AFK: the operator is away until Tue 2026-12-15 21:00 — note: dinner",
    `Working hours: ${HOURS} (every project, on this host's clock) — AFK next comes on Tue 2026-12-15 21:00 (when this spell ends)`,
  ]);
  expect(f.spells()).toEqual([{ started_at: at(15, 18), until_at: at(15, 21), note: "dinner", started_by: "ds", ended_at: null, ended_by: null }]);
  await f.tick(at(15, 21));
  expect(f.spells()[1]).toEqual(sched(at(15, 21), at(16, 9)));
});

test("hours set Tue 20:00 count from Wed 18:00; a change keeps the open spell's end", async () => {
  const f = await setup();
  f.hours(HOURS, at(15, 20));
  for (const t of [at(15, 20), at(15, 23), at(16, 8)]) await f.tick(t);
  expect(f.spells()).toEqual([]);
  await f.tick(at(16, 18));
  expect(f.spells()).toEqual([sched(at(16, 18), at(17, 9))]);
  f.hours("mon-fri@08:00-17:00", at(16, 20));
  await f.tick(at(16, 20));
  expect(f.spells()).toEqual([sched(at(16, 18), at(17, 9))]);
  await f.tick(at(17, 9));
  await f.tick(at(17, 17));   // the new end, after the change: counts
  expect(f.spells()[1]).toEqual(sched(at(17, 17), at(18, 8)));
});

test("loop down at 18:00 and back at 18:05: on at 18:05", async () => {
  const f = await setup();
  f.hours(HOURS, at(14, 8));
  await f.tick(at(15, 17, 50));
  await f.tick(at(15, 18, 5));
  expect(f.spells()).toEqual([sched(at(15, 18, 5), at(16, 9))]);
});

test("a clock-change night: the spell ends at the next 09:00 on the new clock", async () => {
  const f = await setup(["p"], { tz: "Europe/Brussels", start: Date.UTC(2026, 9, 23, 8) / 1000 });
  f.hours("daily@09:00-18:00", Date.UTC(2026, 9, 23, 8) / 1000);
  await f.tick(Date.UTC(2026, 9, 24, 16) / 1000);   // Sat 18:00 summer time
  expect(f.spells()).toEqual([sched(Date.UTC(2026, 9, 24, 16) / 1000, Date.UTC(2026, 9, 25, 8) / 1000)]);   // Sun 09:00 winter time, 16h on
  const h = parseHours("daily@09:00-18:00") as Hours;   // and spring forward: Sat 18:00 to Sun 09:00 is 14 hours
  const sat = Date.UTC(2027, 2, 27, 17) / 1000;
  expect(hoursAt(h, sat)).toMatchObject({ working: false, lastEnd: sat, nextStart: Date.UTC(2027, 2, 28, 7) / 1000 });
});

test("a bad value is refused with its reason; a bad env value counts as off and `ds afk` says why", async () => {
  const f = await setup();
  for (const [v, why] of [["mon-fri@18:00-09:00", "start must be before the end"], ["mon-fri@9:00-18:00", "HH:MM"],
    ["weekdays@09:00-18:00", "the days must be"], ["09:00-18:00", "<days>@HH:MM-HH:MM"], ["mon-fri@09:00-09:00", "start must be before the end"]]) {
    const r = f.ds(["host", "set", "local", "afk_working_hours", v], at(14, 10));
    expect(r.code).toBe(1);
    expect(r.err).toContain(why);
  }
  expect(f.store.db.query("SELECT count(*) AS n FROM host_config").get()).toEqual({ n: 0 });
  process.env.DS_LIMIT_AFK_WORKING_HOURS = "mon-fri@18:00-09:00";
  await f.tick(at(15, 20));
  expect(f.spells()).toEqual([]);
  const out = f.ds(["afk", "p"], at(15, 20), { DS_LIMIT_AFK_WORKING_HOURS: "mon-fri@18:00-09:00" }).out.split("\n");
  expect(out[0]).toBe("AFK: off");
  expect(out[1]).toStartWith("Working hours: not used, AFK does not follow them — afk_working_hours: the start must be before the end");
  expect(out[1]).toEndWith("(set by env DS_LIMIT_AFK_WORKING_HOURS)");
  delete process.env.DS_LIMIT_AFK_WORKING_HOURS;
  expect(f.ds(["afk", "p"], at(15, 20)).out).toBe("AFK: off");   // hours off: nothing more
});

test("two projects: both go AFK; the one that pressed I'm back waits for the next end", async () => {
  const f = await setup(["p", "q"]);
  f.hours(HOURS, at(14, 8));
  await f.tick(at(15, 18));
  expect(f.spells("p")).toEqual([sched(at(15, 18), at(16, 9))]);
  expect(f.spells("q")).toEqual([sched(at(15, 18), at(16, 9))]);
  expect(f.ds(["afk", "q", "off"], at(15, 19)).code).toBe(0);
  await f.tick(at(15, 22));
  expect(f.spells("p")).toHaveLength(1);
  expect(f.spells("q")).toHaveLength(1);
  expect(f.ds(["afk", "all"], at(15, 22)).out.split("\n").slice(0, 3)).toEqual([
    "p: AFK: the operator is away until Wed 2026-12-16 09:00 (outside working hours)", "q: AFK: off",
    `Working hours: ${HOURS} (every project, on this host's clock)`,
  ]);
  await f.tick(at(16, 18));
  expect(f.spells("p")[1]).toEqual(sched(at(16, 18), at(17, 9)));
  expect(f.spells("q")[1]).toEqual(sched(at(16, 18), at(17, 9)));
});

test("a squad role cannot set or remove the working hours: ds host set, ds host rm, ds nudge host-key", async () => {
  const f = await setup();
  const role = { DS_MEMBER: "p/one/builder-x" };
  const json = (value?: string) => JSON.stringify({ host: "local", key: "afk_working_hours", ...(value ? { value } : {}) });
  for (const a of [["host", "set", "local", "afk_working_hours", HOURS], ["host", "rm", "local", "afk_working_hours"],
    ["nudge", "host-key", "--json", json(HOURS)], ["nudge", "host-key", "--json", json()]]) {
    const r = f.ds(a, at(14, 10), role);
    expect(r.code).toBe(2);
    expect(r.err).toContain("squad role");
  }
  expect(f.store.db.query("SELECT count(*) AS n FROM host_config").get()).toEqual({ n: 0 });
  expect(f.store.db.query("SELECT count(*) AS n FROM requests WHERE kind = 'host-key'").get()).toEqual({ n: 0 });
  expect(f.ds(["host", "set", "local", "seats", "2"], at(14, 10), role).code).toBe(0);   // another host key: not this unit's
  f.hours(HOURS, at(14, 10));   // the operator can
});
