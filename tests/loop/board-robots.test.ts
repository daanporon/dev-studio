// The role robots: the drawing per role, the face and mark per crewDot state, and the fallback for a role without one.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "..", "..", "web", "board.html"), "utf8");
const from = page.indexOf("const ROBOT = (() => {"), to = page.indexOf("const crewDotView = ");
const dotFrom = page.indexOf("function crewDot("), dotTo = page.indexOf("\n}\n", dotFrom) + 2;
const { ROBOT, robotState, robotSay, robotView } = new Function("STOP_WHY", "pauseLabel", "html", "crewDotView",
  `${page.slice(dotFrom, dotTo)}\n${page.slice(from, to)}\nreturn { ROBOT, robotState, robotSay, robotView };`)(
  {}, (s: string) => (s === "paused" ? "Paused" : s), () => "robot", () => "dot");

const roles = ["studio", "lead", "thinker", "builder", "reviewer", "tester", "researcher"];
const count = (s: string, part: string) => s.split(part).length - 1;
const squad = { lead: { verdict: null } };
const m = { role: "builder", state: "working" };

test("each role has its own drawing", () => {
  expect(new Set(roles.map((r) => ROBOT.svg(r, "work"))).size).toBe(roles.length);
});

test("every Builder of a squad has the same robot", () => {
  expect(ROBOT.svg("builder", "work")).toBe(ROBOT.svg("builder", "work"));
  expect(robotState(squad, { ...m, suffix: "a" })).toBe(robotState(squad, { ...m, suffix: "b" }));
});

for (const [name, member, state] of [
  ["working", m, "work"], ["waiting", { ...m, state: "waiting" }, "idle"], ["done", { ...m, state: "done" }, "idle"],
  ["paused", { ...m, pause: { state: "paused" } }, "need"], ["settled", { ...m, state: "\u26a0 settled" }, "need"],
  ["gone", { ...m, state: "gone" }, "stuck"], ["limited", { ...m, limited: { line: "x" } }, "stuck"],
  ["broken", { ...m, state: "gone", broken: true }, "broken"],
] as const) test(`a ${name} member's robot is ${state}`, () => {
  expect(robotState(squad, member)).toBe(state);
});

test("a hung Lead's robot is stuck, with the board's own words", () => {
  const lead = { role: "lead", state: "working" }, s = { lead: { verdict: "hung" } };
  expect(robotState(s, lead)).toBe("stuck");
  expect(robotSay(s, lead)).toContain("Lead hung");
});

test("working moves, blinks and glances", () => {
  const s = ROBOT.svg("builder", "work");
  for (const c of ["rb-bob", "rb-blink", "rb-glance"]) expect(count(s, `"${c}"`)).toBe(1);
});

test("idle sleeps: it breathes, has the z, and no open eyes", () => {
  const s = ROBOT.svg("builder", "idle");
  expect(count(s, '"rb-breathe"')).toBe(1);
  expect(count(s, '"rb-z"')).toBe(1);
  expect(count(s, "rb-blink")).toBe(0);
});

test("held or paused stands still, looks up, with the amber mark", () => {
  const s = ROBOT.svg("builder", "need");
  expect(count(s, "#f2b53d")).toBe(1);
  expect(count(s, "rb-bob") + count(s, "rb-glance")).toBe(0);
  expect(count(s, '<ellipse cx="24" cy="35"')).toBe(1);
});

test("stuck has crossed eyes and the red mark", () => {
  const s = ROBOT.svg("builder", "stuck");
  expect(count(s, "#f0675b")).toBe(1);
  expect(count(s, "l5.2 5.2")).toBe(2);
});

test("broken is tilted, greyish, with X eyes, no mark and no movement", () => {
  const s = ROBOT.svg("thinker", "broken");
  expect(count(s, "rotate(-12 24 44)")).toBe(1);
  expect(s).toContain("color-mix(in srgb, #b99cff 45%, #6b7280)");
  expect(count(s, "l5.2 5.2")).toBe(2);
  expect(count(s, "rb-") + count(s, "#f0675b")).toBe(0);
  expect(robotSay(squad, { ...m, state: "gone", broken: true })).toBe("stopped unexpectedly");
});

