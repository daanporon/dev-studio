// agent-question-inbox U2: the board's Questions page and quick Ask, mounted on the real page (happy-dom). The API behind the
// page is the real one: GET api/asked is askedList over a fixture loop.db, api/ask is askCore, api/asked-seen is seenCore.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mount } from "./board-mount";
import { OperatorRefusal, askCore, clearCore, seenCore } from "../../bin/board/operator-writes.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { askedList, askQuestion, clearAsked, newAnswerCount, restoreAsked } from "../../bin/loop/messages/asked.ts";
import { reply } from "../../bin/loop/messages/messages.ts";

const ROOT = join(import.meta.dir, "..", "..");
const empty = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8"));
const T = Math.floor(Date.now() / 1000) - 100_000;   // seeded rows are older than a question asked now
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const thinker = { project: "fx", squad: "demo", role: "thinker", suffix: "", member: `${WS}/ds-dev-studio-thinker-demo` };
const temps: string[] = [], stores: Store[] = [];
afterEach(() => { for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } } for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true }); });
function store(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzquest-")); temps.push(d);
  cpSync(join(ROOT, "tests/fixtures/loop/state"), d, { recursive: true });
  const s = open(d); stores.push(s); importJson(s); return s;
}
const at = (s: Store, id: number, sentAt: number) => s.db.run("UPDATE messages SET sent_at = ? WHERE id = ?", [sentAt, id]);
// fx/demo: 52 answered-and-seen questions, one new answer ("n1"), one waiting ("w1"); gx/other: one whose member ended ("e1").
function seed(s: Store) {
  const ask = (text: string, to: any, when: number) => { const m = askQuestion(s, { to, text, via: "board" }); at(s, Number(m.id), when); return Number(m.id); };
  const ids: Record<string, number> = {};
  for (let i = 0; i < 52; i++) { const id = ask("old " + i, thinker, T + i); reply(s, thinker, id, "answer " + i); s.db.run("UPDATE messages SET sent_at = ? WHERE reply_to = ?", [T + i + 1, id]); ids["o" + i] = id; }
  s.db.run("UPDATE messages SET read_at = ? WHERE kind = 'reply' AND to_role = 'operator'", [T]);
  ids.n1 = ask("what about **U3**?", thinker, T + 1000); reply(s, thinker, ids.n1, "Drop it: **yes**.\n\n- one\n- two"); s.db.run("UPDATE messages SET sent_at = ? WHERE reply_to = ?", [T + 1010, ids.n1]);
  ids.w1 = ask("still waiting?", thinker, T + 2000);
  ids.e1 = ask("anyone there?", { project: "gx", squad: "other", role: "thinker", suffix: "", member: "gone" }, T + 500);
  return ids;
}
const crewT = [{ role: "lead", suffix: "", label: "lead", wt: "wt-lead", state: "working" }, { role: "thinker", suffix: "", label: "thinker", wt: "wt-t", state: "working" }];
const squad = (label: string, topic: string, members: any[]) => ({ label, topic, status: "running", display_status: "running", topic_plan: null, plans: [], members, units: [] });

