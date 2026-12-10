// board-afk-list.test.ts — the "While you were away" row and list: bin/board/away-view.ts over a real store, drawn
// by the real board page in happy-dom (board-mount). The POST is board-serve.sh's; here it runs the same writes.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { awayViews } from "../../bin/board/away-view.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { afkKeep, afkOff, afkOn, recordDecision, type Risk } from "../../bin/loop/squad/afk.ts";
import { mount } from "./board-mount";

const empty = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/board-empty.json"), "utf8"));
const T = Math.floor(Date.now() / 1000) - 3600;

const temps: string[] = [], stores: Store[] = [], windows: any[] = [];
afterEach(async () => {
  for (const w of windows.splice(0)) await w.happyDOM.close();
  for (const s of stores.splice(0)) s.close();
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function rig() {
  const root = mkdtempSync(join(tmpdir(), "zzaway-")); temps.push(root);
  const s = open(root); stores.push(s);
  s.db.run("INSERT INTO projects (label, observed_at) VALUES ('p', ?)", [T]);
  afkOn(s, "p", { until: null, by: "test" }, T);
  return s;
}
function decide(s: Store, id: string, risk: Risk, title: string, unit: string, at = T + 10) {
  const seq = Number(s.db.run("INSERT INTO questions (id, project, squad, title, answer) VALUES (?, 'p', 'sq', ?, ?)", [id, title, `take ${id}`]).lastInsertRowid);
  recordDecision(s, { project: "p", squad: "sq", question: id, seq, asker: "thinker", risk, why: `why ${id}`, unit }, at);
}
const unit = (s: Store, slug: string, status: string) =>
  s.db.run("INSERT INTO units (project, squad, slug, status, observed_at, updated_at) VALUES ('p', 'sq', ?, ?, ?, ?)", [slug, status, T, T]);
const event = (s: Store, kind: string, u: string, payload: unknown, at: number) =>
  s.db.run("INSERT INTO events (at, project, squad, unit, kind, payload) VALUES (?, 'p', 'sq', ?, ?, ?)", [at, u, kind, JSON.stringify(payload)]);
const failed = (s: Store, u: string, body: string, at: number) =>
  s.db.run("INSERT INTO finishes (key, project, squad, member, unit, outcome, body, at) VALUES (?, 'p', 'sq', ?, ?, 'failed', ?, ?)",
    [`k-${u}`, `p/sq/builder-${u}`, u, body, at]);

const waiting = { squad: "sq", label: "p", kind: "question", id: "high-one", card_squad: "sq", title: "Delete the old table?", text: "Delete the old table?", choices: [], options: [], age_min: 5 };
async function board(s: Store, needs: unknown[] = [waiting]) {
  const away = awayViews(s, ["p"], Math.floor(Date.now() / 1000));
  const r = await mount({ ...empty, project: "p", needs_you: needs, afk: { on: false, since: null, until: null, note: "" }, ...(away.length ? { away } : {}) }, false);
  const w = r.window, doc = w.document;
  windows.push(w);
  const posts: any[] = [], read = w.fetch;
  w.fetch = async (url: string, o?: any) => {
    if (o?.method !== "POST") return read(url, o);
    posts.push([String(url), JSON.parse(o.body)]);
    return { ok: true, status: 202, json: async () => ({ ok: true }) };
  };
  const wait = () => new Promise((x) => setTimeout(x, 40));
  const $ = (q: string) => doc.querySelector(q) as any;
  const click = async (el: any) => { el.click(); await wait(); };
  return { r, doc, $, click, posts, away };
}

test("a spell with one waiting, two decided and one merged: the row, and the list in that order", async () => {
  const s = rig();
  unit(s, "u1", "dispatched"); unit(s, "u2", "done");
  decide(s, "small", "low", "Fix the typo?", "u1");
  decide(s, "big", "medium", "Which layout?", "u1", T + 20);
  event(s, "unit_done", "u2", { pr: 7 }, T + 30);
  failed(s, "u1", "the build broke", T + 40);
  afkOff(s, "p", "test", T + 100);
  const t = await board(s);
  expect(t.$(".aw-row").textContent).toContain("While you were away");
  expect(t.$(".aw-row").textContent).toContain("2 decisions to keep or change · 1 holds a merge");
  await t.click(t.$(".aw-row"));
  const list = t.$("#away"), text = list.textContent;
  const order = ["Delete the old table?", "Which layout?", "Fix the typo?", "u2", "the build broke"].map((x) => text.indexOf(x));
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  const [medium, low] = [...t.doc.querySelectorAll("#away .aw-decided")].map((e: any) => e.textContent);
  expect(medium).toContain("Picked: take big");
  expect(medium).toContain("Why medium: why big");
  expect(medium).toContain("A merge waits on this: u1");
  expect(low).toContain("No merge waits on this");
  expect(t.$("#away .aw-squad")).toBeNull();   // a short spell is one flat list
  expect(t.r.errors).toEqual([]);
});

test("Change asks for a line of text and posts it", async () => {
  const s = rig();
  decide(s, "big", "medium", "Which layout?", "u1");
  afkOff(s, "p", "test", T + 100);
  const t = await board(s);
  await t.click(t.$(".aw-row"));
  await t.click(t.$("#away .aw-edit"));
  expect(t.$("#away .aw-change .btn.pri").disabled).toBe(true);
  const input = t.$("#away .aw-change input");
  input.value = "two columns";
  input.dispatchEvent(new t.r.window.Event("input", { bubbles: true }));
  await new Promise((x) => setTimeout(x, 40));
  await t.click(t.$("#away .aw-change .btn.pri"));
  expect(t.posts).toEqual([["api/afk-review", { project: "p", squad: "sq", id: "big", row: t.away[0].decisions[0].row, verdict: "change", text: "two columns" }]]);
});

test("Keep all posts a keep per open decision, and the row is gone after it", async () => {
  const s = rig();
  decide(s, "small", "low", "Fix the typo?", "u1");
  decide(s, "big", "medium", "Which layout?", "u1");
  afkOff(s, "p", "test", T + 100);
  const t = await board(s);
  await t.click(t.$(".aw-row"));
  await t.click(t.$("#away .aw-all"));
  expect(t.posts.map(([url, b]) => [url, b.id, b.verdict]).sort()).toEqual([["api/afk-review", "big", "keep"], ["api/afk-review", "small", "keep"]]);
  // The open list keeps what it showed, now kept, with nothing left to press.
  expect(t.doc.querySelectorAll("#away .aw-done").length).toBe(2);
  expect(t.$("#away .aw-keep") || t.$("#away .aw-all")).toBeNull();
  for (const [, b] of t.posts) afkKeep(s, "p", b.squad, b.id, "board", T + 200);
  const after = await board(s);
  expect(after.away).toEqual([]);
  expect(after.$(".aw-row")).toBeNull();
});

test("nothing decided: no row", async () => {
  const s = rig();
  event(s, "unit_done", "u2", { pr: 7 }, T + 30);
  afkOff(s, "p", "test", T + 100);
  const t = await board(s);
  expect(t.away).toEqual([]);
  expect(t.$(".aw-row")).toBeNull();
});

test("while AFK is on there is no row, the AFK line opens the list", async () => {
  const s = rig();
  decide(s, "small", "low", "Fix the typo?", "u1");
  const away = awayViews(s, ["p"], T + 100);
  const r = await mount({ ...empty, project: "p", away, afk: { on: true, since: T, until: null, note: "" } }, false);
  windows.push(r.window);
  const $ = (q: string) => r.window.document.querySelector(q) as any;
  expect($(".aw-row")).toBeNull();
  $(".afk-list").click();
  await new Promise((x) => setTimeout(x, 40));
  expect($("#away").textContent).toContain("Fix the typo?");
});

test("a spell of a day or more groups by squad; a failure done after all is marked recovered", () => {
  const s = rig();
  decide(s, "small", "low", "Fix the typo?", "u1");
  failed(s, "u1", "first try", T + 40);
  event(s, "unit_done", "u1", { pr: 8 }, T + 50);
  const [day] = awayViews(s, ["p"], T + 24 * 3600);
  expect(day.long).toBe(true);
  expect(day.wrong).toEqual([{ squad: "sq", what: "u1 failed: first try", recovered: true }]);
  expect(awayViews(s, ["p"], T + 3600)[0].long).toBe(false);
});

test("a merge the loop gave up on is listed; a verdict finish recovers nothing", () => {
  const s = rig();
  decide(s, "small", "low", "Fix the typo?", "u1");
  failed(s, "u1", "broke", T + 40);
  s.db.run("INSERT INTO finishes (key, project, squad, member, unit, outcome, body, at) VALUES ('v', 'p', 'sq', 'p/sq/tester', 'u1', 'verdict', 'FAIL', ?)", [T + 50]);
  event(s, "auto_merge_failed", "u2", { pr: 8, error: "not allowed" }, T + 60);
  expect(awayViews(s, ["p"], T + 100)[0].wrong).toEqual([
    { squad: "sq", what: "u1 failed: broke", recovered: false },
    { squad: "sq", what: "PR #8 could not be merged: not allowed", recovered: false },
  ]);
});

test("a list that cannot be read says so; a loop.db without the AFK tables stays silent", async () => {
  const s = rig();
  decide(s, "small", "low", "Fix the typo?", "u1");
  s.db.run("ALTER TABLE events RENAME TO events_gone");   // any query of the list failing
  const t = await board(s);
  expect(t.away.map((a) => [a.project, a.error?.includes("events")])).toEqual([["p", true]]);
  expect(t.$(".aw-row").textContent).toContain("The list could not be read");
  await t.click(t.$(".aw-row"));
  expect(t.$("#away").textContent).toContain("The list could not be read");
  expect(t.$("#away").textContent).not.toContain("Nothing yet");
  s.db.run("DROP TABLE afk_decisions");
  expect(awayViews(s, ["p"], T + 100)).toEqual([]);
});
