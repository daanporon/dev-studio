// code-block-copy-button U1: the copy icon under each fenced code block, on the real page in happy-dom: a question
// card, a member reply in the chat panel and the plan view. A click copies exactly the block's text and leaves the
// card as it was; Enter on the focused button sends no answer.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const page = readFileSync(join(root, "web/board.html"), "utf8");
const now = Math.floor(Date.now() / 1000);
const LONG = "x".repeat(200);
const BLOCK = `a < b && c > d\n${LONG}`;
const fence = (intro: string) => `${intro}\n\n\`\`\`\n${BLOCK}\n\`\`\`\n\nAfter.`;
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const need = { id: "q1", label: "fixture", squad: "sq", project: "fixture", kind: "blocking", from: "lead", titled: true, text: fence("Run this:"),
  title: "Pick one", choices: [{ label: "Cards", does: "x" }, { label: "Tables", does: "y" }], suggestion: "Cards", why: "w", repo_slug: "acme/app",
  since: "2026-11-25T10:00:00Z", options: [], age_min: 1, plain: null, chat_wt: "wt-l", chat_label: "the Lead" };
const board = {
  ...empty, project: "fixture", page_version: "v1", needs_you: [need],
  squads: [{ label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null,
    plans: [{ name: "sq-plan.md", mtime: now - 3600, markdown: fence("# plan") }],
    members: [{ role: "builder", label: "builder-u1", wt: "wt-b", state: "working" }],
    units: [{ slug: "u1-md", state: "working", title: "Unit", about: null, done_text: null, check_text: null, plan: "/p/sq-plan.md", plan_unit: "U1",
      deps: [], dependents: [], ext_deps: [], builder_wt: "wt-b", builder: null, tier: "hard", pr: null, held: false }] }],
};
(board as any).flow = { ...board.flow, cards: [{ key: "fixture/sq/u1-md", project: "fixture", squad: "sq", slug: "u1-md", stage: "building", pr: null, needs_you: false, ask: null, stuck: false, slow: false, group: null, in_stage_s: 60 }] };
const chat = { agent: "claude", source: "transcript", working: false, sends: [], crew: [], questions: [],
  turns: [{ role: "assistant", text: fence("Here:"), at: now - 30 }] };

test("the copy icon sits under each fenced block in a question card and the plan view, and a click copies exactly the block", async () => {
  const r = await mount(board, false, { "api/chat": chat });
  const w = r.window, d = w.document;
  const wait = (ms = 30) => new Promise((x) => setTimeout(x, ms));
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 330; k++) { const v = get(); if (v) return v; await wait(); }
    throw new Error("timed out waiting for " + what);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true })); await wait(); };
  w.isSecureContext = true;
  let clip = "";
  Object.defineProperty(w.navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { clip = t; }, readText: async () => clip } });
  const posts: any[] = [];
  const f0 = w.fetch; w.fetch = async (u: any, init: any) => { if (String(u) === "api/answer") posts.push(init?.body); return f0(u, init); };
  try {
    // a question card
    await click(await until(() => d.querySelector(".qnote") as any, "the Needs-you row"));
    const card = await until(() => d.querySelector(".qbody") as any, "the card");
    const box = card.querySelector(".md.qtxt");
    const btn = box.querySelector(".md-code > pre + button.md-code-copy") as any;
    expect(btn).toBeTruthy();
    expect(btn.title).toBe("Copy code");
    expect(btn.getAttribute("aria-label")).toBe("Copy code");
    expect(btn.textContent).toBe("");
    expect(btn.querySelector("svg")).toBeNull();
    const before = card.innerHTML;
    await click(btn);
    expect(clip).toBe(BLOCK);
    expect(btn.classList.contains("copied")).toBe(true);
    expect(btn.title).toBe("Copied");
    expect(d.querySelector(".qbody")).toBeTruthy();
    expect(posts).toEqual([]);
    await wait(1600);
    expect(btn.classList.contains("copied")).toBe(false);
    expect(btn.title).toBe("Copy code");
    expect(card.innerHTML).toBe(before);
    // Enter on the focused button: the question card sends no answer
    btn.focus();
    btn.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await wait();
    expect(posts).toEqual([]);
    // a failed copy shows the cross
    Object.defineProperty(w.navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("no"); } } });
    w.document.execCommand = () => false;
    await click(btn);
    await until(() => btn.classList.contains("failed"), "the failed state");
    expect(btn.title).toBe("Copy failed");
    // the page's CSS draws the icon without markup inside the button
    expect(page).toMatch(/\.md-code-copy\{[^}]*mask/);
    expect(page).toMatch(/\.md-code-copy\.copied\{--ci:/);
    expect(page).toMatch(/\.md-code-copy\.failed\{--ci:/);
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
}, 30000);

test("the copy icon is under the fenced block of a member reply in the chat panel and of a plan", async () => {
  const r = await mount(board, false, { "api/chat": chat });
  const w = r.window, d = w.document;
  const wait = () => new Promise((x) => setTimeout(x, 30));
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 330; k++) { const v = get(); if (v) return v; await wait(); }
    throw new Error("timed out waiting for " + what);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true })); await wait(); };
  w.isSecureContext = true;
  let clip = "";
  Object.defineProperty(w.navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { clip = t; } } });
  try {
    (await until(() => d.getElementById("flow"), "#flow")).open = true;
    await click(await until(() => [...d.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t")?.textContent.trim() === "u1-md") as any, "the flow card"));
    await click(await until(() => d.querySelector(".ud-chat") as any, ".ud-chat"));
    const reply = await until(() => d.querySelector(".chat-turn.agent .md-code > pre + .md-code-copy") as any, "the reply's button");
    await click(reply);
    expect(clip).toBe(BLOCK);
    d.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => !d.querySelector(".chat-turn.agent"), "the chat panel to close");
    await click(await until(() => d.querySelector(".ud-planlink") as any, ".ud-planlink"));
    const plan = await until(() => d.querySelector(".mbox .md .md-code > pre + .md-code-copy") as any, "the plan's button");
    clip = "";
    await click(plan);
    expect(clip).toBe(BLOCK);
    expect(r.errors).toEqual([]);
  } finally { await w.happyDOM.close(); }
}, 30000);