async function page(s: Store, o: { squads?: any[]; asked?: (url: string) => any } = {}) {
  const board = { ...empty, project: "", page_version: "v1", as_of: { accounts: Math.floor(Date.now() / 1000) }, new_answers: newAnswerCount(s),
    projects: [{ label: "fx" }, { label: "gx" }],
    squads: o.squads ?? [squad("fx", "demo", crewT), squad("gx", "other", [crewT[0]])] };
  const r = await mount(board, false, {});
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  const posts: { url: string; body: any }[] = [], gets: string[] = [];
  const base = w.fetch, json = (status: number, b: any) => ({ ok: status < 400, status, json: async () => b });
  w.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  w.fetch = async (url: string, init?: any) => {
    url = String(url);
    if (url.startsWith("api/asked?")) {
      gets.push(url);
      if (o.asked) return o.asked(url);
      const q = new URL("http://x/" + url).searchParams;
      return json(200, askedList(s, { project: q.get("project") ?? undefined, squad: q.get("squad") ?? undefined, state: (q.get("state") ?? undefined) as any, before: q.get("before") ?? undefined, limit: Number(q.get("limit")) }));
    }
    if (init?.method === "POST") {
      const body = JSON.parse(init.body); posts.push({ url, body });
      try {
        if (url === "api/asked-seen") return json(200, seenCore(s, body, "board"));
        if (url === "api/asked-clear") return json(200, clearCore(s, body, "board"));
        if (url === "api/ask") return body.project === "fx" ? json(202, { ok: true, id: Number(askCore(s, body, "board").id) }) : json(202, { ok: true, id: 9999 });
      } catch (e) { if (e instanceof OperatorRefusal) return json(e.status, { error: e.message }); throw e; }
      return json(200, { ok: true });
    }
    return base(url, init);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(60); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  const type = async (el: any, v: string) => { el.value = v; el.dispatchEvent(new w.Event("input", { bubbles: true })); await wait(20); };
  const pick = async (el: any, v: string) => { el.value = v; el.dispatchEvent(new w.Event("change", { bubbles: true })); await wait(60); };
  const q = (sel: string) => doc.querySelector(sel), qa = (sel: string) => [...doc.querySelectorAll(sel)] as any[];
  const rows = () => qa("#questions .qa").map((e: any) => e.getAttribute("data-q").slice(3));
  return { r, w, doc, posts, gets, click, until, type, pick, q, qa, rows, wait, close: () => w.happyDOM.close() };
}
const chip = (t: any) => t.q('[data-q="chip"]');

test("the chip counts the new answer; it opens the overlay on `new` with the answer as markdown; the chip drops, the row keeps its mark", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    expect(chip(t).textContent).toBe("1 new");
    await t.click(chip(t));
    await t.until(() => t.rows().length);
    expect(t.gets.at(-1)).toContain("state=new");
    expect(t.rows()).toEqual([String(ids.n1)]);
    const row = t.q(`#questions [data-q="qa-${ids.n1}"]`);
    expect(row.querySelector('[data-q="answer"] strong').textContent).toBe("yes");
    expect(row.querySelector('[data-q="mark"]').textContent).toBe("new");
    await t.until(() => !chip(t));
    expect(t.posts.filter((p) => p.url === "api/asked-seen").map((p) => p.body.ids)).toEqual([[ids.n1]]);
    expect(newAnswerCount(s)).toBe(0);
    expect(t.q(`#questions [data-q="qa-${ids.n1}"] [data-q="mark"]`).textContent).toBe("new");
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("latest activity first, 50 a page, `older ›` loads the next; the squad filter shows only that squad", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length);
    const want = (askedList(s, { limit: 200 }) as any).asked.map((x: any) => String(x.id));
    expect(t.rows()).toHaveLength(50);
    expect(t.rows().slice(0, 4)).toEqual([ids.w1, ids.n1, ids.e1, ids.o51].map(String));
    expect(t.rows()).toEqual(want.slice(0, 50));
    await t.click(t.q('#questions [data-q="q-older"]'));
    await t.until(() => t.rows().length === want.length);
    expect(t.rows()).toEqual(want);
    expect(t.q('#questions [data-q="q-older"]')).toBeNull();
    await t.pick(t.q("#questions .qf-squad"), "other");
    await t.until(() => t.rows().length === 1);
    expect(t.rows()).toEqual([String(ids.e1)]);
    expect(t.q(`#questions [data-q="qa-${ids.e1}"] [data-q="mark"]`).textContent).toBe("agent ended");
    expect(t.gets.at(-1)).toContain("squad=other");
  } finally { await t.close(); }
});

test("a squad's detail lists only its questions and links to the overview on that squad; the ⋯ quick Ask posts api/ask and opens no chat", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    const sec = await t.until(() => t.doc.getElementById("squads"));
    if (!sec.open) { sec.open = true; sec.dispatchEvent(new t.w.Event("toggle")); await t.wait(40); }
    await t.click(await t.until(() => t.q("button.squad-menu")));
    const ask = t.q("button.squad-ask");
    expect(ask.textContent).toBe("Ask Thinker…");
    await t.click(ask);
    expect(t.q("#ask-dialog")).not.toBeNull();
    expect(t.q(".chat-modal")).toBeNull();
    expect(t.q("#ask-dialog .ask-fixed").textContent).toBe("demo");
    expect(t.q("#ask-dialog .ask-send").disabled).toBe(true);
    await t.type(t.q("#ask-dialog textarea"), "why not U3?");
    expect(t.q("#ask-dialog .ask-left").textContent).toBe("3989 left");
    await t.click(t.q("#ask-dialog .ask-send"));
    expect(t.posts.filter((p) => p.url === "api/ask").map((p) => p.body)).toEqual([{ project: "fx", squad: "demo", role: "thinker", text: "why not U3?" }]);
    await t.until(() => !t.q("#ask-dialog"));
    expect(t.q(".chat-modal")).toBeNull();
    expect(t.doc.body.textContent).toContain("the answer lands on Questions");
    // The squad's section: opened, it lists fx/demo's questions (not gx/other's), newest first, and links to the overview on it.
    await t.click(await t.until(() => t.q("div.row.squad")));
    const sq = await t.until(() => t.q('[data-q="squad-questions"]'));
    sq.open = true; sq.dispatchEvent(new t.w.Event("toggle"));
    await t.until(() => sq.querySelectorAll(".qa").length);
    const got = [...sq.querySelectorAll(".qa")].map((e: any) => e.getAttribute("data-q").slice(3));
    expect(got).toHaveLength(50);
    expect(got).not.toContain(String(ids.e1));
    expect(sq.querySelector(".qa-q").textContent).toBe("why not U3?");
    expect(sq.querySelector(".qa-mark").textContent).toBe("waiting");
    expect(sq.querySelector("a.sqq-all").getAttribute("href")).toBe("#questions?project=fx&squad=demo");
  } finally { await t.close(); }
});

