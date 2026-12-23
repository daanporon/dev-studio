// chat-mode-squad-switching-fullscreen U4: the full-screen chat as a squad view, mounted on the real page: the squad
// column, the shown squad's panel (units, PRs, mail, documents), the unit view and inboxes over the chat, and Esc
// closing only the topmost layer. U14: the squad's Overview tab.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const member = (role: string, wt: string, over: any = {}) => ({ role, suffix: "", label: role, wt, state: "idle", unread: 0, reply_due: 0, ...over });
const squad = (topic: string, members: any[], over: any = {}) => ({ label: "fixture", topic, status: "running", display_status: "running",
  topic_plan: null, plans: [], units: [], prs: [], members, ...over });
const pr = (num: number, status = "green") => ({ num, status, url: "https://example.com/pr/" + num });
const ALPHA = squad("alpha", [member("lead", "wt-al"), member("thinker", "wt-at"), member("builder", "wt-ab", { label: "builder-u1", unread: 2 })], {
  units: [{ slug: "u1-first", title: "U1: the first unit", state: "dispatched", deps: [], pr: pr(11), builder_wt: "wt-ab" }, { slug: "u2-second", title: "U2: the second unit", state: "planned", deps: [] }],
  prs: [pr(11), pr(12), pr(9, "merged")],
  plans: [{ name: "alpha-plan.md", markdown: "# The alpha plan", mtime: now - 60 }] });
const BETA = squad("beta", [member("lead", "wt-bl"), member("thinker", "wt-bt")]);
const board = () => ({ ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now }, squads: [ALPHA, BETA],
  studio: [{ label: "fixture", wt: "wt-s", adopted: true, unread: 0, reply_due: 0, reply_at: null }] });
const crewOf = (s: any) => s.members.map((m: any) => ({ wt: m.wt, label: m.label, role: m.role, unread: m.unread, reply_due: m.reply_due, reply_at: null }));
const chatOf = (said: string, crew: any[]) => ({ agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], questions: [], crew,
  turns: [{ role: "assistant", text: said, at: now - 5 }] });
const url = (topic: string, wt: string) => "api/chat?project=fixture&topic=" + topic + "&wt=" + wt;
const fixtures = () => ({ ...Object.fromEntries([ALPHA, BETA].flatMap((s) => s.members.map((m: any) => [url(s.topic, m.wt), chatOf(s.topic + " " + m.label + " says hi", crewOf(s))]))),
  [url("_studio", "wt-s")]: chatOf("studio says hi", []) });

async function open(media: { phone?: boolean; wide?: boolean } = {}, stored: Record<string, any> = {}, over: any = {}) {
  const b = { ...board(), ...over };
  const r = await mount(b, false, { "board.json": b, "api/team": { mail: [], more: false }, ...fixtures() }, (w) => {
    for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, JSON.stringify(v));
    const si = w.setInterval.bind(w);
    w.setInterval = (f: any, ms: number) => si(f, ms === 5000 ? 100 : ms);   // the Team tab's poll
  });
  const w = r.window, d = w.document, wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  const { phone = false, wide = true } = media;
  w.matchMedia = (q: string) => ({ matches: /max-width:600px/.test(q) ? phone : /min-width:900px/.test(q) ? wide : false, addEventListener: () => {}, removeEventListener: () => {} });
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 200; k++) { const v = get(); if (v) return v; await wait(25); }
    throw new Error("timed out waiting for " + what);
  };
  const $ = (sel: string) => d.querySelector(sel) as any;
  const all = (sel: string) => [...d.querySelectorAll(sel)] as any[];
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const key = async (k: string, el: any = d.body) => { el.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); await wait(); };
  const shows = (text: string) => until(() => $(".chat-modal .chat-log")?.textContent.includes(text), text);
  const tabs = () => all('.chat-modal .chat-tabs [role="tab"]');
  const shownTab = () => tabs().find((x) => x.getAttribute("aria-selected") === "true").getAttribute("title");
  const column = () => all(".chat-modal .chat-side .chat-mi:not(.chat-start)");
  const toColumn = async (name: string) => { await click(column().find((x) => x.querySelector(".chat-swlabel").textContent === name)); };
  const squadChat = async (topic: string) => {
    const sec = await until(() => d.getElementById("squads") as any, "the Squads section");
    if (!sec.open) { sec.open = true; sec.dispatchEvent(new w.Event("toggle")); await wait(); }
    const trigger = await until(() => $(`button.squad-menu[aria-label="Actions for squad ${topic}"]`), "the row of " + topic);
    await click(await until(() => trigger.closest(".c-menu")!.querySelector("button.squad-chat") as any, "the 💬"));
    await shows(topic + " thinker says hi");
  };
  return { r, w, d, $, all, wait, until, click, key, shows, tabs, shownTab, column, toColumn, squadChat, close: () => w.happyDOM.close() };
}

