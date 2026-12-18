// chat-mode-squad-switching-fullscreen U3: the chat title's squad switcher, mounted on the real page: the Studio and the running
// squads with their markers, a switch landing on the same role (else the Thinker, else the Lead) with that squad's own tabs,
// drafts kept per member, the Studio's seen mark on the shown member only, and the phone's tab row.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const member = (role: string, wt: string, over: any = {}) => ({ role, suffix: "", label: role, wt, state: "idle", unread: 0, reply_due: 0, ...over });
const squad = (label: string, topic: string, members: any[], over: any = {}) => ({ label, topic, status: "running", display_status: "running",
  topic_plan: null, plans: [], units: [], members, ...over });
const ALPHA = squad("fixture", "alpha", [member("lead", "wt-al"), member("thinker", "wt-at"), member("builder", "wt-ab", { label: "builder-u1" })]);
const BETA = squad("fixture", "beta", [member("lead", "wt-bl", { unread: 1 }), member("thinker", "wt-bt", { unread: 1, reply_due: 1 })],
  { questions: [{ id: "q1" }] });
const GAMMA = squad("fixture", "gamma", [member("lead", "wt-gl", { unread: 5 })], { status: "suspended", display_status: "suspended" });
const DELTA = squad("fixture", "delta", [member("builder", "wt-db", { label: "builder-u9" })]);   // no Thinker or Lead running
const board = (over: any = {}) => ({ ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now }, squads: [ALPHA, BETA, GAMMA, DELTA],
  studio: [{ label: "fixture", wt: "wt-s", adopted: true, unread: 1, reply_due: 0, reply_at: null }], ...over });
const crewOf = (s: any) => s.members.map((m: any) => ({ wt: m.wt, label: m.label, role: m.role, unread: 0, reply_due: 0, reply_at: null }));
const reply = (said: string, at: number) => ({ role: "assistant", text: said, at });
const chatOf = (said: string, crew: any[], at = now - 5) => ({ agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], questions: [], crew,
  turns: [reply(said, at)] });
const url = (project: string, topic: string, wt: string) => "api/chat?project=" + project + "&topic=" + topic + "&wt=" + wt;
const chats = (project: string, squads: any[]) => Object.fromEntries(squads.flatMap((s) => s.members.map((m: any) =>
  [url(project, s.topic, m.wt), chatOf(s.topic + " " + m.label + " says hi", crewOf(s))])));

async function open(b: any, fixtures: Record<string, any>, phone = false) {
  const r = await mount(b, false, { "board.json": b, ...fixtures });
  const w = r.window, d = w.document, wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  w.matchMedia = (q: string) => ({ matches: /max-width:600px/.test(q) ? phone : false, addEventListener: () => {}, removeEventListener: () => {} });
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 200; k++) { const v = get(); if (v) return v; await wait(25); }
    throw new Error("timed out waiting for " + what);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const type = async (v: string) => {
    const el = d.querySelector(".chat-modal .chat-in");
    Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new w.Event("input", { bubbles: true })); await wait();
  };
  const said = () => d.querySelector(".chat-modal .chat-log")?.textContent || "";
  const shows = (text: string) => until(() => said().includes(text), text);
  const tabs = () => [...d.querySelectorAll('.chat-modal .chat-tabs [role="tab"]:not(#chat-tab-team)')] as any[];
  const rows = () => [...d.querySelectorAll('.chat-sqmenu [role="menuitemradio"]')] as any[];
  const menu = async () => { await click(await until(() => d.querySelector(".chat-modal .chat-sqbtn"), "the squad switcher")); return rows(); };
  const pick = async (name: string) => { await menu(); await click(rows().find((x) => x.querySelector(".chat-swlabel").textContent === name)); };
  // A squad row's 💬 (the Thinker, else the Lead).
  const squadChat = async (topic: string) => {
    const sec = await until(() => d.getElementById("squads"), "the Squads section");
    if (!sec.open) { sec.open = true; sec.dispatchEvent(new w.Event("toggle")); await wait(); }
    const trigger = await until(() => d.querySelector(`button.squad-menu[aria-label="Actions for squad ${topic}"]`), "the row of " + topic);
    await click(await until(() => trigger.closest(".c-menu").querySelector("button.squad-chat"), "the 💬"));
  };
  return { r, w, d, wait, until, click, type, said, shows, tabs, rows, menu, pick, squadChat, close: () => w.happyDOM.close() };
}
const pFix = () => ({ ...chats("fixture", [ALPHA, BETA]), [url("fixture", "_studio", "wt-s")]: chatOf("studio says hi", [], now - 1) });

