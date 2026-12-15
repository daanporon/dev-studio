// board-code-terminal.test.ts — the Terminal button beside each code block's Copy (web/board.html, plan U6, KTD14), on
// the real page in happy-dom: a fixture question card and a member reply in the chat panel. With the web terminal off
// (or the page opened on the server itself) the page is as before; on, a tap puts exactly the block's text in this
// tab's sessionStorage and opens the terminal page, and no request carries the text. Over 8 KB nothing is stored.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const page = readFileSync(join(root, "web/board.html"), "utf8");
const now = Math.floor(Date.now() / 1000);
const KEY = "ds-term-handoff";
const BLOCK = "git status\ngit log --oneline -3 | cat";
const fence = (intro: string, body = BLOCK) => `${intro}\n\n\`\`\`\n${body}\n\`\`\`\n\nAfter.`;
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));

function fixture(terminal: boolean, body = BLOCK) {
  const need = { id: "q1", label: "fixture", squad: "sq", project: "fixture", kind: "blocking", from: "lead", titled: true, text: fence("Run this:", body),
    title: "Pick one", choices: [{ label: "Cards", does: "x" }, { label: "Tables", does: "y" }], suggestion: "Cards", why: "w", repo_slug: "acme/app",
    since: "2026-11-25T10:00:00Z", options: [], age_min: 1, plain: null, chat_wt: "wt-l", chat_label: "the Lead" };
  const board: any = {
    ...empty, project: "fixture", page_version: "v1", terminal, needs_you: [need],
    squads: [{ label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
      members: [{ role: "builder", label: "builder-u1", wt: "wt-b", state: "working" }],
      units: [{ slug: "u1-md", state: "working", title: "Unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: "U1",
        deps: [], dependents: [], ext_deps: [], builder_wt: "wt-b", builder: null, tier: "hard", pr: null, held: false }] }],
  };
  board.flow = { ...board.flow, cards: [{ key: "fixture/sq/u1-md", project: "fixture", squad: "sq", slug: "u1-md", stage: "building", pr: null, needs_you: false, ask: null, stuck: false, slow: false, group: null, in_stage_s: 60 }] };
  const chat = { agent: "claude", source: "transcript", working: false, sends: [], crew: [], questions: [], turns: [{ role: "assistant", text: fence("Here:", body), at: now - 30 }] };
  return { board, chat };
}

// The board at `url` with the terminal on or off; location.assign is recorded, not followed, and every request's
// address and body is kept.
async function open(terminal: boolean, url = "http://laptop.tail.example:8080/", body = BLOCK) {
  const { board, chat } = fixture(terminal, body);
  const went: string[] = [], bodies: string[] = [];
  const r = await mount(board, false, { "api/chat": chat }, (w) => {
    w.happyDOM.setURL(url);
    w.location.assign = (u: string) => { went.push(String(u)); };
    const f0 = w.fetch; w.fetch = async (u: any, init: any) => { bodies.push(String(init?.body ?? "")); return f0(u, init); };
  });
  const w = r.window, d = w.document;
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 330; k++) { const v = get(); if (v) return v; await wait(); }
    throw new Error("timed out waiting for " + what);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true })); await wait(); };
  const card = async () => {
    await click(await until(() => d.querySelector(".qnote") as any, "the Needs-you row"));
    return until(() => d.querySelector(".qbody .md.qtxt") as any, "the card's text");
  };
  const on = () => d.documentElement.classList.contains("term-on");
  return { r, w, d, went, bodies, wait, until, click, card, on };
}

