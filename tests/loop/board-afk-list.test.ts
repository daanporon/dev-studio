// board-afk-list.test.ts — the "While you were away" row and list: bin/board/away-view.ts over a real store, drawn
// by the real board page in happy-dom (board-mount). The POST is board-serve.sh's; here it runs the same writes.
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { awayViews } from "../../bin/board/away-view.ts";
import { MIGRATIONS, open, Store } from "../../bin/loop/core/store.ts";
import { afkOff, afkOn, recordDecision, type Risk, afkChange, afkKeep, afkSeen, afkSettled } from "../../bin/loop/squad/afk.ts";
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
  expect(t.$(".aw-row").textContent).toContain("2 decisions made for you");
  await t.click(t.$(".aw-row"));
  const list = t.$("#away"), text = list.textContent;
  const order = ["Delete the old table?", "Which layout?", "Fix the typo?", "u2", "the build broke"].map((x) => text.indexOf(x));
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  const [medium, low] = [...t.doc.querySelectorAll("#away .aw-decided")].map((e: any) => e.textContent);
  expect(medium).toContain("Picked: take big");
  expect(medium).toContain("Why medium: why big");
  expect(medium).not.toContain("A merge waits on this");
  expect(low).not.toContain("Keep");
  expect(t.$("#away .aw-keep") || t.$("#away .aw-all")).toBeNull();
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

test("Seen posts the newest row shown, and the row is gone after it with no Keep", async () => {
  const s = rig();
  decide(s, "small", "low", "Fix the typo?", "u1");
  decide(s, "big", "medium", "Which layout?", "u1");
  afkOff(s, "p", "test", T + 100);
  const t = await board(s);
  await t.click(t.$(".aw-row"));
  const row = Math.max(...t.away[0].decisions.map((d) => d.row));
  await t.click(t.$("#away .aw-seen"));
  expect(t.posts).toEqual([["api/afk-review", { project: "p", row, verdict: "seen" }]]);
  afkSeen(s, "p", row, T + 200);
  const after = await board(s);
  expect(after.away).toEqual([]);
  expect(after.$(".aw-row")).toBeNull();
});

test("Seen covers only what the list showed, and keep marks a decision read", async () => {
  const s = rig();
  decide(s, "shown", "low", "Fix the typo?", "u1");
  const row = Math.max(...awayViews(s, ["p"], T + 100)[0].decisions.map((d) => d.row));
  decide(s, "later", "medium", "Which layout?", "u1");
  afkOff(s, "p", "test", T + 100);
  afkSeen(s, "p", row, T + 200);
  expect(awayViews(s, ["p"], T + 300)[0].unseen).toBe(1);
  afkKeep(s, "p", "sq", "later", "ds", T + 300);
  expect(awayViews(s, ["p"], T + 400)).toEqual([]);
});

test("a change stays on the list until its Thinker settles it, then needs no Seen", () => {
  const s = rig();
  decide(s, "big", "medium", "Which layout?", "u1");
  afkOff(s, "p", "test", T + 100);
  afkChange(s, "p", "sq", "big", "two columns", "ds", T + 200);
  expect(awayViews(s, ["p"], T + 300)[0].unseen).toBe(1);
  afkSettled(s, "p", "sq", "big", "thinker", T + 400);
  expect(awayViews(s, ["p"], T + 500)).toEqual([]);
});

test("an upgrade does not bring back decisions already answered", () => {
  const root = mkdtempSync(join(tmpdir(), "zzaway-")); temps.push(root);
  const before = mkdtempSync(join(tmpdir(), "zzaway-")); temps.push(before);
  for (const f of readdirSync(MIGRATIONS)) if (f < "0081") copyFileSync(join(MIGRATIONS, f), join(before, f));
  const old = new Store(root, { migrations: before });
  for (const [id, verdict] of [["answered", "keep"], ["open", null]])
    old.db.run("INSERT INTO afk_decisions (project, squad, question, risk, why, decided_at, verdict) VALUES ('p', 'sq', ?, 'low', 'w', ?, ?)", [id!, T, verdict!]);
  old.close();
  const s = open(root); stores.push(s);
  expect(awayViews(s, ["p"], T + 100)[0].decisions.map((d) => d.id)).toEqual(["open"]);
});

test("a changed decision holds its merge until settled: listed, counted on the AFK line, and Seen does not drop it", async () => {
  const s = rig();
  unit(s, "u1", "dispatched"); unit(s, "u2", "dispatched");
  decide(s, "big", "medium", "Which layout?", "u1");
  afkChange(s, "p", "sq", "big", "two columns", "board", T + 20);
  afkSeen(s, "p", 1_000, T + 30);
  const away = awayViews(s, ["p"], T + 100);
  expect([away[0].held, away[0].unseen]).toEqual([1, 0]);
  expect(away[0].decisions[0].held).toEqual(["u1"]);
  const r = await mount({ ...empty, project: "p", away, afk: { on: true, since: T, until: null, note: "" } }, false);
  windows.push(r.window);
  expect((r.window.document.querySelector(".afk-held") as any)?.textContent).toBe("1 merge waits on you");
  (r.window.document.querySelector(".afk-held") as any).click();
  await new Promise((x) => setTimeout(x, 40));
  expect((r.window.document.querySelector("#away") as any).textContent).toContain("A merge waits on this: u1");
});

test("a plan made for something the operator asked for while away quotes the request", async () => {
  const s = rig();
  recordDecision(s, { project: "p", squad: "sq", question: "plan-a", seq: null, asker: "thinker", risk: "medium", why: "a test", asked: "add a dark mode" }, T + 10);
  const away = awayViews(s, ["p"], T + 100);
  expect(away[0].decisions[0].asked).toBe("add a dark mode");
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

test("board.json: a done squad leaves Needs you while AFK is on, and a held merge is one row in it", () => {
  const s = rig();
  s.upsert("squads", { project: "p", topic: "fin" }, { status: "done", want: "running", observed_at: T, updated_at: T,
    doc: JSON.stringify({ topic: "fin", status: "done", debrief: "- **What was delivered:** a thing." }) });
  const json = () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DS_|ORCA_|BACKEND)/.test(k)));
    const r = Bun.spawnSync([join(import.meta.dir, "..", "..", "bin", "board", "board.sh"), "--json"], { env: { ...env, DS_STATE_ROOT: s.root } });
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout.toString());
  };
  const kinds = (b: any) => b.needs_you.map((n: any) => n.kind);
  let b = json();
  expect(kinds(b)).toEqual([]);
  expect(b.needs_count).toBe(0);
  expect(b.away[0].cards.map((n: any) => n.kind)).toEqual(["done"]);
  unit(s, "u1", "dispatched");
  decide(s, "big", "medium", "Which layout?", "u1");
  afkChange(s, "p", "sq", "big", "two columns", "board", T + 20);
  b = json();
  expect(kinds(b)).toEqual(["held"]);
  expect([b.needs_count, b.needs_you[0].title]).toEqual([1, "1 merge waits on you"]);
  afkOff(s, "p", "test", T + 100);
  expect(kinds(json())).toEqual(["held", "done"]);
});
