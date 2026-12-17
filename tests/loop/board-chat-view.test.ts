// board-chat U8 (KTD5): bin/board/chat-view.ts marks a role's start brief and names a machine line, for GET /api/chat.
// The briefs come from the real builders where they are exported, so a changed opening fails here.
import { expect, test } from "bun:test";
import { chatTurnView, chatView, isStartBrief } from "../../bin/board/chat-view.ts";
import { MAX_TEXT, PASTE_CUT, textTurn, type Turn } from "../../bin/loop/chat/turns.ts";
import { roleSpec } from "../../bin/loop/reconcilers/requests.ts";
import { handoff } from "../../bin/loop/squad/handoff.ts";
import { resumeSpec } from "../../bin/loop/drivers/claude.ts";
import { studioPrompt } from "../../bin/loop/squad/studio.ts";
import { babysitPrompt } from "../../bin/loop/reconcilers/phases.ts";

const T = 1_800_000_000;
// A user turn as the loop stores it (turns.ts textTurn), so the marks the loop sets are the real ones.
const user = (text: string) => textTurn("user", text, T)!;

const ORCA = "Please carry out this task from my Orca coordinator by following the brief I pasted below.\n\n"
  + "<pasted_content id=\"a1b2\">\nYou are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n"
  + "Your coordinator's terminal handle is: term_0000\n\n=== TASK ===\nWork the assigned unit of squad paint-shed as the builder.\n</pasted_content id=\"a1b2\">";

test("a whole Orca-wrapped start prompt is marked start and loses its operator marks", () => {
  const t = user(ORCA);
  expect(t.from).toBe("operator");   // what the loop thinks of it: a line typed in the terminal
  const v = chatTurnView(t);
  expect(v.start).toBe(true);
  expect(v.from).toBeUndefined();
  expect(v.via).toBeUndefined();
  expect(v.text).toBe(t.text);   // the text the board holds is kept, to open
  expect(v.label).toBeUndefined();
});

test("each start brief dev-studio writes is marked, per role and launch path", () => {
  const m = { project: "realp", squad: "paint-shed", role: "builder", suffix: "u2", wt: "/srv/wt/b", agent: "claude", model: "m", account: null, host: null } as any;
  const briefs: [string, string][] = [
    ["Orca's preamble alone", "You are working inside Orca, a multi-agent IDE. You are a dispatched worker."],
    ["a requested role (roleSpec)", roleSpec("realp", "builder", "paint-shed", "run_1", "/srv/state/realp/squads/paint-shed.json")],
    ["a Lead's custom spec stays unknown", ""],
    ["a fresh session (handoff start)", handoff(m, { why: "start", run: "run_1" } as any).context],
    ["a restart on another model", handoff(m, { why: "model", model: "other", run: "run_1" } as any).context],
    ["a Thinker with no suffix", handoff({ ...m, role: "thinker", suffix: "" }, { why: "start" } as any).context],
    ["a restart with the conversation kept", resumeSpec("builder", "run_1")],
    ["the Studio", studioPrompt("/srv/ds", "realp", "acme/realp", "/srv/state/realp")],
    ["the babysitter", babysitPrompt({ root: "/srv/state", get: () => undefined } as any, { project: "realp", squad: "paint-shed", slug: "u2", pr: 7, url: null, branch: "b", base: "main", wt: "/srv/wt/b", run: "run_1" })],
    ["the Lead", "You are the LEAD (coordinator) of the \"paint-shed\" squad (feature). The loop holds this run's seat from its own pane."],
    ["a brief stored inside its paste wrapper", "<pasted_content id=\"x\">Work the assigned unit of squad paint-shed as the tester.</pasted_content id=\"x\">"],
  ];
  for (const [name, text] of briefs) {
    if (!text) continue;
    expect([name, chatTurnView(user(text)).start]).toEqual([name, true]);
  }
});