test("the inline box asks the Thinker by default (the Lead in a squad with none) and the picked member; a refusal stays inline with the text", async () => {
  const s = store(); seed(s); const t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length);
    const box = () => t.q("#questions .askbox");
    expect(box().querySelector(".ask-member").value).toBe("thinker");
    await t.type(box().querySelector("textarea"), "fresh one");
    await t.click(box().querySelector(".ask-send"));
    await t.until(() => t.rows()[0] && t.q(`#questions [data-q="qa-${t.rows()[0]}"] .qa-q`).textContent === "fresh one");
    expect(box().querySelector("textarea").value).toBe("");
    expect(t.q('#questions .qa [data-q="mark"]').textContent).toBe("waiting");
    await t.pick(box().querySelector(".ask-member"), "lead");
    await t.type(box().querySelector("textarea"), "to the lead");
    await t.click(box().querySelector(".ask-send"));
    expect(t.posts.filter((p) => p.url === "api/ask").map((p) => [p.body.squad, p.body.role])).toEqual([["demo", "thinker"], ["demo", "lead"]]);
    await t.pick(box().querySelector(".ask-squad"), "gx/other");
    expect(box().querySelector(".ask-member").value).toBe("lead");   // no Thinker in gx/other
    const long = "x".repeat(4001);
    await t.pick(box().querySelector(".ask-squad"), "fx/demo");
    await t.type(box().querySelector("textarea"), long);
    await t.click(box().querySelector(".ask-send"));
    expect(box().querySelector('[data-q="ask-err"]').textContent).toMatch(/^not sent: .*4000/);
    expect(box().querySelector("textarea").value).toBe(long);
  } finally { await t.close(); }
});

test("an ended question offers Ask again, prefilled for the same squad and member", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions?squad=other"; await t.until(() => t.rows().length);
    await t.click(t.q(`#questions [data-q="qa-${ids.e1}"] [data-q="again"]`));
    const dlg = t.q("#ask-dialog");
    expect(dlg.querySelector("textarea").value).toBe("anyone there?");
    expect(dlg.querySelector(".ask-fixed").textContent).toBe("other");
    expect(dlg.querySelector(".ask-member").value).toBe("lead");   // the Thinker is not running; the Lead is the one to ask
  } finally { await t.close(); }
});

test("empty, filtered-empty and failed lists read inline; Retry loads again", async () => {
  const s = store(), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.q('#questions [data-q="empty"]'));
    expect(t.q('#questions [data-q="empty"]').textContent).toContain("Ask one above");
    await t.click(t.q('#questions [data-q="state-answered"]'));
    await t.until(() => t.q('#questions [data-q="empty"]')?.textContent.includes("matches"));
    expect(t.q('#questions [data-q="clear"]')).not.toBeNull();
  } finally { await t.close(); }
  let fail = true;
  const s2 = store(), u = await page(s2, { asked: () => fail ? { ok: false, status: 500, json: async () => ({ error: "loop.db is busy" }) } : { ok: true, status: 200, json: async () => ({ asked: [], older: null, new_answers: 0 }) } });
  try {
    u.w.location.hash = "#questions"; await u.until(() => u.q('#questions [data-q="error"]'));
    expect(u.q('#questions [data-q="error"]').textContent).toContain("loop.db is busy");
    fail = false; await u.click(u.q('#questions [data-q="retry"]'));
    await u.until(() => u.q('#questions [data-q="empty"]'));
    expect(u.q('#questions [data-q="error"]')).toBeNull();
  } finally { await u.close(); }
});

