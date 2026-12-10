// web/board.html has one pop-up message helper (sayFor), one delayed-scroll helper (scrollSoon) and one dialog part (Dialog).
// A new hand-written copy fails here, with the line and the helper to use.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8");

/** The source of a top-level `function name(…)`, to its closing brace. */
function source(name: string): string {
  const i = page.indexOf(`\nfunction ${name}(`);
  expect(i).toBeGreaterThan(-1);
  return page.slice(i + 1, page.indexOf("\n}\n", i) + 2);
}
/** Each `setTimeout(…)` call with its line number, read to the matching parenthesis. */
function timers(text: string): { line: number; call: string }[] {
  return [...text.matchAll(/\bsetTimeout\(/g)].map((m) => {
    let i = m.index! + m[0].length, depth = 1;
    for (; i < text.length && depth; i++) depth += text[i] === "(" ? 1 : text[i] === ")" ? -1 : 0;
    return { line: text.slice(0, m.index).split("\n").length, call: text.slice(m.index!, i) };
  });
}
// The page without the two helpers, with their lines kept so numbers still match.
const rest = ["sayFor", "scrollSoon"].reduce((t, n) => t.replace(source(n), source(n).replace(/[^\n]/g, "")), page);
const copies = (wanted: RegExp, use: string) => timers(rest).filter((t) => wanted.test(t.call)).map((t) => `web/board.html:${t.line}: ${use}`);

test("a pop-up message is shown with sayFor, never with its own timer", () => {
  const use = "use sayFor(toast, ms)(text) instead of a hand-written message timer";
  expect(copies(/\w*[Tt]oast\w*\(null\)/, use)).toEqual([]);
  const stray = rest.split("\n").flatMap((l, i) => l.includes("toastTimer") && l !== "let toastTimer;" ? [`web/board.html:${i + 1}: ${use}`] : []);
  expect(stray).toEqual([]);
});

test("a delayed scroll to an element is done with scrollSoon", () => {
  expect(copies(/scrollIntoView/, "use scrollSoon(id, options) instead of a timer that finds an element and scrolls to it")).toEqual([]);
});

test("sayFor shows the text and clears it after 6 seconds, or after the time given", () => {
  const waits: number[] = [], shown: unknown[] = [];
  const sayFor = new Function("setTimeout", "clearTimeout", `let toastTimer; ${source("sayFor")} return sayFor;`)(
    (f: () => void, ms: number) => { waits.push(ms); f(); }, () => {});
  sayFor((t: unknown) => shown.push(t))("sent");
  sayFor((t: unknown) => shown.push(t), 2200)("copied");
  expect(waits).toEqual([6000, 2200]);
  expect(shown).toEqual(["sent", null, "copied", null]);
});

test("scrollSoon finds the element after the delay, opens it when asked, scrolls, then calls back", () => {
  const seen: unknown[] = [], el = { open: false, scrollIntoView: (how: unknown) => seen.push(how) };
  const scrollSoon = new Function("document", "setTimeout", `${source("scrollSoon")} return scrollSoon;`)(
    { getElementById: (id: string) => id === "here" ? el : null }, (f: () => void, ms: number) => { seen.push(ms); f(); });
  scrollSoon("gone", { open: true });
  expect(seen).toEqual([50]);
  scrollSoon("here", { block: "nearest", behavior: null, ms: 60 });
  expect(el.open).toBe(false);
  scrollSoon("here", { open: true, then: (found: unknown) => seen.push(found === el) });
  expect(el.open).toBe(true);
  expect(seen).toEqual([50, 60, { block: "nearest" }, 50, { behavior: "smooth", block: "start" }, true]);
});

// The windows still built by hand: the chat pop-ups, the question window, Settings, Start squad and the plan viewer each
// keep their own Escape; RevokePlan and UpdateCommits are ones the phone check's fixture cannot open. Only ever shorten it.
const HAND_BUILT = ["App", "AskOverlay", "ChatPanel", "MessagesPanel", "RevokePlan", "Settings", "StartSquad", "UpdateCommits"];

test("a dialog is drawn with the shared Dialog part, not a hand-built .modal", () => {
  const lines = page.split("\n");
  let fn = "";
  const built = lines.flatMap((l, i) => {
    const m = /^function (\w+)\(/.exec(l);
    if (m) fn = m[1];
    return /class=(?:"modal[" ]|\$\{"modal[" ])/.test(l) ? [{ fn, line: i + 1 }] : [];
  });
  const stray = built.filter((b) => b.fn !== "Dialog" && !HAND_BUILT.includes(b.fn)).map((b) => `web/board.html:${b.line}: ${b.fn} builds its own .modal; use <\${Dialog}>`);
  expect(stray).toEqual([]);
  // Each name on the list still builds one, so a moved one leaves the list.
  expect(HAND_BUILT.filter((n) => !built.some((b) => b.fn === n))).toEqual([]);
});
