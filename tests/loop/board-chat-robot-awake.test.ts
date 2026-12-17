// The chat robot wakes while a message is on its way to the shown member, on the bottom line and on its tab, and a chat send
// that worked raises no "done" notice.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "..", "..", "web", "board.html"), "utf8");
const cut = (a: string, b: string) => page.slice(page.indexOf(a), page.indexOf(b, page.indexOf(a)));
const dot = cut("function crewDot(", "\n}\n") + "\n}\n";
const { chatReading, chatRobotFace, robotView } = new Function("STOP_WHY", "pauseLabel", "html", "crewDotView",
  `${dot}
${cut("const chatRobotFace =", "function ChatRobot(")}
${cut("const ROBOT = (() => {", "const crewDotView = ")}
return { chatReading, chatRobotFace, robotView };`)(
  {}, (s: string) => s, (_: unknown, ...v: unknown[]) => v, () => "dot");

const now = 10_000, squad = { lead: { verdict: null } };
const idle = { role: "builder", state: "waiting" };
const send = (state: string, more: object = {}) => ({ id: 7, state, at: now - 20, done_at: state === "typing" || state === "queued" ? null : now - 10, ...more });
const face = (sends: object[], working = false, asks = false, turns: object[] = [], m: object = idle) =>
  chatRobotFace(squad, m, working, asks, chatReading(turns, sends, working, now, new Set()));
const reading = ["work", "Reading your message…"];

for (const state of ["typing", "sent", "turn started"]) {
  test(`a ${state} send wakes the robot`, () => expect(face([send(state)])).toEqual(reading));
  test(`a ${state} send with the member working says Working`, () => expect(face([send(state)], true)).toEqual(["work", "Working…"]));
}
for (const state of ["queued", "failed", "cancelled", "not taken"]) {
  test(`a ${state} send leaves the robot asleep`, () => expect(face([send(state)])).toEqual(["idle", ""]));
  test(`a ${state} send with the member working says Working`, () => expect(face([send(state)], true)).toEqual(["work", "Working…"]));
}
test("no send, no waking", () => expect(face([])).toEqual(["idle", ""]));
test("only the newest send counts", () => {
  expect(face([send("sent"), send("failed", { id: 8 })])).toEqual(["idle", ""]);
});
test("an old send never wakes it", () => {
  expect(face([send("turn started", { done_at: now - 600 })])).toEqual(["idle", ""]);
});
test("a reply after the send ends it; one from before does not", () => {
  expect(face([send("turn started")], false, false, [{ role: "assistant", at: now - 5 }])).toEqual(["idle", ""]);
  expect(face([send("turn started")], false, false, [{ role: "assistant", at: now - 30 }])).toEqual(reading);
});
test("a turn that ran and ended puts it back to sleep, and a newer send wakes it again", () => {
  const ran = new Set(), sends = [send("turn started")];
  expect(chatReading([], sends, false, now, ran)).toBe(true);
  expect(chatReading([], sends, true, now, ran)).toBe(false);
  expect(chatReading([], sends, false, now, ran)).toBe(false);
  expect(chatReading([], [...sends, send("sent", { id: 8 })], false, now, ran)).toBe(true);
});
test("work during a send that is still being typed is not its turn", () => {
  const ran = new Set();
  chatReading([], [send("typing")], true, now, ran);
  expect(chatReading([], [send("sent")], false, now, ran)).toBe(true);
});

test("reading comes before waiting on you, and after broken and stuck", () => {
  expect(face([send("sent")], false, true)).toEqual(reading);
  expect(face([], false, true)).toEqual(["need", "Waiting on you"]);
  expect(face([send("sent")], false, false, [], { ...idle, state: "gone" })[0]).toBe("stuck");
  expect(face([send("sent")], false, false, [], { ...idle, state: "gone", broken: true })[0]).toBe("broken");
  expect(face([send("sent")], false, false, [], { ...idle, down: { kind: "stopped" } })[1]).toBe("Stopped unexpectedly.");
});

const tab = (m: object, on: boolean) => JSON.stringify(robotView(squad, m, on));
test("the tab robot wakes with the bottom one, and sleeps with it", () => {
  expect(tab(idle, true)).toContain('"work"');
  expect(tab(idle, true)).toContain('"reading your message"');
  expect(tab(idle, false)).toContain('"idle"');
  expect(tab({ ...idle, state: "gone", broken: true }, true)).toContain('"broken"');
  expect(tab({ ...idle, state: "gone" }, true)).toContain('"stuck"');
});
test("only the shown member's tab is told a message is on its way", () => {
  expect(page.split("chatTabMember(squad, m), on && reading)").length).toBe(2);
});

const toastOf = new Function("mine", "sentQ", "resetOutcome", "act", `${cut("function toastOf(e) {", "\n}\n")}\n}\nreturn toastOf;`)(new Set([5]), new Map(), String, String);
const done = (kind: string, result: object) => toastOf({ kind: "request_done", payload: { id: 5, kind, result } });
test("a chat send that worked raises no done notice", () => {
  expect(done("chat", { ok: true, state: "turn started" })).toBeNull();
  expect(done("reload", { ok: true })).toBe("done: reload (request #5)");
});
test("a chat send that failed still says so", () => {
  expect(done("chat", { ok: false, error: "no such member" })).toBe("request #5 (chat) failed: no such member");
});

test("the robot line is at the bottom of the chat area: outside the scrolling log and its live region, not in the message box area", () => {
  const log = cut('<div class="chat-log" ref=${log}', '<div class="chat-foot">');
  expect(log.split("robot(false)").length).toBe(1);
  expect(cut('<div class="chat-foot">', "${quote &&")).toContain("rows.length > 0 && robot(false)}</div>");
  expect(page.split("robot(false)").length).toBe(2);
});
test("the text fades out above the robot line, only while there is one, and ends clear of the fade", () => {
  expect(page).toContain(".chat-wrap:has(>.chat-foot>:is(.chat-bot,.chat-work))>.chat-log{padding-bottom:16px;");
  expect(page).toContain("mask-image:linear-gradient(#000 calc(100% - 14px),transparent)}");
});
test("jump-to-newest sits right above the send button, 4 px clear of the divider, in room that is always kept", () => {
  expect(page).toContain(".chat-foot>.chat-bot:not(.big){margin-right:64px}");
  expect(page).toContain(".chat-foot:has(>.chat-bot:not(.big))>.chat-down{right:25px;bottom:4px;background:var(--panel2)}");
});
test("without a robot line, jump-to-newest floats over the chat's bottom right", () => {
  expect(page).toContain(".chat-down{position:absolute;right:18px;bottom:calc(100% + 10px);");
});
test("on a phone jump-to-newest is drawn as big as the send button, with a 44 px tap area that ends at the divider", () => {
  expect(page).toContain('>.chat-down::after{content:"";position:absolute;left:-7px;right:-7px;top:-9px;bottom:-5px}');
  expect(page).toContain(".btn.chat-down{right:21px;width:34px;height:34px;min-height:34px;min-width:34px}");
  expect(page).toContain(">.chat-down::after{left:-6px;right:-6px;top:-7px}");
});