test("Esc closes the Ask dialog and leaves the overlay behind it open", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions?squad=other"; await t.until(() => t.rows().length);
    await t.click(t.q(`#questions [data-q="qa-${ids.e1}"] [data-q="again"]`));
    expect(t.q("#ask-dialog")).not.toBeNull();
    t.doc.body.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await t.wait(60);
    expect(t.q("#ask-dialog")).toBeNull();
    expect(t.q("#questions")).not.toBeNull();
  } finally { await t.close(); }
});

const expd = (t: any, id: any) => t.q(`#questions [data-q="qa-${id}"] [data-q="fold"]`).getAttribute("aria-expanded");
const body = (t: any, id: any) => t.q(`#questions [data-q="qa-${id}"] .qa-body`);

test("fold: a new answer starts open, a seen one folded; click and Enter toggle aria-expanded; the question stays visible", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length);
    expect(expd(t, ids.n1)).toBe("true");
    expect(body(t, ids.n1).hidden).toBe(false);
    expect(expd(t, ids.o51)).toBe("false");
    expect(body(t, ids.o51).hidden).toBe(true);
    expect(t.q(`#questions [data-q="qa-${ids.o51}"] .qa-q`).textContent).toBe("old 51");
    expect(t.q(`#questions [data-q="qa-${ids.o51}"] [data-q="fold"]`).getAttribute("aria-controls")).toBe(body(t, ids.o51).id);
    await t.click(t.q(`#questions [data-q="qa-${ids.o51}"] [data-q="fold"]`));
    expect(expd(t, ids.o51)).toBe("true");
    expect(body(t, ids.o51).hidden).toBe(false);
    // Enter on a button is a click in a browser; happy-dom does the same for a keydown Enter on a button.
    const btn = t.q(`#questions [data-q="qa-${ids.o51}"] [data-q="fold"]`);
    btn.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); btn.click(); await t.wait(60);
    expect(expd(t, ids.o51)).toBe("false");
    // waiting and ended rows have no answer and still show their question
    expect(t.q(`#questions [data-q="qa-${ids.w1}"] .qa-q`).textContent).toBe("still waiting?");
    expect(t.q(`#questions [data-q="qa-${ids.e1}"] [data-q="mark"]`).textContent).toBe("agent ended");
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("fold: Close all and Open all; a row opened as new stays open after it turns answered; the choice survives a re-render", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length);
    expect(expd(t, ids.n1)).toBe("true");
    await t.until(() => newAnswerCount(s) === 0);   // marked seen: the row's state is now answered
    await t.click(t.q('#questions [data-q="close-all"]'));
    expect(t.qa('#questions [data-q="fold"]').every((b: any) => b.getAttribute("aria-expanded") === "false")).toBe(true);
    await t.click(t.q('#questions [data-q="open-all"]'));
    expect(t.qa('#questions [data-q="fold"]').every((b: any) => b.getAttribute("aria-expanded") === "true")).toBe(true);
    await t.click(t.q(`#questions [data-q="qa-${ids.o40}"] [data-q="fold"]`));
    expect(expd(t, ids.o40)).toBe("false");
    const kept = t.w.localStorage.getItem("ds.qfold");
    expect(JSON.parse(kept).find((x: any) => x[0] === ids.o40)).toEqual([ids.o40, false]);
    // a reload: a new page session with the same localStorage
    const t2 = await page(s);
    try {
      t2.w.localStorage.setItem("ds.qfold", kept);
      t2.w.location.hash = "#questions"; await t2.until(() => t2.rows().length);
      expect(expd(t2, ids.o40)).toBe("false");
      expect(expd(t2, ids.o41)).toBe("true");
    } finally { await t2.close(); }
  } finally { await t.close(); }
});

test("fold: the choice is kept for a re-render with the same localStorage; a squad's section folds the same", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  const seen = JSON.stringify([[ids.o45, true]]);
  try {
    t.w.localStorage.setItem("ds.qfold", seen);
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length);
    expect(expd(t, ids.o45)).toBe("true");      // the stored choice wins over the folded default
    expect(expd(t, ids.o44)).toBe("false");
    t.w.location.hash = ""; await t.wait(60);
    const sec = await t.until(() => t.doc.getElementById("squads"));
    if (!sec.open) { sec.open = true; sec.dispatchEvent(new t.w.Event("toggle")); await t.wait(40); }
    await t.click(await t.until(() => t.q("div.row.squad")));
    const sq = await t.until(() => t.q('[data-q="squad-questions"]'));
    sq.open = true; sq.dispatchEvent(new t.w.Event("toggle"));
    await t.until(() => sq.querySelectorAll(".qa").length);
    const fold = (id: any) => sq.querySelector(`[data-q="qa-${id}"] [data-q="fold"]`).getAttribute("aria-expanded");
    expect(fold(ids.n1)).toBe("false");   // the overview marked it seen: a fresh page session folds it
    expect(fold(ids.o51)).toBe("false");
    await t.click(sq.querySelector('[data-q="open-all"]'));
    expect(fold(ids.o51)).toBe("true");
    await t.click(sq.querySelector('[data-q="close-all"]'));
    expect(fold(ids.n1)).toBe("false");
    await t.click(sq.querySelector(`[data-q="qa-${ids.n1}"] [data-q="fold"]`));
    expect(fold(ids.n1)).toBe("true");
  } finally { await t.close(); }
});