test("the switcher lists the Studio and the running squads (not a suspended one, nor one with no Thinker or Lead) with ? and no mail number, the shown one checked; Escape closes only the menu", async () => {
  const t = await open(board(), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    const btn = t.d.querySelector(".chat-sqbtn");
    expect(btn.querySelector(".chat-swlabel").textContent).toBe("alpha");
    expect(btn.querySelector(".msg-badge")).toBeNull();   // the Studio and beta have mail: no number
    expect(btn.getAttribute("aria-label")).toBe("Switch squad, shown alpha, open question elsewhere");
    const rows = await t.menu();
    expect(rows.map((x) => x.querySelector(".chat-swlabel").textContent)).toEqual(["Studio", "alpha", "beta"]);
    expect(rows.map((x) => x.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(rows.map((x) => x.querySelector(".msg-badge")?.textContent ?? null)).toEqual([null, null, null]);
    expect(rows.map((x) => !!x.querySelector(".chat-ask"))).toEqual([false, false, true]);
    expect(rows[2].getAttribute("aria-label")).toBe("beta, open question");
    t.d.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await t.wait();
    expect(t.d.querySelector(".chat-sqmenu")).toBeNull();
    expect(t.d.querySelector(".chat-modal")).not.toBeNull();
  } finally { await t.close(); }
});

test("picking another squad from its Thinker shows that squad's Thinker with its own tabs; from a Lead it lands on the Lead; a draft comes back", async () => {
  const t = await open(board(), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    expect(t.tabs().map((x) => x.getAttribute("title"))).toEqual(["lead", "thinker", "builder-u1"]);
    await t.type("for alpha's thinker");
    await t.pick("beta");
    await t.shows("beta thinker says hi");
    expect(t.r.urls).toContain(url("fixture", "beta", "wt-bt"));
    expect(t.d.querySelector(".chat-sqmenu")).toBeNull();
    await t.until(() => t.tabs().length === 2, "beta's tabs");
    expect(t.tabs().map((x) => x.getAttribute("title"))).toEqual(["lead", "thinker"]);
    expect(t.d.querySelector(".chat-sqbtn .chat-swlabel").textContent).toBe("beta");
    expect(t.d.querySelector(".chat-in").value).toBe("");
    await t.pick("alpha");   // the same role: alpha's Thinker, whose draft is back
    await t.shows("alpha thinker says hi");
    expect(t.d.querySelector(".chat-in").value).toBe("for alpha's thinker");
    await t.click(t.tabs().find((x) => x.getAttribute("title") === "lead"));
    await t.shows("alpha lead says hi");
    await t.pick("beta");
    await t.shows("beta lead says hi");
    expect(t.r.urls).toContain(url("fixture", "beta", "wt-bl"));
    expect(t.tabs().find((x) => x.getAttribute("aria-selected") === "true").getAttribute("title")).toBe("lead");
  } finally { await t.close(); }
});

test("a late crew answer for the old squad never replaces the new squad's tabs", async () => {
  const t = await open(board(), pFix());
  try {
    const orig = t.w.fetch, slow = url("fixture", "alpha", "wt-at");
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    t.w.fetch = async (u: string) => { if (String(u).startsWith(slow)) await gate; return orig(u); };
    await t.squadChat("alpha");   // alpha's Thinker: its answer is held
    await t.until(() => t.d.querySelector(".chat-modal .chat-sqbtn"), "the chat");
    await t.pick("beta");
    await t.shows("beta thinker says hi");
    await t.until(() => t.tabs().length === 2, "beta's tabs");
    release();
    await t.wait(150);
    expect(t.tabs().map((x) => x.getAttribute("title"))).toEqual(["lead", "thinker"]);
    expect(t.said()).not.toContain("alpha");
  } finally { await t.close(); }
});

test("the Studio is in the list and opens with no tabs; its seen mark goes on the Studio, the opening member's stays as it was", async () => {
  const t = await open(board(), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    const mark = (wt: string) => t.w.localStorage.getItem("b:chat-seen:fixture/" + wt);
    const before = mark("wt-at");
    expect(before).toBe(String(now - 5));
    await t.pick("Studio");
    await t.shows("studio says hi");
    expect(t.r.urls).toContain(url("fixture", "_studio", "wt-s"));
    expect(t.tabs()).toHaveLength(0);
    expect(t.d.querySelector(".chat-sqbtn .chat-swlabel").textContent).toBe("Studio");
    await t.until(() => mark("wt-s") === String(now - 1), "the Studio's seen mark");
    expect(mark("wt-at")).toBe(before);
    await t.pick("alpha");   // no role in the Studio: alpha's Thinker
    await t.shows("alpha thinker says hi");
    expect(mark("wt-at")).toBe(before);
  } finally { await t.close(); }
});

test("on the all-projects board both Studios are listed by project, and a squad of the other project is read from that project", async () => {
  const P1 = { ...ALPHA, label: "p1" }, P2 = { ...squad("p2", "delta", [member("thinker", "wt-dt"), member("lead", "wt-dl")]) };
  const b = board({ project: null, squads: [P1, P2], studio: [
    { label: "p1", wt: "wt-s1", adopted: true, unread: 0, reply_due: 0, reply_at: null },
    { label: "p2", wt: "wt-s2", adopted: true, unread: 0, reply_due: 0, reply_at: null }] });
  const t = await open(b, { ...chats("p1", [P1]), ...chats("p2", [P2]) });
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    const rows = await t.menu();
    expect(rows.map((x) => x.querySelector(".chat-swlabel").textContent)).toEqual(["Studio · p1", "Studio · p2", "alpha · p1", "delta · p2"]);
    await t.click(rows[3]);
    await t.shows("delta thinker says hi");
    expect(t.r.urls).toContain(url("p2", "delta", "wt-dt"));
  } finally { await t.close(); }
});

test("a phone shows the squad switcher in the title and the role tabs under it, no member dropdown", async () => {
  const t = await open(board(), pFix(), true);
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    expect(t.d.querySelector(".chat-swbtn")).toBeNull();
    expect(t.d.querySelector(".chat-modal .mhd .chat-sqbtn")).not.toBeNull();
    expect(t.tabs().map((x) => x.getAttribute("title"))).toEqual(["lead", "thinker", "builder-u1"]);
    await t.pick("beta");
    await t.shows("beta thinker says hi");
    await t.until(() => t.tabs().length === 2, "beta's tabs");
  } finally { await t.close(); }
});

