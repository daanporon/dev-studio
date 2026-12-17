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

async function open(data: any = chat, before?: (w: any) => void) {
  const posted: any[] = [];
  const r = await mount(board, false, { "api/chat": data }, (win: any) => {
    const f = win.fetch.bind(win);
    win.fetch = async (url: any, o: any) => { if (String(url) === "api/chat" && o && o.method === "POST") posted.push(JSON.parse(o.body)); return f(url, o); };
    before?.(win);
  });
  const w = r.window, doc = w.document, wait = (ms: number) => new Promise((x) => setTimeout(x, ms));
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })); await wait(30); };
  const until = async (f: () => any) => { for (let i = 0; i < 200 && !f(); i++) await wait(25); if (!f()) throw new Error("page never showed it"); return f(); };
  (await until(() => doc.getElementById("flow"))).open = true;
  await click(await until(() => [...doc.querySelectorAll(".fcard")].find((c: any) => c.querySelector(".t").textContent.trim() === "u6")));
  await click(await until(() => doc.querySelector(".ud-chat")));
  await until(() => doc.querySelectorAll(".chat-turn").length >= data.turns.length);
  // Select from node `a` to node `b` (their text), as a drag does, then let the page see the change.
  const select = async (a: any, b: any = a) => {
    const s = doc.getSelection(), g = doc.createRange();
    g.setStart(a, 0); g.setEnd(b, (b.textContent || "").length);
    s.removeAllRanges(); s.addRange(g);
    doc.dispatchEvent(new w.Event("selectionchange"));
    await wait(200);
  };
  const textOf = (i: number, p = 0) => doc.querySelectorAll(".chat-turn.agent")[i].querySelectorAll(".md p")[p].firstChild;
  const type = async (v: string) => { const b = doc.querySelector(".chat-in"); b.value = v; b.dispatchEvent(new w.Event("input", { bubbles: true })); await wait(60); };
  const card = () => doc.querySelector(".chat-qtxt")?.textContent ?? null;
  const send = async () => { const n = posted.length; await click(doc.querySelector(".chat-send")); await until(() => posted.length > n); return posted[n].text; };
  return { r, doc, w, click, until, wait, select, textOf, type, card, send, box: () => doc.querySelector(".chat-in"), quote: () => doc.querySelector(".chat-quote") };
}

test("a selection inside one reply shows Quote; pressing it puts the line in a card above the empty, focused box, the selection cleared", async () => {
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
    expect(t.box().value).toBe("");
    expect(t.card()).toBe("first reply line");
    expect(t.quote()).toBeNull();
    expect(t.doc.getSelection().isCollapsed).toBe(true);
    expect(t.r.errors).toEqual([]);
  } finally { await t.w.happyDOM.close(); }
});

