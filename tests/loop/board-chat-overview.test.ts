// chat-mode-squad-switching-fullscreen U25: the Overview tab in the operator's order, and the shown member's box in the
// right column.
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

async function open(s: any) {
  const b = { ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now }, squads: [s], flow: FLOW, studio: [] };
  const crew = s.members.map((m: any) => ({ wt: m.wt, label: m.label, role: m.role, unread: 0, reply_due: 0, reply_at: null }));
  const chats = Object.fromEntries(s.members.map((m: any) => ["api/chat?project=fixture&topic=alpha&wt=" + m.wt,
    { agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], questions: [], crew, turns: [{ role: "assistant", text: m.label + " says hi", at: now - 5 }] }]));
  const r = await mount(b, false, { "board.json": b, ...chats }, (w) => w.localStorage.setItem("chat:full", "true"));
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

test("the Overview starts with what needs the operator, then the Flow's lanes that have a card, then the rest", async () => {
  const t = await open(squad({ questions: [question("q1", "Which colour?"), question("q2", "Which size?")] }));
  try {
    await t.overview();
    const needs = t.$(".chat-ov .detail > .box");
    expect(needs.classList.contains("needs-you")).toBe(true);
    expect([...needs.querySelectorAll(".qrow")].length).toBe(2);
    const lines = [...needs.querySelectorAll(".ny-member")] as any[];
    expect(lines.length).toBe(1);
    expect(lines[0].textContent).toContain("lead");
    expect(lines[0].textContent).toContain("context 190k is red");
    expect(t.all(".chat-ov .flow-col").map((x) => x.id)).toEqual(["flow-col-queued", "flow-col-merged"]);
    for (const c of t.all(".chat-ov .fcard")) expect(c.textContent).not.toContain("alpha");
    expect(t.$(".chat-ov .flow-sec").textContent).not.toContain("normal 4/4");
    expect(t.$(".chat-ov .gtog").closest(".box").querySelector("h3").nextElementSibling).toBeNull();   // folded
    const order = t.boxes().join(" | ");
    expect(order).toMatch(/^Needs you \| Flow.*Pipeline graph.*Documents/);
    expect(t.$(".chat-ov .box.crew")).toBeNull();
    expect(t.$(".chat-ov .box.units")).toBeNull();
    expect(t.$(".chat-ov .chat-member")).toBeNull();
    expect(t.$(".chat-member")).toBeNull();
    await t.click(lines[0]);
    expect(t.shownTab()).toBe("lead");
    const first = (await t.until(() => t.$(".chat-panel .box"), "the panel")) as any;
    expect(first.classList.contains("chat-member")).toBe(true);
    expect(first.querySelector(".tok.ctx.red").textContent).toBe("190k");
    expect(first.querySelector(".acct").textContent).toContain("m1 · high @me");
  } finally { t.close(); }
});

test("with no question and no member in trouble the first box says nothing needs the operator", async () => {
  const t = await open(squad({ members: [member("lead", "wt-al"), member("thinker", "wt-at")] }));
  try {
    await t.overview();
    expect(t.$(".chat-ov .detail > .box").textContent).toContain("nothing needs you");
  } finally { t.close(); }
});
