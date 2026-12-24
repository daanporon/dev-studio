// studio-robot-corner: the Studio's robot in the board's corner, on the real page: asking from its bubble (fire and
// forget), a refused question, unsent text, Esc, and reading a new answer.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount, until } from "./board-mount.ts";

const empty = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/board-empty.json"), "utf8"));
const entry = { label: "fixture", wt: "wt-s", handle: "term_s", adopted: true, state: "running", others: [], unread: 0, reply_due: 0, working: false, reply_at: null, restart: null };
const answer = (id: number, text: string, body: string) => ({ id, project: "fixture", squad: "_studio", to: "studio", text, state: "new",
  answers: [{ id: id + 100, project: "fixture", body, answered_at: id, seen: false }], follow_ups: [] });

async function page(asked: any[] = [], askStatus = 202, every: any[] = asked, chatStatus = 202) {
  const posted: [string, any][] = [];
  const r = await mount({ ...empty, project: "fixture", studio: [entry] }, false, { "api/asked?squad=_studio&state=new&limit=50&project=fixture": { asked, older: null }, "api/asked?squad=_studio&limit=50&project=fixture": { asked: every, older: null } });
  const w = r.window, doc = w.document, inner = w.fetch;
  w.fetch = async (url: any, o?: any) => {
    const u = String(url);
    if (u === "api/ask") { posted.push([u, JSON.parse(o.body)]); return { ok: askStatus < 300, status: askStatus, json: async () => (askStatus < 300 ? { id: 7 } : { error: "the Studio is not running" }) }; }
    if (u === "api/chat" && o) { posted.push([u, JSON.parse(o.body)]); return { ok: chatStatus < 300, status: chatStatus, json: async () => (chatStatus < 300 ? { id: 8 } : { error: "the Studio is not running" }) }; }
    if (u.startsWith("api/chat?")) return { ok: true, status: 200, json: async () => ({ agent: "claude", source: "transcript", turns: [], sends: [] }) };
    if (u === "api/asked-seen") { posted.push([u, JSON.parse(o.body)]); return { ok: true, status: 200, json: async () => ({ seen: 1, new_answers: 0 }) }; }
    return inner(url);
  };
  const $ = (s: string) => doc.querySelector(s) as any, n = (s: string) => doc.querySelectorAll(s).length;
  const click = async (s: string) => { (await until(() => $(s))).click(); await Bun.sleep(40); };
  const type = async (v: string) => { const t = $(".studio-in"); t.value = v; t.dispatchEvent(new w.Event("input", { bubbles: true })); await Bun.sleep(40); };
  const bot = () => String($(".studio-bot .robot")?.innerHTML ?? "");
  const spark = () => bot().split('class="rb-ask"').length - 1, note = () => bot().split('class="rb-note"').length - 1;
  const push = (e: string) => w.__streams[0].onmessage({ data: e });
  const animEnd = () => { const ev = new w.Event("animationend", { bubbles: true }); Object.defineProperty(ev, "animationName", { value: "rb-hop" }); $(".studio-bot .robot").dispatchEvent(ev); };
  return { r, w, doc, posted, $, n, click, type, bot, spark, note, push, animEnd };
}

test("the bubble opens with the text box focused; Ask posts to the Studio, closes the bubble at once and says I am on it", async () => {
  const t = await page();
  try {
    expect(t.n(".studio-bub")).toBe(0);
    await t.click(".studio-bot");
    expect(t.$(".studio-bh b").textContent).toBe("What do you want to know?");
    await until(() => t.doc.activeElement === t.$(".studio-in"));
    expect(t.$(".studio-ask").disabled).toBe(true);
    await t.type("how are the squads?");
    await t.click(".studio-ask");
    expect(t.posted).toEqual([["api/ask", { project: "fixture", squad: "_studio", role: "studio", text: "how are the squads?" }]]);
    expect(t.n(".studio-bub")).toBe(0);
    expect(t.$(".studio-say").textContent).toBe("I am on it");
    expect(t.spark()).toBe(1);   // a gold spark beside him while "I am on it" shows
    await Bun.sleep(2700);
    expect(t.n(".studio-say")).toBe(0);
    expect(t.spark()).toBe(0);
    await t.click(".studio-bot");
    expect(t.$(".studio-in").value).toBe("");
  } finally { await t.w.happyDOM.close(); }
}, 15000);

