// The board's three small fun moments: a shimmer when a squad's merged count goes up, confetti when a squad finishes,
// and the sky line when nothing needs the operator. The checks as pure functions, the wiring on the real page in happy-dom.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const empty = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8"));
const page = readFileSync(join(ROOT, "web/board.html"), "utf8");

const from = page.indexOf("const MOMENT_GAP_MS"), to = page.indexOf("function confettiAt");
const what = new Function(page.slice(from, to) + "return whatJustHappened;")();
const snap = (squads: any, over: any = {}) => ({ project: "p", at: 1000, down: false, squads, archived: {}, ...over });
const was = snap({ "p/a": { merged: 1, done: false }, "p/b": { merged: 0, done: false } });
const is = (a: any, over: any = {}) => snap({ ...was.squads, "p/a": a }, { at: 6000, ...over });
const none = { merged: [], done: [] };

test("the first payload is nothing", () => expect(what(null, is({ merged: 5, done: true }))).toEqual(none));
test("the same payload again is nothing", () => expect(what(was, was)).toEqual(none));
test("merged +1 is one shimmer", () => expect(what(was, is({ merged: 2, done: false }))).toEqual({ merged: ["p/a"], done: [] }));
test("several merges at once are one shimmer for the row", () => expect(what(was, is({ merged: 4, done: false })).merged).toEqual(["p/a"]));
test("a project switch is nothing", () => expect(what(was, is({ merged: 2, done: true }, { project: "q" }))).toEqual(none));
test("data after a gap is nothing", () => expect(what(was, is({ merged: 2, done: true }, { at: 31000 }))).toEqual(none));
test("data from or after a down loop is nothing", () => {
  expect(what(was, is({ merged: 2, done: true }, { down: true }))).toEqual(none);
  expect(what({ ...was, down: true }, is({ merged: 2, done: true }))).toEqual(none);
});
test("turning done is one burst", () => expect(what(was, is({ merged: 1, done: true }))).toEqual({ merged: [], done: ["p/a"] }));
test("staying done is nothing", () => expect(what(is({ merged: 1, done: true }), is({ merged: 1, done: true }))).toEqual(none));
test("a squad that appears already done is nothing", () => expect(what(snap({}), is({ merged: 1, done: true }))).toEqual(none));
test("a finished squad that leaves the list for Archived is one burst", () => {
  expect(what(was, snap({}, { at: 6000, archived: { "p/a": true } })).done).toEqual(["p/a"]);
});
test("a squad closed with units open is nothing", () => {
  expect(what(was, snap({}, { at: 6000, archived: { "p/a": false } }))).toEqual(none);
});

const squad = (units: string[], over: any = {}) => ({ label: "fixture", topic: "a", status: "running", display_status: "running", topic_plan: null, plans: [], members: [],
  units: units.map((state, i) => ({ slug: "u" + i, state, status: state })), ...over });
const board = (over: any = {}) => ({ ...empty, project: "fixture", projects: [{ label: "fixture" }], loop: {}, needs_you: [], away: [], live_waiting: [], loop_notes: [], header: {}, ...over });

async function after(first: any, second: any, check: (doc: any) => unknown, before?: (w: any) => void) {
  const b = board({ squads: [first] });
  const fx: any = { "board.json": b };
  const r = await mount(b, false, fx, before);
  const doc = r.window.document, proto = r.window.Element.prototype, rect = proto.getBoundingClientRect;
  try {
    await until(() => doc.querySelector("#squads .row.squad"));
    expect(doc.querySelector(".shining, .confetti")).toBeNull();   // never on page load
    // happy-dom lays nothing out: give the row a size. Its windows share this prototype, so it is put back below.
    proto.getBoundingClientRect = () => ({ left: 10, top: 100, width: 800, height: 48 });
    fx["board.json"] = { ...b, squads: [second] };
    const n = r.urls.length;
    r.window.__streams[0].onmessage({ data: "{}" });
    await until(() => r.urls.slice(n).some((u) => u.startsWith("board.json")));
    await check(doc);
    expect(r.errors).toEqual([]);
  } finally { proto.getBoundingClientRect = rect; r.window.happyDOM.close(); }
}

