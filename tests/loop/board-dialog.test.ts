// board-dialog.test.ts — the board's plain dialogs and how they close: Escape (on for some, off for those that hold
// typed text), the backdrop, the ✕, a refused close while busy, and with two windows open Escape closes only the top one.
// The real page in happy-dom (board-mount).
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/board-empty.json"), "utf8"));
const unit = (slug: string, over: any = {}) => ({ slug, state: "planned", title: null, about: null, done_text: null, check_text: null, plan: null, plan_unit: null,
  deps: [], dependents: [], ext_deps: [], builder_wt: null, builder: null, tier: null, pr: null, held: false, ...over });
const card = (slug: string, over: any = {}) => ({ key: "fixture/sq/" + slug, project: "fixture", squad: "sq", slug, stage: "building", pr: null, needs_you: false, ask: null,
  stuck: false, slow: false, group: null, at: now - 60, ...over });
const board = {
  ...empty, project: "fixture", page_version: "v1",
  feedback: { on: false, open: 0, review: 0 },
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "lead", label: "lead", wt: "wt-l", state: "idle" }, { role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    units: [unit("u6-building", { state: "working", title: "Building unit", builder_wt: "wt-b" }), unit("u9-bare")],
  }],
  flow: { ...empty.flow, cards: [card("u6-building"), card("u9-bare"), card("gone-unit", { squad: "gone", key: "fixture/gone/gone-unit" })] },
};

const windows: any[] = [];
afterEach(async () => { for (const w of windows.splice(0)) await w.happyDOM.close(); });

const fixtures = { "api/feedback": { notes: [], review: [], filed: [], open: 0 } };
async function rig(b: any = board, open = false) {
  const r = await mount(b, open, fixtures);
  const w = r.window, doc = w.document;
  windows.push(w);
  const wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  const $ = (q: string) => doc.querySelector(q);
  const $$ = (q: string) => [...doc.querySelectorAll(q)] as any[];
  const has = (q: string) => !!doc.querySelector(q);
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  // A real key goes to the focused element (the body when none) and bubbles to the document, then the window.
  const esc = async (el: any = doc.activeElement || doc.body) => { el.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await wait(); };
  // The backdrop: the dialog's own .modal, not its box.
  const backdrop = async (box: any) => click(box.closest(".modal"));
  const btn = (re: RegExp) => $$("button").find((b) => re.test(b.textContent.trim()));
  // An item of the squad row's ⋯ menu.
  const menu = async (re: RegExp) => { await click($(".squad-menu")); await click(btn(re)); };
  const flowCard = (slug: string) => $$(".fcard").find((c) => c.querySelector(".t")?.textContent.trim() === slug);
  return { r, w, doc, wait, $, $$, has, click, esc, backdrop, btn, menu, flowCard };
}

test("unit details: Escape, the backdrop and the ✕ close it; a click inside the box does not", async () => {
  const t = await rig();
  const open = async () => { await t.click(t.flowCard("u6-building")); expect(t.has(".mbox.ud")).toBe(true); };
  await open();
  await t.click(t.$(".mbox.ud .md"));
  expect(t.has(".mbox.ud")).toBe(true);
  await t.esc();
  expect(t.has(".mbox.ud")).toBe(false);
  await open(); await t.backdrop(t.$(".mbox.ud"));
  expect(t.has(".mbox.ud")).toBe(false);
  await open(); await t.click(t.$(".ud-close"));
  expect(t.has(".mbox.ud")).toBe(false);
  expect(t.r.errors).toEqual([]);
});

test("a flow card whose squad is gone: Escape and the backdrop close its details", async () => {
  const t = await rig();
  await t.click(t.flowCard("gone-unit"));
  expect(t.has(".fcd")).toBe(true);
  await t.esc();
  expect(t.has(".fcd")).toBe(false);
  await t.click(t.flowCard("gone-unit")); await t.backdrop(t.$(".fcd"));
  expect(t.has(".fcd")).toBe(false);
});

test("cancel over unit details: Escape closes neither (its reason is typed text); its backdrop closes both", async () => {
  const t = await rig();
  await t.click(t.flowCard("u6-building"));
  await t.click(t.$(".ud-cancel"));
  const why = t.$(".cancel-why");
  expect(!!why).toBe(true);
  await t.esc(why); await t.esc(t.doc.body);
  expect(t.has(".cancel-why")).toBe(true);
  expect(t.has(".mbox.ud")).toBe(true);
  await t.backdrop(t.$(".cancel-why"));
  expect(t.has(".cancel-why")).toBe(false);
  expect(t.has(".mbox.ud")).toBe(false);
});