test("full screen shows the squad column and the panel: units with PR links, other open PRs, documents; ⋯ sits in the title", async () => {
  const t = await open();
  try {
    await t.squadChat("alpha");
    expect(t.$(".chat-side")).toBeNull();   // the box has neither column
    expect(t.$(".chat-panel")).toBeNull();
    expect(t.$(".chat-modal .mhd .squad-menu")).toBeNull();
    await t.click(t.$(".chat-fullbtn"));
    expect(t.column().map((x) => x.querySelector(".chat-swlabel").textContent)).toEqual(["Studio", "alpha", "beta"]);
    expect(t.column().map((x) => x.getAttribute("aria-current"))).toEqual([null, "true", null]);
    expect(t.column()[1].querySelector(".msg-badge")).toBeNull();
    expect(t.all(".chat-panel .chat-utitle").map((x) => x.textContent)).toEqual(["U1: the first unit", "U2: the second unit"]);
    expect(t.all(".chat-panel .chat-unit .ust").map((x) => x.textContent)).toEqual(["dispatched", "planned"]);
    const tied = t.$(".chat-panel .chat-unit > a.prchip");
    expect(tied.textContent).toBe("#11");
    expect(tied.getAttribute("title")).toBe("PR #11 · green");
    expect(tied.getAttribute("href")).toBe("https://example.com/pr/11");
    expect(tied.getAttribute("target")).toBe("_blank");
    expect(t.all(".chat-panel .chat-otherprs a.prchip").map((x) => x.getAttribute("href"))).toEqual(["https://example.com/pr/12"]);
    expect(t.$(".chat-panel .docbox").textContent).toContain("alpha-plan.md");
    expect(t.$('.chat-modal .mhd .squad-menu').getAttribute("aria-label")).toBe("Actions for squad alpha");
    await t.click(t.$(".chat-panel .docbox .plan"));
    expect(t.$(".doc-modal").textContent).toContain("The alpha plan");
    await t.key("Escape");
    expect(t.$(".doc-modal")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
  } finally { await t.close(); }
});

// ChatTeam and ChatSquadPanel are siblings: with one key for both, React left a Team panel behind on every visit.
test("full screen with the side panel: leaving Team leaves nothing of it drawn or polling, also after a squad switch", async () => {
  const t = await open();
  try {
    await t.squadChat("alpha");
    await t.click(t.$(".chat-fullbtn"));
    const asked = () => t.r.urls.filter((u) => u.includes("api/team")).length;
    const count = (sel: string) => t.all(sel).length;
    const visit = async () => {
      const n = asked();
      await t.click(t.$("#chat-tab-team"));
      await t.until(() => asked() > n, "the Team poll");
      expect([count(".chat-team"), count(".chat-panel")]).toEqual([1, 1]);
    };
    const gone = async () => {
      expect([count(".chat-team"), count(".chat-panel")]).toEqual([0, 1]);
      await t.wait(150);
      const n = asked();
      await t.wait(450);
      expect(asked()).toBe(n);
    };
    for (let k = 0; k < 3; k++) {
      await visit();
      await t.click(t.tabs().find((x) => x.getAttribute("title") === "thinker"));
      await gone();
    }
    await visit();
    await t.toColumn("beta");
    await t.shows("beta");
    await gone();
  } finally { await t.close(); }
}, 30_000);

test("a Builder's tab drops the unit's own slug and every backtick from its title", async () => {
  const slug = "u4-gateway-approval-mode-section";
  const cases: [any, string][] = [
    [{ slug, title: "[PRD-1] `" + slug + "` gateway uses the shared section" }, "U4 gateway uses"],
    [{ slug, title: "U4: `" + slug + "`" }, "U4"],
    [{ slug: "carry-on", title: "`carry-on`" }, "carry-on"],
    [{ slug, title: "`board.json` keeps its shape" }, "U4 board.json keeps"],
  ];
  for (const [u, label] of cases) {
    const builder = member("builder", "wt-ab", { label: "builder-" + u.slug });
    const s = squad("alpha", [ALPHA.members[0], ALPHA.members[1], builder], { units: [{ ...u, state: "dispatched", deps: [], builder_wt: "wt-ab" }] });
    const t = await open({}, {}, { squads: [s, BETA] });
    try {
      await t.squadChat("alpha");
      await t.click(t.$(".chat-fullbtn"));
      const tab = await t.until(() => t.tabs().find((x) => x.getAttribute("title") === "builder-u1"), "the Builder's tab");
      expect(tab.querySelector(".chat-swlabel").textContent).toBe(label);
    } finally { await t.close(); }
  }
}, 40_000);

test("the title keeps the squad's actions by its name and the view buttons after the spacer", async () => {
  const t = await open();
  try {
    await t.squadChat("alpha");
    const order = () => t.all(".chat-modal .mhd :is(.chat-swlabel, .chat-askbtn, .squad-menu, .sp, .chat-panelbtn, .chat-fullbtn, .mclose)")
      .filter((x) => !x.closest('[role="menu"]'))
      .map((x) => ["chat-swlabel", "chat-askbtn", "squad-menu", "sp", "chat-panelbtn", "chat-fullbtn", "mclose"].find((c) => x.classList.contains(c)));
    expect(order()).toEqual(["chat-swlabel", "sp", "chat-fullbtn", "mclose"]);   // windowed: no Ask
    await t.click(t.$(".chat-fullbtn"));
    expect(order()).toEqual(["chat-swlabel", "chat-askbtn", "squad-menu", "sp", "chat-panelbtn", "chat-fullbtn", "mclose"]);
    expect(t.$(".chat-modal .mhd").textContent).not.toMatch(/claude|codex|muse/);   // no agent name in the title
    expect(t.$(".chat-modal .mhd .squad-ask")).toBeNull();   // one Ask: the title's button, none in the chat's ⋯
    expect(t.$(".row.squad .c-menu .squad-ask")).not.toBeNull();   // the board row's ⋯ keeps it
    await t.click(t.tabs()[0]);   // the Overview: the same pieces; only ◨ goes, as it has no panel to fold
    expect(order()).toEqual(["chat-swlabel", "chat-askbtn", "squad-menu", "sp", "chat-fullbtn", "mclose"]);
    expect(t.$(".chat-modal .mhd .chat-swlabel").getAttribute("title")).toBe("alpha");
    const css = readFileSync(join(root, "web/board.html"), "utf8");
    expect(css).toContain(".chat-swlabel{min-width:0;overflow:hidden;text-overflow:ellipsis;");
    expect(css).toContain(".chat-acts{display:flex;flex:none;");
    expect(css).toContain(".mbox.chat>.mhd>.btn,.chat-askbtn{flex:none}");
  } finally { await t.close(); }
});

test("the panel lists open units as the board does; show N finished lists all by number, the box last", async () => {
  const unit = (slug: string, plan_unit: string | null, state: string, num: number, status = "merged", title = "title of " + slug) =>
    ({ slug, plan_unit, plan: plan_unit && "a-plan.md", title, state, deps: [], pr: pr(num, status) });
  const kept = ALPHA.units;
  ALPHA.units = [unit("e1-escrow-contracts", null, "done", 25), unit("loose", null, "done", 26), unit("ten", "U10", "done", 20),
    unit("u12b-api-admin-settings", null, "dispatched", 21, "green", "u12b api admin settings"), unit("dropped", "U1", "cancelled", 22, "closed"),
    unit("two", "U2", "done", 23, "green"), unit("u13-next", "U13", "done", 24), unit("twelve", "U12", "done", 27)] as any;
  const t = await open({}, { "chat:full": true });
  const done = "units-done:fixture/alpha";
  const rows = () => t.all(".chat-panel .chat-unit");
  const nums = () => rows().map((x) => x.querySelector(".chat-unum").textContent);
  try {
    await t.squadChat("alpha");
    expect(t.$(".chat-units h3").textContent).toBe("Units · 6 of 7 merged show 6 finished");
    expect(nums()).toEqual(["U2", "U12b"]);
    expect(rows()[1].querySelector(".chat-utitle").textContent).toBe("api admin settings");
    expect(rows()[1].querySelector(".chat-ubtn").getAttribute("title")).toBe("u12b api admin settings · u12b-api-admin-settings");
    expect(rows().map((x) => x.querySelector(":scope > a.prchip").getAttribute("href"))).toEqual([23, 21].map((n) => "https://example.com/pr/" + n));
    expect(rows().map((x) => x.querySelector(":scope > a.prchip").getAttribute("target"))).toEqual(["_blank", "_blank"]);
    expect(t.$(".chat-ubtn a")).toBeNull();
    expect(t.$(".chat-cancelled")).toBeNull();
    const boxes = t.all(".chat-panel > *").map((x) => x.className);
    const at = (c: string) => boxes.findIndex((x) => x.split(" ").includes(c));
    expect(at("chat-units")).toBeGreaterThan(at("chat-mailbox"));
    expect(at("chat-units")).toBeGreaterThan(at("docbox"));
    expect(at("chat-onboard")).toBe(at("chat-units") + 1);
    await t.click(t.$(".chat-units .gtog"));
    expect(t.$(".chat-units .gtog").textContent).toBe("hide 6 finished");
    expect(nums()).toEqual(["U1", "U2", "U10", "U12", "U12b", "U13", "E1", ""]);
    expect(rows().map((x) => x.classList.contains("fin"))).toEqual([true, false, true, true, false, true, true, true]);
    expect(t.w.localStorage.getItem(done)).toBe("true");
    await t.click(t.$(".chat-panel .chat-unit > a.prchip"));
    expect(t.$(".chat-over")).toBeNull();
    await t.click(rows()[4].querySelector(".chat-ubtn"));
    expect(t.$(".chat-over .modal").textContent).toContain("u12b api admin settings");
  } finally { await t.close(); }
  const again = await open({}, { "chat:full": true, [done]: true });
  try {
    await again.squadChat("alpha");
    expect(again.$(".chat-units .gtog").textContent).toBe("hide 6 finished");
    expect(again.all(".chat-panel .chat-unit").length).toBe(8);
  } finally { await again.close(); }
  ALPHA.units = [unit("u1-gone", "U1", "done", 30)] as any;
  const none = await open({}, { "chat:full": true });
  try {
    await none.squadChat("alpha");
    expect(none.$(".chat-units .mut").textContent).toBe("all 1 units finished");
  } finally { ALPHA.units = kept; await none.close(); }
});

test("a panel row drops leading ticket tags; the tooltip keeps them, and a title that is only a tag stays", async () => {
  const unit = (n: number, title: string) => ({ slug: "u" + n + "-x", title, state: "planned", deps: [] });
  const kept = ALPHA.units;
  ALPHA.units = [unit(1, "[PRD-26617] Demo seed XvP step"), unit(2, "[PRD-1]"), unit(3, "U3 [PRD-2] [AB2-3] two tags"), unit(4, "keep [PRD-4] inside"),
    unit(5, "[prd-12] lower"), unit(6, "[12] bare number"), unit(7, "[#12] hash number"), unit(8, "[A_B-3][#4] both"), unit(9, "[12] [#12]"), unit(10, "[wip] a word")] as any;
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    expect(t.all(".chat-panel .chat-utitle").map((x) => x.textContent)).toEqual(["Demo seed XvP step", "[PRD-1]", "two tags", "keep [PRD-4] inside",
      "lower", "bare number", "hash number", "both", "[12] [#12]", "[wip] a word"]);
    expect(t.all(".chat-panel .chat-ubtn")[0].getAttribute("title")).toBe("[PRD-26617] Demo seed XvP step · u1-x");
  } finally { ALPHA.units = kept; await t.close(); }
});

