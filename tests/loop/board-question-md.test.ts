// question-card-structure U1: a question's markdown in both views (web/board.html AskOverlay and the chat's
// docked question card), the real page mounted in happy-dom: formatting, links, the recommendation, Open doc and Esc.
import markdownit from "markdown-it";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";
import { shortTitle } from "../../bin/board/needs-rules.ts";

const root = join(import.meta.dir, "../..");
const page = readFileSync(join(root, "web/board.html"), "utf8");
const now = Math.floor(Date.now() / 1000);
const text = [
  "Start: brainstorm — the shape is open", "The next line stays on its own.", "",
  "- a **bold** point with `code`", "- see https://example.test/body. And #21196", "",
  "<script>window.pwned = 1</script>", "", "**Which one?**",
].join("\n");
const choices = [{ label: "Cards", does: "see https://example.test/does." }, { label: "Tables", does: "as #31000 did" }];
const q = { title: "Pick https://example.test/title", choices, suggestion: "Cards", why: "shown in https://example.test/why", repo_slug: "acme/app", since: "2026-11-25T10:00:00Z" };
const doc = { name: "sq-md-plan.md", markdown: "# The linked plan" };
const need = (id: string, over: any = {}) => ({ ...q, id, label: "fixture", squad: "sq", project: "fixture", kind: "blocking", from: "lead", titled: true, text, options: [], age_min: 1, plain: null, doc: null,
  chat_wt: "wt-l", chat_label: "the Lead", ...over });
const chatQ = (id: string, over: any = {}) => ({ ...q, id, question: text, blocking: true, source: "lead", answerable: true, doc: null, ...over });
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const board = (needs: any[]) => ({ ...empty, project: "fixture", page_version: "v1", needs_you: needs, squads: [] });

async function open(needs: any[], questions: any[]) {
  const r = await mount(board(needs), false, { "api/chat": { agent: "claude", source: "transcript", working: false, sends: [], turns: [], crew: [], questions } });
  const w = r.window, d = w.document;
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 330; k++) { const v = get(); if (v) return v; await new Promise((x) => setTimeout(x, 30)); }
    throw new Error("timed out waiting for " + what);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await new Promise((x) => setTimeout(x, 30)); };
  const esc = async () => { d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await new Promise((x) => setTimeout(x, 50)); };
  const row = await until(() => d.querySelector(".qnote") as any, "the Needs-you row");
  // The chat's question card starts folded: its line opens it.
  const dock = async () => {
    await click(await until(() => d.querySelector(".chat-dock.folded .chat-dline") as any, "the folded question line"));
    return until(() => d.querySelector(".chat-dock.open [data-chat-question]") as any, "the docked question card");
  };
  return { r, d, until, click, esc, row, dock };
}
const hrefs = (el: any) => [...el.querySelectorAll("a")].map((a: any) => a.getAttribute("href"));
function drawn(box: any) {
  expect([...box.querySelectorAll("ul li")].length).toBe(2);
  expect([...box.querySelectorAll("strong")].map((e: any) => e.textContent)).toEqual(["bold", "Which one?"]);
  expect(box.querySelector("code")?.textContent).toBe("code");
  expect(box.querySelector("p br")).toBeTruthy();
  expect(box.querySelector('a[href="https://example.test/body"]')?.getAttribute("target")).toBe("_blank");
  expect(box.querySelector('a[href$="/pull/21196"]')?.getAttribute("href")).toBe("https://github.com/acme/app/pull/21196");
  expect(box.querySelector("script")).toBeNull();
  expect(box.textContent).toContain("<script>window.pwned = 1</script>");
}
function linkedParts(view: any) {
  expect(hrefs(view.querySelector("h3"))).toEqual(["https://example.test/title"]);
  const opts = [...view.querySelectorAll(".opts .opt")] as any[];
  expect(hrefs(opts[0])).toEqual(["https://example.test/does", "https://example.test/why"]);
  expect(hrefs(opts[1])).toEqual(["https://github.com/acme/app/pull/31000"]);
}

