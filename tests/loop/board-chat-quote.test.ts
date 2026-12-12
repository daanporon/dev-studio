// chat quote: select text inside one reply bubble of the chat log, press Quote, and the member's box holds it as `> ` lines.
// On the real page mounted in happy-dom (board-mount.ts).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const board = {
  ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now },
  squads: [{
    label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
    members: [{ role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
    units: [{ slug: "u6", state: "working", title: "Building unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [],
      builder_wt: "wt-b", builder: { model_label: "m" }, tier: "std", pr: null, held: false }],
  }],
  flow: { ...empty.flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, builder_wt: "wt-b" }] },
};
const chat = {
  agent: "claude", source: "transcript", working: false, updated_at: 1,
  turns: [
    { role: "assistant", text: "first reply line", at: now - 100 },
    { role: "assistant", text: "second reply line", at: now - 90 },
    { role: "assistant", text: "alpha\n\nbeta", at: now - 80 },
  ],
  sends: [],
};

async function open() {
  const r = await mount(board, false, { "api/chat": chat });
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(30); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  await click(await until(() => doc.querySelector(".ud-chat")));
  await until(() => doc.querySelectorAll(".chat-turn.agent").length >= 3);
  // Select from node `a` to node `b` (their text), as a drag does, then let the page see the change.
  const select = async (a: any, b: any = a) => {
    const s = doc.getSelection(), g = doc.createRange();
    g.setStart(a, 0); g.setEnd(b, (b.textContent || "").length);
    s.removeAllRanges(); s.addRange(g);
    doc.dispatchEvent(new w.Event("selectionchange"));
    await wait(200);
  };
  const textOf = (i: number, p = 0) => doc.querySelectorAll(".chat-turn.agent")[i].querySelectorAll(".md p")[p].firstChild;
  return { r, doc, w, click, until, wait, select, textOf, box: () => doc.querySelector(".chat-in"), quote: () => doc.querySelector(".chat-quote") };
}

test("a selection inside one reply shows Quote; pressing it puts `> line` and a blank line in the box, the selection cleared", async () => {
  const t = await open();
  try {
    expect(t.quote()).toBeNull();
    await t.select(t.textOf(0));
    expect(t.quote()).not.toBeNull();
    let focusedAtClick = false;   // iOS raises the keyboard only for a focus made inside the tap itself
    t.box().addEventListener("focus", () => { focusedAtClick = true; });
    t.quote().dispatchEvent(new t.w.MouseEvent("click", { bubbles: true }));
    expect(focusedAtClick).toBe(true);
    await t.wait(30);
    expect(t.box().value).toBe("> first reply line\n\n");
    expect(t.quote()).toBeNull();
    expect(t.doc.getSelection().isCollapsed).toBe(true);
    expect(t.r.errors).toEqual([]);
  } finally { await t.w.happyDOM.close(); }
});

test("two selected lines get `> ` each", async () => {
  const t = await open();
  try {
    await t.select(t.textOf(2, 0), t.textOf(2, 1));
    await t.click(t.quote());
    expect(t.box().value).toBe("> alpha\n> beta\n\n");
  } finally { await t.w.happyDOM.close(); }
});

test("a selection across two bubbles shows no button", async () => {
  const t = await open();
  try {
    await t.select(t.textOf(0), t.textOf(1));
    expect(t.quote()).toBeNull();
  } finally { await t.w.happyDOM.close(); }
});

test("a selection in the compose box or outside the log shows no button", async () => {
  const t = await open();
  try {
    t.box().value = "typed";
    await t.select(t.doc.querySelector(".chat-in"));
    expect(t.quote()).toBeNull();
    await t.select(t.doc.querySelector(".chat-in").parentElement.querySelector(".chat-left").firstChild);
    expect(t.quote()).toBeNull();
  } finally { await t.w.happyDOM.close(); }
});

test("a box that already has text keeps it; the quote follows after a blank line, and a quote on top of a quote adds no extra gap", async () => {
  const t = await open();
  try {
    const box = t.box();
    box.value = "see this";
    box.dispatchEvent(new t.w.Event("input", { bubbles: true }));
    await t.wait(30);
    await t.select(t.textOf(0));
    await t.click(t.quote());
    expect(box.value).toBe("see this\n\n> first reply line\n\n");
    await t.select(t.textOf(1));
    await t.click(t.quote());
    expect(box.value).toBe("see this\n\n> first reply line\n\n> second reply line\n\n");
    expect(box.selectionStart).toBe(box.value.length);
  } finally { await t.w.happyDOM.close(); }
});

test("the send limit counts the quote: a long selection is cut to fit, a full box takes none", async () => {
  const long = "x".repeat(2100);
  const r = await mount(board, false, { "api/chat": { ...chat, turns: [{ role: "assistant", text: long, at: now - 100 }] } });
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  try {
    const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(30); };
    const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
    (await until(() => doc.getElementById("flow"))).open = true;
    await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
    await click(await until(() => doc.querySelector(".ud-chat")));
    const p = (await until(() => doc.querySelector(".chat-turn.agent .md p"))).firstChild;
    const pick = async () => { const s = doc.getSelection(), g = doc.createRange(); g.setStart(p, 0); g.setEnd(p, long.length); s.removeAllRanges(); s.addRange(g); doc.dispatchEvent(new w.Event("selectionchange")); await wait(200); };
    await pick();
    await click(doc.querySelector(".chat-quote"));
    const v = doc.querySelector(".chat-in").value, n = Array.from(v.trim()).length;
    expect(n).toBeLessThanOrEqual(2000);
    expect(n).toBeGreaterThan(1990);
    expect(v.startsWith("> xxx")).toBe(true);
    expect(doc.body.textContent).toContain("Quote cut to fit");
    await pick();   // the box is full now
    await click(doc.querySelector(".chat-quote"));
    expect(doc.querySelector(".chat-in").value).toBe(v);
    expect(doc.body.textContent).toContain("not quoted");
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
});

// Placement: on a touch screen the button is docked at the bottom-left of the log (clear of the phone's own selection menu);
// on a computer it stays by the selection.
async function placed(coarse: boolean) {
  const t = await open();
  try {
    const mm = (q: string) => ({ matches: coarse && /pointer:coarse/.test(q), addEventListener: () => {}, removeEventListener: () => {} });
    (globalThis as any).matchMedia = mm; (t.w as any).matchMedia = mm;
    const log = t.doc.querySelector(".chat-log") as any;
    log.getBoundingClientRect = () => ({ left: 20, right: 380, top: 100, bottom: 500, width: 360, height: 400 });
    const bubble = t.doc.querySelectorAll(".chat-turn.agent")[0] as any;
    bubble.querySelector(".md p").getBoundingClientRect = () => ({ left: 30, right: 150, top: 200, bottom: 220, width: 120, height: 20 });
    await t.select(t.textOf(0));
    await t.wait(300);   // a touch screen waits for the selection to settle
    const q = t.quote() as any;
    return q ? { left: q.style.left, top: q.style.top } : null;
  } finally { await t.w.happyDOM.close(); }
}

test("on a touch screen the Quote button sits at the bottom-left of the log, not by the selection", async () => {
  const p = await placed(true);
  expect(p).not.toBeNull();
  expect(p!.left).toBe("32px");   // the log's left edge + 12
  expect(p!.top).toBe("444px");   // the log's bottom - 56
});

test("on a computer the Quote button stays by the selection", async () => {
  const p = await placed(false);
  expect(p).not.toBeNull();
  expect(p!.top).not.toBe("444px");
});