test("show finished is shared live between the board's Work units box and the panel", async () => {
  const kept = ALPHA.units;
  ALPHA.units = [{ slug: "u1-gone", title: "gone", state: "done", deps: [] }, { slug: "u2-open", title: "open", state: "planned", deps: [] }] as any;
  const t = await open({}, { "chat:full": true });
  const board = () => t.all(".box.units .unit-open").map((x) => x.textContent);
  try {
    await t.squadChat("alpha");
    await t.click(t.$(".chat-panel .chat-onboard"));   // expands the squad on the board
    await t.until(() => t.$(".box.units"), "the board's Work units box");
    await t.squadChat("alpha");
    expect(board()).toEqual(["u2-open"]);
    await t.click(t.$(".chat-units .gtog"));
    expect(board()).toEqual(["u1-gone", "u2-open"]);
    await t.click(t.$(".box.units .gtog"));
    expect(t.all(".chat-panel .chat-unit").length).toBe(1);
    expect(t.$(".chat-units .gtog").textContent).toBe("show 1 finished");
    expect(t.w.localStorage.getItem("units-done:fixture/alpha")).toBe("false");
  } finally { ALPHA.units = kept; await t.close(); }
});

test("a unit opens its view over the chat; Esc and ✕ return to the chat; its Chat with Builder moves the chat", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    await t.click(t.$(".chat-panel .chat-ubtn"));
    expect(t.$(".chat-over .modal").textContent).toContain("U1: the first unit");
    await t.key("Escape");
    expect(t.$(".chat-over")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.click(t.$(".chat-panel .chat-ubtn"));
    await t.click(t.$(".chat-over .mclose"));
    expect(t.$(".chat-over")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.click(t.$(".chat-panel .chat-ubtn"));
    await t.click(t.$(".chat-over .ud-chat"));
    await t.shows("alpha builder-u1 says hi");
    expect(t.$(".chat-over")).toBeNull();
    expect(t.shownTab()).toContain("builder-u1");
    expect(t.all(".chat-modal").length).toBe(1);
  } finally { await t.close(); }
});

test("Esc with the title's ⋯ menu open closes only the menu; the column swaps chat and panel; the Studio has no panel", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    const trigger = t.$(".chat-modal .mhd .squad-menu");
    await t.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await t.key("Escape");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.toColumn("beta");
    await t.shows("beta thinker says hi");
    expect(t.$(".chat-panel").getAttribute("aria-label")).toBe("Squad beta");
    expect(t.$(".chat-panel").textContent).toContain("No units yet");
    expect(t.$(".chat-modal .mhd .squad-menu").getAttribute("aria-label")).toBe("Actions for squad beta");
    await t.toColumn("Studio");
    await t.shows("studio says hi");
    expect(t.column().length).toBe(3);
    expect(t.$(".chat-panel")).toBeNull();
    expect(t.$(".chat-panelbtn")).toBeNull();
    expect(t.$(".chat-modal .mhd .squad-menu")).toBeNull();
    await t.key("Escape");
    expect(t.$(".chat-modal")).toBeNull();
  } finally { await t.close(); }
});

test("the panel's fold is kept in chat:panel; Open on board closes the chat; below 900 px there is neither column", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    const fold = t.$(".chat-panelbtn");
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    await t.click(fold);
    expect(t.$(".chat-panel")).toBeNull();
    expect(t.$(".chat-side")).not.toBeNull();
    expect(t.w.localStorage.getItem("chat:panel")).toBe("false");
    await t.click(t.$(".chat-modal .mclose"));
    await t.squadChat("alpha");
    expect(t.$(".chat-panel")).toBeNull();
    await t.click(t.$(".chat-panelbtn"));
    await t.click(t.$(".chat-panel .chat-onboard"));
    expect(t.$(".chat-modal")).toBeNull();
    expect(t.$('[id="sq-fixture/alpha"]')).not.toBeNull();
  } finally { await t.close(); }
  const n = await open({ wide: false }, { "chat:full": true });
  try {
    await n.squadChat("alpha");
    expect(n.$(".chat-side")).toBeNull();
    expect(n.$(".chat-panel")).toBeNull();
    expect(n.$(".chat-panelbtn")).toBeNull();
    expect(n.$(".chat-modal .mhd .squad-menu")).not.toBeNull();   // the ⋯ menu stays above 600 px
  } finally { await n.close(); }
});

