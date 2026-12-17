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
  ["paused", { ...m, pause: { state: "paused" } }, "pause"], ["settled", { ...m, state: "\u26a0 settled" }, "need"],
  ["gone", { ...m, state: "gone" }, "stuck"], ["limited", { ...m, limited: { line: "x" } }, "stuck"],
  ["broken", { ...m, state: "gone", broken: true }, "broken"],
  ["pausing and still working", { ...m, state: "pausing", working: true, pause: { state: "pausing" } }, "work"],
  ["pausing and no longer working", { ...m, state: "pausing", pause: { state: "pausing" } }, "pause"],
  ["resuming", { ...m, state: "resuming", pause: { state: "resuming" } }, "pause"],
  ["paused and limited", { ...m, state: "paused", limited: { line: "x" }, pause: { state: "paused" } }, "stuck"],
  ["paused and moving off a limit", { ...m, state: "paused", limited: { line: "x", switching: true }, pause: { state: "paused" } }, "need"],
  ["paused and broken", { ...m, state: "gone", broken: true, pause: { state: "paused" } }, "broken"],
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
  for (const c of ["rb-body", "rb-blink", "rb-look"]) expect(count(s, `"${c}"`)).toBe(1);
});

const own: Record<string, string[]> = {
  lead: ["rb-fl", "rb-fr", "rb-flag"], thinker: ["rb-bulb", "rb-rays"], builder: ["rb-helmet", "rb-ham", "rb-spark"],
  reviewer: ["rb-glass", "rb-el", "rb-er"], tester: ["rb-flask", "rb-bub"], researcher: ["rb-body", "rb-look"],
};
const styles = page.slice(page.indexOf("<style"), page.indexOf("</style>"));
test("a working Studio bobs whole, hat on, blinking and glancing", () => {
  const s = ROBOT.svg("studio", "work");
  for (const c of ["rb-bob", "rb-blink", "rb-look"]) expect(count(s, `"${c}"`)).toBe(1);
  expect(s.indexOf('"rb-bob"') < s.indexOf("#a0643c")).toBe(true);
  expect(count(s, "rb-hat") + count(s, "rb-body")).toBe(0);
  expect(count(styles, ".rb-bob{animation:rb-bob 1.1s ease-in-out infinite;transform-origin:24px 44px}")).toBe(1);
  expect(count(styles, "rb-w-studio") + count(styles, "rb-tip")).toBe(0);
});
for (const role of roles.filter((r) => r !== "studio")) test(`a working ${role} has its own class, and its parts are animated for that role only`, () => {
  const s = ROBOT.svg(role, "work");
  expect(count(s, `class="rb-w rb-w-${role}"`)).toBe(1);
  for (const part of own[role]) {
    expect(count(s, `class="${part}"`)).toBe(1);
    expect(new RegExp(`:where\\(\\.rb-w-${role}\\) \\.${part}(>\\*)?\\{[^}]*animation:rb-`).test(styles) || part === "rb-look").toBe(true);
  }
});

for (const state of ["awake", "idle", "need", "pause", "stuck", "broken"]) test(`no robot that is ${state} carries a part of the working animations`, () => {
  const parts = ["rb-w", "rb-body", "rb-look", "rb-fl", "rb-fr", "rb-flag", "rb-bulb", "rb-rays", "rb-helmet", "rb-ham", "rb-spark", "rb-glass", "rb-el", "rb-er", "rb-flask", "rb-bub", "rb-bob", "#8b94a5", "#b9784a"];
  for (const role of roles) expect(parts.filter((x) => ROBOT.svg(role, state).includes(x))).toEqual([]);
});

test("with reduced motion no part of a working robot runs an animation", () => {
  expect(count(styles, "@media (prefers-reduced-motion:reduce){.rb-breathe,.rb-blink,.rb-z,.rb-w *{animation:none!important}}")).toBe(1);
});

test("a working robot that is held still shows no rays, spark or bubbles, and the rules that hold it win", () => {
  expect(count(styles, ".rb-rays,.rb-spark,.rb-bub>*{opacity:0}")).toBe(1);
  // a role's rule at more than one class would beat `.chat-mq .robot *{animation:none}`
  expect(styles.match(/^\.rb-w-[^\n]*animation/gm) ?? []).toEqual([]);
  for (const hold of [".chat-turn.mail>.robot *{animation:none}", ".chat-mq .robot *{animation:none}", ".chat-bot[data-still]>.robot *{animation:none}"]) expect(count(styles, hold)).toBe(1);
});

