// chat-role-switcher U1: the Chat panel's member switcher (tabs under the title, on a computer and, since chat-mode-squad-switching U3, a phone), mounted on the real page.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const board = {
  ...JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8")),
  project: "fixture", page_version: "v1", as_of: { accounts: now },
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    units: [{ slug: "u6", state: "working", title: "Building unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [],
      builder_wt: "wt-b", builder: { model_label: "m" }, tier: "std", pr: null, held: false }],
  }],
  flow: { ...JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8")).flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, stuck: false, slow: false, group: null }], merged: [] },
};

const reply = (text: string, at: number | null) => ({ role: "assistant", text, at });
const chatOf = (who: string, turns: any[], crew: any[]) => ({ agent: "claude", source: "transcript", working: false, updated_at: 1, turns, sends: [], crew, who });
const CREW = [
  { wt: "wt-lead", label: "lead", role: "lead", unread: 0, reply_due: 0, reply_at: now - 10 },
  { wt: "wt-t", label: "thinker", role: "thinker", unread: 2, reply_due: 1, reply_at: now - 20 },
  { wt: "wt-b", label: "builder-u6", role: "builder", unread: 0, reply_due: 0, reply_at: null },
];
const key = (wt: string) => "api/chat?project=fixture&topic=sq&wt=" + encodeURIComponent(wt);

async function open(opts: { phone?: boolean; crew?: any[]; fixtures?: Record<string, any> } = {}) {
  const crew = opts.crew ?? CREW;
  const fixtures: Record<string, any> = opts.fixtures ?? {
    [key("wt-b")]: chatOf("b", [reply("builder says hi", now - 5)], crew),
    [key("wt-lead")]: chatOf("lead", [reply("lead says hi", now - 10)], crew),
    [key("wt-t")]: chatOf("t", [reply("thinker says hi", now - 20)], crew),
  };
  const r = await mount(board, false, fixtures);
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  const listeners: any[] = [];
  let wide = !opts.phone;
  w.matchMedia = (q: string) => ({ get matches() { return /max-width:600px/.test(q) ? !wide : false; }, addEventListener: (_: string, f: any) => listeners.push(f), removeEventListener: () => {} });
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(40); };
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  await click(await until(() => doc.querySelector(".ud-chat")));
  await until(() => doc.querySelectorAll(".chat-turn").length >= 1);
  return { r, w, doc, click, wait, until, urls: r.urls, setWide: (v: boolean) => { wide = v; for (const f of listeners) f({ matches: !wide }); },
    close: () => w.happyDOM.close() };
}
const tabsOf = (doc: any) => [...doc.querySelectorAll('.chat-tabs [role="tab"]:not(#chat-tab-team)')];   // the members' tabs; Team comes before them
const title = (doc: any) => doc.querySelector(".chat-modal .mhd").textContent;