test("a Mail row opens that member's inbox over the chat, with no mail number in the chat; Esc closes only the inbox", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    const inbox = "api/messages?project=fixture&topic=alpha&wt=wt-ab";
    const rows = await t.until(() => { const l = t.all(".chat-panel .chat-mailrow"); return l.length ? l : null; }, "the Mail rows");
    expect(rows.map((x) => x.querySelector(".chat-swlabel").textContent)).toEqual(["builder-u1"]);
    expect(t.$(".chat-modal .msg-badge")).toBeNull();
    await t.click(rows[0]);
    await t.until(() => t.r.urls.some((u) => u.startsWith(inbox)), "the inbox request");
    expect(t.$(".chat-over .mhd").textContent).toContain("builder-u1");
    expect(t.shownTab()).toBe("thinker");
    await t.key("Enter", t.$(".chat-in"));
    await t.key("Escape");
    expect(t.$(".chat-over")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.click(rows[0]);
    await t.click(t.$(".chat-over .modal"));   // a click outside
    expect(t.$(".chat-over")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.toColumn("beta");
    await t.shows("beta thinker says hi");
    expect(t.$(".chat-mailbox").textContent).toContain("No open mail");
  } finally { await t.close(); }
});

test("on a phone the chat shows no mail number", async () => {
  const t = await open({ phone: true, wide: false });
  try {
    await t.squadChat("alpha");
    await t.until(() => t.$(".chat-tab"), "the tabs");
    expect(t.$(".chat-modal .msg-badge")).toBeNull();
    expect(t.$(".chat-side")).toBeNull();
    expect(t.$(".chat-modal .mhd .squad-menu")).toBeNull();
  } finally { await t.close(); }
});

const card = (squad: string, slug: string, stage: string, over: any = {}) => ({ key: "fixture/" + squad + "/" + slug, project: "fixture", squad, slug, stage, at: now - 60, ...over });
const FLOW = { cards: [card("alpha", "u1-first", "building"), card("beta", "u9-other", "building")], merged: [card("alpha", "u0-landed", "merged", { merged: true, took_s: 60 }), card("beta", "u8-theirs", "merged", { merged: true, took_s: 60 })],
  counts: { queued: 0, building: 2, pr_open: 0, merging: 0, stuck: 0, needs_you: 0, merged_today: 2, open_prs: 0 }, per_day: [], typical_s: {} };

