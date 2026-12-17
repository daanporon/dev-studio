// The Squads table and the opened squad: rows open from the keyboard, Exposed only with a page, Start squad leads and
// the project-wide controls sit in one menu. The real page mounted in happy-dom on a fixture board.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { explainState, framingLine } from "../../bin/board/board-data";
import { mount } from "./board-mount";

const ROOT = join(import.meta.dir, "..", "..");
const empty = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8"));
const page = readFileSync(join(ROOT, "web/board.html"), "utf8");
const squad = (topic: string, over: any = {}) => ({ label: "fixture", topic, status: "running", display_status: "implementing", topic_plan: null, plans: [], members: [], units: [], ...over });
const archived = { label: "fixture", topic: "old", framing: "an old one", progress: { total: 1, done: 1 }, prs: [], plans: [], closed_at: "2026-01-02T00:00:00Z" };
const board = (squads: any[], over: any = {}) => ({ ...empty, project: "fixture", project_controls: true, projects: [{ label: "fixture" }], squads, archived: [archived], needs_you: [], loop_notes: [], ...over });
const wait = (ms = 60) => new Promise((x) => setTimeout(x, ms));

async function open(b: any) {
  const r = await mount(b, false, { "api/asked?": { rows: [], more: null } }, () => {});
  const w = r.window, doc = w.document, asked: string[] = [];
  w.confirm = (text: string) => { asked.push(text); return false; };
  const q = (sel: string) => doc.querySelector(sel) as any, qa = (sel: string) => [...doc.querySelectorAll(sel)] as any[];
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  return { r, w, q, qa, click, asked, close: () => w.happyDOM.close() };
}

test("a row's arrow is a button that opens and closes its squad once per press", async () => {
  const t = await open(board([squad("alpha", { name: "Alpha work" })]));
  try {
    for (const row of ['[id="sq-fixture/alpha"]', "#archived .row.squad"]) {
      const arrow = t.q(row + " .caret");
      expect(arrow.tagName).toBe("BUTTON");
      expect(arrow.getAttribute("type")).toBe("button");
      expect(arrow.getAttribute("aria-label")).toContain("Squad ");
      const body = () => t.q('[id="' + arrow.getAttribute("aria-controls") + '"]');
      expect(arrow.getAttribute("aria-expanded")).toBe("false");
      expect(body().querySelector(".detail")).toBeNull();
      await t.click(arrow);
      expect(arrow.getAttribute("aria-expanded")).toBe("true");
      expect(body().querySelector(".detail")).not.toBeNull();
      await t.click(arrow);
      expect(arrow.getAttribute("aria-expanded")).toBe("false");
      await t.click(t.q(row));   // the rest of the row still opens it
      expect(arrow.getAttribute("aria-expanded")).toBe("true");
    }
    expect(t.r.errors).toEqual([]);
  } finally { t.close(); }
});

test("with no page on any squad there is no Exposed heading and no cell for it", async () => {
  const t = await open(board([squad("alpha"), squad("beta", { exposed_summary: { open: 0, down: 0 } })]));
  try {
    expect(t.qa(".tbl .c-open").length).toBe(0);
    expect(t.q("#squads .tbl").className).toContain("noexp");
  } finally { t.close(); }
});

test("one squad with a page brings the column back for every row", async () => {
  const t = await open(board([squad("alpha"), squad("beta", { exposed_summary: { open: 1, down: 0 } })]));
  try {
    expect(t.qa("#squads .row .c-open").length).toBe(3);
    expect(t.q("#squads .tbl").className).not.toContain("noexp");
    expect(t.qa("#archived .c-open").length).toBe(0);
  } finally { t.close(); }
});