test("an unknown role keeps today's dot", () => {
  expect(robotView(squad, { role: "gardener", state: "working" })).toBe("dot");
  expect(robotView(squad, { role: "constructor", state: "working" })).toBe("dot");
  expect(robotView(squad, m)).toBe("robot");
});

// robots-in-chat: the robot at the bottom of the chat: its state and words, and the one hop when a turn ends.
const chatFrom = page.indexOf("const chatRobotFace = "), chatTo = page.indexOf("function ChatPanel(");
const chatBot = (doc: { hidden: boolean }) => {
  const states: any[] = [], refs: any[] = [], effects: { fn: () => any; deps: any[] }[] = [], ran: any[][] = []; let slot = 0, rslot = 0;
  const useState = (init: any) => { const i = slot++; if (!(i in states)) states[i] = init; return [states[i], (v: any) => { states[i] = v; }]; };
  const useRef = (init: any) => { const i = rslot++; return (refs[i] ??= { current: init }); };
  const useEffect = (fn: () => any, deps: any[]) => { effects.push({ fn, deps }); };
  const html = (strings: TemplateStringsArray, ...values: any[]) => ({ strings, values });
  const { chatRobotFace, ChatRobot } = new Function("STOP_WHY", "pauseLabel", "html", "crewDotView", "useState", "useRef", "useEffect", "document",
    `${page.slice(dotFrom, dotTo)}\n${page.slice(from, to)}\n${page.slice(chatFrom, chatTo)}\nreturn { chatRobotFace, ChatRobot };`)(
    {}, (s: string) => (s === "paused" ? "Paused" : s), html, () => "dot", useState, useRef, useEffect,
    { get hidden() { return doc.hidden; }, addEventListener() {}, removeEventListener() {} });
  const render = (working: boolean) => {
    slot = 0; rslot = 0; effects.length = 0;
    const out = ChatRobot({ s: squad, m, working, asks: false, big: false });
    effects.forEach((e, i) => { if (!ran[i] || e.deps.some((d, j) => d !== ran[i][j])) { ran[i] = e.deps; e.fn(); } });
    return out;
  };
  return { chatRobotFace, render, hop: () => states[0] as boolean };
};

for (const [name, member, working, asks, face] of [
  ["working", m, true, false, ["work", "Working\u2026"]],
  ["idle", { ...m, state: "waiting" }, false, false, ["idle", ""]],
  ["asking", { ...m, state: "waiting" }, false, true, ["need", "Waiting on you"]],
  ["paused", { ...m, pause: { state: "paused" } }, false, false, ["need", "Paused"]],
  ["broken", { ...m, state: "gone", broken: true }, true, false, ["broken", "Stopped unexpectedly"]],
  ["gone", { ...m, state: "gone" }, false, false, ["stuck", "Gone: no live session"]],
  ["unknown to the board", { role: "studio" }, false, false, ["idle", ""]],
] as const) test(`the chat's robot for a ${name} member`, () => {
  expect(chatBot({ hidden: false }).chatRobotFace(squad, member, working, asks)).toEqual([...face]);
});

test("the chat's robot does not hop on load", () => {
  for (const working of [false, true]) {
    const b = chatBot({ hidden: false });
    b.render(working); b.render(working);
    expect(b.hop()).toBe(false);
  }
});

test("the chat's robot hops when a turn ends, and a new turn ends the hop", () => {
  const b = chatBot({ hidden: false });
  b.render(true); b.render(false);
  expect(b.hop()).toBe(true);
  b.render(true);
  expect(b.hop()).toBe(false);
});

test("the chat's robot does not hop while the page is hidden", () => {
  const doc = { hidden: false }, b = chatBot(doc);
  b.render(true);
  doc.hidden = true; b.render(false);
  expect(b.hop()).toBe(false);
});