test("on a computer the title starts with the squad switcher and shows no role while the role tabs show it", async () => {
  const t = await open(board(), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    expect(t.d.querySelector(".chat-modal .mhd .chat-who").className).toBe("chat-who chat-who-typing");   // CSS shows it only while typing on a phone
    expect(t.d.querySelector(".chat-modal .mhd .chat-lead").nextElementSibling.className).toBe("chat-sw");
    expect(t.d.querySelector(".chat-modal .mhd").textContent).toStartWith("Chat · alpha ▾");
  } finally { await t.close(); }
});

for (const phone of [false, true]) test("a one-member squad has no tabs, so the title names the role after the squad, " + (phone ? "on a phone" : "on a computer"), async () => {
  const solo = squad("fixture", "solo", [member("lead", "wt-sl")]);
  const t = await open(board({ squads: [solo] }), chats("fixture", [solo]), phone);
  try {
    await t.squadChat("solo");
    await t.shows("solo lead says hi");
    expect(t.tabs()).toEqual([]);
    expect(t.d.querySelector(".chat-modal .mhd .chat-sw").nextElementSibling.nextElementSibling.className).toBe("chat-who");
    expect([...t.d.querySelectorAll(".chat-modal .mhd .chat-lead, .chat-modal .mhd .chat-sqbtn .chat-swlabel, .chat-modal .mhd .chat-sep, .chat-modal .mhd .chat-who, .chat-modal .mhd .chat-sub")]
      .map((x: any) => x.textContent)).toEqual(["Chat · ", "solo", " · ", "lead", ""]);
  } finally { await t.close(); }
});

