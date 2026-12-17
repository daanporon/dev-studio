// chat-mode-squad-switching-fullscreen U1: the App owns the board's one chat, so a chat opened from a question
// card or a unit view outlives it, keys in the chat never reach the card behind, and a new open replaces it.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const need = (id: string) => ({ id, label: "fixture", squad: "sq", project: "fixture", kind: "blocking", from: "lead", titled: true, title: "Pick one",
  text: "Which one?", choices: [{ label: "Cards", does: "" }, { label: "Tables", does: "" }], suggestion: "Cards", why: "", options: [], age_min: 1,
  plain: null, doc: null, since: "2026-12-01T10:00:00Z", chat_wt: "wt-l", chat_label: "the Lead" });
const squad = {
  label: "fixture", topic: "sq", status: "running", display_status: "running", topic_plan: null, plans: [],
  members: [{ role: "lead", label: "lead", wt: "wt-l", state: "idle" }, { role: "builder", label: "builder-u6", wt: "wt-b", state: "working" }],
  units: [{ slug: "u6", state: "working", title: "Building unit", about: null, done_text: null, check_text: null, plan: null, plan_unit: null, deps: [], dependents: [], ext_deps: [],
    builder_wt: "wt-b", builder: { model_label: "m" }, tier: "std", pr: null, held: false }],
};
const flow = { ...empty.flow, cards: [{ key: "fixture/sq/u6", project: "fixture", squad: "sq", slug: "u6", stage: "building", needs_you: false, ask: null, stuck: false, slow: false, group: null }], merged: [] };
const board = (needs: any[], over: any = {}) => ({ ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now }, needs_you: needs, squads: [squad], flow,
  studio: [{ label: "fixture", wt: "wt-s", adopted: true, unread: 0, reply_due: 0, reply_at: null }], ...over });
const chatOf = (said: string) => ({ agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], crew: [], questions: [],
  turns: [{ role: "assistant", text: said, at: now - 5 }] });
const chatUrl = (topic: string, wt: string) => "api/chat?project=fixture&topic=" + topic + "&wt=" + wt;

async function open(needs: any[]) {
  const fixtures: Record<string, any> = {
    "board.json": board(needs),
    [chatUrl("sq", "wt-l")]: chatOf("lead says hi"),
    [chatUrl("sq", "wt-b")]: chatOf("builder says hi"),
    [chatUrl("_studio", "wt-s")]: chatOf("studio says hi"),
  };
  const r = await mount(fixtures["board.json"], false, fixtures);
  const w = r.window, d = w.document, wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 200; k++) { const v = get(); if (v) return v; await wait(25); }
    throw new Error("timed out waiting for " + what);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(); };
  const type = async (el: any, v: string) => {
    Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new w.Event("input", { bubbles: true })); await wait();
  };
  // Serve a new board.json and make the page poll again (a stream event does).
  const serve = async (b: any) => { fixtures["board.json"] = b; for (const s of w.__streams) s.onmessage?.({ data: "{\"kind\":\"zz\"}" }); await wait(120); };
  const title = () => d.querySelector(".chat-modal .mhd")?.textContent || "";
  const said = () => d.querySelector(".chat-modal .chat-log")?.textContent || "";
  return { r, w, d, wait, until, click, type, serve, title, said, close: () => w.happyDOM.close() };
}
const openCardChat = async (t: any) => {
  await t.click(await t.until(() => t.d.querySelector(".qnote"), "the Needs-you row"));
  await t.click(await t.until(() => t.d.querySelector(".qbody .chat-btn") || t.d.querySelector(".chat-btn"), "the card's Chat button"));
  return t.until(() => t.d.querySelector(".chat-modal .chat-in"), "the chat's input");
};
const openUnitChat = async (t: any) => {
  (await t.until(() => t.d.getElementById("flow"), "the Flow section")).open = true;
  await t.click(await t.until(() => [...t.d.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6"), "the u6 card"));
  await t.click(await t.until(() => t.d.querySelector(".ud-chat"), "Chat with Builder"));
  return t.until(() => t.d.querySelector(".chat-modal .chat-in"), "the chat's input");
};

test("a chat opened from a question card stays open on its member, with its draft, once the question clears", async () => {
  const t = await open([need("q1")]);
  try {
    const inp = await openCardChat(t);
    await t.until(() => t.said().includes("lead says hi"), "the Lead's turn");
    expect(t.title()).toContain("the Lead");
    await t.type(inp, "a draft for the Lead");
    await t.serve(board([]));
    await t.until(() => !t.d.querySelector(".qbody"), "the card to go");
    expect(t.d.querySelectorAll(".chat-modal").length).toBe(1);
    expect(t.title()).toContain("the Lead");
    expect(t.said()).toContain("lead says hi");
    expect((t.d.querySelector(".chat-modal .chat-in") as any).value).toBe("a draft for the Lead");
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
}, 30000);

test("a chat opened from a unit view stays open on its Builder once the view closes", async () => {
  const t = await open([]);
  try {
    await openUnitChat(t);
    await t.until(() => t.said().includes("builder says hi"), "the Builder's turn");
    await t.click(t.d.querySelector(".ud-close"));
    expect(t.d.querySelector(".mbox.ud")).toBeNull();
    expect(t.title()).toContain("builder-u6");
    expect(t.said()).toContain("builder says hi");
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
}, 30000);

test("with the card still open behind the chat, Enter, Ctrl+Enter, arrows and Esc in the chat never answer, page or close the card", async () => {
  const t = await open([need("q1"), need("q2")]);
  try {
    const inp = await openCardChat(t);
    const key = async (k: string, ctrl = false) => { inp.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: k, ctrlKey: ctrl, bubbles: true })); await t.wait(); };
    await key("Enter", true);
    await key("ArrowRight");
    await key("1");
    expect(t.r.urls.filter((u: string) => u.startsWith("api/answer"))).toEqual([]);
    expect(t.d.querySelector(".qbody")).toBeTruthy();
    expect(t.d.querySelector(".qfoot")?.textContent).not.toContain("✓ sent");
    await key("Escape");
    expect(t.d.querySelector(".chat-modal")).toBeNull();
    expect(t.d.querySelector(".qbody")).toBeTruthy();   // the card behind keeps its own Esc for the next press
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
}, 30000);

test("a unit view behind the chat stays open on the chat's Esc", async () => {
  const t = await open([]);
  try {
    const inp = await openUnitChat(t);
    inp.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await t.wait();
    expect(t.d.querySelector(".chat-modal")).toBeNull();
    expect(t.d.querySelector(".mbox.ud")).toBeTruthy();
  } finally { await t.close(); }
}, 30000);

test("a second open while a chat is open replaces it with the new member", async () => {
  const t = await open([]);
  try {
    await openUnitChat(t);
    await t.until(() => t.said().includes("builder says hi"), "the Builder's turn");
    await t.click(t.d.querySelector(".studio-bot"));
    await t.click(t.d.querySelector(".studio-chat"));
    await t.until(() => t.said().includes("studio says hi"), "the Studio's turn");
    expect(t.d.querySelectorAll(".chat-modal").length).toBe(1);
    expect(t.title()).toContain("Chat · Studio ▾");
    expect(t.said()).not.toContain("builder says hi");
    expect(t.r.urls).toContain(chatUrl("_studio", "wt-s"));
    expect(t.r.errors).toEqual([]);
  } finally { await t.close(); }
}, 30000);