test("the working animations move with transform and opacity only", () => {
  const names = ["march", "foot", "flag", "hmm", "up", "bulb", "rays", "ham", "spark", "helmet", "glass", "scan", "el", "er", "flask", "bub", "lean", "far", "bob"];
  for (const n of names) {
    const frames = styles.match(new RegExp(`@keyframes rb-${n}\\{((?:[^{}]*\\{[^}]*\\})*)\\}`))![1];
    const props = [...frames.matchAll(/\{([^}]*)\}/g)].flatMap((b) => b[1].split(";").map((d) => d.split(":")[0]));
    expect(props.filter((x) => x !== "transform" && x !== "opacity")).toEqual([]);
  }
});

test("idle sleeps: it breathes, has the z, and no open eyes", () => {
  const s = ROBOT.svg("builder", "idle");
  expect(count(s, '"rb-breathe"')).toBe(1);
  expect(count(s, '"rb-z"')).toBe(1);
  expect(count(s, "rb-blink")).toBe(0);
});

for (const role of roles) test(`a paused ${role} is switched off: a grey shell, a dark screen with two upright lines, nothing else`, () => {
  const s = ROBOT.svg(role, "pause");
  const grey = '<g style="filter:grayscale(1);opacity:.6">';
  expect(count(s, grey)).toBe(1);
  // after the grey group: only the screen and the two lines, so no face, glass or badge
  const rest = s.slice(s.lastIndexOf("</g>") + 4);
  const rect = (x: number, y: number, w: number, h: number, q: number, f: string) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${q}" fill="${f}"/>`;
  expect(rest).toBe(rect(10.5, 18.5, 27, 20, 8, "#12151b") + rect(17.6, 22.2, 4.6, 12.6, 1.6, "#969daa") + rect(25.8, 22.2, 4.6, 12.6, 1.6, "#969daa") + "</svg>");
  const shell = s.slice(s.indexOf(grey), s.lastIndexOf("</g>"));
  expect(count(shell, '<rect x="7" y="14.5"')).toBe(1);
  expect(count(shell, '<rect x="14.5" y="42"') + count(shell, '<rect x="27" y="42"')).toBe(2);
  expect(count(s, "rb-") + count(s, "<ellipse") + count(s, "#aeb6c4") + count(s, "M34.6 30.6")).toBe(0);
});
test("the Studio's colour is cream, in the robot and in both message rules", () => {
  expect(count(ROBOT.svg("studio", "awake"), "#f3e6c6") > 0).toBe(true);
  for (const rule of [".chat-turn.mail[data-role=studio]{--rc:#f3e6c6}", ".chat-mq[data-role=studio]{--rc:#f3e6c6}"]) expect(count(styles, rule)).toBe(1);
  expect(count(page.toLowerCase(), "#c3cbd8")).toBe(0);
});

test("a message on its way does not wake a paused member's robot", () => {
  const seen: string[] = [];
  const view = new Function("STOP_WHY", "pauseLabel", "html", "crewDotView",
    `${page.slice(dotFrom, dotTo)}\n${page.slice(from, to).replace("ROBOT.svg(role, st)", "(seen(st), '')")}\nreturn robotView;`
      .replace('"use strict";', ""));
  (globalThis as any).seen = (st: string) => seen.push(st);
  try {
    view({}, () => "Paused", () => "robot", () => "dot")(squad, { ...m, state: "paused", pause: { state: "paused" } }, true);
  } finally { delete (globalThis as any).seen; }
  expect(seen).toEqual(["pause"]);
});