test("full screen, a squad's first tab is Overview: its Flow and squad page in place of the chat, the panel and its button", async () => {
  const t = await open({}, { "chat:full": true }, { flow: FLOW });
  const slugs = () => t.all(".chat-ov .fcard .tn").map((x) => x.textContent);
  const titles = () => t.tabs().map((x) => x.getAttribute("title"));
  try {
    await t.squadChat("alpha");
    expect(titles()).toEqual(["Overview", "Mail between the agents", "lead", "thinker", "builder-u1"]);
    expect(t.shownTab()).toBe("thinker");
    await t.click(t.tabs()[0]);
    expect(t.shownTab()).toBe("Overview");
    expect(slugs().sort()).toEqual(["u0-landed", "u1-first"]);
    expect(t.all(".chat-ov .flow-sec .fchip").map((x) => x.textContent)).not.toContain("All squads");
    expect(t.$(".chat-ov .mchart")).toBeNull();
    expect(t.$(".chat-ov .detail .box.units")).toBeNull();
    expect(t.$(".chat-ov .detail .docbox").textContent).toContain("alpha-plan.md");
    for (const gone of [".chat-panel", ".chat-panelbtn", ".chat-log", ".chat-modal .qfoot"]) expect(t.$(gone)).toBeNull();
    expect(t.w.localStorage.getItem("chat:panel")).toBeNull();
    await t.click(t.all(".chat-ov .fcard").find((x) => x.textContent.includes("u1-first")));
    expect(t.$(".chat-over .modal").textContent).toContain("U1: the first unit");
    await t.key("Escape");
    expect(t.shownTab()).toBe("Overview");
    await t.click(t.all(".chat-ov .fcard").find((x) => x.textContent.includes("u0-landed")));   // no longer a unit of the squad
    expect(t.$(".chat-over .modal").textContent).toContain("u0-landed");
    await t.key("Escape");
    expect(t.$(".chat-over")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.click(t.tabs()[3]);   // the member the Overview was opened on
    await t.shows("alpha thinker says hi");
    expect(t.shownTab()).toBe("thinker");
    expect(t.$(".chat-panel")).not.toBeNull();
    expect(t.$(".chat-panelbtn")).not.toBeNull();
    expect(t.$(".chat-ov")).toBeNull();
    await t.key("ArrowLeft", t.tabs()[3]);
    await t.key("ArrowLeft", t.tabs()[2]);
    await t.key("ArrowLeft", t.tabs()[1]);
    expect(t.d.activeElement).toBe(t.tabs()[0]);   // the arrow keys reach it; Enter or a click selects, as for a member
    await t.click(t.tabs()[0]);
    expect(t.shownTab()).toBe("Overview");
    await t.click(t.tabs()[2]);   // the lead
    await t.shows("alpha lead says hi");
    await t.click(t.tabs()[0]);
    await t.toColumn("beta");   // from the Overview: lands on the member as a switch does from the chat (here the lead)
    await t.shows("beta lead says hi");
    expect(t.shownTab()).toBe("lead");
    expect(t.$(".chat-ov")).toBeNull();
    await t.toColumn("Studio");
    await t.shows("studio says hi");
    expect(titles()).not.toContain("Overview");
  } finally { await t.close(); }
});

test("a one-member squad has the Overview tab full screen; the windowed chat has none", async () => {
  const kept = BETA.members;
  const t = await open({}, {});
  try {
    await t.squadChat("alpha");
    expect(t.tabs().map((x) => x.getAttribute("title"))).not.toContain("Overview");
    await t.click(t.$(".chat-fullbtn"));
    expect(t.tabs()[0].getAttribute("title")).toBe("Overview");
    await t.click(t.tabs()[0]);
    await t.click(t.$(".chat-fullbtn"));   // back to the window: the chat again
    expect(t.$(".chat-ov")).toBeNull();
    expect(t.$(".chat-log")).not.toBeNull();
  } finally { await t.close(); }
  BETA.members = [member("thinker", "wt-bt")];
  const one = await open({}, { "chat:full": true });
  try {
    await one.squadChat("beta");
    expect(one.tabs().map((x) => x.getAttribute("title"))).toEqual(["Overview", "Mail between the agents", "thinker"]);
  } finally { BETA.members = kept; await one.close(); }
});

test("a window the Overview opens lies over the chat, and Esc closes only that window", async () => {
  const asked = { id: "q1", text: "Which of the two?", since: now - 60 };
  const waiting = { ...ALPHA, questions: [asked], waiting_on_you: [asked] };
  const t = await open({}, { "chat:full": true }, { squads: [waiting, BETA], needs_you: [{ ...asked, label: "fixture", project: "fixture", squad: "alpha", kind: "question", question: asked.text, choices: [] }] });
  try {
    await t.squadChat("alpha");
    await t.click(t.tabs()[0]);
    await t.click(await t.until(() => t.$(".chat-ov .detail .qrow, .chat-ov .detail .box [role=button]"), "the question's row"));
    const over = await t.until(() => t.$(".modal.lifted"), "the answer overlay");
    expect(over.textContent).toContain("Which of the two?");
    await t.key("Escape");
    expect(t.$(".modal.lifted")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    t.w.location.hash = "#questions?project=fixture&squad=alpha";
    await t.wait(80);
    expect(t.$("#questions").className).toContain("lifted");
    await t.key("Escape");
    expect(t.$("#questions")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.key("Escape");
    expect(t.$(".chat-modal")).toBeNull();
  } finally { await t.close(); }
});

test("from the Overview: Settings and the event log close the chat; Esc closes only a window on the squad page; Start… lies over the chat", async () => {
  const proposed = { ...ALPHA, proposals: [{ id: "p1", topic: "next-thing", from: "lead", framing: "do the next thing", repo_ok: true }] };
  const over = { squads: [proposed, BETA] };
  const inOverview = async () => {
    const t = await open({}, { "chat:full": true }, over);
    await t.squadChat("alpha");
    await t.click(t.tabs()[0]);
    return t;
  };
  const t = await inOverview();
  try {
    await t.click(t.$(".chat-ov .prop-dismiss"));
    expect(t.$(".chat-ov .modal")).not.toBeNull();
    await t.key("Escape");
    expect(t.$(".chat-ov")).not.toBeNull();
    if (t.$(".chat-ov .modal")) await t.click(t.$(".chat-ov .modal .mclose"));
    await t.click(t.$(".chat-ov .prop-start"));
    expect(t.$(".modal.startsq").className).toContain("lifted");
    await t.key("Escape", t.$(".modal.startsq textarea"));
    expect(t.$(".chat-modal")).not.toBeNull();
    t.w.dispatchEvent(new t.w.CustomEvent("ds-evlog", { detail: {} }));
    await t.wait();
    expect(t.$(".chat-modal")).toBeNull();
  } finally { await t.close(); }
  const s = await inOverview();
  try {
    s.w.location.hash = "#settings";
    await s.wait(80);
    expect(s.$(".chat-modal")).toBeNull();
  } finally { await s.close(); }
});

test("a window left under the chat stays under it when the Overview opens another", async () => {
  const asked = { id: "q1", text: "Which of the two?", since: now - 60 };
  const waiting = { ...ALPHA, questions: [asked] };
  const t = await open({}, { "chat:full": true }, { squads: [waiting, BETA], needs_you: [{ ...asked, label: "fixture", project: "fixture", squad: "alpha", kind: "question", question: asked.text, choices: [], chat_wt: "wt-al" }] });
  try {
    await t.squadChat("alpha");
    await t.click(t.tabs()[0]);
    await t.click(await t.until(() => t.$(".chat-ov .detail .qrow"), "the question's row"));
    const chatWith = await t.until(() => t.all(".modal.lifted button").find((b) => b.textContent.startsWith("Chat with")), "Chat with");
    await t.click(chatWith);   // a new chat: the overlay stays, now under it
    await t.until(() => !t.$(".modal.lifted"), "the overlay under the chat");
    await t.until(() => t.tabs().length, "the new chat's tabs");
    await t.click(t.tabs()[0]);
    t.w.location.hash = "#questions?project=fixture&squad=alpha";
    await t.wait(80);
    expect(t.all(".modal.lifted").map((x) => x.id)).toEqual(["questions"]);
  } finally { await t.close(); }
});

test("a reply is not marked seen on the Overview, and is at once on the way back, where the draft keeps its height", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    const seen = () => t.w.localStorage.getItem("b:chat-seen:fixture/wt-at");
    await t.click(t.tabs()[0]);
    t.w.localStorage.clear();
    await t.wait(3300);   // one poll, which only sets the crew's starting marks
    expect(seen()).toBe("0");
    await t.click(t.tabs()[3]);
    expect(Number(seen())).toBe(now - 5);
    expect(t.$(".chat-in").style.height).not.toBe("");
  } finally { await t.close(); }
}, 15000);

test("the squad column is 240 px, keeps long names whole, and its edge resizes it; the width is remembered", async () => {
  const long = "chat-mode-squad-switching-fullscreen";
  const squads = [ALPHA, squad(long, [member("lead", "wt-ll"), member("thinker", "wt-lt")])];
  const t = await open({}, { "chat:full": true }, { squads });
  const width = (x: typeof t) => x.$(".mbox.chat.view").style.getPropertyValue("--chat-side");
  const stored = () => t.w.localStorage.getItem("chat:side-w");
  const point = async (type: string, clientX: number) => { t.$(".chat-sizer").dispatchEvent(new t.w.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX })); await t.wait(); };
  try {
    await t.squadChat("alpha");
    const sizer = t.$(".chat-sizer");
    expect([sizer.getAttribute("role"), sizer.getAttribute("aria-orientation"), sizer.getAttribute("aria-valuenow")]).toEqual(["separator", "vertical", "240"]);
    expect(width(t)).toBe("240px");
    const css = readFileSync(join(root, "web/board.html"), "utf8");
    expect(css).toContain(".mbox.chat.view{--chat-side:240px;display:grid;grid-template-columns:var(--chat-side) minmax(0,1fr);");
    expect(css).toContain(".mbox.chat.view.with-panel{grid-template-columns:var(--chat-side) minmax(0,1fr) 280px}");
    expect(css).toMatch(/\.chat-side \.chat-mi>\.chat-swlabel\{[^}]*-webkit-line-clamp:2;white-space:normal;overflow-wrap:anywhere/);
    const item = t.column().find((x) => x.getAttribute("title") === long);
    expect(item.querySelector(".chat-swlabel").textContent).toBe(long);
    await point("pointermove", 900);   // no drag under way
    expect(width(t)).toBe("240px");
    await point("pointerdown", 240);
    await point("pointermove", 320);
    expect(width(t)).toBe("320px");
    await point("pointermove", 900);
    expect(width(t)).toBe("400px");
    await point("pointermove", 10);
    expect(width(t)).toBe("160px");
    await point("pointermove", 320);
    await point("pointerup", 320);
    await point("pointermove", 200);
    expect([width(t), stored(), t.$(".chat-sizer").getAttribute("aria-valuenow")]).toEqual(["320px", "320", "320"]);
    await t.key("ArrowRight", t.$(".chat-sizer"));
    expect([width(t), stored()]).toEqual(["336px", "336"]);
    await t.key("ArrowLeft", t.$(".chat-sizer"));
    expect(width(t)).toBe("320px");
    await t.click(t.$(".chat-fullbtn"));   // the box has neither the handle nor a width of its own
    expect(t.$(".chat-sizer")).toBeNull();
    expect(t.$(".mbox.chat").style.getPropertyValue("--chat-side")).toBe("");
  } finally { await t.close(); }
  const again = await open({}, { "chat:full": true, "chat:side-w": 320 });
  try {
    await again.squadChat("alpha");
    expect(width(again)).toBe("320px");
    again.$(".chat-sizer").dispatchEvent(new again.w.MouseEvent("dblclick", { bubbles: true }));
    await again.wait();
    expect([width(again), again.w.localStorage.getItem("chat:side-w")]).toEqual(["240px", "240"]);
  } finally { await again.close(); }
  for (const [value, shown] of [[9000, "400px"], ["wide", "240px"]] as const) {
    const odd = await open({}, { "chat:full": true, "chat:side-w": value });
    try {
      await odd.squadChat("alpha");
      expect(width(odd)).toBe(shown);
    } finally { await odd.close(); }
  }
  for (const media of [{ phone: true, wide: false }, { wide: false }]) {
    const narrow = await open(media, { "chat:full": true });
    try {
      await narrow.squadChat("alpha");
      expect(narrow.$(".chat-sizer")).toBeNull();
    } finally { await narrow.close(); }
  }
});