test("the line under a name is the cleaned framing", async () => {
  const framing = "## Goal\nfix #12 first\n\n## Attached images\n\nThe operator attached these images.\n- /made-up/a.png\n";
  expect(framingLine(framing)).toBe("Goal\nfix #12 first");
  expect(framingLine("see\n## Attached files\n- b.txt")).toBe("see");
  expect(framingLine("#12 is the one")).toBe("#12 is the one");
  const t = await open(board([squad("alpha", { framing, framing_line: framingLine(framing) })]));
  try { expect(t.q('[id="sq-fixture/alpha"] .sub').textContent).toBe("Goal\nfix #12 first"); } finally { t.close(); }
});

test("Start squad is the main button; Reload all and Pause all are in one menu with their confirms", async () => {
  const t = await open(board([squad("alpha")]));
  try {
    const start = t.qa(".sqctl button").find((b) => b.textContent === "Start squad");
    expect(start.className).toContain("pri");
    const trigger = t.q(".sqctl .sq-all-menu"), menu = trigger.parentElement.querySelector(".amenu");
    expect(menu.hidden).toBe(true);
    const items = () => [...menu.querySelectorAll("button")] as any[];
    expect(items().map((b) => b.textContent)).toEqual(["Reload all", "Pause all"]);
    expect(t.q(".sq-paused")).toBeNull();
    for (const b of items()) { await t.click(trigger); expect(menu.hidden).toBe(false); await t.click(b); expect(menu.hidden).toBe(true); }
    expect(t.asked[0]).toBe("Reload instructions in every squad of fixture?");
    expect(t.asked[1]).toStartWith("Pause project fixture? ");
    expect(t.r.errors).toEqual([]);
  } finally { t.close(); }
});

test("a paused project says so while the menu is closed", async () => {
  const t = await open(board([squad("alpha")], { projects: [{ label: "fixture", pause: { state: "paused" } }] }));
  try {
    expect(t.q(".sqctl .sq-paused").textContent).toBe("Project paused");
    expect(t.q(".sqctl .sq-all-menu").parentElement.querySelector(".amenu").hidden).toBe(true);
  } finally { t.close(); }
});

test("a paused squad's pill is grey like a suspended one, not the amber of waiting on you", async () => {
  const of = (state: string) => squad(state, { display_status: state, display_key: state });
  const t = await open(board(["paused", "suspended", "waiting-on-you", "pausing", "resuming"].map(of)));
  try {
    const style = t.w.document.createElement("style");   // mount() leaves the page's stylesheet out
    style.textContent = [...page.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
    t.w.document.head.appendChild(style);
    const look = (state: string) => {
      const css = t.w.getComputedStyle(t.q('[id="sq-fixture/' + state + '"] .pill'));
      return css.color + " on " + css.backgroundColor;
    };
    expect(t.q('[id="sq-fixture/paused"] .pill').textContent).toBe("Paused");
    expect(look("paused")).toBe(look("suspended"));
    expect(look("paused")).not.toBe(look("waiting-on-you"));
    expect(look("pausing")).toBe(look("waiting-on-you"));
    expect(look("resuming")).toBe(look("waiting-on-you"));
    // the board is dark only, so this is the one pair to read
    const hex = (re: RegExp) => page.match(re)![1];
    const lum = (h: string) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      .map((c) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const [lo, hi] = [lum(hex(/\.pill\{[^}]*background:#([0-9a-f]{6})/)), lum(hex(/--mut:#([0-9a-f]{6})/))].sort((p, q) => p - q);
    expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
  } finally { t.close(); }
});

test("no state explanation says (computed) or names the loop", () => {
  for (const key of ["planning", "queued", "held-only", "wrapping-up", "thinking", "archiving", "suspending", "failed"]) {
    const e = explainState(key)!;
    expect(e.set_by + " " + e.means).not.toMatch(/computed|the loop|the spawn/);
  }
});

test("the question boxes keep arrow and title on one line, and the graph takes the board's font", () => {
  expect(page).toContain(".box.past>summary>h3{display:inline-flex;margin:0}\n.box.past[open]");
  expect(page).toContain("themeVariables: { fontFamily }");
});