test("held stands still, looks up, with the amber mark", () => {
  const s = ROBOT.svg("builder", "need");
  expect(count(s, "#f2b53d")).toBe(1);
  expect(count(s, "rb-body") + count(s, "rb-look")).toBe(0);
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
  ["paused", { ...m, pause: { state: "paused" } }, false, false, ["pause", "Paused"]],
  ["paused with a reason", { ...m, pause: { state: "paused", reason: "by you" } }, false, false, ["pause", "Paused: by you"]],
  ["paused with a stale turn", { ...m, pause: { state: "paused" } }, true, false, ["pause", "Paused"]],
  ["paused with an open question", { ...m, pause: { state: "paused" } }, false, true, ["need", "Waiting on you"]],
  ["paused at a usage limit", { ...m, limited: { line: "x" }, pause: { state: "paused" } }, false, false, ["stuck", "Usage limit: x"]],
  ["pausing in a turn", { ...m, state: "pausing", pause: { state: "pausing" } }, true, false, ["work", "Working\u2026"]],
  ["pausing and at rest", { ...m, state: "pausing", pause: { state: "pausing" } }, false, false, ["pause", "Pausing"]],
  ["broken", { ...m, state: "gone", broken: true }, true, false, ["broken", "Stopped unexpectedly"]],
  ["gone", { ...m, state: "gone" }, false, false, ["stuck", "Gone: no live session"]],
  ["unknown to the board", { role: "studio" }, false, false, ["idle", ""]],
] as const) test(`the chat's robot for a ${name} member`, () => {
  expect(chatBot({ hidden: false }).chatRobotFace(squad, member, working, asks)).toEqual([...face]);
});
test("the chat's robot for a paused member stays paused while a message is on its way", () => {
  expect(chatBot({ hidden: false }).chatRobotFace(squad, { ...m, pause: { state: "paused" } }, false, false, true)).toEqual(["pause", "Paused"]);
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

// What the line says and offers for an agent that is not there.
const chatLine = (s: any, member: any) => {
  const html = (strings: TemplateStringsArray, ...values: any[]) => ({ strings, values });
  const RestartMember = () => null;
  const { ChatRobot, chatRobotFace } = new Function("STOP_WHY", "pauseLabel", "html", "crewDotView", "useState", "useRef", "useEffect", "document", "RestartMember",
    `${page.slice(dotFrom, dotTo)}\n${page.slice(from, to)}\n${page.slice(chatFrom, chatTo)}\nreturn { ChatRobot, chatRobotFace };`)(
    {}, (x: string) => x, html, () => "dot", (v: any) => [v, () => {}], (v: any) => ({ current: v }), () => {}, { hidden: false }, RestartMember);
  const buttons: { label: string; pri: boolean }[] = [], texts: string[] = [];
  const walk = (n: any) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n === "string") return void texts.push(n);
    if (!n || !n.values) return;
    const i = n.values.indexOf(RestartMember);
    if (i >= 0) buttons.push({ label: n.values[i + 4], pri: !!n.values[i + 5] });
    n.values.forEach(walk);
  };
  walk(ChatRobot({ s, m: member, working: false, asks: false, big: false }));
  return { face: chatRobotFace(s, member, false, false), buttons, texts };
};
const gone = { ...m, state: "gone", broken: true };
for (const [name, s, member, face, buttons] of [
  ["the loop starts it again", squad, { ...gone, down: { kind: "retry" } }, ["broken", "Stopped unexpectedly. Starting again by itself\u2026"], [{ label: "Restart now", pri: false }]],
  ["a restart is under way", squad, { ...gone, down: { kind: "starting" } }, ["broken", "Starting again\u2026"], []],
  ["waiting for a slot", squad, { ...gone, down: { kind: "slot" } }, ["broken", "Stopped unexpectedly. Waiting for a free slot to start again."], []],
  ["the loop gave up", squad, { ...gone, down: { kind: "failed", why: "no such account" } }, ["broken", "Stopped and could not start again."], [{ label: "Restart", pri: true }]],
  ["host out of reach", squad, { ...m, state: "unknown", down: { kind: "host", why: "side-1" } }, ["need", "The host side-1 cannot be reached."], []],
  ["a Studio that stopped", {}, { role: "studio", down: { kind: "stopped" } }, ["broken", "Stopped unexpectedly."], []],
  ["a hung Lead", { lead: { verdict: "hung" } }, { role: "lead", state: "working" }, ["stuck", "Lead hung: working with no output past the hung limit"], [{ label: "Restart", pri: false }]],
  ["an unreachable Lead", { lead: { verdict: "unreachable" } }, { role: "lead", state: "waiting" }, ["stuck", "Lead unreachable: the loop cannot deliver Run mail; it needs a restart"], [{ label: "Restart", pri: false }]],
  ["a Builder of a squad whose Lead is hung", { lead: { verdict: "hung" } }, m, ["idle", ""], []],
  ["a finished Builder", squad, { ...m, state: "done" }, ["idle", ""], []],
  ["a paused Builder", squad, { ...m, pause: { state: "paused" } }, ["pause", "Paused"], []],
] as [string, any, any, string[], unknown[]][]) test(`the chat's robot line: ${name}`, () => {
  const got = chatLine(s, member);
  expect(got.face).toEqual(face);
  expect(got.buttons).toEqual(buttons as any);
});

test("the chat's robot line gives the loop's reason when it gave up", () => {
  expect(chatLine(squad, { ...gone, down: { kind: "failed", why: "no such account" } }).texts).toContain("no such account");
});