test("the Overview adds its listeners once; All on Questions lifts the page after re-renders and a tab switch", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    const added: string[] = [], add = t.w.addEventListener;
    t.w.addEventListener = function (this: any, type: string, fn: any, o?: any) {
      if (type === "ds-evlog" || type === "hashchange") added.push(type);
      return add.call(this, type, fn, o);
    };
    // A board data update: a stream event makes the page poll (after 300 ms), and board.json is a new object.
    const fetched = t.w.fetch;
    let polls = 0;
    t.w.fetch = async (u: string, o: any) => String(u).startsWith("board.json")
      ? { ok: true, status: 200, json: async () => ({ ...board(), generated_at: now + ++polls }) } : fetched(u, o);
    const redraw = async () => {
      const before = polls;
      t.w.__streams[0].onmessage({ data: '{"kind":"zz"}' });
      await t.until(() => polls > before, "the board poll");
      await t.wait(80);
    };
    await t.click(t.tabs()[0]);
    await redraw();
    await t.click(t.tabs()[2]);
    await t.click(t.tabs()[0]);
    added.length = 0;
    await redraw();
    await redraw();
    const box = await t.until(() => t.$(".chat-ov .detail details.sqq"), "the Questions you asked box");
    box.open = true; box.dispatchEvent(new t.w.Event("toggle"));
    await t.wait();
    expect(added).toEqual([]);
    await t.click(await t.until(() => t.$(".chat-ov .sqq-all"), "All on Questions"));
    await t.wait(80);
    expect(t.$("#questions").className).toContain("lifted");
    expect(t.$(".chat-modal .chat-ov")).not.toBeNull();
    await t.key("Escape");
    expect(t.$("#questions")).toBeNull();
    expect(t.$(".chat-modal .chat-ov")).not.toBeNull();
  } finally { await t.close(); }
});

test("an Overview that mounts on a #questions hash lifts the Questions page; #settings then closes the chat", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    t.w.location.hash = "#questions?project=fixture&squad=alpha";   // set on the member tab: the page opens under the chat
    await t.wait(80);
    expect(t.$("#questions").className).not.toContain("lifted");
    await t.click(t.tabs()[0]);
    expect(t.$("#questions").className).toContain("lifted");
    await t.key("Escape");
    expect(t.$(".chat-modal .chat-ov")).not.toBeNull();
    t.w.location.hash = "#settings";
    await t.wait(80);
    expect(t.$(".chat-modal")).toBeNull();
  } finally { await t.close(); }
});

test("a leftover #settings hash does not close the chat when the Overview mounts", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    t.w.history.replaceState(null, "", "#settings");
    await t.wait(80);   // happy-dom fires hashchange for replaceState: let it pass on the member tab
    await t.click(t.tabs()[0]);
    expect(t.$(".chat-modal .chat-ov")).not.toBeNull();
  } finally { await t.close(); }
});

test("the brake banner wraps and its Settings button does not shrink", () => {
  const css = readFileSync(join(root, "web/board.html"), "utf8");
  expect(css).toMatch(/\.fbrake\{[^}]*flex-wrap:wrap/);
  expect(css).toContain(".fbrake>span{min-width:0;overflow-wrap:anywhere}.fbrake>button{flex:none}");
});