test("a line the operator typed that only mentions a brief, or a custom spec, is not marked", () => {
  for (const text of ["Started with a brief? Please read the brief again", "work the assigned unit of squad x as the builder", "Can you carry out this task from my Orca coordinator later",
    "Fix the tests on the paint-shed branch, then open the PR"]) {
    const v = chatTurnView(user(text));
    expect([text, v.start, v.from, v.via, v.label]).toEqual([text, undefined, "operator", "terminal", undefined]);
  }
  expect(isStartBrief("  You are the builder (u2) of squad \"x\". Re-read")).toBe(true);
  expect(isStartBrief("You are the best")).toBe(false);
});

test("a line the operator sent from the board is never folded, even when it opens like a brief", () => {
  const t = user("dev-studio board, the operator says: Work the assigned unit of squad paint-shed as the builder.");
  expect([t.from, t.via]).toEqual(["operator", undefined]);
  expect(chatTurnView(t)).toEqual(t);
});

test("a machine line gets the short name of its row; an agent reply, a tool run and an interrupt are left alone", () => {
  const named: [string, string][] = [
    ["dev-studio loop: 3 new messages for you", "Loop message"],
    ["dev-studio reload: re-read /srv/ds/AGENTS.md", "Reload"],
    ["dev-studio pause control: finish the step", "Pause"],
    ["dev-studio squad: something new", "dev-studio message"],
    ["<system-reminder>be brief</system-reminder>", "Reminder"],
    ["Stop hook feedback: run the tests", "Stop hook"],
    ["<command-name>/clear</command-name>", "Command"],
    ["<local-command-stdout>ok</local-command-stdout>", "Command output"],
    ["Base directory for this skill: /srv/skills/x", "Skill"],
  ];
  for (const [text, label] of named) expect([text, chatTurnView(user(text)).label]).toEqual([text, label]);
  const notice = user("<task-notification><status>completed</status><summary>tests passed</summary></task-notification>");
  expect(notice.notice).toBe(true);
  expect(chatTurnView(notice).label).toBe("Background task");
  expect(chatTurnView({ role: "user", text: "Lead: main moved, merge it", at: T }).label).toBe("Message");
  const reply: Turn = { role: "assistant", text: "Work the assigned unit of squad x", at: T };
  const tool: Turn = { role: "assistant", tool: "2 tools", text: "2 tools", at: T };
  const stop: Turn = { role: "user", from: "interrupted", text: "[Request interrupted by user]", at: T };
  expect(chatView([reply, tool, stop])).toEqual([reply, tool, stop]);
});

test("a text the loop cut says how much it kept; a short one does not", () => {
  const long = user("dev-studio loop: " + "x".repeat(MAX_TEXT + 500));
  expect(long.text.length).toBe(MAX_TEXT);
  expect(chatTurnView(long).cut).toBe(MAX_TEXT);
  expect(chatTurnView(user("Work the assigned unit of squad x. " + "y".repeat(MAX_TEXT))).cut).toBe(MAX_TEXT);
  expect(chatTurnView(user("dev-studio loop: short…")).cut).toBeUndefined();
  expect(chatTurnView(user(ORCA)).cut).toBeUndefined();
  // A paste typed in the terminal keeps PASTE_CUT characters: a brief pasted that way says so too.
  const pasted = user(`<pasted_content id="p">Work the assigned unit of squad x as the builder. ${"z".repeat(PASTE_CUT)}</pasted_content id="p">`);
  expect(pasted.text.length).toBe(PASTE_CUT);
  expect(chatTurnView(pasted)).toMatchObject({ start: true, cut: PASTE_CUT });
});

test("chatView keeps the order and passes odd rows through", () => {
  const out = chatView([user(ORCA), { role: "marker", text: "new session", at: T }, null, { role: "assistant", text: "hi", at: T }]);
  expect(out.map((t: any) => t?.start ?? t?.role ?? null)).toEqual([true, "marker", null, "assistant"]);
  expect(chatView(undefined)).toEqual([]);
});

