// board-settings-dom.ts — what the Settings tests read off a setting row (DESIGN.md, "Setting row"), so a change to
// the row's markup changes one file. Each takes the document (or any element) and a key.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount";

export const ROW = "#settings .srow";

// The row of one setting, or null.
export const row = (doc: any, key: string) => doc.querySelector(`${ROW}[data-key="${key}"]`);
// Its editable field: the input, select or textarea in its control (the first one of a multi-value row).
export const control = (doc: any, key: string) => row(doc, key)?.querySelector(".srow-ctl input, .srow-ctl select, .srow-ctl textarea") ?? null;
// Its status line's words (source, then the last change, joined by " · "), or null when the row has none (a default).
export const status = (doc: any, key: string) => {
  const s = row(doc, key)?.querySelector(".srow-status");
  return s ? [...s.querySelectorAll(".srow-src, .srow-chg")].map((e: any) => e.textContent).join(" · ") : null;
};
// The status line's buttons (undo, reset), by their text.
export const actions = (doc: any, key: string) => [...(row(doc, key)?.querySelectorAll(".srow-status button") ?? [])].map((b: any) => b.textContent);
// The keys of every setting row shown, in page order (the Notifications switch and sound note are rows without one).
export const keys = (doc: any) => [...doc.querySelectorAll(ROW + "[data-key]")].map((r: any) => r.getAttribute("data-key"));
// The keys a category's Host tab shows for its chosen host, in page order: the rows of a host's keys and the block
// rows (main's working hours) alike.
export const hostKeys = (doc: any) => [...doc.querySelectorAll("#settings .host-group [data-key]")].map((e: any) => e.getAttribute("data-key"));

// The board mounted with Settings one click away: `limits` (one Review setting by default) and `fixtures` answer, every
// other read is left unanswered.
export const ROOT = join(import.meta.dir, "..", "..");
export const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
export const LIMITS = [{ group: "Review", key: "review_rounds", comment: "how many rounds", value: "3", source: "default", env: "" }];

export async function settingsPage({ width = 1280, hash = "", extra = {}, limits = { limits: LIMITS, groups: ["Review"] }, fixtures = {} }:
  { width?: number; hash?: string; extra?: any; limits?: any; fixtures?: Record<string, any> } = {}) {
  const board = { ...JSON.parse(readFileSync(join(ROOT, "tests/fixtures/board-empty.json"), "utf8")), project: "p", page_version: "v1", ...extra };
  const answered = ["api/limits", "api/messages", ...Object.keys(fixtures)];
  const r = await mount(board, false, { "api/limits": limits, ...fixtures }, (w) => {
    w.happyDOM.setViewport({ width, height: 800 });
    if (hash) w.location.hash = hash;
    // The other sections' reads never answer, so each stays on its loading line.
    const f = w.fetch;
    w.fetch = (url: string, init?: any) => (String(url).startsWith("api/") && !answered.some((a) => String(url).split("?")[0] === a) ? new Promise(() => {}) : f(url, init));
  });
  const w = r.window, doc = w.document;
  const $ = (sel: string) => doc.querySelector(sel) as any;
  // A function waits for the element it finds (the page shows rows only once its reads answer); an element is clicked at once.
  const click = async (el: any) => { el = typeof el === "function" ? await until(el) : el; el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await tick(); };
  const esc = async (el: any = doc.body) => { el.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await tick(); };
  const item = (name: string) => [...doc.querySelectorAll("#settings .set-tab")].find((b: any) => b.textContent === name) as any;
  const current = () => [...doc.querySelectorAll('#settings [aria-current="page"]')].map((b: any) => b.textContent);
  const gear = () => $(".set-open");
  const type = async (el: any, value: string) => {
    el = typeof el === "function" ? await until(el) : el;
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new w.Event("input", { bubbles: true })); await tick();
  };
  // Counts the calls that move through history, and runs them.
  const calls: string[] = [];
  for (const k of ["pushState", "back", "go"]) { const f = w.history[k].bind(w.history); w.history[k] = (...a: any[]) => { calls.push(k === "go" ? "go " + a[0] : k); return f(...a); }; }
  return { r, w, doc, $, click, esc, item, current, gear, type, calls };
}
