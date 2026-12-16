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
