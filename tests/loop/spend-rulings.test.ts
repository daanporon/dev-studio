// spend-rulings.test.ts — builder-spend-pausing U1: the squad's Thinker rules on a unit that spends a lot before the
// operator hears of it (reconcilers/alerts.ts runawayUnits, squad/spend-rulings.ts, `ds spend rule`).
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempRoot } from "./temp-roots.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import type { Action } from "../../bin/loop/core/plugins.ts";
import { mangle } from "../../bin/loop/observers/orca.ts";
import { pause, paused, resume } from "../../bin/loop/pause/pause.ts";
import alerts, { alertGone } from "../../bin/loop/reconcilers/alerts.ts";
import { answerSpend, spendCard } from "../../bin/loop/squad/spend-card.ts";
import { resumeSpend, rule, type ResumeInput, type RuleInput } from "../../bin/loop/squad/spend-rulings.ts";
import { spendFacts } from "../../bin/board/spend-facts.ts";
import { run as spendCli } from "../../bin/commands/spend.ts";

const T = 1_800_000_000, M = 1_000_000;
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const THINKER = `${WS}/ds-fx-thinker-demo`, BUILDER = `${WS}/ds-fx-builder-u8-demo`, OTHER = `${WS}/ds-fx-thinker-other`;
const dirOf = (wt: string) => wt.slice(wt.indexOf("::") + 2);
const envOf = (member: string, wt: string, handle: string) => ({ DS_MEMBER: member, DS_WT: dirOf(wt), ORCA_TERMINAL_HANDLE: handle, CLAUDE_PROJECT_DIR: dirOf(wt) });
const THINKER_ENV = envOf("fx/demo/thinker", THINKER, "term-thinker");
const target = { scope: "member" as const, project: "fx", squad: "demo", role: "builder", suffix: "u8" };