test("page: a merge shimmers through that squad's bar", async () => {
  await after(squad(["done", "dispatched"]), squad(["done", "done"]), async (doc) => {
    await until(() => doc.querySelector("#squads .c-units.shining .bar"));
  });
});

test("page: a squad turning done bursts at most 40 pieces, and they are removed", async () => {
  await after(squad(["done"]), squad(["done"], { status: "done" }), async (doc) => {
    const box: any = await until(() => doc.querySelector("body > .confetti"));
    expect(box.getAttribute("aria-hidden")).toBe("true");
    expect(box.children.length).toBeGreaterThan(0);
    expect(box.children.length).toBeLessThanOrEqual(40);
    await until(() => doc.querySelector(".confetti") === null);
  });
});

const reduced = (w: any) => { w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }); };
test("page: reduced motion gets no shimmer and no confetti", async () => {
  await after(squad(["done", "dispatched"]), squad(["done", "done"], { status: "done" }), async (doc) => {
    await new Promise((r) => setTimeout(r, 600));
    expect(doc.querySelector(".shining, .confetti")).toBeNull();
  }, reduced);
});

async function sky(over: any) {
  const r = await mount(board(over), false);
  try {
    const doc = r.window.document;
    await until(() => doc.querySelector("#squads"));
    expect(r.errors).toEqual([]);
    return !!doc.getElementById("sky");
  } finally { r.window.happyDOM.close(); }
}
const need = { squad: "a", label: "fixture", kind: "question", id: "q1", title: "Which?", text: "Which?", choices: [], options: [] };
for (const [name, shown, over] of [
  ["nothing needs you", true, {}],
  ["only loop notes", true, { loop_notes: [{ project: "fixture", id: "n1", title: "a note", text: "a note" }] }],
  ["a question waits", false, { needs_you: [need] }],
  ["an away spell waits", false, { away: [{ project: "fixture", on: false, unseen: 1, decisions: [] }] }],
  ["the loop is down", false, { loop: { down: true } }],
  ["the loop keeps stalling", false, { loop: { stalling: true } }],
  ["Leads stalled together", false, { stall: { count: 2, minutes: 9 } }],
  ["the backend is not answering", false, { orca_warning: true }],
  ["a member waits for input", false, { live_waiting: ["a"] }],
] as const) test(`page: the sky line ${shown ? "shows" : "stays away"} when ${name}`, async () => expect(await sky(over)).toBe(shown));

test("the sky line stays away while the data is stale or a machine alert is open", () => {
  const f = new Function(page.slice(page.indexOf("function skyShown"), page.indexOf("function SkyLine")) + "return skyShown;")();
  expect(f({}, null, 0)).toBe(true);
  expect(f({}, { msg: "gone" }, 0)).toBe(false);
  expect(f({ machine: { card: {} } }, null, 0)).toBe(false);
  expect(f({ machine: { sides: [{ card: {} }] } }, null, 0)).toBe(false);
});

test("only transform moves, nothing takes a click, and reduced motion stops all of it", () => {
  for (const name of ["bar-shine", "confetti", "sky-drift", "sky-twinkle"]) {
    const frames = page.match(new RegExp(`@keyframes ${name}\\{((?:[^{}]*\\{[^}]*\\})*)\\}`))![1];
    const props = [...frames.matchAll(/[{;]([a-z-]+):/g)].map((m) => m[1]);
    expect([name, props.filter((p) => p !== "transform")]).toEqual([name, []]);
  }
  expect(page.match(/\n\.c-units\.shining \.bar::after\{([^}]*)\}/)![1]).toContain("pointer-events:none");
  expect(page.match(/\n\.confetti\{([^}]*)\}/)![1]).toContain("pointer-events:none");
  expect(page).toContain("@media (prefers-reduced-motion:reduce){.c-units.shining .bar::after,.confetti{display:none}.skyline .drift,.skyline .twinkle{animation:none}}");
});
