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
  ["gone", { ...m, state: "gone" }, "stuck"], ["limited", { ...m, limited: { line: "x" } }, "limit"],
  ["broken", { ...m, state: "gone", broken: true }, "broken"],
  ["pausing and still working", { ...m, state: "pausing", working: true, pause: { state: "pausing" } }, "work"],
  ["pausing and no longer working", { ...m, state: "pausing", pause: { state: "pausing" } }, "pause"],
  ["resuming", { ...m, state: "resuming", pause: { state: "resuming" } }, "pause"],
  ["paused and limited", { ...m, state: "paused", limited: { line: "x" }, pause: { state: "paused" } }, "limit"],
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
const crew = roles.filter((r) => r !== "studio");
const colour: Record<string, string> = { lead: "#6ea8fe", thinker: "#b99cff", builder: "#e59a6c", reviewer: "#5cc8c2", tester: "#a3cf6b", researcher: "#e58fc3" };
test("the Studio is the centre: a white core with a dark screen, no feet or hat, that floats with a halo and his squads' dots", () => {
  for (const st of ["awake", "work", "idle", "need", "stuck"]) {
    const s = ROBOT.svg("studio", st);
    expect(count(s, '<circle cx="24" cy="23" r="17" fill="#eef1f6"/>')).toBe(1);
    expect(count(s, '<rect x="11.5" y="13.5" width="25" height="18" rx="7.5" fill="#12151b"/>')).toBe(1);
    expect(count(s, '<g class="rb-hover"')).toBe(1);
    expect(count(s, '<circle class="rb-halo" cx="24" cy="23" r="19" fill="#eef1f6" filter="url(#rb-glow)"/>')).toBe(1);
    // six dots, one per crew colour, each circling in two moves
    expect(count(s, 'class="rb-ox rb-o')).toBe(6);
    expect(count(s, 'class="rb-oy rb-o')).toBe(6);
    for (const role of crew) expect(count(s, `fill="${colour[role]}"`)).toBe(1);
    // no feet, no hat, no body of a crew robot
    expect(count(s, '<rect x="14.5" y="42"') + count(s, '<rect x="7" y="14.5"') + count(s, "rb-w")).toBe(0);
  }
  expect(count(ROBOT.svg("studio", "work"), '"rb-look"')).toBe(1);
  expect(count(styles, "rb-w-studio") + count(styles, "rb-bob")).toBe(0);
});

test("the Studio's halo breathes and his dots circle him slowly, a quarter turn apart on each axis", () => {
  // the halo clearly breathes: it grows and shrinks and gets brighter and dimmer, 3.2 s a breath (still, it rests at .55)
  expect(count(styles, ".rb-halo{opacity:.55;transform-origin:24px 23px;animation:rb-halo 3.2s ease-in-out infinite}")).toBe(1);
  expect(count(styles, "@keyframes rb-halo{0%,100%{opacity:.45;transform:scale(.9)}50%{opacity:.95;transform:scale(1.12)}}")).toBe(1);
  expect(count(styles, ".rb-ox{animation:rb-ox 4.5s cubic-bezier(.37,0,.63,1) infinite alternate}")).toBe(1);
  expect(count(styles, ".rb-oy{animation:rb-oy 4.5s cubic-bezier(.37,0,.63,1) infinite alternate}")).toBe(1);
  const s = ROBOT.svg("studio", "awake");
  const x = [0, 1, 2, 3, 4, 5].map((i) => Number(styles.match(new RegExp(`\\.rb-ox\\.rb-o${i}\\{animation-delay:-([\\d.]+)s`))![1]));
  const y = [0, 1, 2, 3, 4, 5].map((i) => Number(styles.match(new RegExp(`\\.rb-oy\\.rb-o${i}\\{animation-delay:-([\\d.]+)s`))![1]));
  expect(x).toEqual([0, 1.5, 3, 4.5, 6, 7.5]);
  expect(y).toEqual(x.map((d) => d + 2.25));
  // held still (a hold rule or reduced motion), each dot stands where its own transforms put it: on the ring, all six apart
  const at = [...s.matchAll(/class="rb-ox rb-o\d" transform="translate\(([-\d.]+) 0\)"[^>]*><circle class="rb-oy rb-o\d" cx="24" cy="41"[^>]*transform="translate\(0 ([-\d.]+)\)"/g)]
    .map((m) => [24 + Number(m[1]), 41 + Number(m[2])]);
  expect(at.length).toBe(6);
  for (const [px, py] of at) expect(Math.abs(((px - 24) / 21) ** 2 + ((py - 41) / 4.6) ** 2 - 1) < 0.08).toBe(true);
  expect(new Set(at.map((q) => q.join())).size).toBe(6);
  // the page carries the one blur the halos share
  expect(count(page, '<filter id="rb-glow"')).toBe(1);
});