// agent-question-inbox U5: a thread (a question and two follow-ups, each answered) is one card; the Follow up box sits
// only under its newest answer and posts api/ask with `follow_up`.
function thread(s: Store) {
  const ids = seed(s);
  const ans = (q: number, body: string, when: number) => { const r = reply(s, thinker, q, body) as any; at(s, r.message.id, when); return Number(r.message.id); };
  const fu = (a: number, text: string, when: number) => { const id = Number(askCore(s, { follow_up: a, text }, "board").id); at(s, id, when); return id; };
  ids.r = Number(askQuestion(s, { to: thinker, text: "ship U4?", via: "board" }).id); at(s, ids.r, T + 3000);
  ids.a1 = ans(ids.r, "Yes. Want me to ask the Lead?", T + 3010);
  ids.f1 = fu(ids.a1, "yes, do that", T + 3020);
  ids.a2 = ans(ids.f1, "the Lead says go", T + 3030);
  ids.f2 = fu(ids.a2, "and U5?", T + 3040);
  ids.a3 = ans(ids.f2, "after U4", T + 3050);
  s.db.run("UPDATE messages SET read_at = ? WHERE id IN (?, ?)", [T, ids.a1, ids.a2]);
  return ids;
}
const card = (t: any, id: number) => t.q(`#questions [data-q="qa-${id}"]`);