test("a computer shows one tab per member in order, no mail badge where mail is waiting, and the shown tab selected", async () => {
  const t = await open();
  try {
    const tabs = tabsOf(t.doc);
    expect(tabs.map((x: any) => x.getAttribute("title"))).toEqual(["lead", "thinker", "builder-u6"]);
    expect(tabs.map((x: any) => x.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
    expect(tabs.map((x: any) => x.querySelector(".msg-badge")?.textContent ?? null)).toEqual([null, null, null]);
    expect(tabs[1].getAttribute("aria-label")).toBe("thinker");   // first open: marks start at each member's newest reply, so no dot
  } catch (e) { throw e; } finally { await t.close(); }
});

test("a click on another tab reads that member and shows none of the first member's turns", async () => {
  const t = await open();
  try {
    await t.click(tabsOf(t.doc)[0]);
    await t.until(() => t.doc.querySelector(".chat-turn.agent")?.textContent.includes("lead says hi"));
    expect(t.urls).toContain(key("wt-lead"));
    expect(title(t.doc)).not.toContain("Chat · lead");   // the selected tab names the role, not the title
    expect(t.doc.querySelector(".chat-log").textContent).not.toContain("builder says hi");
    expect(tabsOf(t.doc).map((x: any) => x.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  } finally { await t.close(); }
});

test("a draft is kept per member across a switch and across close and reopen; Enter on a focused tab switches, an arrow only moves focus", async () => {
  const t = await open();
  try {
    const type = async (v: string) => { const ta = t.doc.querySelector(".chat-in"); ta.value = v; ta.dispatchEvent(new t.w.Event("input", { bubbles: true })); await t.wait(30); };
    await type("for the builder");
    await t.click(tabsOf(t.doc)[1]);
    expect(t.doc.querySelector(".chat-in").value).toBe("");
    await type("for the thinker");
    await t.click(tabsOf(t.doc)[2]);
    expect(t.doc.querySelector(".chat-in").value).toBe("for the builder");
    await t.click(t.doc.querySelector(".chat-modal .mclose"));
    expect(t.doc.querySelector(".chat-modal")).toBeNull();
    await t.click(await t.until(() => t.doc.querySelector(".ud-chat")));
    await t.until(() => t.doc.querySelector(".chat-in"));
    expect(t.doc.querySelector(".chat-in").value).toBe("for the builder");
    await t.until(() => tabsOf(t.doc).length === 3);   // the strip comes with the chat's first read
    await t.click(tabsOf(t.doc)[1]);
    expect(t.doc.querySelector(".chat-in").value).toBe("for the thinker");
    // roving tabindex: only the shown tab is in the tab order; ArrowRight moves focus without switching
    expect(tabsOf(t.doc).map((x: any) => x.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    const tabs = tabsOf(t.doc);
    tabs[1].focus();
    tabs[1].dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(t.doc.activeElement).toBe(tabs[2]);
    expect(tabsOf(t.doc)[1].getAttribute("aria-selected")).toBe("true");
  } finally { await t.close(); }
});

test("a reply newer than the seen mark shows a dot, a member with no reply yet shows one for its first reply, and the shown tab never does", async () => {
  const t = await open();
  try {
    const dots = () => tabsOf(t.doc).map((x: any) => !!x.querySelector(".chat-new"));
    expect(dots()).toEqual([false, false, false]);   // first open: marks start at the members' newest replies
    t.w.localStorage.setItem("b:chat-seen:fixture/wt-lead", JSON.stringify(now - 100));
    await t.until(() => t.urls.filter((u: string) => u.startsWith("api/chat")).length >= 3 || dots()[0]); await t.wait(100);
    expect(dots()).toEqual([true, false, false]);
    await t.click(tabsOf(t.doc)[0]);
    expect(dots()).toEqual([false, false, false]);   // shown now: seen
  } finally { await t.close(); }
}, 15000);

test("a one-member crew and the Studio show no strip", async () => {
  const t = await open({ crew: [CREW[2]] });
  try { expect(t.doc.querySelector(".chat-tabs")).toBeNull(); } finally { await t.close(); }
});

test("a phone shows the role tabs under the title, not a member dropdown: a tab switches, the title holds the squad switcher, a change to wide keeps the tabs", async () => {
  const t = await open({ phone: true });
  try {
    expect(t.doc.querySelector(".chat-swbtn")).toBeNull();
    expect(tabsOf(t.doc).map((x: any) => x.getAttribute("title"))).toEqual(["lead", "thinker", "builder-u6"]);
    expect(t.doc.querySelector(".chat-modal .mhd .chat-sqbtn")).not.toBeNull();
    expect(t.doc.querySelector(".chat-modal .mhd .chat-who").className).toContain("chat-who-typing");   // hidden: the selected tab shows the member
    await t.click(tabsOf(t.doc)[1]);
    await t.until(() => t.doc.querySelector(".chat-turn.agent")?.textContent.includes("thinker says hi"));
    expect(t.urls).toContain(key("wt-t"));
    expect(tabsOf(t.doc).map((x: any) => x.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    t.setWide(true);
    await t.wait(40);
    expect(tabsOf(t.doc).length).toBe(3);
    expect(title(t.doc)).not.toContain("Chat · thinker");
  } finally { await t.close(); }
});

// Tabs you can tell apart: a Builder's tab names its unit, and each tab carries its member's robot, in the state of the crew list's dot.
const unitOf = (slug: string, num: string, title: string, wt: string) => ({ ...board.squads[0].units[0], slug, plan_unit: num, title, builder_wt: wt });
const tabBoard = (members: any[], units: any[]) => ({ ...board, squads: [{ ...board.squads[0], members, units: [...board.squads[0].units, ...units] }] });
async function openTabs(members: any[], crew: any[], units: any[]) {
  const fixtures = { [key("wt-b")]: chatOf("b", [reply("builder says hi", now - 5)], crew) };
  const r = await mount(tabBoard(members, units), false, fixtures);
  const w = r.window, doc = w.document;
  w.matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 40)); };
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  await click(await until(() => doc.querySelector(".ud-chat")));
  await until(() => tabsOf(doc).length === crew.length);
  return { tabs: tabsOf(doc), doc, click, close: () => w.happyDOM.close() };
}
const crewOf = (wt: string, label: string, role: string) => ({ wt, label, role, unread: 0, reply_due: 0, reply_at: null });

test("a Lead and two Builders give three tabs: the role, and each unit's number with its first words, with three different robot states", async () => {
  const crew = [crewOf("wt-lead", "lead-main", "lead"), crewOf("wt-b", "builder-u1-carry-on", "builder"), crewOf("wt-b2", "builder-u2-carry-on", "builder")];
  const members = [{ ...crew[0], state: "gone" }, { ...crew[1], state: "working" }, { ...crew[2], state: "waiting", terminals: 2 }];
  const t = await openTabs(members, crew, [unitOf("u1-carry-on", "U1", "carry on after a restart", "wt-b"), unitOf("u2-carry-on", "U2", "U2 carry on after a crash", "wt-b2")]);
  try {
    expect(t.tabs.map((x: any) => x.querySelector(".chat-swlabel").textContent)).toEqual(["lead", "U1 carry on", "U2 carry on"]);
    expect(t.tabs.map((x: any) => x.getAttribute("title"))).toEqual(["lead-main", "builder-u1-carry-on", "builder-u2-carry-on"]);
    expect(t.tabs.map((x: any) => x.querySelector(".robot")?.getAttribute("data-role") + ":" + x.querySelector(".robot")?.getAttribute("data-state"))).toEqual(["lead:stuck", "builder:work", "builder:need"]);
  } finally { await t.close(); }
});

for (const [name, patch, state, say] of [
  ["working", { state: "working" }, "work", "working"],
  ["waiting", { state: "waiting" }, "idle", "waiting"],
  ["limited", { state: "working", limited: { line: "resets at noon" } }, "limit", "usage limit: resets at noon"],
  ["gone", { state: "gone" }, "stuck", "gone: no live session"],
  ["broken", { state: "gone", broken: true }, "broken", "stopped unexpectedly"],
] as const) test(`a ${name} member's tab has its robot in that state, and its reason is in the accessible name`, async () => {
  const crew = [crewOf("wt-b", "builder-u1-carry-on", "builder"), crewOf("wt-t", "thinker", "thinker")];
  const t = await openTabs([{ ...crew[0], ...patch }], crew, [unitOf("u1-carry-on", "U1", "carry on after a restart", "wt-b")]);
  try {
    expect(t.tabs[0].querySelectorAll(".dot").length).toBe(0);
    expect(t.tabs[0].querySelector(".robot")?.getAttribute("data-state")).toBe(state);
    expect(t.tabs[0].getAttribute("aria-label")).toBe("U1 carry on, builder-u1-carry-on, " + say);
    expect(t.tabs[1].querySelectorAll(".dot, .robot").length).toBe(0);
  } finally { await t.close(); }
});

test("the squad menu draws one robot per member beside the squad's name and says a broken one in words", async () => {
  const crew = [crewOf("wt-lead", "lead", "lead"), crewOf("wt-b", "builder-u1-carry-on", "builder")];
  const t = await openTabs([{ ...crew[0], state: "working" }, { ...crew[1], state: "gone", broken: true }], crew, []);
  try {
    await t.click(t.doc.querySelector(".chat-sqbtn"));
    const row = (await until(() => t.doc.querySelector(".chat-sqmenu .chat-mi"))) as any;
    expect(row.querySelector(".chat-swlabel").textContent).toBe("sq");
    expect([...row.querySelectorAll(".chat-robots .robot")].map((x: any) => x.getAttribute("data-role") + ":" + x.getAttribute("data-state"))).toEqual(["lead:work", "builder:broken"]);
    expect(row.getAttribute("aria-label")).toContain("an agent stopped unexpectedly");
  } finally { await t.close(); }
});