const proposed = (squad: string, id: number, topic: string | null, from: string, over: any = {}) => ({ squad, label: "fixture", kind: "approval", from,
  id: null, proposal_id: id, text: "Proposed squad", title: "Start a new squad?", titled: true, choices: [], options: [], command: null,
  proposal: { proposal_id: id, topic, from, framing: "the brief", repo_ok: true, ...over } });
const entries = (t: any) => ([...t.d.querySelectorAll(".chat-sqmenu .chat-prop")] as any[]).map((x) => [x.getAttribute("aria-label"), x.textContent]);

test("the switcher lists the proposed squads after the squads: a squad's and the project's own", async () => {
  const t = await open(board({ needs_you: [proposed("alpha", 1, "epsilon", "thinker"), proposed("", 2, null, "helper", { starting: true })] }), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    await t.menu();
    expect(entries(t)).toEqual([["Proposed squad epsilon, proposed by alpha's thinker", "epsilon"],
      ["Proposed squad new squad, proposed by helper (MCP), starting", "new squadstarting…"]]);
  } finally { await t.close(); }
});

test("on the all-projects board a proposal's name carries its project", async () => {
  const t = await open(board({ project: "", needs_you: [proposed("", 2, "zeta", "helper")] }), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    await t.menu();
    expect(entries(t)).toEqual([["Proposed squad zeta · fixture, proposed by helper (MCP)", "zeta · fixture"]]);
  } finally { await t.close(); }
});

test("with no open proposal the switcher has no Proposed part", async () => {
  const t = await open(board(), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    await t.menu();
    expect(t.d.querySelector(".chat-sqmenu .chat-proph")).toBeNull();
    expect(entries(t)).toEqual([]);
  } finally { await t.close(); }
});

test("the picker's border is amber only by the ask class, and a squad's dot is its crew's worst one", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "../../web/board.html"), "utf8") as string;
  expect(page).toContain('class=${"btn chat-sqbtn" + (sqAsk ? " ask" : "")}');
  expect(page).toContain(".mbox .chat-sqbtn.ask{border-color:var(--amber)}");
  expect(page.match(/\.chat-sqbtn\{[^}]*border-color:var\(--amber\)/g)?.length ?? 0).toBe(0);
  const cut = (from: string, to: string) => page.slice(page.indexOf(from), page.indexOf(to));
  const worst = new Function(`const pauseLabel = (x) => x, STOP_WHY = {};
    ${cut("function crewDot(s, m)", "function RestartMember")}
    ${cut("const CHAT_DOT_RANK", "const chatMemberAria")}
    return (members) => { const w = chatSquadWorst({ members }); return w ? crewDot({}, w).cls : null; };`)() as (m: any[]) => string | null;
  expect(worst([{ state: "done" }, { state: "working" }, { state: "waiting" }])).toBe("working spin");
  expect(worst([{ state: "working" }, { state: "unplaced" }])).toBe("warnd");
  expect(worst([{ state: "unplaced" }, { state: "gone" }, { state: "working" }])).toBe("bad");
  expect(worst([])).toBe(null);
});

const downStudio = (over: any = {}) => ({ label: "fixture", wt: "wt-s", adopted: false, state: "down", others: [], unread: 0, reply_due: 0, reply_at: null, ...over });