test("follow-ups: one card in order, +N follow-ups when folded, the box only under the newest answer", async () => {
  const s = store(), ids = thread(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length);
    expect(t.rows()[0]).toBe(String(ids.r));
    expect(t.rows()).not.toContain(String(ids.f1));
    expect(t.rows()).not.toContain(String(ids.f2));
    const c = card(t, ids.r);
    expect(c.querySelector('[data-q="mark"]').textContent).toBe("new");
    const order = [...c.querySelectorAll('[data-q="answer"] .md, [data-q="follow-up"] .qa-fuq')].map((e: any) => e.textContent.trim());
    expect(order).toEqual(["Yes. Want me to ask the Lead?", "yes, do that", "the Lead says go", "and U5?", "after U4"]);
    expect(c.textContent).not.toContain("earlier in this thread");
    expect(c.querySelectorAll('[data-q="answer-new"]').length).toBe(1);
    expect(c.querySelectorAll('[data-q="fu-box"]').length).toBe(1);
    const last = c.querySelector(".qa-body").lastElementChild;
    expect(last.getAttribute("data-q")).toBe("fu-box");
    expect(c.querySelector('[data-q="fu-count"]').textContent).toBe("+2 follow-ups");
    expect(c.querySelector(".qa-when").textContent).toContain("last activity");
    await t.click(c.querySelector('[data-q="fold"]'));
    expect(c.querySelector(".qa-body").hidden).toBe(true);
    expect(c.querySelector('[data-q="fu-count"]').closest("[hidden]")).toBeNull();
    // a card with no answer has no box
    expect(card(t, ids.w1).querySelector('[data-q="fu-box"]')).toBeNull();
    // seen marks the root: the follow-up's answer is seen too
    await t.until(() => newAnswerCount(s) === 0);
    expect(t.posts.filter((p) => p.url === "api/asked-seen").flatMap((p) => p.body.ids)).toContain(ids.r);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("follow-ups: the box counts, sends (Sending…), and hands back to a waiting follow-up; a refusal keeps the text", async () => {
  const s = store(), ids = thread(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length);
    const c = () => card(t, ids.r), box = () => c().querySelector('[data-q="fu-box"]');
    expect(box().querySelector('[data-q="fu-send"]').disabled).toBe(true);
    await t.type(box().querySelector('[data-q="fu-in"]'), "x".repeat(4001));
    expect(box().querySelector('[data-q="fu-left"]').textContent).toBe("-1 left");
    expect(box().querySelector('[data-q="fu-send"]').disabled).toBe(true);
    // a refusal (the member ended) reads in the box with the text kept
    s.db.run("UPDATE members SET status = 'gone' WHERE role = 'thinker'");
    await t.type(box().querySelector('[data-q="fu-in"]'), "go on");
    expect(box().querySelector('[data-q="fu-left"]').textContent).toBe("3995 left");
    await t.click(box().querySelector('[data-q="fu-send"]'));
    await t.until(() => box().querySelector('[data-q="fu-err"]'));
    expect(box().querySelector('[data-q="fu-err"]').textContent).toContain("no running member 'thinker'");
    expect(box().querySelector('[data-q="fu-in"]').value).toBe("go on");
    expect(t.posts.at(-1)).toEqual({ url: "api/ask", body: { follow_up: ids.a3, text: "go on", project: "fx", squad: "demo", role: "thinker" } });
    s.db.run("UPDATE members SET status = 'running' WHERE role = 'thinker'");
    // sending: the button reads Sending… until the post answers
    const real = t.w.fetch; let release: () => void = () => {};
    t.w.fetch = async (url: string, init?: any) => { if (url === "api/ask") await new Promise<void>((r) => { release = r; }); return real(url, init); };
    box().querySelector('[data-q="fu-send"]').dispatchEvent(new t.w.MouseEvent("click", { bubbles: true })); await t.wait(30);
    expect(box().querySelector('[data-q="fu-send"]').textContent).toBe("Sending…");
    expect(box().querySelector('[data-q="fu-send"]').disabled).toBe(true);
    release();
    await t.until(() => !box());
    const w = c().querySelector('[data-q="fu-waiting"]');
    expect(w.textContent).toBe("waiting for thinker");
    const f3 = Number((s.db.query("SELECT MAX(id) AS id FROM messages WHERE kind = 'question'").get() as any).id);
    expect(s.db.query("SELECT reply_to, to_role FROM messages WHERE id = ?").get(f3)).toEqual({ reply_to: ids.a3, to_role: "thinker" });
    await t.until(() => c().querySelectorAll('[data-q="follow-up"]').length === 3 && c().querySelector('[data-q="mark"]').textContent === "new");
    expect(c().querySelector('[data-q="fu-count"]').textContent).toBe("+3 follow-ups");
    // the box comes back under the new answer
    reply(s, thinker, f3, "done");
    t.w.location.hash = "#questions?state=new";
    await t.until(() => c() && c().querySelector('[data-q="fu-box"]'));
    expect(c().querySelector('[data-q="fu-waiting"]')).toBeNull();
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("an open answer's markdown is not a scroll container; a pre inside it still scrolls sideways", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length);
    const md = t.q(`#questions [data-q="qa-${ids.n1}"] .qa-body .md`);
    expect(md).not.toBeNull();
    const css = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8");
    // happy-dom may not resolve the page's stylesheet, so the rule is also asserted from the CSS text.
    expect(css).toMatch(/\.qa-body \.md\{overflow:visible\}/);
    expect(css).toMatch(/\.md pre\{[^}]*overflow:auto/);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("Clear hides a card at once and after a reload; the Cleared filter lists it with Restore, which brings it back (U2)", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().includes(String(ids.n1)));
    expect(t.q(`#questions [data-q="qa-${ids.n1}"] .qa-tog [data-q="clear-card"]`)).toBeNull(); // not inside the fold button
    await t.click(t.q(`#questions [data-q="qa-${ids.n1}"] [data-q="clear-card"]`));
    await t.until(() => !t.rows().includes(String(ids.n1)));
    expect(t.posts.filter((p) => p.url === "api/asked-clear").map((p) => p.body)).toEqual([{ ids: [ids.n1] }]);
    expect((askedList(s, { limit: 200 }) as any).asked.map((x: any) => x.id)).not.toContain(ids.n1);
    await t.click(t.q('#questions [data-q="state-cleared"]'));
    await t.until(() => t.rows().length === 1);
    expect(t.gets.at(-1)).toContain("state=cleared");
    expect(t.rows()).toEqual([String(ids.n1)]);
    expect(t.q('#questions [data-q="clear-card"]')).toBeNull();
    expect(t.q('#questions [data-q="clear-answered"]')).toBeNull();
    await t.click(t.q(`#questions [data-q="qa-${ids.n1}"] [data-q="restore"]`));
    await t.until(() => t.q('#questions [data-q="empty"]'));
    expect(t.q('#questions [data-q="empty"]').textContent).toBe("No cleared question.");
    expect(t.posts.filter((p) => p.url === "api/asked-clear").at(-1)!.body).toEqual({ ids: [ids.n1], restore: true });
    expect((askedList(s, { limit: 200 }) as any).asked.map((x: any) => x.id)).toContain(ids.n1);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("Clear all answered asks first, then posts answered: true for the squad filter and says how many it cleared (U2)", async () => {
  const s = store(), ids = seed(s), t = await page(s), asked: string[] = [];
  try {
    let yes = false;
    t.w.confirm = (m: string) => { asked.push(m); return yes; };
    t.w.location.hash = "#questions?squad=demo"; await t.until(() => t.rows().length);
    await t.until(() => t.posts.some((p) => p.url === "api/asked-seen")); // the page saw n1's answer: it is answered now
    await t.click(t.q('#questions [data-q="clear-answered"]'));
    expect(asked[0]).toContain("every answered card of demo");
    expect(t.posts.filter((p) => p.url === "api/asked-clear")).toEqual([]);
    yes = true;
    await t.click(t.q('#questions [data-q="clear-answered"]'));
    await t.until(() => t.q('#questions [data-q="clear-note"]'));
    expect(t.posts.filter((p) => p.url === "api/asked-clear").map((p) => p.body)).toEqual([{ squad: "demo", answered: true, keep: [ids.n1] }]);
    expect(t.q('#questions [data-q="clear-note"]').textContent).toBe("Cleared 52 answered cards.");
    expect(t.rows()).toEqual([String(ids.n1), String(ids.w1)].sort((a, b) => Number(b) - Number(a)));
    expect((askedList(s, { state: "cleared", limit: 200 }) as any).asked).toHaveLength(52);
    expect((askedList(s, { squad: "other" }) as any).asked.map((x: any) => x.id)).toEqual([ids.e1]);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("Clear all answered on All leaves every card marked new (U5)", async () => {
  const s = store(), ids = seed(s), t = await page(s), asked: string[] = [];
  try {
    t.w.confirm = (m: string) => { asked.push(m); return true; };
    t.w.location.hash = "#questions"; await t.until(() => t.rows().includes(String(ids.n1)));
    await t.until(() => t.posts.some((p) => p.url === "api/asked-seen"));
    const marked = () => t.rows().filter((id: string) => t.q(`#questions [data-q="qa-${id}"] [data-q="mark"]`)?.textContent === "new");
    const fresh = marked();
    expect(fresh).toContain(String(ids.n1));
    await t.click(t.q('#questions [data-q="clear-answered"]'));
    await t.until(() => t.q('#questions [data-q="clear-note"]'));
    expect(asked[0]).toContain("cards marked new stay");
    const post = t.posts.find((p) => p.url === "api/asked-clear")!.body;
    expect(post.keep.map(String).sort()).toEqual([...fresh].sort());
    expect(marked()).toEqual(fresh);
    expect((askedList(s, { state: "cleared", limit: 200 }) as any).asked.map((x: any) => String(x.id)).filter((id: string) => fresh.includes(id))).toEqual([]);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("a clear or restore elsewhere (another tab) drops the row by id with no reload, and a restore merges it back (U2)", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().includes(String(ids.n1)));
    const push = (kind: string, q: number[]) => { for (const es of t.w.__streams) es.onmessage?.({ data: JSON.stringify({ kind, project: "fx", squad: "demo", payload: { questions: q } }) }); };
    const gets = t.gets.length;
    clearAsked(s, [ids.n1]); push("asked_cleared", [ids.n1]);
    await t.until(() => !t.rows().includes(String(ids.n1)));
    expect(t.gets.length).toBe(gets);   // dropped by id: no GET that would reset paging or just-seen rows
    restoreAsked(s, [ids.n1]); push("asked_restored", [ids.n1]);
    await t.until(() => t.rows().includes(String(ids.n1)));
    expect(t.gets.at(-1)).not.toContain("before=");
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

const pushTo = (t: any) => (kind: string, q: number[]) => { for (const es of t.w.__streams) es.onmessage?.({ data: JSON.stringify({ kind, project: "fx", squad: "demo", payload: { questions: q } }) }); };
const listed = (s: Store) => (askedList(s, { limit: 200 }) as any).asked.map((x: any) => String(x.id)) as string[];

for (const how of ["each card's Clear button", "a clear in another tab"]) {
  test(`past 50 cards, ${how} emptying the shown page loads the next cards, not the empty line (U4)`, async () => {
    const s = store(); seed(s);
    const t = await page(s);
    try {
      t.w.location.hash = "#questions"; await t.until(() => t.rows().length === 50);
      await t.until(() => t.posts.some((p) => p.url === "api/asked-seen"));
      const shown = t.rows().map(Number), rest = listed(s).slice(50);
      expect(rest.length).toBeGreaterThan(0);
      if (how === "a clear in another tab") { clearAsked(s, shown); pushTo(t)("asked_cleared", shown); }
      else for (const b of t.qa('#questions [data-q="clear-card"]')) await t.click(b);
      await t.until(() => t.rows().join() === rest.join());
      expect(t.q('#questions [data-q="empty"]')).toBeNull();
      expect(t.r.errors).toEqual([]);
    } finally { await t.close(); }
  }, 30_000);
}

test("with two pages shown, a restore of a card from page 2 reloads from the top and the card shows once on its page (U4)", async () => {
  const s = store(), ids = seed(s), t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length === 50);
    await t.click(t.q('#questions [data-q="q-older"]'));
    await t.until(() => t.rows().length > 50);
    const old = String(ids.o0), push = pushTo(t);
    await t.click(t.q(`#questions [data-q="qa-${old}"] [data-q="fold"]`));
    clearAsked(s, [ids.o0]); push("asked_cleared", [ids.o0]);
    await t.until(() => !t.rows().includes(old));
    const gets = t.gets.length;
    restoreAsked(s, [ids.o0]); push("asked_restored", [ids.o0]);
    await t.until(() => t.gets.length > gets && t.rows().length === 50);
    expect(t.gets.at(-1)).not.toContain("before=");
    await t.click(t.q('#questions [data-q="q-older"]'));
    await t.until(() => t.rows().includes(old));
    expect(t.rows()).toEqual(listed(s));
    expect(expd(t, old)).toBe("true");   // the fold choice is kept
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("a restore that pushes a card off the first page does not repeat it on the `older` page (U4)", async () => {
  const s = store(), ids = seed(s);
  clearAsked(s, [ids.n1]);
  const t = await page(s);
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length === 50);
    restoreAsked(s, [ids.n1]); pushTo(t)("asked_restored", [ids.n1]);
    await t.until(() => t.rows().includes(String(ids.n1)));
    expect(t.rows()).toHaveLength(51);
    await t.click(t.q('#questions [data-q="q-older"]'));
    await t.until(() => !t.q('#questions [data-q="q-older"]'));
    expect(t.rows()).toEqual(listed(s));
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("the Studio reads as Studio: its card, the squad filter, the ask box pick, a refusal inline with the text, then a question to it", async () => {
  const s = store(), q = askQuestion(s, { to: { project: "fx", squad: "_studio", role: "studio", suffix: "", member: "x" }, text: "what is next?", via: "board" });
  const studio = { project: "fx", squad: "_studio", role: "studio", suffix: "" };
  reply(s, studio, Number(q.id), "the release");
  askQuestion(s, { to: thinker, text: "why X?", via: "board" });
  s.db.run("UPDATE members SET handle = NULL WHERE squad = '_studio'");
  s.db.run("DELETE FROM observed_terminals WHERE project = 'fx'");
  const t = await page(s, { squads: [squad("fx", "demo", crewT)] });
  try {
    t.w.location.hash = "#questions"; await t.until(() => t.rows().length === 2);
    const card = () => t.q(`#questions [data-q="qa-${q.id}"]`);
    expect(card().querySelector(".qa-who").textContent).toBe("Studio");
    expect(t.q("#questions").textContent).not.toContain("_studio");
    expect(t.qa("#questions .qf-squad option").map((o: any) => o.textContent)).toContain("Studio");
    await t.pick(t.q("#questions .qf-squad"), "_studio");
    await t.until(() => t.rows().length === 1);
    expect(t.rows()).toEqual([String(q.id)]);
    expect(t.gets.at(-1)).toContain("squad=_studio");
    const confirms: string[] = [];
    t.w.confirm = (m: string) => { confirms.push(m); return false; };
    await t.click(t.q('#questions [data-q="clear-answered"]'));
    expect(confirms).toEqual([expect.stringContaining("Clear every answered card of Studio?")]);
    expect(t.q("#questions textarea").placeholder).toContain("Ask the Studio a question");
    expect(t.qa("#questions .ask-member")).toHaveLength(0);
    await t.type(t.q("#questions textarea"), "and then?");
    await t.click(t.q("#questions .ask-send"));
    await t.until(() => t.q("#questions").textContent.includes("the Studio of 'fx'") || t.q("#questions").textContent.includes("has no Studio"));
    expect(t.q("#questions textarea").value).toBe("and then?");
    expect(t.posts.filter((p) => p.url === "api/ask").map((p) => p.body)).toEqual([{ project: "fx", squad: "_studio", role: "studio", text: "and then?" }]);
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});