test("Needs-you and the chat's docked question card draw the question's markdown, links and recommendation; Esc closes the doc first", async () => {
  const t = await open([need("q1", { doc })], [chatQ("q1", { doc })]);
  const { d, until, click, esc } = t;
  try {
    // the list row is one plain line
    const det = t.row.querySelector(".lndet");
    expect(det.textContent).not.toContain("**");
    expect(det.textContent).not.toContain("`");
    expect(det.textContent).not.toContain("- a bold");
    expect(det.textContent).toContain("a bold point with code");
    await click(t.row);
    const card = await until(() => d.querySelector(".qbody") as any, "the card");
    drawn(card.querySelector(".md.qtxt"));
    linkedParts(card);
    expect(card.querySelector(".opt .rec")?.textContent).toBe("recommended");
    expect(card.textContent).toContain("Why: shown in");

    await click(d.querySelector(".chat-btn"));
    const view = await t.dock();
    drawn(view.querySelector(".md.chat-qprompt"));
    linkedParts(view);
    expect(view.querySelector(".opt .rec")?.textContent).toBe("recommended");
    expect(view.textContent).toContain("Why: shown in");

    await click(view.querySelector('[data-ev="open-doc"]'));
    await until(() => d.body.textContent.includes("The linked plan"), "the doc modal");
    // a chat opened from a squad menu is no child of a modal: only z-index paints the doc above it (happy-dom paints nothing)
    const layer = (cls: string) => Number(new RegExp(`\\.${cls}\\{z-index:(\\d+)\\}`).exec(page)?.[1]);
    expect(d.querySelector(".doc-modal")?.textContent).toContain("The linked plan");
    expect(layer("doc-modal")).toBeGreaterThan(layer("chat-modal"));
    await esc();
    expect(d.body.textContent).not.toContain("The linked plan");
    expect(d.querySelector(".chat-modal")).toBeTruthy();
    await esc();
    expect(d.querySelector(".chat-modal")).toBeNull();
    expect(t.r.window.pwned).toBeUndefined();
    expect(t.r.errors).toEqual([]);
  } finally { await t.r.window.happyDOM.close(); }
}, 30000);

test("a picker question has no recommendation on the docked card, and no Open doc without a doc", async () => {
  const picker = { source: "picker", picker_answerable: true };
  const t = await open([need("q2", picker)], [chatQ("q2", picker)]);
  try {
    await t.click(t.row);
    await t.click(await t.until(() => t.d.querySelector(".chat-btn") as any, "the Chat button"));
    const view = await t.dock();
    expect(view.querySelectorAll(".opts .opt").length).toBe(2);
    expect(view.querySelector(".rec")).toBeNull();
    expect(view.textContent).not.toContain("Why:");
    expect(t.d.querySelector('[data-ev="open-doc"]')).toBeNull();
  } finally { await t.r.window.happyDOM.close(); }
}, 30000);

test("a table reads as `a · b` in its list row, and an untitled question's row shows its text once", async () => {
  const table = "Which layout?\n\n| Column one | Column two |\n|---|:---:|\n| x \\| y | z |\n\nPick one.";
  const legacy = "Ship /srv/app/run.log now?\nThe checks passed.";
  const untitled = (id: string, text: string, title: string) => need(id, { text, title, titled: false, why: null });
  const long = "Should the board keep the old layout for every squad that has not yet moved\nto the new one this week?";
  expect(shortTitle(long).endsWith("…")).toBe(true);
  const t = await open([need("t1", { text: table, why: null }), untitled("t2", legacy, "Ship run.log now?"),
    untitled("t3", "**Keep** the\nold one", "**Keep** the old one"), untitled("t5", long, shortTitle(long)), need("t4", { text: "Same ask, then more.", title: "Same ask", why: null })], []);
  try {
    const rows = [...t.d.querySelectorAll(".qnote")] as any[];
    const row = (title: string) => rows.find((r) => r.querySelector(".l2").textContent === title);
    const det = row(q.title).querySelector(".lndet").textContent;
    expect(det).toBe("Which layout? Column one · Column two x | y · z Pick one.");
    expect(det).not.toContain("---");
    expect(row("Ship run.log now?").querySelector(".lndet")).toBeNull();
    expect(row("**Keep** the old one").querySelector(".lndet")).toBeNull();
    expect(row(shortTitle(long)).querySelector(".lndet")).toBeNull();
    // a title the asker wrote keeps the text under it, even when the text starts with it
    expect(row("Same ask").querySelector(".lndet").textContent).toBe("Same ask, then more.");
    expect(t.r.errors).toEqual([]);
  } finally { await t.r.window.happyDOM.close(); }
}, 30000);