test("two selected lines get `> ` each in the sent text", async () => {
  const t = await open();
  try {
    await t.select(t.textOf(2, 0), t.textOf(2, 1));
    await t.click(t.quote());
    expect(await t.send()).toBe("> alpha\n> beta");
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

test("a box that already has text keeps it under the card; a second quote goes into the text; the sent text is as before", async () => {
  const t = await open();
  try {
    await t.type("see this");
    await t.select(t.textOf(0));
    await t.click(t.quote());
    expect(t.box().value).toBe("see this");
    expect(t.card()).toBe("first reply line");
    await t.select(t.textOf(1));
    await t.click(t.quote());
    expect(t.box().value).toBe("see this\n\n> second reply line\n\n");
    expect(t.doc.querySelectorAll(".chat-qcard").length).toBe(1);
    expect(t.box().selectionStart).toBe(t.box().value.length);
    expect(await t.send()).toBe("> first reply line\n\nsee this\n\n> second reply line");
    await t.until(() => t.doc.querySelectorAll(".chat-qcard").length === 0);
    expect(t.w.sessionStorage.getItem("b:chat-draft:fixture/sq/wt-b")).toBeNull();
  } finally { await t.w.happyDOM.close(); }
});

test("✕ removes the quote from the card and from the draft", async () => {
  const t = await open();
  try {
    await t.select(t.textOf(0));
    await t.click(t.quote());
    const x = t.doc.querySelector(".chat-qrm");
    expect(x.getAttribute("aria-label")).toBe("Remove the quote");
    await t.click(x);
    expect(t.doc.querySelectorAll(".chat-qcard").length).toBe(0);
    expect(t.w.sessionStorage.getItem("b:chat-draft:fixture/sq/wt-b")).toBeNull();
    expect((t.doc.querySelector(".chat-send") as any).disabled).toBe(true);
  } finally { await t.w.happyDOM.close(); }
});

test("the quote stays in its member's draft over a switch to another member, and over a reload", async () => {
  const crew = [{ wt: "wt-b", label: "builder-u6", role: "builder" }, { wt: "wt-l", label: "Lead", role: "lead" }];
  let t = await open({ ...chat, crew });
  let saved = "";
  try {
    await t.select(t.textOf(0));
    await t.click(t.quote());
    const tab = (name: string) => [...t.doc.querySelectorAll('[role="tab"]')].find((e: any) => e.getAttribute("title") === name) as any;
    await t.click(await t.until(() => tab("Lead")));
    await t.until(() => t.doc.querySelectorAll(".chat-qcard").length === 0);
    await t.click(await t.until(() => tab("builder-u6")));
    await t.until(() => t.card() === "first reply line");
    saved = t.w.sessionStorage.getItem("b:chat-draft:fixture/sq/wt-b");
  } finally { await t.w.happyDOM.close(); }
  t = await open(chat, (w) => w.sessionStorage.setItem("b:chat-draft:fixture/sq/wt-b", saved));
  try { expect(t.card()).toBe("first reply line"); } finally { await t.w.happyDOM.close(); }
});

test("a quote with no words of the operator's can be sent", async () => {
  const t = await open();
  try {
    await t.select(t.textOf(0));
    await t.click(t.quote());
    expect((t.doc.querySelector(".chat-send") as any).disabled).toBe(false);
    expect(await t.send()).toBe("> first reply line");
  } finally { await t.w.happyDOM.close(); }
});

const listChat = { ...chat, turns: [{ role: "assistant", text: "Do these:\n\n- build it\n- test **it**\n\nThen:\n\n3. push\n4. wait\n   - for CI", at: now - 100 }] };
for (const [name, pick, want] of [
  ["bullets", (li: any[]) => [li[0].firstChild, li[1]], "> - build it\n> - test it"],
  ["numbers, from the list's own start, and a nested bullet", (li: any[]) => [li[2].firstChild, li[4]], "> 3. push\n> 4. wait\n>    - for CI"],
  ["one whole item", (li: any[]) => [li[0].firstChild], "> - build it"],
] as const) test("a quoted list keeps its " + name, async () => {
  const t = await open(listChat);
  try {
    const [a, b] = pick([...t.doc.querySelectorAll(".chat-turn.agent .md li")]) as any[];
    const s = t.doc.getSelection(), g = t.doc.createRange();
    let end = b ?? a; while (end.lastChild) end = end.lastChild;
    g.setStart(a, 0); g.setEnd(end, end.nodeValue.length); s.removeAllRanges(); s.addRange(g);
    t.doc.dispatchEvent(new t.w.Event("selectionchange"));
    await t.click(await t.until(() => t.quote()));
    expect(await t.send()).toBe(want);
  } finally { await t.w.happyDOM.close(); }
});

test("part of one list item quotes just those words", async () => {
  const t = await open(listChat);
  try {
    const n = t.doc.querySelector(".chat-turn.agent .md li").firstChild;
    const s = t.doc.getSelection(), g = t.doc.createRange();
    g.setStart(n, 0); g.setEnd(n, 5); s.removeAllRanges(); s.addRange(g);
    t.doc.dispatchEvent(new t.w.Event("selectionchange"));
    await t.click(await t.until(() => t.quote()));
    expect(await t.send()).toBe("> build");
  } finally { await t.w.happyDOM.close(); }
});

const mine = "> a quoted **line**\n>\n> - one\n> - two\n\nmy *own* words\nsecond line";
test("a sent message shows its quote as a quote block with markdown, and the operator's words as plain text, from the transcript and while it waits", async () => {
  const t = await open({ ...chat, turns: [{ role: "user", from: "operator", text: mine, at: now - 50 }], sends: [{ id: 7, text: "> waiting quote\n\nwaiting words", state: "queued", at: now - 10 }] });
  try {
    await t.until(() => t.doc.querySelectorAll(".chat-qb").length === 2);
    const b = t.doc.querySelectorAll(".chat-turn.op .bubble");
    expect(b[0].querySelector(".chat-qb strong").textContent).toBe("line");
    expect(b[0].querySelectorAll(".chat-qb li").length).toBe(2);
    expect(b[0].querySelector(".chat-own").textContent).toBe("my *own* words\nsecond line");
    expect(b[0].querySelectorAll(".chat-own em").length).toBe(0);
    expect(b[1].querySelector(".chat-qb").textContent.trim()).toBe("waiting quote");
    expect(b[1].querySelector(".chat-own").textContent).toBe("waiting words");
  } finally { await t.w.happyDOM.close(); }
});

test("a message that starts with >= is the operator's words, not a quote", async () => {
  const t = await open({ ...chat, turns: [{ role: "user", from: "operator", text: ">=3 retries is too many", at: now - 50 }] });
  try {
    const b = await t.until(() => t.doc.querySelector(".chat-turn.op .bubble"));
    expect(t.doc.querySelectorAll(".chat-qb").length).toBe(0);
    expect(b.textContent).toContain(">=3 retries is too many");
  } finally { await t.w.happyDOM.close(); }
});

for (const [name, end, want] of [["keeps its bullets", 0, "> - build it\n> - test it"], ["quotes just the words from inside one item", 5, "> build"]] as const) test("a list with blank lines between items " + name, async () => {
  const t = await open({ ...chat, turns: [{ role: "assistant", text: "- build it\n\n- test it", at: now - 50 }] });
  try {
    const li = [...t.doc.querySelectorAll(".chat-turn.agent .md li")] as any[];
    expect(li.map((x) => x.querySelectorAll("p").length)).toEqual([1, 1]);
    const a = li[0].querySelector("p").firstChild, z = end ? a : li[1].querySelector("p").firstChild;
    const s = t.doc.getSelection(), g = t.doc.createRange();
    g.setStart(a, 0); g.setEnd(z, end || z.nodeValue.length); s.removeAllRanges(); s.addRange(g);
    t.doc.dispatchEvent(new t.w.Event("selectionchange"));
    await t.click(await t.until(() => t.quote()));
    expect(await t.send()).toBe(want);
  } finally { await t.w.happyDOM.close(); }
});

test("HTML in a quote stays text", async () => {
  const t = await open({ ...chat, turns: [{ role: "user", from: "operator", text: '> <img src=x onerror="window.pwn=1"> <script>window.pwn=1</script>\n\nlook', at: now - 50 }] });
  try {
    const q = await t.until(() => t.doc.querySelector(".chat-qb"));
    expect(q.querySelectorAll("img, script").length).toBe(0);
    expect(q.textContent).toContain("<script>");
  } finally { await t.w.happyDOM.close(); }
});

test("a tall quote is cut with Show all, stays open over a refresh of the chat; a short one gets no button", async () => {
  const data: any = { ...chat, turns: [{ role: "user", from: "operator", text: "> tall one\n\nbetween\n\n> short one\n\nend", at: now - 50 }] };
  // happy-dom has no layout: the tall quote reports a height of ten lines.
  const t = await open(data, (w) => Object.defineProperty(w.HTMLElement.prototype, "scrollHeight", { configurable: true, get() { return this.classList.contains("chat-qbody") && this.textContent.includes("tall") ? 200 : 19; } }));
  try {
    const more = await t.until(() => t.doc.querySelector(".chat-qmore"));
    expect(t.doc.querySelectorAll(".chat-qmore").length).toBe(1);
    expect(more.textContent).toBe("Show all");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(t.doc.querySelectorAll(".chat-qb.cut").length).toBe(1);
    await t.click(more);
    expect(t.doc.querySelector(".chat-qmore").textContent).toBe("Show less");
    expect(t.doc.querySelector(".chat-qmore").getAttribute("aria-expanded")).toBe("true");
    data.turns = [{ role: "assistant", text: "a newer read, one row up", at: now - 60 }, ...data.turns];
    await t.until(() => t.doc.querySelectorAll(".chat-turn.agent").length === 1);
    expect(t.doc.querySelectorAll(".chat-qb.open").length).toBe(1);
    expect(t.doc.querySelector(".chat-qmore").textContent).toBe("Show less");
  } finally { await t.w.happyDOM.close(); }
}, 15000);

test("Edit on a failed send puts its leading quote back in the card", async () => {
  const t = await open({ ...chat, sends: [{ id: 9, text: "> the quoted bit\n\nmy words", state: "failed", at: now - 10 }] });
  try {
    const edit = await t.until(() => [...t.doc.querySelectorAll(".chat-turn.op button")].find((e: any) => e.textContent.trim() === "Edit"));
    await t.click(edit);
    await t.until(() => t.card() === "the quoted bit");
    expect(t.box().value).toBe("my words");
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
    const stored = () => JSON.parse(w.sessionStorage.getItem("b:chat-draft:fixture/sq/wt-b") || "{}");
    const v = stored().quote, n = Array.from(v).length;
    expect(doc.querySelector(".chat-in").value).toBe("");
    expect(doc.querySelector(".chat-left").textContent).toMatch(/^\d+ left$/);
    expect(n).toBeLessThanOrEqual(2000);
    expect(n).toBeGreaterThan(1990);
    expect(v.startsWith("> xxx")).toBe(true);
    expect(doc.body.textContent).toContain("Quote cut to fit");
    await pick();   // the box is full now
    await click(doc.querySelector(".chat-quote"));
    expect(stored()).toEqual({ quote: v });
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