test("the switcher keeps a Studio that is down, marked down, and its chat shows Start Studio and no message box", async () => {
  const t = await open(board({ studio: [downStudio()] }), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    const rows = await t.menu();
    expect(rows.map((x) => x.querySelector(".chat-swlabel").textContent)).toEqual(["Studio", "alpha", "beta"]);
    expect(rows[0].getAttribute("aria-label")).toBe("Studio, down");
    expect(rows[0].querySelector(".chat-swmark").textContent.trim()).toBe("down");
    await t.click(rows[0]);
    await t.shows("studio says hi");   // its last log stays readable
    const btn = await t.until(() => t.d.querySelector(".chat-modal .mhd .studio-start"), "Start Studio in the chat");
    expect(btn.textContent.trim()).toBe("Start Studio");
    expect(t.d.querySelector(".chat-modal .chat-studiodown").textContent).toContain("The Studio is not running");
    expect(t.d.querySelector(".chat-modal .chat-in")).toBeNull();
  } finally { await t.close(); }
});

test("Studio menu U2: a Studio between its restart's close and its new start keeps its chat open, saying it restarts, with no Start Studio", async () => {
  const t = await open(board({ studio: [downStudio({ state: "starting", restart: { mode: "now", waiting: false } })] }), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    await t.click((await t.menu())[0]);
    await t.shows("studio says hi");
    expect(t.d.querySelector(".chat-modal .chat-studiodown").textContent).toContain("Restarting… The new conversation shows here once the Studio is up.");
    expect(t.d.querySelectorAll(".chat-modal .mhd .studio-start").length).toBe(0);
  } finally { await t.close(); }
});

test("on the all-projects board the switcher keeps another project's down Studio, and marks a starting one", async () => {
  const t = await open(board({ project: "", studio: [downStudio({ label: "other", wt: "wt-o" }), downStudio({ state: "starting" })] }), pFix());
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    const labels = (await t.menu()).map((x) => x.getAttribute("aria-label"));
    expect(labels).toContain("Studio · other, down");
    expect(labels).toContain("Studio · fixture, starting");
  } finally { await t.close(); }
});

// studio-usage-limit U1: a Studio at a usage limit shows it, in its chat bar, its robot and its row in the switcher.
test("a limited Studio's chat has the usage-limit bar (no Restart) and no Working robot; a starting one says Starting again", async () => {
  const reset = now + 3600;
  const limited = { line: "a@example.com at 100% of its weekly limit", since: now - 60, switching: false, wait_until: reset, usage: true, wait_label: "resets 23:00" };
  const t = await open(board({ studio: [{ label: "fixture", wt: "wt-s", adopted: true, state: "running", working: true, unread: 0, reply_due: 0, reply_at: null, limited }] }),
    { ...chats("fixture", [ALPHA, BETA]), [url("fixture", "_studio", "wt-s")]: { ...chatOf("studio says hi", [], now - 1), working: true } });
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    await t.pick("Studio");
    await t.shows("studio says hi");
    const bar = await t.until(() => t.d.querySelector(".chat-modal .chat-limit"), "the usage-limit bar");
    expect(bar.textContent.trim()).toMatch(/^Usage limit · resets \d\d:\d\d \(.*\) · messages wait until then$/);
    expect(bar.querySelectorAll("button").length).toBe(0);
    const says = [...t.d.querySelectorAll(".chat-modal .chat-botlive")].map((x: any) => x.textContent).join("|");
    expect(says).toContain("Usage limit");
    expect(says.includes("Working")).toBe(false);
  } finally { await t.close(); }
});

test("a starting Studio's robot says Starting again, never Working", async () => {
  const t = await open(board({ studio: [{ label: "fixture", wt: "wt-s", adopted: true, state: "starting", working: true, unread: 0, reply_due: 0, reply_at: null }] }),
    { ...chats("fixture", [ALPHA, BETA]), [url("fixture", "_studio", "wt-s")]: { ...chatOf("studio says hi", [], now - 1), working: true } });
  try {
    await t.squadChat("alpha");
    await t.shows("alpha thinker says hi");
    await t.pick("Studio");
    const says = () => [...t.d.querySelectorAll(".chat-modal .chat-botlive, .chat-modal .chat-work")].map((x: any) => x.textContent).join("|");
    await t.until(() => says().includes("Starting again"), "the starting robot");
    expect(says().includes("Working")).toBe(false);
  } finally { await t.close(); }
});