test("Is everything OK? sends that question in one tap, once, and keeps the typed text", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.type("half a ques");
    // The send is held open, so the second tap lands while the first is still on its way.
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; }), answer = t.w.fetch;
    t.w.fetch = async (url: any, o?: any) => { const res = await answer(url, o); if (String(url) === "api/ask") await gate; return res; };
    await t.click(".studio-ok");
    await t.click(".studio-ok");
    release(); await Bun.sleep(40);
    expect(t.posted).toEqual([["api/ask", { project: "fixture", squad: "_studio", role: "studio", text: "Is everything OK?" }]]);
    expect(t.n(".studio-bub")).toBe(0);
    expect(t.$(".studio-say").textContent).toBe("I am on it");
    await t.click(".studio-bot");
    expect(t.$(".studio-in").value).toBe("half a ques");
  } finally { await t.w.happyDOM.close(); }
});

test("a refused question keeps the bubble, its text and the reason", async () => {
  const t = await page([], 409);
  try {
    await t.click(".studio-bot");
    await t.type("still there?");
    await t.click(".studio-ask");
    expect(t.n(".studio-bub")).toBe(1);
    expect(t.$(".studio-in").value).toBe("still there?");
    expect(t.$(".studio-err").textContent).toBe("not sent: the Studio is not running");
    expect(t.n(".studio-say")).toBe(0);
    expect(t.spark()).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

test("Esc closes the bubble and hands focus back to the robot; unsent text is there on the next open", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.type("half a ques");
    t.doc.dispatchEvent(new t.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => t.n(".studio-bub") === 0);
    expect(t.doc.activeElement === t.$(".studio-bot")).toBe(true);
    await t.click(".studio-bot");
    expect(t.$(".studio-in").value).toBe("half a ques");
    await t.click(".studio-x");
    expect(t.n(".studio-bub")).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

test("a new answer wakes the robot with a dot and a notice; opening it shows question and answer and marks only it seen", async () => {
  const t = await page([answer(2, "what is next?", "**Two** units are left."), answer(1, "older one", "older answer")]);
  try {
    await until(() => t.n(".studio-new-dot") === 1);
    expect(t.$(".studio-bot").dataset.state).toBe("awake");
    expect(t.$(".studio-bot").getAttribute("aria-label")).toBe("Studio, awake, new answer");
    expect(t.$(".studio-say-open").textContent).toBe("I have an answer for you");
    expect(t.posted).toEqual([]);
    await t.click(".studio-say-open");
    expect(t.$(".studio-q").textContent).toBe("You asked: what is next?");
    expect(t.$(".studio-ans .md strong").textContent).toBe("Two");
    expect(t.posted).toEqual([["api/asked-seen", { project: "fixture", ids: [2] }]]);
    expect(t.$(".studio-link").textContent).toBe("2 new answers — open Questions");
    expect(t.$(".studio-chat").textContent).toBe("Discuss in chat");
    expect(t.n(".studio-bub textarea")).toBe(0);
    await t.click(".studio-new");
    expect(t.n(".studio-bub textarea")).toBe(1);
  } finally { await t.w.happyDOM.close(); }
});

test("the answer's link opens Questions on the Studio's cards", async () => {
  const t = await page([answer(2, "what is next?", "Nothing.")]);
  try {
    await t.click(".studio-say-open");
    expect(t.$(".studio-link").textContent).toBe("Open on Questions");
    await t.click(".studio-link");
    expect(t.w.location.hash).toBe("#questions?squad=_studio&project=fixture");
    expect(t.n(".studio-bub")).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

test("the ask bubble links to your earlier Studio questions, with their count, and opens Questions on the Studio", async () => {
  const waiting = { id: 5, project: "fixture", squad: "_studio", to: "studio", text: "still open?", state: "waiting", answers: [], follow_ups: [] };
  const t = await page([], 202, [waiting, answer(2, "what is next?", "Nothing.")]);
  try {
    await t.click(".studio-bot");
    await until(() => t.$("[data-studio-history]"));
    expect(t.$("[data-studio-history]").textContent).toBe("Your questions (2)");
    await t.click("[data-studio-history]");
    expect(t.w.location.hash).toBe("#questions?squad=_studio&project=fixture");
    expect(t.n(".studio-bub")).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

test("the ask bubble shows no history link while the project has no Studio question", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await Bun.sleep(80);
    expect(t.n("[data-studio-history]")).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

test("the notice can be closed; the dot stays", async () => {
  const t = await page([answer(2, "what is next?", "Nothing.")]);
  try {
    await t.click(".studio-say-x");
    expect(t.n(".studio-say")).toBe(0);
    expect(t.n(".studio-new-dot")).toBe(1);
    expect(t.posted).toEqual([]);
  } finally { await t.w.happyDOM.close(); }
});

// Unread, the body of a refused answer keeps the request open in Chromium and the page never goes network idle.
test("a refused answers list has its body read, and the robot shows no answer and no error", async () => {
  let refused = 0, read = 0;
  const r = await mount({ ...empty, project: "fixture", studio: [entry] }, false, {}, (w) => {
    const inner = w.fetch;
    w.fetch = async (url: any) => {
      const u = String(url);
      if (!u.startsWith("api/asked?") || !u.includes("squad=_studio")) return inner(url);
      refused++;
      return { ok: false, status: 403, json: async () => { read++; return { error: "project is outside this board's scope", asked: [answer(2, "what is next?", "Nothing.")] }; } };
    };
  });
  const n = (s: string) => r.window.document.querySelectorAll(s).length;
  try {
    await until(() => refused > 0 && read === refused);
    await Bun.sleep(100);
    expect(read).toBe(refused);
    expect(n(".studio-bot")).toBe(1);
    expect(n(".studio-new-dot")).toBe(0);
    expect(n(".studio-say")).toBe(0);
    expect(n(".studio-err")).toBe(0);
  } finally { await r.window.happyDOM.close(); }
});

test("a first visit with no chat reply yet marks nothing seen, so the first reply to come lights the dot", async () => {
  const k = "b:chat-seen:fixture/wt-s";
  const r = await mount({ ...empty, project: "fixture", studio: [entry] });
  let mark: string | null = null;
  try {
    mark = await until(() => r.window.localStorage.getItem(k));
  } finally { await r.window.happyDOM.close(); }
  expect(mark).toBe("0");
  const r2 = await mount({ ...empty, project: "fixture", studio: [{ ...entry, reply_at: 100 }] }, false, {}, (w: any) => w.localStorage.setItem(k, mark!));
  try {
    await until(() => r2.window.document.querySelectorAll(".studio-new-dot").length === 1);
    expect(r2.window.document.querySelector(".studio-bot")!.getAttribute("aria-label")).toBe("Studio, awake, new reply");
  } finally { await r2.window.happyDOM.close(); }
});

test("he holds up the note while an answer is unread, and puts it down once it is read", async () => {
  const t = await page([answer(2, "what is next?", "Nothing.")]);
  try {
    await until(() => t.note() === 1);
    expect(t.spark()).toBe(0);
    await t.click(".studio-say-open");
    await until(() => t.note() === 0);
  } finally { await t.w.happyDOM.close(); }
});

test("he hops once when a new answer comes in: not for the answers the page loaded with, not twice for one answer", async () => {
  const asked = [answer(1, "older one", "older answer")];
  const t = await page(asked);
  try {
    await until(() => t.n(".studio-say-open") === 1);
    await Bun.sleep(300);
    expect(t.n(".studio-bot.hop")).toBe(0);
    asked.unshift(answer(2, "what is next?", "Nothing."));
    t.push('{"kind":"message_sent"}');
    await until(() => t.n(".studio-bot.hop") === 1);
    t.animEnd();   // the browser ends the .5s hop; happy-dom runs no animation
    await until(() => t.n(".studio-bot.hop") === 0);
    t.push('{"kind":"message_sent"}');
    await Bun.sleep(400);
    expect(t.n(".studio-say-open")).toBe(1);
    expect(t.n(".studio-bot.hop")).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

test("with reduced motion a new answer does not make him hop", async () => {
  const asked: any[] = [];
  const t = await page(asked);
  try {
    t.w.matchMedia = (q: string) => ({ matches: /reduce/.test(q), addEventListener: () => {}, removeEventListener: () => {} });
    await Bun.sleep(300);
    asked.unshift(answer(2, "what is next?", "Nothing."));
    t.push('{"kind":"message_sent"}');
    await until(() => t.n(".studio-say-open") === 1);
    await Bun.sleep(200);
    expect(t.n(".studio-bot.hop")).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

test("a Studio that cannot take questions is switched off in the corner: no halo, grey dots standing still", async () => {
  const r = await mount({ ...empty, project: "fixture", studio: [{ ...entry, adopted: false }] }, false);
  try {
    const bot = await until(() => r.window.document.querySelector(".studio-bot .robot"));
    const s = String(bot.innerHTML);
    expect(s.split("rb-halo").length - 1).toBe(0);
    expect(s.split("rb-ox").length - 1).toBe(0);
    expect(s.split('fill="#7d838f"').length - 1).toBe(6);
  } finally { await r.window.happyDOM.close(); }
});

test("a tap that opens his question box makes him happy and spins his dots for a second; closing brings the normal face back", async () => {
  const t = await page();
  try {
    expect(t.bot()).not.toContain("rb-happy");
    await t.click(".studio-bot");
    expect(t.n(".studio-bot.happy")).toBe(1);
    expect(t.n(".studio-bot.spin")).toBe(1);
    expect(t.bot()).toContain("rb-happy");
    await Bun.sleep(1100);
    expect(t.n(".studio-bot.spin")).toBe(0);   // the race and flash end, the face stays while the box is open
    expect(t.n(".studio-bot.happy")).toBe(1);
    await t.click(".studio-bot");   // closing: no happy, no spin
    expect(t.n(".studio-bot.happy")).toBe(0);
    expect(t.n(".studio-bot.spin")).toBe(0);
    expect(t.bot()).not.toContain("rb-happy");
  } finally { await t.w.happyDOM.close(); }
}, 10000);

test("a send ends the happy face; a paused or stopped Studio gets none", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.type("hi");
    await t.click(".studio-ask");
    expect(t.n(".studio-bot.happy")).toBe(0);
    expect(t.bot()).not.toContain("rb-happy");
  } finally { await t.w.happyDOM.close(); }
});

test("a Studio that cannot take questions gets no happy face and no spin", async () => {
  const r = await mount({ ...empty, project: "fixture", studio: [{ ...entry, adopted: false }] }, false);
  try {
    const b = await until(() => r.window.document.querySelector(".studio-bot"));
    (b as any).click(); await Bun.sleep(60);
    expect(r.window.document.querySelectorAll(".studio-bot.happy,.studio-bot.spin").length).toBe(0);
    expect(r.window.document.querySelector(".studio-bot .robot")!.innerHTML).not.toContain("rb-happy");
  } finally { await r.window.happyDOM.close(); }
});

test("with reduced motion he is happy but nothing races or flashes", async () => {
  const t = await page();
  try {
    t.w.matchMedia = (q: string) => ({ matches: /reduce/.test(q), addEventListener: () => {}, removeEventListener: () => {} });
    await t.click(".studio-bot");
    expect(t.n(".studio-bot.happy")).toBe(1);
    expect(t.n(".studio-bot.spin")).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

const discussPost = (text: string) => ["api/chat", { project: "fixture", topic: "_studio", wt: "wt-s", text }];
// Holds the chat send open until `release`.
const holdChat = (t: Awaited<ReturnType<typeof page>>) => {
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; }), inner = t.w.fetch;
  t.w.fetch = async (url: any, o?: any) => { const res = await inner(url, o); if (String(url) === "api/chat" && o) await gate; return res; };
  return async () => { release(); await Bun.sleep(60); };
};

test("the left button reads Open chat on an empty or blank box and Discuss once it holds text", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    expect(t.$(".studio-chat").textContent).toBe("Open chat");
    expect(t.$(".studio-chat").title).toBe("Open the Studio's chat");
    await t.type("a thought");
    expect(t.$(".studio-chat").textContent).toBe("Discuss");
    expect(t.$(".studio-chat").title).toBe("Send this to the Studio's chat and talk it through");
    await t.type("  \n ");
    expect(t.$(".studio-chat").textContent).toBe("Open chat");
  } finally { await t.w.happyDOM.close(); }
});

test("Open chat with an empty box opens the chat and sends nothing", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.click(".studio-chat");
    expect(t.posted).toEqual([]);
    expect(t.n(".studio-bub")).toBe(0);
    expect(t.n(".chat")).toBe(1);
  } finally { await t.w.happyDOM.close(); }
});

test("Discuss sends the text once to the Studio's chat, empties the box and opens the chat", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.type("talk about the plan");
    const release = holdChat(t);
    await t.click(".studio-chat");
    expect(t.$(".studio-chat").textContent).toBe("Sending…");
    expect(t.$(".studio-ask").textContent).toBe("Ask");
    expect([t.$(".studio-chat").disabled, t.$(".studio-ask").disabled, t.$(".studio-ok").disabled]).toEqual([true, true, true]);
    await t.click(".studio-chat");
    await release();
    expect(t.posted).toEqual([discussPost("talk about the plan")]);
    expect(t.n(".studio-bub")).toBe(0);
    expect(t.$(".chat .mhd").textContent).toContain("Chat · Studio");
    await t.click(".studio-bot");
    expect(t.$(".studio-in").value).toBe("");
  } finally { await t.w.happyDOM.close(); }
});

test("a pending Ask disables Discuss and only Ask changes its label", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.type("how far?");
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; }), inner = t.w.fetch;
    t.w.fetch = async (url: any, o?: any) => { const res = await inner(url, o); if (String(url) === "api/ask") await gate; return res; };
    await t.click(".studio-ask");
    expect([t.$(".studio-chat").textContent, t.$(".studio-ask").textContent]).toEqual(["Discuss", "Asking…"]);
    expect(t.$(".studio-chat").disabled).toBe(true);
    release(); await Bun.sleep(40);
  } finally { await t.w.happyDOM.close(); }
});

test("a refused Discuss keeps the bubble, its text and the reason", async () => {
  const t = await page([], 202, [], 409);
  try {
    await t.click(".studio-bot");
    await t.type("still there?");
    await t.click(".studio-chat");
    expect(t.n(".studio-bub")).toBe(1);
    expect(t.n(".chat")).toBe(0);
    expect(t.$(".studio-in").value).toBe("still there?");
    expect(t.$(".studio-err").textContent).toBe("not sent: the Studio is not running");
  } finally { await t.w.happyDOM.close(); }
});

test("text over 2,000 characters is not discussed; Ask still takes it", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.type("x".repeat(2001));
    await t.click(".studio-chat");
    expect(t.posted).toEqual([]);
    expect(t.$(".studio-err").textContent).toBe("not sent: too long to discuss (the limit is 2,000 characters); Ask takes up to 4,000");
    await t.click(".studio-ask");
    expect(t.posted.map((p) => p[0])).toEqual(["api/ask"]);
  } finally { await t.w.happyDOM.close(); }
});

test("a bubble closed while Discuss is pending: the chat stays shut and the sent text is cleared", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.type("never mind the window");
    const release = holdChat(t);
    await t.click(".studio-chat");
    await t.click(".studio-x");
    await release();
    expect(t.n(".chat")).toBe(0);
    await t.click(".studio-bot");
    expect(t.$(".studio-in").value).toBe("");
  } finally { await t.w.happyDOM.close(); }
});

test("a bubble closed while Discuss is pending: a refusal shows as a toast and the text stays", async () => {
  const t = await page([], 202, [], 409);
  try {
    await t.click(".studio-bot");
    await t.type("keep me");
    const release = holdChat(t);
    await t.click(".studio-chat");
    await t.click(".studio-x");
    await release();
    expect(t.n(".chat")).toBe(0);
    expect(t.doc.body.textContent).toContain("not sent: the Studio is not running");
    await t.click(".studio-bot");
    expect(t.$(".studio-in").value).toBe("keep me");
    expect(t.n(".studio-err")).toBe(0);
  } finally { await t.w.happyDOM.close(); }
});

test("text typed while Discuss is pending stays in the box", async () => {
  const t = await page();
  try {
    await t.click(".studio-bot");
    await t.type("first");
    const release = holdChat(t);
    await t.click(".studio-chat");
    await t.type("first and more");
    await release();
    await t.click(".studio-bot");
    expect(t.$(".studio-in").value).toBe("first and more");
  } finally { await t.w.happyDOM.close(); }
});