for (const st of ["pause", "broken"]) test(`a ${st} Studio is switched off: grey, no halo, his dots grey and still, two upright lines for a face`, () => {
  const s = ROBOT.svg("studio", st);
  const grey = '<g filter="grayscale(1)" opacity=".6">';
  expect(count(s, grey)).toBe(1);
  expect(count(s, "rb-")).toBe(0);
  expect(count(s, "rb-glow") + count(s, "animation")).toBe(0);
  const shell = s.slice(s.indexOf(grey), s.lastIndexOf("</g>"));
  expect(count(shell, '<circle cx="24" cy="23" r="17"')).toBe(1);
  expect(count(shell, 'fill="#7d838f"')).toBe(6);
  for (const role of crew) expect(count(s, colour[role])).toBe(0);
  const rect = (x: number, y: number, w: number, h: number, q: number, f: string) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${q}" fill="${f}"/>`;
  expect(s.slice(s.lastIndexOf("</g>") + 4)).toBe(rect(11.5, 13.5, 25, 18, 7.5, "#12151b") + rect(17.6, 17, 4.6, 12.6, 1.6, "#969daa") + rect(25.8, 17, 4.6, 12.6, 1.6, "#969daa") + "</svg>");
});

test("the Studio shows a spark when he is asked and holds up a note when his answer is in", () => {
  const spark = ROBOT.svg("studio", "awake", "spark"), up = ROBOT.svg("studio", "awake", "up");
  expect(count(spark, '<g class="rb-ask">')).toBe(1);
  expect(count(spark, "rb-note")).toBe(0);
  expect(count(up, '<g class="rb-note">')).toBe(1);
  expect(count(up, "rb-ask")).toBe(0);
  expect(count(ROBOT.svg("studio", "awake"), "rb-ask") + count(ROBOT.svg("studio", "awake"), "rb-note")).toBe(0);
  // switched off he does neither
  for (const x of ["spark", "up"]) expect(count(ROBOT.svg("studio", "pause", x), "rb-")).toBe(0);
  // with reduced motion both still show: only their movement stops
  expect(count(styles, ".rb-ask{") + count(styles, ".rb-note{")).toBe(2);
  expect(/\.rb-ask\{[^}]*opacity:0/.test(styles) || /\.rb-note\{[^}]*opacity:0/.test(styles)).toBe(false);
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
  expect(count(styles, "@media (prefers-reduced-motion:reduce){.rb-breathe,.rb-blink,.rb-z,.rb-w *,.rb-centre *{animation:none!important}}")).toBe(1);
  // the Studio's centre: no float, no breathing halo, the dots stand in their ring
  for (const st of ["awake", "work", "idle"]) expect(count(ROBOT.svg("studio", st), '<svg viewBox="0 0 48 48" aria-hidden="true" class="rb-centre">')).toBe(1);
});

test("a working robot that is held still shows no rays, spark or bubbles, and the rules that hold it win", () => {
  expect(count(styles, ".rb-rays,.rb-spark,.rb-bub>*{opacity:0}")).toBe(1);
  // a role's rule at more than one class would beat `.chat-mq .robot *{animation:none}`
  expect(styles.match(/^\.rb-w-[^\n]*animation/gm) ?? []).toEqual([]);
  for (const hold of [".chat-turn.mail>.robot *{animation:none}", ".chat-mq .robot *{animation:none}", ".chat-bot[data-still]>.robot *{animation:none}"]) expect(count(styles, hold)).toBe(1);
});