test("+ Start squad opens the Start squad dialog over the chat, from the squad column and from the switch menu (also on a phone)", async () => {
  const dialog = async (t: Awaited<ReturnType<typeof open>>, button: () => any) => {
    await t.click(button());
    const d = await t.until(() => t.$(".modal.startsq"), "the Start squad dialog");
    expect(d.className).toContain("lifted");
    expect(t.$(".chat-sqmenu")).toBeNull();
    await t.key("Escape");   // outside the dialog: the chat under it stays
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.key("Escape", t.$(".modal.startsq textarea"));
    expect(t.$(".modal.startsq")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
  };
  const full = await open({}, { "chat:full": true });
  try {
    await full.squadChat("alpha");
    expect(full.$(".chat-side .chat-sqhd").textContent).toBe("Squads+ Start squad");
    expect(full.all(".chat-side .chat-sqhd button.chat-start").length).toBe(1);
    await dialog(full, () => full.$(".chat-side .chat-start"));
    expect(full.all(".chat-modal .chat-sqbtn").length).toBe(0);   // full screen: a plain title, the column switches
    await full.click(full.$(".chat-fullbtn"));
    await full.click(full.$(".chat-sqbtn"));
    expect(full.$(".chat-sqmenu").lastElementChild.textContent).toBe("+ Start squad");
    await dialog(full, () => full.$(".chat-sqmenu .chat-start"));
    await full.shows("alpha thinker says hi");
    await full.key("Escape");
    expect(full.$(".chat-modal")).toBeNull();
  } finally { await full.close(); }
  const phone = await open({ phone: true, wide: false });
  try {
    await phone.squadChat("alpha");
    await phone.click(phone.$(".chat-sqbtn"));
    await dialog(phone, () => phone.$(".chat-sqmenu .chat-start"));
  } finally { await phone.close(); }
});

test("Ask opens Questions for the shown squad over the chat with the shown member picked; a sent question reloads the list", async () => {
  const t = await open({}, { "chat:full": true }, { projects: [{ label: "fixture" }] });
  try {
    await t.squadChat("alpha");
    const sent: any[] = [], asked: string[] = [], real = t.w.fetch;
    t.w.fetch = async (u: string, o: any) => {
      if (String(u).startsWith("api/asked?")) asked.push(String(u));
      if (u !== "api/ask") return real(u, o);
      sent.push(JSON.parse(o.body));
      return { ok: true, status: 202, json: async () => ({ id: 7 }) };
    };
    await t.click(t.tabs()[4]);   // the builder
    await t.shows("alpha builder-u1 says hi");
    await t.click(t.$(".chat-askbtn"));
    const q = await t.until(() => t.$("#questions"), "the Questions page");
    expect(q.className).toContain("lifted");
    expect(t.$("#questions .ask-fixed").textContent).toBe("alpha");
    expect(t.$("#questions .ask-member").value).toBe("builder");
    expect(t.$(".qf-squad").value).toBe("alpha");
    const box = t.$("#questions .ask-in"), before = asked.length;
    Object.getOwnPropertyDescriptor(t.w.HTMLTextAreaElement.prototype, "value")!.set!.call(box, "why red?");
    box.dispatchEvent(new t.w.Event("input", { bubbles: true }));
    await t.wait();
    await t.click(t.$("#questions .ask-send"));
    expect(sent).toEqual([{ project: "fixture", squad: "alpha", role: "builder", text: "why red?" }]);
    expect(asked.slice(before).some((u) => u.includes("squad=alpha") && !u.includes("state="))).toBe(true);
    await t.key("Escape");
    expect(t.$("#questions")).toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
    await t.click(t.tabs()[0]);   // on the Overview, Ask goes to the Thinker
    await t.click(t.$(".chat-askbtn"));
    await t.until(() => t.$("#questions"), "the Questions page from the Overview");
    expect(t.$("#questions .ask-member").value).toBe("thinker");
    await t.key("Escape");
    await t.toColumn("Studio");
    await t.shows("studio says hi");
    expect(t.all(".chat-modal .chat-askbtn").length).toBe(1);
    expect(t.$(".chat-askbtn").getAttribute("title")).toBe("Ask the Studio a question, and read the answers");
    await t.click(t.$(".chat-askbtn"));
    const studio = await t.until(() => t.$("#questions"), "the Questions page on the Studio");
    expect(studio.className).toContain("lifted");
    expect(t.$("#questions .ask-fixed").textContent).toBe("Studio");
    expect(t.$(".qf-squad").value).toBe("_studio");
    const q2 = t.$("#questions .ask-in");
    Object.getOwnPropertyDescriptor(t.w.HTMLTextAreaElement.prototype, "value")!.set!.call(q2, "all well?");
    q2.dispatchEvent(new t.w.Event("input", { bubbles: true }));
    await t.wait();
    await t.click(t.$("#questions .ask-send"));
    expect(sent.at(-1)).toEqual({ project: "fixture", squad: "_studio", role: "studio", text: "all well?" });
    await t.key("Escape");
    expect(t.all("#questions").length).toBe(0);
    expect(t.all(".chat-modal").length).toBe(1);
  } finally { await t.close(); }
});

test("on the Overview of a squad with no Thinker, Ask goes to the Lead", async () => {
  const solo = squad("alpha", [member("builder", "wt-ab", { label: "builder-u1" }), member("lead", "wt-al")]);
  const t = await open({}, { "chat:full": true }, { squads: [solo, BETA] });
  try {
    const sec = await t.until(() => t.d.getElementById("squads") as any, "the Squads section");
    if (!sec.open) { sec.open = true; sec.dispatchEvent(new t.w.Event("toggle")); await t.wait(); }
    await t.click(await t.until(() => t.$('.row.squad button.squad-chat'), "the 💬"));
    await t.click(await t.until(() => t.tabs()[0], "the Overview tab"));
    await t.click(t.$(".chat-askbtn"));
    await t.until(() => t.$("#questions"), "the Questions page");
    expect(t.$("#questions .ask-member").value).toBe("lead");
  } finally { await t.close(); }
});

test("Ask shows full screen and on a phone, not in the windowed chat on a computer", async () => {
  for (const [media, full, has] of [[{}, false, false], [{}, true, true], [{ phone: true, wide: false }, false, true]] as const) {
    const t = await open(media, { "chat:full": full });
    try {
      await t.squadChat("alpha");
      expect(!!t.$(".chat-modal .chat-askbtn")).toBe(has);
    } finally { await t.close(); }
  }
});

test("Ask badges the shown squad's unseen answers until they are seen; the panel button is a ◨ toggle", async () => {
  const t = await open();
  try {
    const real = t.w.fetch;
    let unseen = [{ id: 1 }];
    t.w.fetch = async (u: string, o: any) => String(u).startsWith("api/asked?") && String(u).includes("squad=alpha")
      ? { ok: true, status: 200, json: async () => ({ asked: unseen }) } : real(u, o);
    await t.squadChat("alpha");
    await t.click(t.$(".chat-fullbtn"));
    await t.until(() => t.$(".chat-askbtn .msg-badge")?.textContent === "1", "the badge");
    unseen = [];
    t.w.__streams[0].onmessage({ data: '{"kind":"asked_cleared","project":"fixture"}' });
    await t.until(() => !t.$(".chat-askbtn .msg-badge"), "the badge gone");
    const fold = () => t.$(".chat-panelbtn");
    for (const shown of [true, false]) {
      expect(fold().textContent).toBe("◨");
      expect(fold().getAttribute("aria-label")).toBe((shown ? "Hide" : "Show") + " units and mail beside the chat");
      expect(fold().getAttribute("title")).toBe("Units and mail beside the chat");
      expect(fold().classList.contains("on")).toBe(shown);
      expect(!!t.$(".chat-panel")).toBe(shown);
      await t.click(fold());
    }
  } finally { await t.close(); }
});

test("Ask badges the Studio's unseen answers until they are seen", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    const real = t.w.fetch;
    let unseen = [{ id: 1 }, { id: 2 }];
    t.w.fetch = async (u: string, o: any) => String(u).startsWith("api/asked?") && String(u).includes("squad=_studio")
      ? { ok: true, status: 200, json: async () => ({ asked: unseen }) } : real(u, o);
    await t.squadChat("alpha");
    await t.toColumn("Studio");
    await t.until(() => t.$(".chat-askbtn .msg-badge")?.textContent === "2", "the Studio's badge");
    unseen = [];
    t.w.__streams[0].onmessage({ data: '{"kind":"asked_cleared","project":"fixture"}' });
    await t.until(() => !t.$(".chat-askbtn .msg-badge"), "the badge gone");
  } finally { await t.close(); }
});