test("the page's CSS: the button is hidden unless the root has term-on, and 44 px at phone width like Copy", () => {
  expect(page).toMatch(/\.md-code-term\{display:none;/);
  expect(page).toMatch(/\.term-on \.md-code>\.md-code-copy,\.term-on \.md-code>\.md-code-term\{display:inline-block;/);
  expect(page).toMatch(/@media \(max-width:600px\)\{\.md-code-copy,\.md-code-term\{width:44px;height:44px;/);
});

test("off, or opened on the server itself: no term-on, so code blocks show Copy only", async () => {
  for (const [terminal, url] of [[false, "http://laptop.tail.example:8080/"], [true, "http://127.0.0.1:8080/"], [true, "http://localhost:8080/"]] as const) {
    const p = await open(terminal, url);
    try {
      const box = await p.card();
      expect(box.querySelector(".md-code > pre + .md-code-copy")).toBeTruthy();
      expect(p.on()).toBe(false);
      expect(p.r.errors).toEqual([]);
    } finally { await p.w.happyDOM.close(); }
  }
});

test("on, a question card: Copy and Terminal; a tap stores exactly the block and opens the terminal, no request carries it", async () => {
  const p = await open(true);
  try {
    const box = await p.card();
    await p.until(() => p.on(), "term-on");
    const btn = box.querySelector(".md-code > pre + .md-code-copy + button.md-code-term") as any;
    expect(btn).toBeTruthy();
    expect(btn.getAttribute("aria-label")).toBe("Put in the terminal (not run)");
    expect(btn.textContent).toBe("");
    const urls0 = p.r.urls.length;
    await p.click(btn);
    expect(p.w.sessionStorage.getItem(KEY)).toBe(BLOCK);
    expect(p.went).toEqual(["terminal"]);
    expect(p.d.querySelector(".qbody")).toBeTruthy();   // the card stays; nothing was answered
    for (const s of [...p.r.urls.slice(urls0), ...p.bodies]) expect(s).not.toContain("git status");
    // Enter on the focused button sends no answer
    btn.focus();
    btn.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await p.wait();
    expect(p.bodies.filter((b) => b.includes("Cards") || b.includes("q1"))).toEqual([]);
    expect(p.r.errors).toEqual([]);
  } finally { await p.w.happyDOM.close(); }
}, 30000);

test("on, a member reply in the chat panel has the Terminal button too", async () => {
  const p = await open(true);
  try {
    (await p.until(() => p.d.getElementById("flow"), "#flow") as any).open = true;
    await p.click(await p.until(() => [...p.d.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t")?.textContent.trim() === "u1-md") as any, "the flow card"));
    await p.click(await p.until(() => p.d.querySelector(".ud-chat") as any, ".ud-chat"));
    const btn = await p.until(() => p.d.querySelector(".chat-turn.agent .md-code > pre + .md-code-copy + .md-code-term") as any, "the reply's button");
    await p.click(btn);
    expect(p.w.sessionStorage.getItem(KEY)).toBe(BLOCK);
    expect(p.went).toEqual(["terminal"]);
    expect(p.r.errors).toEqual([]);
  } finally { await p.w.happyDOM.close(); }
}, 30000);

test("over 8 KB: nothing stored, the board stays, and the button says to use Copy", async () => {
  const p = await open(true, undefined, "x".repeat(9 * 1024));
  try {
    const box = await p.card();
    const btn = box.querySelector(".md-code-term") as any;
    await p.click(btn);
    expect(p.w.sessionStorage.getItem(KEY)).toBeNull();
    expect(p.went).toEqual([]);
    expect(btn.textContent).toBe("Too long for Terminal — use Copy");
    expect(btn.classList.contains("toolong")).toBe(true);
    await p.click(btn);   // a second tap while it says so does nothing
    expect(p.went).toEqual([]);
    await p.wait(3100);
    expect(btn.classList.contains("toolong")).toBe(false);
    expect(btn.textContent).toBe("");
  } finally { await p.w.happyDOM.close(); }
}, 30000);

// web-terminal-server-access U7: a Terminal tap inside the chat leaves ds-term-return, and the board reopens that chat once.
const RET = "ds-term-return";
test("a tap inside the chat leaves ds-term-return; a tap on a question card leaves none", async () => {
  const p = await open(true);
  try {
    const box = await p.card();
    await p.until(() => p.on(), "term-on");
    await p.click(box.querySelector(".md-code-term") as any);
    expect(p.w.sessionStorage.getItem(RET)).toBeNull();
    (await p.until(() => p.d.getElementById("flow"), "#flow") as any).open = true;
    await p.click(await p.until(() => [...p.d.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t")?.textContent.trim() === "u1-md") as any, "the flow card"));
    await p.click(await p.until(() => p.d.querySelector(".ud-chat") as any, ".ud-chat"));
    await p.click(await p.until(() => p.d.querySelector(".chat-turn.agent .md-code-term") as any, "the reply's button"));
    expect(JSON.parse(p.w.sessionStorage.getItem(RET)!)).toEqual({ project: "fixture", topic: "sq", wt: "wt-b", label: "builder-u1" });
  } finally { await p.w.happyDOM.close(); }
}, 30000);

async function openWithReturn(value: string | null) {
  const { board, chat } = fixture(true);
  const r = await mount(board, false, { "api/chat": chat }, (w) => {
    w.happyDOM.setURL("http://laptop.tail.example:8080/");
    if (value != null) w.sessionStorage.setItem(RET, value);
  });
  return r;
}

test("the board reopens the chat named in ds-term-return once, and deletes the key", async () => {
  const r = await openWithReturn(JSON.stringify({ project: "fixture", topic: "sq", wt: "wt-b", label: "builder-u1" }));
  const w = r.window, d = w.document;
  try {
    for (let k = 0; k < 200 && !d.querySelector(".chat-modal"); k++) await new Promise((x) => setTimeout(x, 30));
    expect(d.querySelector(".chat-modal")).toBeTruthy();
    expect(w.sessionStorage.getItem(RET)).toBeNull();
  } finally { await w.happyDOM.close(); }
}, 30000);

test("no key, a malformed key: no chat opens; a pageshow with persisted deletes the key and opens nothing", async () => {
  for (const v of [null, "not json", JSON.stringify({ project: 1 })]) {
    const r = await openWithReturn(v);
    try {
      await new Promise((x) => setTimeout(x, 300));
      expect(r.window.document.querySelector(".chat-modal")).toBeNull();
      expect(r.window.sessionStorage.getItem(RET)).toBeNull();
    } finally { await r.window.happyDOM.close(); }
  }
  const r = await openWithReturn(null);
  try {
    await new Promise((x) => setTimeout(x, 200));
    r.window.sessionStorage.setItem(RET, JSON.stringify({ project: "fixture", topic: "sq", wt: "wt-b", label: "x" }));
    const ev: any = new r.window.Event("pageshow"); ev.persisted = true;
    r.window.dispatchEvent(ev);
    await new Promise((x) => setTimeout(x, 100));
    expect(r.window.sessionStorage.getItem(RET)).toBeNull();
    expect(r.window.document.querySelector(".chat-modal")).toBeNull();
  } finally { await r.window.happyDOM.close(); }
}, 30000);