const stores: Store[] = [], saved = process.env.DS_STATE_ROOT;
afterEach(() => {
  if (saved === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = saved;
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
});

// A squad with a Thinker and Builder u8, whose tier's done units give a limit of 3 x 2M.
function rig(o: { thinker?: boolean; done?: boolean } = {}) {
  const d = tempRoot("zzspend-");
  process.env.DS_STATE_ROOT = d;
  const s = open(d);
  stores.push(s);
  importConfig(s, d);
  const since = new Date((T - 7200) * 1000).toISOString(), row = { observed_at: T, updated_at: T };
  for (const topic of ["demo", "other"]) s.upsert("squads", { project: "fx", topic }, { repo: "main", status: "running", doc: JSON.stringify({ topic }), ...row });
  s.upsert("config", { project: "fx", file: "github", key: "repo:main" }, { value: "o/r", observed_at: T });
  for (const [squad, role, suffix, wt] of [["demo", "builder", "u8", BUILDER], ["other", "thinker", "", OTHER], ...(o.thinker === false ? [] : [["demo", "thinker", "", THINKER]])])
    s.upsert("members", { project: "fx", squad, wt }, { role, suffix, status: "running", since, ...row });
  for (const [handle, wt] of [["term-thinker", THINKER], ["term-builder", BUILDER], ["term-other", OTHER]]) s.upsert("observed_terminals", { project: "fx", handle }, { wt, observed_at: T });
  s.upsert("units", { project: "fx", squad: "demo", slug: "u8" }, { status: "dispatched", tier: "standard", builder_wt: BUILDER, pr: "7", plan: "/plans/demo-plan.md", plan_unit: "U8", ...row });
  s.upsert("observed_prs", { project: "fx", ref: "o/r#7" }, { repo: "o/r", pr: 7, state: "OPEN", ci: "red", observed_at: T });
  for (const slug of o.done === false ? [] : ["d1", "d2", "d3"]) {
    s.upsert("units", { project: "fx", squad: "demo", slug }, { status: "done", tier: "standard", builder_wt: `${WS}/${slug}`, ...row });
    s.upsert("members", { project: "fx", squad: "demo", wt: `${WS}/${slug}` }, { role: "builder", suffix: slug, status: "gone", since, ...row });
    s.upsert("observed_tokens", { worker: mangle(dirOf(`${WS}/${slug}`)), model: "m" }, { input: 2 * M, observed_at: T });
  }
  const loop = new Loop(s, { observers: [], reconcilers: [alerts] }, { act() {} }, { projects: () => ["fx"] });
  let at = T;
  return {
    s, d,
    /** One tick with the Builder at `spent`: the alerts it raised. A spend card it raised is up from then on. */
    async at(spent: number, min = 1) {
      s.upsert("observed_tokens", { worker: mangle(dirOf(BUILDER)), model: "m" }, { input: spent, observed_at: T });
      const acted = (await loop.tick(at += min * 60)).acted.filter((a: Action) => a.kind === "alert").map((a: Action) => a.payload as Row);
      for (const p of acted) s.upsert("observed_alerts", { project: "fx", id: String(p.id) }, { doc: JSON.stringify({ kind: p.card, squad: "demo", unit: p.unit, ...(p.fields as Row) }), observed_at: at });
      return acted;
    },
    ask: (over: Partial<RuleInput> = {}, env: Record<string, string> = THINKER_ENV) => rule(s, env.CLAUDE_PROJECT_DIR ?? null, { unit: "u8", ruling: "keep", why: "new commits", ...over }, env, at),
    limit: (key: string, value: string) => s.upsert("config", { project: "fx", file: "limits.conf", key }, { value, observed_at: T }),
    mark: () => JSON.parse(String(s.get("episodes", { project: "fx", subject: "unit-tokens.demo.u8", kind: "runaway-w" })?.state ?? "null")) as Row,
    setMark: (m: Row) => s.upsert("episodes", { project: "fx", subject: "unit-tokens.demo.u8", kind: "runaway-w" }, { squad: "demo", episode_key: "unit-spent", count: 1, state: JSON.stringify(m), source: "loop", observed_at: T }),
    card: () => (s.db.query("SELECT doc FROM observed_alerts").all() as Row[]).map((r) => JSON.parse(String(r.doc)) as Row).find((a) => a.kind === "runaway_unit") ?? null,
    clear: () => s.db.run("DELETE FROM observed_alerts"),
    asked: () => s.db.query("SELECT subject, body FROM messages WHERE kind = 'spend' ORDER BY id").all() as { subject: string; body: string }[],
    stopped: () => !!paused(s, target),
    now: () => at,
  };
}
type Rig = ReturnType<typeof rig>;
const journal = (d: string) => join(d, "fx", "journals", "demo-thinker.md");
const textOf = (a: Row[]) => a.map((p) => String(p.text));

describe("the Thinker is asked first", () => {
  test("one message with the facts and the command, no card and no pause", async () => {
    const r = rig(), j = join(r.d, "fx", "journals", "demo-builder-u8.md");
    mkdirSync(dirname(j), { recursive: true });
    writeFileSync(j, `- ${new Date((T - 240) * 1000).toISOString()} [decision] moved the parser — it was in the way\n`);
    expect(await r.at(10 * M)).toEqual([]);
    expect(await r.at(11 * M)).toEqual([]);
    expect(r.asked().length).toBe(1);
    const { subject, body } = r.asked()[0];
    expect(subject).toBe("Unit spending a lot: rule on u8");
    for (const want of ["u8 has spent 10.0M weighted tokens, over 3x the median 2.0M of 3 done standard units", "Builder has run 2.0h", "PR: #7, checks failing", "moved the parser — it was in the way (5min ago)",
      "/plans/demo-plan.md (U8)", `ds spend rule u8 keep|pause "<why>"`, `ds spend rule u8 operator "<why>" --recommend keep|pause`, "within 60 minutes"]) expect(body).toContain(want);
    expect(r.mark()).toEqual({ state: "asked", raised: 10 * M, now: 11 * M, asked_at: T + 60 });
    expect(r.stopped()).toBe(false);
  });

  test("replay of u8: asked at 10.5M, ruled keep, asked again at 20.9M and every doubling, never paused", async () => {
    const r = rig();
    for (const [spent, asked] of [[10_450_000, 1], [20_899_999, 1], [20_900_000, 2], [41_799_999, 2], [41_800_000, 3]]) {
      expect(await r.at(spent)).toEqual([]);
      expect(r.asked().length, `at ${spent}`).toBe(asked);
      if (r.mark().state === "asked") expect(r.ask({ why: `moved at ${spent}` }).ok).toBe(true);
    }
    expect(r.asked()[1].body).toContain("Last time: at 10.4M, you ruled keep — moved at 10450000");
    expect(r.stopped()).toBe(false);
  });
});

describe("the operator's card goes up instead", () => {
  test("at or over unit_spend_max at once, with the Thinker asked for advice only", async () => {
    const r = rig({ done: false });
    expect(await r.at(59 * M)).toEqual([]);
    const a = await r.at(61 * M);
    expect(textOf(a)[0]).toContain("at or over the 60M cap (unit_spend_max), so you decide");
    expect(r.asked()[0].body).toContain("so the operator decides and has a card for it");
    expect(r.asked()[0].body).not.toContain("keep|pause \"<why>\"");
    expect(r.mark()).toMatchObject({ state: "card", raised: 61 * M });
  });

  test("when the spend passes unit_spend_max before a ruling, or after a Thinker's keep", async () => {
    const r = rig();
    await r.at(40 * M);
    expect(textOf(await r.at(60 * M))[0]).toContain("60M cap");
    const k = rig();
    await k.at(40 * M);
    expect(k.ask().ok).toBe(true);
    expect(await k.at(59 * M)).toEqual([]);
    expect(textOf(await k.at(60 * M))[0]).toContain("60M cap");
  });

  test.each(["no Thinker", "a gone Thinker", "thinker_spend off"])("at once with %s", async (how) => {
    const r = rig({ thinker: how !== "no Thinker" });
    if (how === "a gone Thinker") r.s.upsert("members", { project: "fx", squad: "demo", wt: THINKER }, { status: "gone" });
    if (how === "thinker_spend off") r.limit("thinker_spend", "off");
    const a = await r.at(10 * M);
    expect(a.map((p) => p.title)).toEqual(["Unit spending a lot"]);
    expect(textOf(a)[0].includes("no live Thinker")).toBe(how !== "thinker_spend off");
    expect(r.asked()).toEqual([]);
  });

  test("when the Thinker goes before it ruled", async () => {
    const r = rig();
    await r.at(10 * M);
    r.s.upsert("members", { project: "fx", squad: "demo", wt: THINKER }, { status: "gone" });
    expect(textOf(await r.at(11 * M))[0]).toContain("no live Thinker");
  });

  test("when no ruling came within thinker_rule_min; the card counts from its own figure", async () => {
    const r = rig();
    await r.at(10 * M);
    expect(await r.at(11 * M, 59)).toEqual([]);
    const a = await r.at(12 * M, 1);
    expect(textOf(a)[0]).toContain("asked at 10.0M and did not rule within 60 minutes");
    expect(textOf(a)[0]).toEndWith("If nobody answers, the loop pauses the Builder at 24.0M.");
    expect(await r.at(23 * M)).toEqual([]);
    expect(r.stopped()).toBe(false);
    expect((await r.at(24 * M)).map((p) => p.title)).toEqual(["Builder paused for spend"]);
    expect(r.stopped()).toBe(true);
  });

  test("time the Builder is paused does not count against the Thinker", async () => {
    const r = rig();
    await r.at(10 * M);
    pause(r.s, target, { by: "operator" }, r.now());
    await r.at(10 * M, 600);
    resume(r.s, target, r.now());
    expect(await r.at(11 * M)).toEqual([]);
    expect(r.ask({ ruling: "keep" }).ok).toBe(true);
  });

  test("when the spend reaches unit_spend_stop_x times the figure asked at: a card, never a pause", async () => {
    const r = rig();
    await r.at(10 * M);
    expect(await r.at(20 * M - 1)).toEqual([]);
    expect(textOf(await r.at(20 * M))[0]).toContain("asked at 10.0M and has not ruled");
    expect(r.stopped()).toBe(false);
  });

  test("when the Thinker ruled operator, with its why and recommendation on the board", async () => {
    const r = rig();
    await r.at(10 * M);
    expect(r.ask({ ruling: "operator", recommend: "pause", why: "the scope grew" }).ok).toBe(true);
    expect(textOf(await r.at(11 * M))[0]).toContain("The squad's Thinker asks you and recommends pause.");
    expect(spendFacts(r.s, "fx", spendCard(r.card())!, null, r.now())!.lines.at(-1)).toBe("Thinker: recommends pause — the scope grew");
  });
});

describe("ds spend rule", () => {
  test("keep holds until the spend doubles, with an event and a journal line", async () => {
    const r = rig();
    await r.at(10 * M);
    await r.at(12 * M);
    expect(r.ask()).toMatchObject({ ok: true, unit: "u8", journaled: true });
    expect(r.mark()).toMatchObject({ state: "held", raised: 12 * M, ruling: { what: "keep", why: "new commits", who: "fx/demo/thinker", spent: 12 * M } });
    const e = r.s.db.query("SELECT unit, payload FROM events WHERE kind = 'spend_ruled'").all() as Row[];
    expect(e.map((x) => [x.unit, JSON.parse(String(x.payload))])).toEqual([["u8", { ruling: "keep", why: "new commits", spent: 12 * M, raised: 10 * M }]]);
    expect(readFileSync(journal(r.d), "utf8")).toContain("[decision] spend of u8 at 12.0M: keep — new commits");
    expect(await r.at(24 * M - 1, 600)).toEqual([]);
    expect(r.asked().length).toBe(1);
  });

  test("pause pauses the Builder, tells the Lead why, and the loop raises the pause card once", async () => {
    const r = rig();
    await r.at(10 * M);
    expect(r.ask({ ruling: "pause", why: "the same test fails again" }).ok).toBe(true);
    expect(r.stopped()).toBe(true);
    expect((r.s.db.query("SELECT body FROM messages WHERE to_role = 'lead'").get() as Row).body).toContain("its Thinker ruled pause, \"the same test fails again\"");
    const a = await r.at(10 * M);
    expect(a.map((p) => [p.title, p.card])).toEqual([["Builder paused for spend", "runaway_pause"]]);
    expect(textOf(a)[0]).toContain("the squad's Thinker ruled pause");
    const doc = { kind: "runaway_pause", squad: "demo", unit: "u8", ...(a[0].fields as Row) };
    expect(spendFacts(r.s, "fx", spendCard(doc)!, null, r.now())!.lines.at(-1)).toBe("Thinker: ruled pause — the same test fails again");
    expect(await r.at(10 * M)).toEqual([]);
    // Resumed, however that came: counts from the spend now.
    resume(r.s, target, r.now());
    expect(await r.at(11 * M)).toEqual([]);
    expect(r.mark()).toEqual({ state: "held", raised: 11 * M, now: 11 * M, from: 11 * M });
    await r.at(22 * M);
    expect(r.asked()[1].body).toContain("its Builder runs again after a spend pause");
  });

  test("a late keep or pause counts while the operator's card is up, and takes it down", async () => {
    for (const [ruling, gone] of [["keep", "the Thinker ruled keep"], ["pause", "the Builder was paused"]] as const) {
      const r = rig();
      await r.at(10 * M);
      await r.at(10 * M, 60);
      const card = r.card()!;
      expect(alertGone(r.s, "fx", card, r.now())).toBe(false);
      expect(r.ask({ ruling }).ok).toBe(true);
      expect(alertGone(r.s, "fx", card, r.now())).toBe(gone);
    }
  });

  test("a second ruling replaces the first while the question is open", async () => {
    const r = rig();
    await r.at(10 * M);
    r.ask({ ruling: "operator", recommend: "keep" });
    expect(r.ask({ ruling: "keep" }).ok).toBe(true);
    const e = r.s.db.query("SELECT payload FROM events WHERE kind = 'spend_ruled' ORDER BY id DESC").get() as Row;
    expect(JSON.parse(String(e.payload))).toMatchObject({ ruling: "keep", replaced: "operator" });
    expect(await r.at(11 * M)).toEqual([]);
  });

  test("a ruling that lands while the loop is deciding is kept", async () => {
    const r = rig(), tx = r.s.tx;
    await r.at(10 * M);
    const landed: boolean[] = [];
    // The loop has read the mark and opens the transaction to write it: the Thinker's ruling commits just before.
    r.s.tx = function <U>(this: Store, f: () => U): U {
      if (!String(new Error().stack).includes("runawayUnits")) return tx.call(this, f) as U;
      r.s.tx = tx;
      landed.push(r.ask({ ruling: "keep" }).ok);
      return tx.call(this, f) as U;
    } as Store["tx"];
    expect(await r.at(11 * M, 60)).toEqual([]);
    expect(landed).toEqual([true]);
    expect(r.mark()).toMatchObject({ state: "held", ruling: { what: "keep" } });
    expect(await r.at(12 * M)).toEqual([]);
  });

  async function refused(r: Rig, why: RegExp, over: Partial<RuleInput> = {}, env?: Record<string, string>) {
    const all = () => JSON.stringify([r.mark(), r.s.db.query("SELECT kind FROM events").all(), r.s.db.query("SELECT * FROM pause_intents").all()]);
    const before = all(), hadJournal = existsSync(journal(r.d)), out = r.ask(over, env);
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.why).toMatch(why); expect(out.why).not.toContain("\n"); }
    expect(all()).toBe(before);
    expect(existsSync(journal(r.d))).toBe(hadJournal);
  }

  test("refuses a bad ruling, another caller and another unit, and writes nothing", async () => {
    const r = rig();
    await r.at(10 * M);
    await refused(r, /why is empty/, { why: " " });
    await refused(r, /needs --recommend/, { ruling: "operator" });
    await refused(r, /keep or pause/, { ruling: "operator", recommend: "maybe" });
    await refused(r, /operator ruling only/, { recommend: "keep" });
    await refused(r, /not other/, { project: "other" });
    await refused(r, /no unit 'u9'/, { unit: "u9" });
    await refused(r, /no running Builder/, { unit: "d1" });
    await refused(r, /only a squad's Thinker/, {}, envOf("fx/demo/builder-u8", BUILDER, "term-builder"));
    await refused(r, /no unit 'u8'/, {}, envOf("fx/other/thinker", OTHER, "term-other"));
    r.s.upsert("members", { project: "fx", squad: "demo", wt: THINKER }, { status: "gone" });
    await refused(r, /no squad member/);
  });

  test("refuses before the question, once it is answered, on a paused Builder, and keep or pause at the cap", async () => {
    const r = rig();
    await r.at(5 * M);
    await refused(r, /has not asked about u8/);
    await r.at(10 * M);
    await r.at(10 * M, 60);
    expect(answerSpend(r.s, "fx", spendCard(r.card())!, "Keep going", r.now())).toEqual({});
    expect(r.mark()).toMatchObject({ state: "held", raised: 10 * M });
    r.clear();
    await refused(r, /already answered/);
    await r.at(20 * M);
    pause(r.s, target, { by: "operator" }, r.now());
    await refused(r, /already paused/);
    resume(r.s, target, r.now());
    await r.at(60 * M);
    await refused(r, /the operator decides: give your advice/);
    await refused(r, /the operator decides: give your advice/, { ruling: "pause" });
    expect(r.ask({ ruling: "operator", recommend: "keep", why: "almost done" }).ok).toBe(true);
    expect(r.mark()).toMatchObject({ state: "card", ruling: { recommend: "keep" } });
  });

  test("refuses every ruling with thinker_spend off, also when it was asked before", async () => {
    const r = rig();
    await r.at(10 * M);
    r.limit("thinker_spend", "off");
    const advice = { ruling: "operator", recommend: "keep" } as const;
    for (const over of [{ ruling: "keep" }, { ruling: "pause" }, advice] as const) await refused(r, /thinker_spend is off/, over);
    expect((await r.at(11 * M)).map((p) => p.title)).toEqual(["Unit spending a lot"]);
    await refused(r, /thinker_spend is off/);
  });

  test("the command: usage errors, and a refusal outside a Thinker session", async () => {
    const r = rig(), out: string[] = [], err: string[] = [];
    await r.at(10 * M);
    const log = spyOn(console, "log").mockImplementation((x) => { out.push(String(x)); }), bad = spyOn(console, "error").mockImplementation((x) => { err.push(String(x)); });
    const keys = Object.keys(THINKER_ENV) as (keyof typeof THINKER_ENV)[], old = keys.map((k) => process.env[k]);
    try {
      for (const k of keys) delete process.env[k];
      expect(await spendCli(["--help"])).toBe(0);
      expect(await spendCli(["rule", "u8", "keep"])).toBe(2);
      expect(await spendCli(["rule", "u8", "maybe", "x"])).toBe(2);
      expect(await spendCli(["rule", "u8", "keep", "x"])).toBe(1);
      expect(r.mark().state).toBe("asked");
      expect(out[0]).toContain("usage: ds spend rule <unit> keep|pause|operator");
      expect(err.at(-1)).toStartWith("ds spend: ");
    } finally { log.mockRestore(); bad.mockRestore(); keys.forEach((k, i) => { if (old[i] === undefined) delete process.env[k]; else process.env[k] = old[i]; }); }
  });
});

