// past-answers U1: a click on a Past answers row opens the question and answer in full, read-only.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const member = (role: string, wt: string, over: any = {}) => ({ role, suffix: "", label: role, wt, state: "idle", unread: 0, reply_due: 0, ...over });
const question = (id: string, title: string) => ({ id, title, question: title, asker: "lead", age_min: 3 });
const squad = (over: any = {}) => ({ label: "fixture", topic: "alpha", status: "running", display_status: "running",
  topic_plan: null, units: [], prs: [], questions: [], mermaid: "graph TD; a-->b",
  plans: [{ name: "alpha-plan.md", markdown: "# The alpha plan", mtime: now - 60 }],
  members: [member("lead", "wt-al", { ctx_level: "red", tokens: { ctx: 190000, spent: 0, model: "m1" }, model_label: "m1", effort_label: "high", account: "me@example.com", account_label: "me@example.com" }), member("thinker", "wt-at")], ...over });
const card = (slug: string, stage: string, over: any = {}) => ({ project: "fixture", squad: "alpha", slug, key: "fixture/alpha/" + slug,
  title: slug, tier: "standard", stage, group: null, note: null, queue_pos: null, pr: null, since: now - 60, in_stage_s: 60, stuck: false, ...over });
const FLOW = { cards: [card("u1", "queued", { queue_pos: 1, group: "waiting for a slot", note: "normal 4/4, light 2/2; side hosts: none" }), card("u2", "queued", { queue_pos: 2, group: "waiting for a slot" })],
  merged: ["u3", "u4"].map((slug) => ({ ...card(slug, "merged"), at: now - 600 })), brake: null, typical_s: {}, per_day: [],
  counts: { queued: 2, building: 0, pr_open: 0, merging: 0, stuck: 0, needs_you: 0, merged_today: 2, open_prs: 0 } };

const PA = { questions: [
  { seq: 2, id: "p1", asker: "lead", title: "Approve the plan #12?", question: "Approve **the plan**?", answer: "approved", via: "board", asked_at: now - 7200, answered_at: now - 3600,
    pr: null, choices: [{ label: "approved", does: "start the units" }, { label: "changes: …", does: null }], suggestion: "approved", why: "it is small", doc_path: "state/fixture/squads/alpha-plan.md" },
  { seq: 1, id: "p2", asker: "thinker", title: "Name?", question: "a name?", answer: "Lumen", via: "terminal", asked_at: null, answered_at: now - 9000,
    pr: null, choices: [{ label: "Pixel", does: null }], suggestion: null, why: null, doc_path: null }], older: null };

async function open(s: any) {
  const b = { ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now }, squads: [s], flow: FLOW, studio: [] };
  const crew = s.members.map((m: any) => ({ wt: m.wt, label: m.label, role: m.role, unread: 0, reply_due: 0, reply_at: null }));
  const chats = Object.fromEntries(s.members.map((m: any) => ["api/chat?project=fixture&topic=alpha&wt=" + m.wt,
    { agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], questions: [], crew, turns: [{ role: "assistant", text: m.label + " says hi", at: now - 5 }] }]));
  const r = await mount(b, false, { "board.json": b, "api/questions": PA, ...chats }, (w) => w.localStorage.setItem("chat:full", "true"));
  const w = r.window, d = w.document, wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  w.matchMedia = (q: string) => ({ matches: /min-width:900px/.test(q), addEventListener: () => {}, removeEventListener: () => {} });
  const $ = (sel: string) => d.querySelector(sel) as any;
  const all = (sel: string) => [...d.querySelectorAll(sel)] as any[];
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 200; k++) { const v = get(); if (v) return v; await wait(25); }
    throw new Error("timed out waiting for " + what);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const sec = await until(() => d.getElementById("squads") as any, "the Squads section");
  if (!sec.open) { sec.open = true; sec.dispatchEvent(new w.Event("toggle")); await wait(); }
  const trigger = await until(() => $('button.squad-menu[aria-label="Actions for squad alpha"]'), "the squad row");
  await click(await until(() => trigger.closest(".c-menu")!.querySelector("button.squad-chat") as any, "the 💬"));
  await until(() => $(".chat-modal .chat-log")?.textContent.includes("thinker says hi"), "the chat");
  const tabs = () => all('.chat-modal .chat-tabs [role="tab"]');
  const shownTab = () => tabs().find((x) => x.getAttribute("aria-selected") === "true").getAttribute("title");
  const overview = async () => { await click(tabs()[0]); await until(() => $(".chat-ov"), "the Overview"); };
  const boxes = () => all(".chat-ov .detail > *").filter((x) => x.matches(".box,.flow-sec,details,section"))
    .map((x) => x.matches(".flow-sec") ? "Flow" : x.querySelector("h3")?.firstChild?.textContent?.trim() ?? x.textContent.trim());
  return { w, $, all, until, click, tabs, shownTab, overview, boxes, close: () => w.happyDOM.close() };
}


test("a click on a past answer opens it in full, read-only, with its marks and the plan button", async () => {
  const t = await open(squad());
  try {
    await t.overview();
    const row = await t.until(() => t.$(".chat-ov .qrow.pa"), "the past answer rows");
    row.querySelector(".t").dispatchEvent(new t.w.MouseEvent("click", { bubbles: true }));
    const dlg = await t.until(() => t.$("#past-answer"), "the window");
    const text = dlg.textContent;
    expect(text).toContain("Approve the plan");
    expect(text).toContain("start the units");
    expect(text).toContain("answered");
    expect(text).toContain("via board");
    const lis = [...dlg.querySelectorAll(".pa-opts li")] as any[];
    expect(lis[0].textContent).toContain("picked");
    expect(lis[0].textContent).toContain("recommended");
    expect(lis[1].textContent).not.toContain("picked");
    expect(dlg.querySelector("button[data-ev=open-doc]").textContent).toBe("alpha-plan.md");
    expect(dlg.querySelector("textarea,input")).toBeNull();
    dlg.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await t.until(() => !t.$("#past-answer"), "Esc closing it");
    await t.until(() => t.w.document.activeElement === row, "focus back on the row");
  } finally { t.close(); }
});

test("a free-text answer marks no option, and Enter on the focused row opens it", async () => {
  const t = await open(squad());
  try {
    await t.overview();
    const rows = await t.until(() => { const r = t.all(".chat-ov .qrow.pa"); return r.length === 2 ? r : null; }, "two rows");
    rows[1].dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const dlg = await t.until(() => t.$("#past-answer"), "the window");
    expect(dlg.querySelectorAll(".pa-opts li.picked").length).toBe(0);
    expect(dlg.textContent).not.toContain("picked");
    expect(dlg.querySelector("button[data-ev=open-doc]")).toBeNull();
    t.$("#past-answer .mclose").dispatchEvent(new t.w.MouseEvent("click", { bubbles: true }));
    await t.until(() => !t.$("#past-answer"), "× closing it");
  } finally { t.close(); }
});

test("a link in a past answer's title does not open the window", async () => {
  const t = await open(squad({ repo_slug: "o/r" }));
  try {
    await t.overview();
    const row = await t.until(() => t.$(".chat-ov .qrow.pa"), "the rows");
    const a = row.querySelector(".t a");
    expect(a).not.toBeNull();
    a.addEventListener("click", (e: any) => e.preventDefault());
    a.dispatchEvent(new t.w.MouseEvent("click", { bubbles: true }));
    a.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((x) => setTimeout(x, 100));
    expect(t.$("#past-answer")).toBeNull();
  } finally { t.close(); }
});