test("Feedback and Questions: Escape closes each, and with both open only the top one", async () => {
  const t = await rig();
  await t.click(t.$(".fb-btn"));
  expect(t.has("#feedback")).toBe(true);
  await t.esc();
  expect(t.has("#feedback")).toBe(false);
  t.w.location.hash = "#questions"; await t.wait(80);
  expect(t.has("#questions")).toBe(true);
  await t.esc();
  expect(t.has("#questions")).toBe(false);
  // Both open: Feedback is later on the page, so it is on top; the Questions page stays for the next press.
  t.w.location.hash = "#questions"; await t.wait(80);
  await t.click(t.$(".fb-btn"));
  expect(t.has("#feedback")).toBe(true);
  await t.esc();
  expect(t.has("#feedback")).toBe(false);
  expect(t.has("#questions")).toBe(true);
  await t.esc();
  expect(t.has("#questions")).toBe(false);
  expect(t.r.errors).toEqual([]);
});

test("the Ask dialog over the Questions page: Escape closes only the Ask dialog", async () => {
  const t = await rig(board, true);
  await t.menu(/^Ask (Lead|Thinker)…$/);
  t.w.location.hash = "#questions"; await t.wait(80);
  expect(t.has("#ask-dialog")).toBe(true);
  expect(t.has("#questions")).toBe(true);
  await t.esc(t.doc.body);
  expect(t.has("#ask-dialog")).toBe(false);
  expect(t.has("#questions")).toBe(true);
});

test("rename: Escape on the page leaves it open (it holds typed text); the field's own Escape and the backdrop close it", async () => {
  const t = await rig(board, true);
  await t.menu(/^Rename…$/);
  const name = t.$(".rename-name");
  expect(!!name).toBe(true);
  await t.esc(t.doc.body);
  expect(t.has(".rename-name")).toBe(true);
  await t.esc(name);
  expect(t.has(".rename-name")).toBe(false);
  await t.menu(/^Rename…$/);
  await t.backdrop(t.$(".rename-name"));
  expect(t.has(".rename-name")).toBe(false);
});

// The shared part itself (window.Dialog), drawn next to hand-built windows: Escape goes to the top window only.
async function shared(t: any, props: any, host: any = t.doc.body) {
  const box = t.doc.createElement("div");
  host.appendChild(box);
  const calls = { n: 0 };
  const root = t.w.ReactDOM.createRoot(box);
  let shown = { label: "Test", title: "Test", onClose: () => calls.n++, ...props };
  const draw = async (more: any = {}) => { shown = { ...shown, ...more }; root.render(t.w.React.createElement(t.w.Dialog, shown, "body")); await t.wait(); };
  await draw();
  return { calls, draw, box: box.querySelector(".mbox"), close: box.querySelector(".mclose") };
}
const handBuilt = (t: any, cls: string) => { const m = t.doc.createElement("div"); m.className = cls; m.innerHTML = '<div class="mbox"></div>'; t.doc.body.appendChild(m); return m; };

test("busy refuses Escape and the backdrop and disables the close button; Escape off is ignored", async () => {
  const t = await rig();
  const d = await shared(t, { esc: true, busy: true });
  expect(d.close.disabled).toBe(true);
  await t.esc(); await t.backdrop(d.box);
  expect(d.calls.n).toBe(0);
  await d.draw({ busy: false });
  expect(d.close.disabled).toBe(false);
  await t.esc();
  expect(d.calls.n).toBe(1);
  await d.draw({ esc: false });
  await t.esc();
  expect(d.calls.n).toBe(1);
  await t.backdrop(d.box);
  expect(d.calls.n).toBe(2);
  expect(t.r.errors).toEqual([]);
});

test("a shared dialog under the chat or the question window keeps Escape for them", async () => {
  for (const cls of ["modal chat-modal", "modal lifted"]) {
    const t = await rig();
    const d = await shared(t, { esc: true });
    const top = handBuilt(t, cls);
    await t.esc();
    expect(d.calls.n).toBe(0);
    top.remove();
    await t.esc();
    expect(d.calls.n).toBe(1);
  }
});

test("a shared dialog inside the chat's window is on top of it; of two shared dialogs only the top one closes", async () => {
  const t = await rig();
  const chat = handBuilt(t, "modal chat-modal");
  const over = t.doc.createElement("div"); over.className = "chat-over"; chat.appendChild(over);
  const inner = await shared(t, { esc: true }, over);
  await t.esc();
  expect(inner.calls.n).toBe(1);
  chat.remove();
  const a = await shared(t, { esc: true }), b = await shared(t, { esc: true });
  await t.esc();
  expect([a.calls.n, b.calls.n]).toEqual([0, 1]);
  expect(t.r.errors).toEqual([]);
});