describe("marks from before the states", () => {
  test("an open card reads as card: it still pauses; without one it reads as held and asks at the next doubling", async () => {
    const r = rig();
    r.setMark({ raised: 10 * M, now: 11 * M });
    r.s.upsert("observed_alerts", { project: "fx", id: "old" }, { doc: JSON.stringify({ kind: "runaway_unit", squad: "demo", unit: "u8", spend: 10 * M }), observed_at: T });
    expect(await r.at(12 * M)).toEqual([]);
    expect(r.mark()).toMatchObject({ state: "card", raised: 10 * M, now: 12 * M });
    expect((await r.at(20 * M)).map((p) => p.title)).toEqual(["Builder paused for spend"]);
    const h = rig();
    h.setMark({ raised: 10 * M, now: 11 * M });
    expect(await h.at(21 * M)).toEqual([]);
    expect(h.asked()).toEqual([]);
    await h.at(22 * M);
    expect(h.asked().length).toBe(1);
  });
});

describe("ds spend resume", () => {
  const resumeIt = (r: Rig, over: Partial<ResumeInput> = {}, env: Record<string, string> = THINKER_ENV) =>
    resumeSpend(r.s, env.CLAUDE_PROJECT_DIR ?? null, { unit: "u8", why: "it was on its last test", ...over }, env, r.now());
  // A Builder the Thinker paused for spend at 12M, with its pause card up.
  async function thinkerPaused() {
    const r = rig();
    await r.at(10 * M);
    expect(r.ask({ ruling: "pause", why: "the same test fails again" }).ok).toBe(true);
    expect((await r.at(12 * M)).map((p) => p.title)).toEqual(["Builder paused for spend"]);
    return { r, card: (r.s.db.query("SELECT doc FROM observed_alerts").all() as Row[]).map((x) => JSON.parse(String(x.doc)) as Row).find((a) => a.kind === "runaway_pause")! };
  }
  function refused(r: Rig, why: RegExp, over: Partial<ResumeInput> = {}, env?: Record<string, string>) {
    const all = () => JSON.stringify([r.mark(), r.s.db.query("SELECT kind FROM events").all(), r.s.db.query("SELECT * FROM pause_intents").all(), r.s.db.query("SELECT subject FROM messages").all()]);
    const before = all(), out = resumeIt(r, over, env);
    expect(out.ok).toBe(false);
    if (!out.ok) { expect(out.why).toMatch(why); expect(out.why).not.toContain("\n"); }
    expect(all()).toBe(before);
  }
  const bodies = (r: Rig, role: string) => (r.s.db.query("SELECT body FROM messages WHERE to_role = ? AND subject LIKE 'Builder paused%' ORDER BY id").all(role) as Row[]).map((m) => String(m.body));

  test("resumes, clears the card, tells the Lead why, and asks again at twice the spend at the resume", async () => {
    const { r, card } = await thinkerPaused();
    expect(alertGone(r.s, "fx", card, r.now())).toBe(false);
    expect(resumeIt(r)).toEqual({ ok: true, unit: "u8", spent: 12 * M, journaled: true });
    expect(r.stopped()).toBe(false);
    expect(alertGone(r.s, "fx", card, r.now())).toBe("the Builder was resumed");
    expect(r.mark()).toEqual({ state: "held", raised: 12 * M, now: 12 * M, from: 12 * M, ruling: { what: "keep", why: "it was on its last test", who: "fx/demo/thinker", spent: 12 * M } });
    const lead = r.s.db.query("SELECT body FROM messages WHERE to_role = 'lead' AND subject LIKE 'Builder resumed%'").all() as Row[];
    expect(lead.length).toBe(1);
    expect(lead[0].body).toContain('resumed builder-u8 (unit u8) at 12.0M, "it was on its last test"');
    expect(readFileSync(journal(r.d), "utf8")).toContain("[decision] resumed u8 after a spend pause, at 12.0M — it was on its last test");
    r.clear();
    expect(await r.at(24 * M - 1, 600)).toEqual([]);
    expect(r.asked().length).toBe(1);
    await r.at(24 * M);
    expect(r.asked().length).toBe(2);
  });

  test("a resumed Builder that passes unit_spend_max gets the operator's card before the doubling", async () => {
    const { r } = await thinkerPaused();
    expect(resumeIt(r).ok).toBe(true);
    r.clear();
    r.limit("unit_spend_max", String(15 * M));
    expect(await r.at(14 * M)).toEqual([]);
    expect((await r.at(16 * M)).map((p) => p.title)).toEqual(["Unit spending a lot"]);
  });

  test("the card goes while the resumed Builder still waits for its placement", async () => {
    const { r, card } = await thinkerPaused();
    r.s.upsert("pause_members", { project: "fx", squad: "demo", role: "builder", suffix: "u8" }, { state: "paused", closed_at: r.now() });
    expect(resumeIt(r).ok).toBe(true);
    expect(r.stopped()).toBe(true);
    expect(alertGone(r.s, "fx", card, r.now())).toBe("the Builder was resumed");
  });

  test("resumes a Builder the loop paused; the Thinker's message names the command, the Lead's who resumes", async () => {
    const r = rig();
    await r.at(10 * M);
    await r.at(10 * M, 60);
    expect((await r.at(20 * M)).map((p) => p.title)).toEqual(["Builder paused for spend"]);
    expect(bodies(r, "lead")[0]).toContain("its Thinker or the operator resumes it");
    expect(bodies(r, "lead")[0]).not.toContain("ds spend resume");
    expect(bodies(r, "thinker")[0]).toContain('~/.dev-studio/bin/ds spend resume u8 "<why>"');
    expect(resumeIt(r).ok).toBe(true);
  });

  test("refuses after the operator pressed Pause it, and tells the Thinker the operator resumes it", async () => {
    const r = rig();
    await r.at(10 * M);
    await r.at(10 * M, 60);
    expect(answerSpend(r.s, "fx", spendCard(r.card())!, "Pause it", r.now())).toEqual({ spend_paused: "u8" });
    expect(bodies(r, "thinker")[0]).toContain("the operator resumes it from the board");
    expect(bodies(r, "thinker")[0]).not.toContain("ds spend resume");
    refused(r, /the operator decided/);
  });

  test("refuses after Pause it on a Builder the Thinker had already paused", async () => {
    const r = rig();
    await r.at(10 * M);
    await r.at(10 * M, 60);
    const up = spendCard(r.card())!;
    expect(r.ask({ ruling: "pause" }).ok).toBe(true);
    expect(answerSpend(r.s, "fx", up, "Pause it", r.now())).toEqual({});
    refused(r, /the operator decided/);
  });

  for (const answer of ["Keep paused", "", "not before tomorrow"])
    test(`refuses after the pause card was answered ${answer ? `'${answer}'` : "with Dismiss"}`, async () => {
      const { r, card } = await thinkerPaused();
      expect(answerSpend(r.s, "fx", spendCard(card)!, answer, r.now())).toEqual({});
      refused(r, /the operator decided/);
    });

  test("any resume clears the operator's decision", async () => {
    const { r, card } = await thinkerPaused();
    answerSpend(r.s, "fx", spendCard(card)!, "Keep paused", r.now());
    // Resumed from the board and paused for spend again, before the loop looked at the unit.
    resume(r.s, target, r.now());
    pause(r.s, target, { by: "runaway" }, r.now());
    expect(resumeIt(r).ok).toBe(true);
  });

  test("Keep paused on a card from before the last spend pause decides nothing", async () => {
    const { r, card } = await thinkerPaused();
    r.setMark({ ...r.mark(), from: 30 * M });
    answerSpend(r.s, "fx", spendCard(card)!, "Keep paused", r.now());
    expect(r.mark().operator).toBeUndefined();
  });

  test("refuses at or above unit_spend_max", async () => {
    const { r } = await thinkerPaused();
    r.limit("unit_spend_max", String(12 * M));
    refused(r, /at or over the 12M cap \(unit_spend_max\)/);
  });

  test("refuses a Builder that is not paused", async () => {
    const r = rig();
    await r.at(10 * M);
    refused(r, /is not paused/);
  });

  test("refuses a pause that is not a spend pause", async () => {
    const r = rig();
    await r.at(10 * M);
    pause(r.s, target, { by: "operator" }, r.now());
    refused(r, /not paused for spend alone \(paused by operator\)/);
  });

  test("refuses a spend pause with a wait for other work beside it", async () => {
    const { r } = await thinkerPaused();
    r.s.upsert("pause_intents", { ...target, source: "dependency" }, { generation: "wait", requested_at: r.now(), cleared_at: null });
    refused(r, /it waits for other work/);
  });

  test("refuses while the squad is paused", async () => {
    const { r } = await thinkerPaused();
    pause(r.s, { scope: "squad", project: "fx", squad: "demo" }, {}, r.now());
    refused(r, /squad demo is paused/);
  });

  test("refuses while the project is paused", async () => {
    const { r } = await thinkerPaused();
    r.s.upsert("projects", { label: "fx" }, { observed_at: T });
    pause(r.s, { scope: "project", project: "fx" }, {}, r.now());
    refused(r, /project fx is paused/);
  });

  test("refuses with thinker_spend off", async () => {
    const { r } = await thinkerPaused();
    r.limit("thinker_spend", "off");
    refused(r, /thinker_spend is off/);
  });

  test("refuses an empty why, another project, another unit and anyone but the squad's Thinker", async () => {
    const { r } = await thinkerPaused();
    refused(r, /why is empty/, { why: " " });
    refused(r, /not other/, { project: "other" });
    refused(r, /no unit 'u9'/, { unit: "u9" });
    refused(r, /no Builder to resume/, { unit: "d1" });
    refused(r, /only a squad's Thinker/, {}, envOf("fx/demo/builder-u8", BUILDER, "term-builder"));
    refused(r, /no unit 'u8'/, {}, envOf("fx/other/thinker", OTHER, "term-other"));
  });

  test("the command: usage, and a refusal outside a Thinker session", async () => {
    const { r } = await thinkerPaused();
    const err: string[] = [], bad = spyOn(console, "error").mockImplementation((x) => { err.push(String(x)); });
    const keys = Object.keys(THINKER_ENV) as (keyof typeof THINKER_ENV)[], old = keys.map((k) => process.env[k]);
    try {
      for (const k of keys) delete process.env[k];
      expect(await spendCli(["resume", "u8"])).toBe(2);
      expect(err.at(-1)).toContain('ds spend resume <unit> "<why>"');
      expect(await spendCli(["resume", "u8", "x"])).toBe(1);
      expect(r.stopped()).toBe(true);
    } finally { bad.mockRestore(); keys.forEach((k, i) => { if (old[i] === undefined) delete process.env[k]; else process.env[k] = old[i]; }); }
  });
});
