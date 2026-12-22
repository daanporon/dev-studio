// self-review-schedule.test.ts — self-review U4: the weekly card (reconcilers/self-review.ts), its
// answers (fulfil/studio.ts's dismiss path), what keeps it on the board, and Settings → General's next
// slot. Project "tool" holds conventions/self-review.md (a dev-studio round); "shop" does not.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { limitsJson } from "../../bin/board/board-data.ts";
import { cardPlace } from "../../bin/board/card-place.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { accountRows } from "../../bin/loop/db/import-json.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import alertFulfiller from "../../bin/loop/fulfil/alert.ts";
import clearFulfiller from "../../bin/loop/fulfil/clear.ts";
import studioFulfiller from "../../bin/loop/fulfil/studio.ts";
import { alertGone } from "../../bin/loop/reconcilers/alerts.ts";
import selfReview from "../../bin/loop/reconcilers/self-review.ts";

const ROOT = join(import.meta.dir, "..", "..");
const at = (day: number, h: number, m = 0) => Math.floor(new Date(2026, 11, day, h, m).getTime() / 1000);   // 7 Dec 2026 is a Monday
const temps: string[] = [], stores: Store[] = [];
let savedRoot: string | undefined;
beforeEach(() => { savedRoot = process.env.DS_STATE_ROOT; });
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env.DS_STATE_ROOT; else process.env.DS_STATE_ROOT = savedRoot;
});

function fixture(time = "08:30") {
  const d = mkdtempSync(join(tmpdir(), "zzreviewweek-")); temps.push(d);
  const state = join(d, "state"), conv = join(d, "conv");
  mkdirSync(state, { recursive: true });
  cpSync(join(ROOT, "conventions"), conv, { recursive: true });
  copyFileSync(join(ROOT, "tests", "fixtures", "loop", "accounts.tsv"), join(state, "accounts.tsv"));
  process.env.DS_STATE_ROOT = state;
  const s = open(state); stores.push(s);
  importConfig(s, state, conv);
  for (const r of accountRows(state)) s.upsert(r.table, r.key, r.set);
  for (const p of ["tool", "shop"]) {
    const repo = join(d, "repos", p);
    mkdirSync(join(repo, "conventions"), { recursive: true });
    if (p === "tool") writeFileSync(join(repo, "conventions", "self-review.md"), "recipe\n");
    mkdirSync(join(state, p, "squads"), { recursive: true });
    s.upsert("projects", { label: p }, { home_repo: `path:${repo}`, observed_at: at(6, 12) });
    set(s, p, "self_review", "on");
    set(s, p, "review_time", time);
  }
  const actuator = new LoopActuator({ orca: new FakeOrca(), fulfillers: [studioFulfiller, alertFulfiller, clearFulfiller] });
  const loop = new Loop(s, { observers: [], reconcilers: [selfReview, studioFulfiller, alertFulfiller, clearFulfiller] as never }, actuator, { projects: () => ["tool", "shop"] });
  loop.boot(at(6, 12));
  const run = async (now: number) => { for (const t of [now, now + 5]) { await loop.tick(t); await actuator.drain(); } };
  return { s, state, run };
}
const set = (s: Store, project: string, key: string, value: string) =>
  s.upsert("config", { project, file: "limits.conf", key }, { value, observed_at: 5_000_000_000 });
