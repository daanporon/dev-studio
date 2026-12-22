// The one way a check in tests/browser/ opens, loads, reloads and closes a page; tests/browser-pages.sh refuses any other.
// - Open with openContext(), load with load() or reload(), close with close().
// - A page is ready when what it is for has been drawn, never after a quiet network and a fixed pause: by default the
//   board's data (BOARD), for another page its own condition.
// - click() waits for its target. Use clickIfThere() for something that may rightly be absent.
// - failed() leaves a screenshot and the visible text of a page that did not open, and says what it was waiting for.
import { writeFileSync } from "node:fs";

export type Ready = { what: string; js: string };
// board.html draws only its header, saying "loading…" or "board.json failed: …", until board.json has been read.
const BOARD: Ready = { what: "the board's data", js: `(() => { const r = document.getElementById("root"); if (!r || !r.firstElementChild) return false;
  const m = r.querySelector(":scope > .wrap > .hdr:only-child > .meta"); return !(m && /^(loading…|board\\.json failed)/.test(m.textContent)); })()` };

const LOAD_MS = 15000, CLICK_MS = 5000;
const waited = new WeakMap<object, string>();   // page -> the last thing it waited for and did not get

// --list runs without a browser.
export const noBrowser = { newContext() { throw new Error("--list reached the browser: a check does not ask mine() first"); } };
export const openContext = (browser: any, options: any): Promise<any> => browser.newContext(options);

// Polled from here: waitForFunction evals the condition inside the page on each later tick, which a page's CSP refuses.
const drawn = async (p: any, ready: Ready): Promise<boolean> => {
  const until = Date.now() + LOAD_MS;
  for (;;) {
    try { if (await p.evaluate(ready.js)) return true; }
    catch (e: any) { if (!/context was destroyed/i.test(e?.message)) throw e; }   // the page navigated under the poll
    if (Date.now() >= until) return false;
    await p.waitForTimeout(100);
  }
};
// A page whose scripts from the CDN stalled stays blank for good, so a load that draws nothing is tried once more.
const settle = async (p: any, ready: Ready) => {
  if (await drawn(p, ready)) return;
  console.log(`  ${ready.what} not there after ${LOAD_MS / 1000} s at ${p.url()}: reloading once`);
  await p.reload();
  if (await drawn(p, ready)) return;
  waited.set(p, ready.what);
  throw new Error(`waited twice ${LOAD_MS / 1000} s for ${ready.what} at ${p.url()}`);
};
export const load = async (p: any, url: string, ready: Ready = BOARD) => { await p.goto(url); await settle(p, ready); };
export const reload = async (p: any, ready: Ready = BOARD) => { await p.reload(); await settle(p, ready); };

// A route handler that is still fetching when its page closes crashes the whole run, so the routes go first.
export const close = async (ctx: any) => {
  for (const p of ctx.pages()) await p.unrouteAll({ behavior: "ignoreErrors" });
  await ctx.unrouteAll({ behavior: "ignoreErrors" });
  await ctx.close();
};

const target = (p: any, sel: string, text?: RegExp | string) => (text ? p.locator(sel).filter({ hasText: text }) : p.locator(sel)).first();
const press = async (p: any, l: any) => { await l.click(); await p.waitForTimeout(500); return true; };
export const appears = async (p: any, l: any, what: string, state: "attached" | "visible" = "attached") => {
  try { await l.waitFor({ state, timeout: CLICK_MS }); return true; }
  catch (e: any) { if (e?.name !== "TimeoutError") throw e; waited.set(p, what); return false; }
};
// An opener's own wait for what it opens.
export const shown = (p: any, sel: string, state: "attached" | "visible" = "visible") => appears(p, p.locator(sel).first(), sel, state);
export const click = async (p: any, sel: string, text?: RegExp | string): Promise<boolean> => {
  const l = target(p, sel, text);
  return (await appears(p, l, `${sel}${text ? ` with ${text}` : ""} to click`)) && press(p, l);
};
export const clickIfThere = async (p: any, sel: string, text?: RegExp | string): Promise<boolean> => {
  const l = target(p, sel, text);
  return (await l.count()) > 0 && press(p, l);
};

// `file` is the path without an extension.
export const failed = async (p: any, file: string): Promise<string> => {
  await p.screenshot({ path: `${file}.png` });
  writeFileSync(`${file}.txt`, await p.evaluate(() => document.body.innerText));
  return waited.has(p) ? `waiting for ${waited.get(p)}` : "no element it was waiting for is recorded";
};
