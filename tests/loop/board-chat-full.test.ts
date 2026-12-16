// The Chat panel's full-screen toggle, mounted on the real page: it fills the window, the choice is kept, a phone has none.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const board = {
  ...empty, project: "fixture", page_version: "v1", as_of: { accounts: Math.floor(Date.now() / 1000) },
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    units: [{ slug: "u6", state: "working", title: "Building unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [],
      builder_wt: "wt-b", builder: { model_label: "m" }, tier: "std", pr: null, held: false }],
  }],
  flow: { ...empty.flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, stuck: false, slow: false, group: null }], merged: [] },
};
const chat = { agent: "claude", source: "transcript", working: false, updated_at: 1, turns: [{ role: "assistant", text: "hi", at: 1 }], sends: [], crew: [] };

const crewChat = { ...chat, crew: [{ wt: "wt-l", label: "lead", role: "lead", unread: 0, reply_due: 0, reply_at: null }, { wt: "wt-b", label: "builder-u6", role: "builder", unread: 0, reply_due: 0, reply_at: null }] };

async function open(opts: { phone?: boolean; stored?: boolean; wide?: boolean; data?: any } = {}) {
  const r = await mount(opts.data ?? board, false, { "api/chat?project=fixture&topic=sq&wt=wt-b": opts.data ? crewChat : chat, "api/chat?project=fixture&topic=sq&wt=wt-l": crewChat });
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  w.matchMedia = (q: string) => ({ matches: (!!opts.phone && /max-width:600px/.test(q)) || (!!opts.wide && /min-width:900px/.test(q)), addEventListener: () => {}, removeEventListener: () => {} });
  if (opts.stored !== undefined) w.localStorage.setItem("chat:full", JSON.stringify(opts.stored));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(40); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  const openChat = async () => { await click(await until(() => doc.querySelector(".ud-chat"))); await until(() => doc.querySelector(".chat-turn")); };
  await openChat();
  return { r, w, doc, click, until, openChat, close: () => w.happyDOM.close() };
}
const full = (doc: any) => doc.querySelector(".mbox.chat.full");
const toggle = (doc: any) => doc.querySelector(".chat-modal .chat-fullbtn");

test("the toggle fills the window, is kept across close and reopen, and leaves full screen again", async () => {
  const t = await open();
  try {
    expect(full(t.doc)).toBeNull();
    expect(toggle(t.doc).querySelector("svg.glyph").getAttribute("data-icon")).toBe("maximize");
    expect(toggle(t.doc).getAttribute("aria-pressed")).toBe("false");
    await t.click(toggle(t.doc));
    expect(full(t.doc)).not.toBeNull();
    expect(t.w.localStorage.getItem("chat:full")).toBe("true");
    expect(toggle(t.doc).querySelector("svg.glyph").getAttribute("data-icon")).toBe("minimize");
    expect(toggle(t.doc).getAttribute("title")).toBe("Leave full screen");
    expect(toggle(t.doc).getAttribute("aria-pressed")).toBe("true");
    await t.click(t.doc.querySelector(".chat-modal .mclose"));
    expect(t.doc.querySelector(".chat-modal")).toBeNull();
    await t.openChat();
    expect(full(t.doc)).not.toBeNull();
    await t.click(toggle(t.doc));
    expect(full(t.doc)).toBeNull();
    expect(t.w.localStorage.getItem("chat:full")).toBe("false");
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
});

test("a choice stored before the page was loaded opens the chat full", async () => {
  const t = await open({ stored: true });
  try { expect(full(t.doc)).not.toBeNull(); } finally { await t.close(); }
});

test("a phone-width page has no toggle", async () => {
  const t = await open({ phone: true });
  try {
    expect(t.doc.querySelector(".chat-modal .mclose")).not.toBeNull();
    expect(toggle(t.doc)).toBeNull();
  } finally { await t.close(); }
});

const crew = { ...board, squads: [{ ...board.squads[0], members: [
  { role: "lead", label: "lead", wt: "wt-l", state: "idle" },
  { role: "builder", label: "builder-u6", wt: "wt-b", state: "working" },
] }] };

test("full screen: the open member's box ends with its actions; Overview has none and the squad menu no Reload", async () => {
  const t = await open({ stored: true, wide: true, data: crew });
  try {
    const box = () => t.doc.querySelector(".chat-panel .chat-member");
    const acts = () => [...box().querySelectorAll(".chat-macts button")].map((b: any) => b.textContent.trim());
    const tab = (name: string) => [...t.doc.querySelectorAll(".chat-modal [role=tab]")].find((b: any) => b.textContent.includes(name)) as any;
    await t.until(() => box());
    expect(box().querySelector("h3").textContent).toContain("builder-u6");
    expect(acts()).toEqual(["Restart", "Reload", "Pause role"]);
    await t.click(tab("lead"));
    expect(box().querySelector("h3").textContent).toContain("lead");
    expect(acts()).toEqual(["Restart", "Reload", "Pause role"]);
    const menu = t.doc.querySelector(".chat-modal .mhd .amenu");
    expect(menu.textContent).toContain("Restart Lead");
    expect([...menu.querySelectorAll("button")].map((b: any) => b.textContent.trim())).not.toContain("Reload");
    await t.click(tab("Overview"));
    expect(box()).toBeNull();
  } finally { await t.close(); }
});

test("full screen: the member's box shows the member's robot, and a role without one keeps the dot", async () => {
  const data = { ...crew, squads: [{ ...crew.squads[0], members: [crew.squads[0].members[0], { ...crew.squads[0].members[1], role: "other" }] }] };
  const t = await open({ stored: true, wide: true, data });
  try {
    const count = (sel: string) => t.doc.querySelectorAll(".chat-panel .chat-member h3 " + sel).length;
    const tab = (name: string) => [...t.doc.querySelectorAll(".chat-modal [role=tab]")].find((b: any) => b.textContent.includes(name)) as any;
    await t.until(() => count(".dot") === 1);
    expect(count(".robot")).toBe(0);
    await t.click(tab("lead"));
    expect(count('.robot[data-role="lead"] svg')).toBe(1);
    expect(count(".dot")).toBe(0);
  } finally { await t.close(); }
});