const cards = (state: string, project: string): Row[] => {
  const f = join(state, project, "alerts.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).alerts ?? []) : [];
};
// What the state observer would read from alerts.json.
const observe = (s: Store, state: string, project: string) => {
  s.db.run("DELETE FROM observed_alerts WHERE project = ?", [project]);
  for (const c of cards(state, project)) s.upsert("observed_alerts", { project, id: String(c.id) }, { doc: JSON.stringify(c), observed_at: at(6, 12) });
};
const skips = (s: Store, project: string) => (s.db.query("SELECT json_extract(payload, '$.reason') AS reason FROM events WHERE kind = 'review_skipped' AND project = ? ORDER BY id").all(project) as Row[]).map((r) => String(r.reason));
const starts = (s: Store) => s.db.query("SELECT * FROM requests WHERE kind = 'squad-start' ORDER BY id").all() as Row[];
const dispatched = (s: Store, project: string, when: number) =>
  s.db.run("INSERT INTO events (at, project, squad, unit, kind) VALUES (?, ?, 'feat', 'u1', 'unit_dispatched')", [when, project]);
const openRoundIn = (s: Store, project: string) =>
  s.upsert("squads", { project, topic: "self-review-2026-11-30" }, { status: "running", doc: "{}", observed_at: at(6, 12), updated_at: at(6, 12) });
const answer = (s: Store, project: string, id: string, said: string) => s.request("dismiss", { id, answer: said }, { project, by: "board" });

test("review_time off, or the switch off, raises nothing", async () => {
  const off = fixture("off");
  await off.run(at(7, 9));
  expect(cards(off.state, "tool")).toHaveLength(0);
  const f = fixture();
  set(f.s, "tool", "self_review", "off");
  await f.run(at(7, 8));
  await f.run(at(7, 9));
  expect(cards(f.state, "tool")).toHaveLength(0);
  expect(skips(f.s, "tool")).toEqual([]);
});

test("the card appears once at the slot, with both buttons, and Skip clears it until the next one", async () => {
  const { s, state, run } = fixture();
  await run(at(7, 8));
  expect(cards(state, "tool")).toHaveLength(0);
  await run(at(7, 8, 30));
  const [card] = cards(state, "tool");
  expect(card).toMatchObject({ kind: "self-review", title: expect.stringContaining("Self-review due"), options: ["Start review", "Skip"], acts_on_answer: true, review_date: "2026-12-07" });
  expect(String(card!.id)).toStartWith("sweep-review-2026-12-07-");
  expect(String(card!.question)).toBe("Self-review due: window 2026-11-30 to 2026-12-07. New feedback notes: 0. No earlier round.");
  expect(cardPlace(card!, at(7, 8, 31))).toBe("needs");
  expect(alertGone(s, "tool", card!, at(9, 9))).toBe(false);
  observe(s, state, "tool");
  answer(s, "tool", String(card!.id), "Skip");
  await run(at(7, 9));
  await run(at(7, 10));
  await run(at(8, 9));
  expect(cards(state, "tool")).toHaveLength(0);
  expect(starts(s)).toHaveLength(0);
  expect(skips(s, "tool")).toEqual([]);
});

test("a schedule set after today's slot waits for the next allowed day", async () => {
  const { state, run } = fixture();
  await run(at(7, 9));
  expect(cards(state, "tool")).toHaveLength(0);
});

test("a quiet project round raises no card; a dev-studio round always does", async () => {
  const { s, state, run } = fixture();
  await run(at(7, 8));
  s.db.run("INSERT INTO events (at, project, squad, kind) VALUES (?, 'shop', 'self-review-2026-11-30', 'squad_start')", [at(6, 9)]);
  await run(at(7, 8, 30));
  expect(cards(state, "shop")).toHaveLength(0);
  expect(cards(state, "tool")).toHaveLength(1);
  // Decided for the date: activity later that day raises nothing.
  dispatched(s, "shop", at(7, 9));
  await run(at(7, 10));
  expect(cards(state, "shop")).toHaveLength(0);
  expect(skips(s, "shop")).toEqual(["quiet"]);
  await run(at(14, 8, 30));
  expect(cards(state, "shop")).toHaveLength(1);
});

test("the project that checks dev-studio gets its card also in a week without work of its own", async () => {
  const { s, state, run } = fixture();
  set(s, "", "dev_studio_review", "shop");
  await run(at(7, 8));
  await run(at(7, 8, 30));
  expect(cards(state, "shop").length).toBe(1);
  expect(skips(s, "shop")).toEqual([]);
});

test("the next slot drops the older unanswered card", async () => {
  const { s, state, run } = fixture();
  await run(at(7, 8));
  await run(at(7, 8, 30));
  observe(s, state, "tool");
  await run(at(14, 8, 30));
  expect(cards(state, "tool").map((c) => c.review_date)).toEqual(["2026-12-14"]);
});

test("while a round is undecided the card says so and offers only Skip", async () => {
  const { s, state, run } = fixture();
  openRoundIn(s, "tool");
  await run(at(7, 8));
  await run(at(7, 8, 30));
  await run(at(7, 9));
  const [card] = cards(state, "tool");
  const why = "a self-review is still open: tool/self-review-2026-11-30 (its direction question is not answered)";
  expect(card).toMatchObject({ options: ["Skip"], acts_on_answer: true, question: `Self-review due, but ${why}; answer its direction question to start this week's review` });
  expect(skips(s, "tool")).toEqual([why]);
});

test("Start review starts the round and clears the card", async () => {
  const { s, state, run } = fixture();
  await run(at(7, 8));
  await run(at(7, 8, 30));
  const [card] = cards(state, "tool");
  observe(s, state, "tool");
  const { row } = answer(s, "tool", String(card!.id), "Start review");
  await run(at(7, 9));
  expect(cards(state, "tool")).toHaveLength(0);
  expect(starts(s)).toHaveLength(1);
  expect(JSON.parse(String(starts(s)[0]!.payload))).toMatchObject({ slug: "self-review-2026-12-07", by: "board" });
  expect(JSON.parse(String(s.get("requests", { id: Number(row.id) })!.result))).toMatchObject({ ok: true, review: "self-review-2026-12-07" });
  expect(skips(s, "tool")).toEqual([]);
});

test("Start review refused by then brings the card back in its refused form", async () => {
  const { s, state, run } = fixture();
  await run(at(7, 8));
  await run(at(7, 8, 30));
  const [card] = cards(state, "tool");
  observe(s, state, "tool");
  openRoundIn(s, "tool");
  answer(s, "tool", String(card!.id), "Start review");
  await run(at(7, 9));
  const after = cards(state, "tool");
  expect(after.map((c) => c.id)).toEqual(["sweep-review-2026-12-07-refused"]);
  expect(after[0]).toMatchObject({ kind: "self-review", options: ["Skip"], review_date: "2026-12-07" });
  expect(String(after[0]!.question)).toContain("Self-review due, but a self-review is still open");
  expect(starts(s)).toHaveLength(0);
});

test("switching self_review off ends an open card", () => {
  const { s } = fixture();
  set(s, "tool", "self_review", "off");
  expect(alertGone(s, "tool", { id: "sweep-review-2026-12-07-1", kind: "self-review" }, at(8, 9))).toBe("self-review is switched off");
});

test("Settings → General reads the schedule and its next slot", () => {
  const { s, state } = fixture();
  expect(limitsJson("tool", state)!.self_review).toMatchObject({ time: "08:30", days: "mon", next: expect.any(Number) });
  set(s, "tool", "review_time", "off");
  expect(limitsJson("tool", state)!.self_review).toMatchObject({ time: "off", next: null });
});

test("before the loop records a new schedule, the next slot is never one already past", () => {
  const { s, state } = fixture("00:00");
  set(s, "tool", "review_days", "daily");
  expect((limitsJson("tool", state)!.self_review as { next: number }).next).toBeGreaterThan(Math.floor(Date.now() / 1000));
});