test("a long squad switch menu is capped and scrolls, + Start squad stays in view, and it opens on the shown squad (U18)", async () => {
  const css = readFileSync(join(root, "web/board.html"), "utf8");
  expect(css).toMatch(/\.chat-sqmenu\{[^}]*max-height:[^;}]+;[^}]*overflow-y:auto/);
  expect(css).toMatch(/\.chat-sqmenu \.chat-start\{[^}]*position:sticky/);
  const others = Array.from({ length: 19 }, (_, i) => squad("s" + i, [member("thinker", "wt-s" + i)]));
  const many = [...others, ALPHA];   // the shown squad is the last row
  const t = await open({ phone: true, wide: false }, {}, { squads: many });
  try {
    await t.squadChat("alpha");
    const seen: any[] = [];
    t.w.HTMLElement.prototype.scrollIntoView = function (this: any, o: any) { seen.push([this, o]); };
    await t.click(t.$(".chat-sqbtn"));
    const rows = t.all('.chat-sqmenu [role="menuitemradio"]');
    expect(rows.length).toBe(21);   // the Studio and 20 squads
    const checked = t.$('.chat-sqmenu [aria-checked="true"]');
    expect(rows.at(-1)).toBe(checked);
    expect(checked.querySelector(".chat-swlabel").textContent).toBe("alpha");
    expect(seen.filter(([el]) => el === checked).map(([, o]) => o)).toEqual([{ block: "nearest" }]);
    expect(t.$(".chat-sqmenu").lastElementChild.textContent).toBe("+ Start squad");
  } finally { await t.close(); }
});

test("the column and the ▾ menu list a proposed squad; a click opens its card over the chat and keeps the shown squad", async () => {
  const proposal = { proposal_id: 7, topic: "epsilon", from: "thinker", framing: "the epsilon brief", repo_ok: true };
  const row = { squad: "beta", label: "fixture", kind: "approval", from: "thinker", id: null, proposal_id: 7, text: "Proposed squad: epsilon",
    title: "Start squad epsilon?", titled: true, choices: [], options: [], command: null, proposal };
  const t = await open({}, {}, { needs_you: [row] });
  const card = () => t.$(".modal:not(.chat-modal) .tabs")?.closest(".mbox").querySelector(".prop-brief") ?? null;
  try {
    await t.squadChat("alpha");
    await t.click(t.$(".chat-fullbtn"));
    expect(t.$(".chat-side .chat-proph").textContent).toBe("Proposed");
    expect(t.column().map((x) => x.querySelector(".chat-swlabel").textContent)).toEqual(["Studio", "alpha", "beta", "epsilon"]);
    await t.click(t.$(".chat-side .chat-prop"));
    expect((await t.until(() => card(), "the proposal card")).textContent).toContain("the epsilon brief");
    expect(t.column().map((x) => x.getAttribute("aria-current"))).toEqual([null, "true", null, null]);
    await t.key("Escape");
    expect(card()).toBeNull();
    await t.click(t.$(".chat-fullbtn"));   // the picker is in the boxed chat's title only
    await t.click(t.$(".chat-sqbtn"));
    const items = t.all(".chat-sqmenu > button");
    expect(items.map((x) => x.querySelector(".chat-swlabel").textContent)).toEqual(["Studio", "alpha", "beta", "epsilon", "+ Start squad"]);
    expect(items[3].getAttribute("role")).toBe("menuitem");
    await t.click(items[3]);
    expect(t.$(".chat-sqmenu")).toBeNull();
    expect(await t.until(() => card(), "the proposal card")).not.toBeNull();
    expect(t.$(".chat-modal")).not.toBeNull();
  } finally { await t.close(); }
});

// The squad list's rows: the Studio and the Terminal above a Squads heading, then two-line squad rows.
test("a squad row is its name over its robots, with the ? at the end of the second line", async () => {
  const t = await open({}, { "chat:full": true }, { squads: [ALPHA, { ...BETA, questions: [{ id: "q1" }] }] });
  try {
    await t.squadChat("alpha");
    expect(t.all(".chat-side .chat-sq").map((x) => [...x.children].map((c: any) => c.className))).toEqual([["chat-swlabel", "chat-robots", "chat-sqend"], ["chat-swlabel", "chat-robots", "chat-sqend"]]);
    expect(t.all(".chat-side .chat-sq").map((x) => x.querySelectorAll(".chat-robots .robot").length)).toEqual([ALPHA.members.length, 2]);
    expect(t.all(".chat-side .chat-sq").map((x) => x.querySelectorAll(".chat-sqend > .chat-ask:last-child").length)).toEqual([0, 1]);
  } finally { await t.close(); }
});

test("the list starts with the Studio and its robot, then the Squads heading; the switch menu has the same rows", async () => {
  const t = await open({}, { "chat:full": true });
  try {
    await t.squadChat("alpha");
    const kids = t.all(".chat-side > *");
    expect(kids.map((x) => x.classList.contains("chat-sqhd") ? "heading" : x.querySelector(".chat-swlabel").textContent)).toEqual(["Studio", "heading", "alpha", "beta"]);
    expect(t.all(".chat-side .chat-top").map((x) => x.firstElementChild.getAttribute("data-role"))).toEqual(["studio"]);
    await t.click(t.$(".chat-fullbtn"));
    await t.click(await t.until(() => t.$(".chat-sqbtn"), "the switcher"));
    expect(t.all(".chat-sqmenu > *").map((x) => x.classList.contains("chat-sqhd") ? "heading" : x.querySelector(".chat-swlabel").textContent)).toEqual(["Studio", "heading", "alpha", "beta", "+ Start squad"]);
    expect(t.all(".chat-sqmenu .chat-sq .chat-robots").length).toBe(2);
  } finally { await t.close(); }
});

for (const [name, studio, needs, state] of [
  ["idle", {}, [], "idle"],
  ["working", { working: true }, [], "work"],
  ["a card for the operator", {}, [{ squad: "_studio", label: "fixture", kind: "studio", choices: ["yes"] }], "need"],
  ["another project's card", {}, [{ squad: "_studio", label: "other", kind: "studio", choices: ["yes"] }], "idle"],
  ["gave up", { state: "down", down: { kind: "failed" } }, [], "broken"],
  ["down", { state: "down" }, [], "broken"],
] as const) {
  test("the Studio row's robot shows its state: " + name, async () => {
    const t = await open({}, {}, { studio: [{ ...board().studio[0], ...studio }], needs_you: needs });
    try {
      await t.squadChat("alpha");
      await t.click(await t.until(() => t.$(".chat-sqbtn"), "the switcher"));
      const bot = await t.until(() => t.$(".chat-sqmenu .chat-top .robot"), "the Studio's robot");
      expect(bot.getAttribute("data-state")).toBe(state);
      expect(bot.innerHTML.split('<circle cx="24" cy="23" r="17"').length).toBe(2);   // the centre's round core
    } finally { await t.close(); }
  });
}