test("mdPlain strips the markers a one-line row would show; a #NN stays out of code and links", () => {
  const cut = (name: string) => { const i = page.indexOf(`function ${name}(`); return page.slice(i, page.indexOf("\n}\n", i) + 2); };
  const { mdPlain, mdToHtml } = new Function("markdownit", `${cut("esc")} ${cut("codeBlock")} ${cut("mdEngine")} ${cut("mdToHtml")} ${cut("mdPlain")} return { mdPlain, mdToHtml };`)(markdownit);
  expect(mdPlain("# Head\n\n- **one** `two`\n[the doc](https://example.test/x) #12")).toBe("Head one two the doc #12");
  const out = mdToHtml("`#111` [see #222](https://example.test/a#333) https://example.test/b#444 PRD-555 #7 **#666**", true, "acme/app");
  expect(out.match(/pull\/\d+/g)).toEqual(["pull/666"]);
  expect(mdToHtml("#666")).toBe("<p>#666</p>");
  expect(mdPlain("*is* and _is_, ~~gone~~, snake_case_name, 2 * 3 * 4, `_a_` **b**")).toBe("is and is, gone, snake_case_name, 2 * 3 * 4, _a_ b");
});

// The operator's screenshot (markdown-list-numbering-bug): bullets under 3 restarted the numbering at 4.
test("the docked question card numbers a list 1, 2, 3, bullets under 3, then 4", async () => {
  const list = "1. **Payer:** a\n2. **Sponsor:** b\n3. **Mint as you go:** c\n   - a cap;\n   - a limit.\n\n4. **Hybrid:** d, which *is* both";
  const t = await open([need("l1", { text: list })], [chatQ("l1", { question: list })]);
  try {
    await t.click(t.row);
    await t.click(await t.until(() => t.d.querySelector(".chat-btn") as any, "the Chat button"));
    const view = await t.dock();
    const lists = [...view.querySelectorAll(".qmd ol")] as any[];
    expect(lists.length).toBe(1);
    const items = [...lists[0].children] as any[];
    expect(items.length).toBe(4);
    expect(items[2].querySelectorAll("ul > li").length).toBe(2);
    expect(items[3].textContent.trim()).toStartWith("Hybrid:");
    expect(items[3].querySelector("em")?.textContent).toBe("is");
    expect(t.r.errors).toEqual([]);
  } finally { await t.r.window.happyDOM.close(); }
}, 30000);

test("a card rated high says why, on the Needs-you card and the docked card; another card has no such line", async () => {
  const high = { high_why: "it cannot be undone" };
  const t = await open([need("q-high", high)], [chatQ("q-high", high)]);
  await t.click(t.row);
  const line = await t.until(() => t.d.querySelector('.qbody [data-ev="high-why"]') as any, "the reason on the card");
  expect(line.textContent).toBe("Rated high risk: it cannot be undone");
  await t.click(t.d.querySelector(".chat-btn"));
  expect((await t.dock()).querySelector('[data-ev="high-why"]')?.textContent).toBe("Rated high risk: it cannot be undone");
  await t.r.window.happyDOM.close();
  const plain = await open([need("q-plain")], [chatQ("q-plain")]);
  await plain.click(plain.row);
  await plain.until(() => plain.d.querySelector(".qbody") as any, "the card");
  expect(plain.d.querySelector('[data-ev="high-why"]')).toBeNull();
  await plain.r.window.happyDOM.close();
}, 30000);

test("a card that advises waiting says why not now, on the Needs-you card and the docked card", async () => {
  const wait = { why_not_now: "u2 rewrites the same file" };
  const t = await open([need("q-wait", wait)], [chatQ("q-wait", wait)]);
  await t.click(t.row);
  const line = await t.until(() => t.d.querySelector('.qbody [data-ev="why-not-now"]') as any, "the blocker on the card");
  expect(line.textContent).toBe("Why not now: u2 rewrites the same file");
  await t.click(t.d.querySelector(".chat-btn"));
  expect((await t.dock()).querySelector('[data-ev="why-not-now"]')?.textContent).toBe("Why not now: u2 rewrites the same file");
  await t.r.window.happyDOM.close();
}, 30000);

test("an approval asked because the plan could not start by itself says why, on both cards; another card does not", async () => {
  const why = { self_start_refused: "a unit is hard" };
  const t = await open([need("q-why", why)], [chatQ("q-why", why)]);
  await t.click(t.row);
  const line = await t.until(() => t.d.querySelector('.qbody [data-ev="self-start-refused"]') as any, "the reason on the card");
  expect(line.textContent).toBe("Not started by itself: a unit is hard");
  await t.click(t.d.querySelector(".chat-btn"));
  expect((await t.dock()).querySelector('[data-ev="self-start-refused"]')?.textContent).toBe("Not started by itself: a unit is hard");
  await t.r.window.happyDOM.close();

  const plain = await open([need("q-plain", {})], [chatQ("q-plain", {})]);
  await plain.click(plain.row);
  await plain.until(() => plain.d.querySelector(".qbody"), "the card");
  expect(plain.d.querySelectorAll('[data-ev="self-start-refused"]').length).toBe(0);
  await plain.r.window.happyDOM.close();
}, 30000);
