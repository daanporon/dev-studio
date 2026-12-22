// board-popup-form.test.ts — every popup with a form uses one style (the .pf-* classes): each control carries it, at most
// one button is amber, and the focus goes back to what opened the popup. The real page in happy-dom (board-mount).
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const page = readFileSync(join(import.meta.dir, "../../web/board.html"), "utf8");
// Read from the source, so a control behind a condition (an error, a second host, a free model) is checked too.
const body = (fn: string) => {
  const at = page.indexOf(`\nfunction ${fn}(`);
  if (at < 0) throw new Error(`no function ${fn}`);
  return page.slice(at, page.indexOf("\n}\n", at));
};
const POPUPS = ["AfkHours", "AfkDialog", "AwayDialog", "StartSquad", "QuestionsOverlay", "AskDialog", "AskBox", "FollowUpBox",
  "PinForm", "ModelPick", "FeedbackPanel", "AddAccountDialog", "PasteCode", "RenameSquad", "CancelUnit", "RevokePlan", "DismissFix", "RemoveProject", "LoginPopup", "PasteCode"];

test("every text box, select and tick of a popup form carries the shared class", () => {
  const bare = POPUPS.flatMap((fn) => body(fn).split(/(?=<(?:input|select|textarea)\b)/).slice(1)
    // The tag's own attributes: up to the class, which comes before any handler's `=>`. ModelPick takes it from its caller.
    .filter((tag) => !/^<\w+\b[^>]*?class=(?:"pf-in[ "]|\$\{cls\})/.test(tag))
    .map((tag) => `${fn}: ${tag.slice(0, 80)}`));
  expect(bare).toEqual([]);
});

test("a popup form has at most one amber button", () => {
  const many = POPUPS.filter((fn) => (body(fn).match(/class=[^>]*?\bbtn\b[^>"`]*\bpri\b/g) || []).length > 1);
  expect(many).toEqual([]);
});

test("a popup that removes, cancels, revokes or dismisses has no amber button", () => {
  const amber = ["CancelUnit", "RevokePlan", "DismissFix", "RemoveProject"].filter((fn) => /\bbtn\b[^>"`]*\bpri\b/.test(body(fn)));
  expect(amber).toEqual([]);
});

const empty = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/board-empty.json"), "utf8"));
const board = {
  ...empty, project: "fixture", page_version: "v1",
  squads: [{ label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "lead", label: "lead", wt: "wt-l", state: "idle" }], units: [] }],
};

const windows: any[] = [];
afterEach(async () => { for (const w of windows.splice(0)) await w.happyDOM.close(); });
async function rig() {
  const r = await mount(board, false, {});
  const w = r.window, doc = w.document;
  windows.push(w);
  const wait = () => new Promise((x) => setTimeout(x, 40));
  const $ = (q: string) => doc.querySelector(q) as any;
  // A browser focuses a button it is clicked on.
  const press = async (el: any) => { el.focus(); el.click(); await wait(); };
  const esc = async () => { (doc.activeElement || doc.body).dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await wait(); };
  const btn = (re: RegExp) => [...doc.querySelectorAll("button")].find((b: any) => re.test(b.textContent.trim())) as any;
  return { r, doc, $, press, esc, btn, wait };
}

test("Start squad gives the focus back to its button, after Esc and after Cancel", async () => {
  const t = await rig();
  const open = t.btn(/Start squad/);
  await t.press(open);
  expect(t.doc.activeElement === t.$(".start-text")).toBe(true);
  await t.esc();
  expect(t.$(".modal.startsq")).toBeNull();
  expect(t.doc.activeElement === open).toBe(true);
  await t.press(open);
  await t.press(t.$(".startsq .pf-cancel"));
  expect(t.doc.activeElement === open).toBe(true);
  expect(t.r.errors).toEqual([]);
});

test("a popup opened from a menu gives the focus back to the menu's button", async () => {
  const t = await rig();
  const menu = t.$(".squad-menu");
  await t.press(menu);
  await t.press(t.btn(/^Rename…$/));
  expect(!!t.$(".rename-name")).toBe(true);
  await t.press(t.btn(/^Cancel$/));
  expect(t.$(".rename-name")).toBeNull();
  expect(t.doc.activeElement === menu).toBe(true);
  expect(t.r.errors).toEqual([]);
});

test("a click that does not focus its button still gets the focus back there", async () => {
  const t = await rig();
  const open = t.btn(/Start squad/);
  const earlier = t.doc.createElement("input");
  t.doc.body.appendChild(earlier);
  earlier.focus();
  open.click(); // as in Safari: no focus on the button
  await t.wait();
  await t.esc();
  expect(t.doc.activeElement === open).toBe(true);
});