// ---- The page (web/board.html) mounted in happy-dom: the folded lines and the grouped times.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
// Noon yesterday, not the real clock: the turns are `now - N`, and a midnight between two of them adds a day line that splits a group.
const now = Math.floor(new Date().setHours(12, 0, 0, 0) / 1000) - 86400;
const board = {
  ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now },
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    units: [{ slug: "u6", state: "working", title: "Building unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [],
      builder_wt: "wt-b", builder: { model_label: "m" }, tier: "std", pr: null, held: false }],
  }],
  flow: { ...empty.flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, stuck: false, slow: false, group: null }] },
};
const LONG = "dev-studio loop: " + "a".repeat(MAX_TEXT - 18) + "…";
const served = (turns: Turn[]) => ({ agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], crew: [], turns: chatView(turns) });
// A start prompt, three loop messages (one cut), a reply; then five replies in a row and a reply after a break.
const turns: Turn[] = [
  user(ORCA),
  { role: "user", text: "dev-studio loop: 2 new messages for you", at: now - 600 },
  { role: "user", text: LONG, at: now - 590 },
  { role: "user", text: "<system-reminder>keep going</system-reminder>", at: now - 580 },
  { role: "assistant", text: "Reading the plan.", at: now - 570 },
];
const five: Turn[] = [0, 1, 2, 3, 4].map((k) => ({ role: "assistant", text: "step " + k, at: now - 300 + k * 10 }));

async function openChat(list: Turn[], rows: number) {
  const routes: Record<string, any> = { "api/chat": served(list) };
  const r = await mount(board, false, routes);
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(30); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  await click(await until(() => doc.querySelector(".ud-chat")));
  await until(() => doc.querySelectorAll(".chat-log .chat-turn").length >= rows);
  return { r, doc, click, routes };
}

test("a start prompt, three loop messages and a reply: two kinds of one-line rows and one reply", async () => {
  const t = await openChat(turns, 5);
  try {
    const rows = [...t.doc.querySelectorAll(".chat-log .chat-turn")].map((e: any) => e.className);
    expect(rows).toEqual(["chat-turn in start", "chat-turn in", "chat-turn in", "chat-turn in", "chat-turn agent"]);
    const names = [...t.doc.querySelectorAll(".chat-fold .chat-fkind")].map((e: any) => e.textContent);
    expect(names).toEqual(["Started with a brief", "Loop message", "Loop message", "Reminder"]);
    // Not something the operator said: no bubble, no copy, and the brief's own text stays folded away.
    expect(t.doc.querySelectorAll(".chat-turn.op").length).toBe(0);
    expect(t.doc.querySelector(".chat-turn.start .chat-peek")).toBeNull();
    expect(t.doc.querySelector(".chat-turn.start").textContent).not.toContain("Orca coordinator");
    // A loop line's peek drops its "dev-studio loop:" opening.
    expect(t.doc.querySelectorAll(".chat-peek")[0].textContent).toBe("2 new messages for you");
  } finally { await t.r.window.happyDOM.close(); }
});

test("a folded line opens on a click, its text selectable, aria-expanded following; a cut text says so, a short one does not", async () => {
  const t = await openChat(turns, 5);
  try {
    const btns = [...t.doc.querySelectorAll(".chat-fold")] as any[];
    for (const b of btns) {
      expect(b.tagName).toBe("BUTTON");
      expect(b.getAttribute("aria-expanded")).toBe("false");
      const body = t.doc.getElementById(b.getAttribute("aria-controls"));
      expect(body.hidden).toBe(true);
    }
    const [brief, short, long] = btns, bodyOf = (b: any) => t.doc.getElementById(b.getAttribute("aria-controls"));
    await t.click(brief);
    expect(brief.getAttribute("aria-expanded")).toBe("true");
    expect(bodyOf(brief).hidden).toBe(false);
    expect(bodyOf(brief).textContent).toContain("Please carry out this task from my Orca coordinator");
    await t.click(short);
    expect(bodyOf(short).textContent).toBe("dev-studio loop: 2 new messages for you");
    expect(bodyOf(short).querySelector(".chat-cut")).toBeNull();
    await t.click(long);
    expect(bodyOf(long).querySelector(".chat-cut").textContent).toContain("first 4,000 characters");
    await t.click(brief);
    expect(brief.getAttribute("aria-expanded")).toBe("false");
    expect(bodyOf(brief).hidden).toBe(true);
    // Selectable: the open text is plain text in the page, not a button's label.
    expect(bodyOf(long).closest("button")).toBeNull();
  } finally { await t.r.window.happyDOM.close(); }
});