test("the working animations move with transform and opacity only", () => {
  const names = ["march", "foot", "flag", "hmm", "up", "bulb", "rays", "ham", "spark", "helmet", "glass", "scan", "el", "er", "flask", "bub", "lean", "far", "hover", "halo", "ox", "oy", "ask", "note"];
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

for (const role of crew) test(`a paused ${role} is switched off: a grey shell, a dark screen with two upright lines, nothing else`, () => {
  const s = ROBOT.svg(role, "pause");
  const grey = '<g filter="grayscale(1)" opacity=".6">';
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
test("the Studio's colour is white, in the robot and in both message rules", () => {
  expect(count(ROBOT.svg("studio", "awake"), "#eef1f6") > 0).toBe(true);
  for (const rule of [".chat-turn.mail[data-role=studio]{--rc:#eef1f6}", ".chat-mq[data-role=studio]{--rc:#eef1f6}"]) expect(count(styles, rule)).toBe(1);
  expect(count(page.toLowerCase(), "#f3e6c6")).toBe(0);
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

for (const role of roles) test(`a ${role} at its usage limit is grey with shut eyes and a blinking empty battery, and does not move`, () => {
  const s = ROBOT.svg(role, "limit");
  expect(count(s, 'class="rb-batt"')).toBe(1);
  expect(count(s, "#f0675b")).toBe(1);
  expect(count(s, "#f2b53d") > 0).toBe(true);
  expect(count(s, 'filter="grayscale(1)"')).toBe(1);
  expect(count(s, "rb-body") + count(s, "rb-look") + count(s, "rb-w") + count(s, "rb-blink")).toBe(0);
  expect(count(ROBOT.svg(role, "stuck"), "rb-batt")).toBe(0);
});

test("the battery blinks slowly and stands still with reduced motion; the limit words are amber", () => {
  expect(count(styles, ".rb-batt{animation:rb-batt 3s ease-in-out infinite}")).toBe(1);
  expect(count(styles, "@media (prefers-reduced-motion:reduce){.rb-batt{animation:none!important}}")).toBe(1);
  expect(count(styles, ".chat-bot[data-state=limit] .chat-botsay{color:var(--amber)}")).toBe(1);
});

test("a limited Studio's robot is the limit look with the reset words", () => {
  const st = { role: "studio", limited: { line: "x", wait_label: "resets 23:00" } };
  expect(robotState(squad, st)).toBe("limit");
  expect(robotState(squad, { ...st, limited: { line: "x", switching: true } })).not.toBe("limit");
  expect(count(ROBOT.svg("studio", "limit"), "rb-batt")).toBe(1);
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
  ["paused at a usage limit", { ...m, limited: { line: "x" }, pause: { state: "paused" } }, false, false, ["limit", "Usage limit: x"]],
  ["at a usage limit with a reset", { ...m, limited: { line: "x", wait_label: "resets 23:00" } }, true, false, ["limit", "Usage limit \u00b7 resets 23:00"]],
  ["moving off a usage limit", { ...m, limited: { line: "x", switching: true } }, true, false, ["work", "Working\u2026"]],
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

// studio-awake: the Studio at rest is awake like the picked drawing; the spark shows while a sent question waits.
test("the Studio at rest has open eyes, the crew's smile, full opacity and no Z", () => {
  const s = ROBOT.svg("studio", "idle");
  expect(s).toBe(ROBOT.svg("studio", "awake"));
  expect(count(s, "rb-z")).toBe(0);
  expect(count(s, 'opacity=".72"')).toBe(0);
  expect(count(s, "rb-blink")).toBe(1);
});
test("a crew robot at rest still sleeps", () => {
  const s = ROBOT.svg("builder", "idle");
  expect(count(s, "rb-z")).toBe(1);
  expect(count(s, 'opacity=".72"')).toBe(1);
});
test("the corner shows the spark while a sent question waits and the note once it is answered", () => {
  const corner = page.slice(page.indexOf("function StudioCorner("), page.indexOf("function RestartStudioDialog("));
  expect(count(corner, 'a.state === "waiting"')).toBe(1);
  expect(count(corner, 'onIt && !isOpen ? "spark" : seen.some((x) => x.answer) ? "up" : !isOpen && seen.some((x) => waiting[x.st.label]) ? "spark" : undefined')).toBe(1);
});