test("an open line stays open when the read window slides on the next poll", async () => {
  const t = await openChat(turns, 5);
  try {
    const loop = () => [...t.doc.querySelectorAll(".chat-fold")].find((b: any) => b.textContent.includes("2 new messages")) as any;
    await t.click(loop());
    expect(loop().getAttribute("aria-expanded")).toBe("true");
    // The oldest turn leaves the window and a new reply arrives: every row moves up one place.
    t.routes["api/chat"] = served([...turns.slice(1), { role: "assistant", text: "Next step.", at: now - 560 }]);
    for (let i = 0; i < 200 && !t.doc.querySelector(".chat-log").textContent.includes("Next step."); i++) await new Promise((x) => setTimeout(x, 25));
    expect(t.doc.querySelector(".chat-log").textContent).toContain("Next step.");
    expect(loop().getAttribute("aria-expanded")).toBe("true");
    expect(t.doc.getElementById(loop().getAttribute("aria-controls")).hidden).toBe(false);
  } finally { await t.r.window.happyDOM.close(); }
});

test("five replies in a row show one time, and every copy button is a focusable button", async () => {
  const t = await openChat([...five, { role: "user", text: "dev-studio loop: next", at: now - 200 }, { role: "assistant", text: "after", at: now - 190 }], 7);
  try {
    const agent = [...t.doc.querySelectorAll(".chat-turn.agent")] as any[];
    expect(agent.map((e) => e.hasAttribute("data-cont"))).toEqual([true, true, true, true, false, false]);
    expect(agent.map((e) => e.querySelector(".chat-at").textContent !== "")).toEqual([true, true, true, true, true, true]);
    const copies = [...t.doc.querySelectorAll(".chat-copy")] as any[];
    expect(copies.length).toBe(6);
    for (const c of copies) { expect(c.tagName).toBe("BUTTON"); expect(c.tabIndex).toBe(0); expect(c.disabled).toBe(false); expect(c.closest("[hidden]")).toBeNull(); }
  } finally { await t.r.window.happyDOM.close(); }
});

test("a screen-sourced chat looks as it did: every line a screen row, nothing folded", async () => {
  const list: Turn[] = [{ role: "screen", text: "$ ls\nREADME.md", at: now - 60 }, { role: "user", text: "dev-studio loop: 1 new message for you", at: now - 30 }];
  const r = await mount(board, false, { "api/chat": { ...served(list), source: "screen" } });
  const doc = r.window.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  try {
    const click = async (el: any) => { el.dispatchEvent(new r.window.MouseEvent("click", { bubbles: true })); await wait(30); };
    const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
    (await until(() => doc.getElementById("flow"))).open = true;
    await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
    await click(await until(() => doc.querySelector(".ud-chat")));
    await until(() => doc.querySelectorAll(".chat-log .chat-turn").length >= 2);
    expect([...doc.querySelectorAll(".chat-log .chat-turn")].map((e: any) => e.className)).toEqual(["chat-turn screen", "chat-turn screen"]);
    expect(doc.querySelectorAll(".chat-fold").length).toBe(0);
  } finally { await r.window.happyDOM.close(); }
});
