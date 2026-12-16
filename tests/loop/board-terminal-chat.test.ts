// board-terminal-chat.test.ts — the terminal in the full-screen chat (web-terminal-server-access U8): the squad column's
// Terminal entry, the framed page in the middle, the header's Copy and note, the terminal panel, the fallbacks, code-block
// routing, and the switcher's Terminal item that opens the own page. happy-dom loads no frame, so each test puts a stand-in
// dsTermEmbed on the iframe's contentWindow (the real one is tested in terminal-page.test.ts, the pair in board-phone.ts).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "./board-mount";

const root = join(import.meta.dir, "../..");
const now = Math.floor(Date.now() / 1000);
const empty = JSON.parse(readFileSync(join(root, "tests/fixtures/board-empty.json"), "utf8"));
const member = (role: string, wt: string) => ({ role, suffix: "", label: role, wt, state: "idle", unread: 0, reply_due: 0 });
const squad = (topic: string, wts: [string, string]) => ({ label: "fixture", topic, status: "running", display_status: "running", topic_plan: null,
  units: [{ slug: "u1-x", title: "Unit one", state: "planned", deps: [] }], prs: [], questions: [], plans: [], members: [member("lead", wts[0]), member("thinker", wts[1])] });
const END_ASK = "End the session? The shell and what runs in its foreground stop; jobs started with nohup keep running.";
const CODE = "```\ngit status\n```";

type Opts = { terminal?: boolean; url?: string; wide?: boolean; fine?: boolean; full?: boolean };
async function open(o: Opts = {}) {
  const media = { wide: o.wide ?? true, fine: o.fine ?? true, phone: false };
  const listeners: { q: string; f: (e: any) => void }[] = [];
  const matches = (q: string) => (/min-width:900px/.test(q) ? media.wide : /pointer: fine/.test(q) ? media.fine : /max-width:600px/.test(q) ? media.phone : false);
  const b = { ...empty, project: "fixture", page_version: "v1", as_of: { accounts: now }, terminal: o.terminal ?? true,
    squads: [squad("alpha", ["wt-al", "wt-at"]), squad("beta", ["wt-bl", "wt-bt"])],
    studio: [{ label: "fixture", wt: "wt-st", adopted: true, reply_at: null }] };
  const turns: Record<string, any[]> = {};
  const chat = (topic: string, wts: string[]) => Object.fromEntries(wts.map((wt) => {
    turns[wt] = [{ role: "assistant", text: wt + " says hi\n\n" + CODE, at: now - 5 }];
    const crew = () => wts.map((x) => ({ wt: x, label: x === wts[0] ? "lead" : "thinker", role: x === wts[0] ? "lead" : "thinker", unread: 0, reply_due: 0, reply_at: turns[x]?.at(-1)?.at ?? null }));
    const body = { agent: "claude", source: "transcript", working: false, updated_at: 1, sends: [], questions: [], get crew() { return crew(); }, get turns() { return turns[wt]; } };
    return ["api/chat?project=fixture&topic=" + topic + "&wt=" + wt, body];
  }));
  const went: string[] = [];
  const r = await mount(b, false, { "board.json": b, ...chat("alpha", ["wt-al", "wt-at"]), ...chat("beta", ["wt-bl", "wt-bt"]), ...chat("_studio", ["wt-st"]) }, (w) => {
    w.happyDOM.setURL(o.url ?? "http://laptop.tail.example:8080/");
    w.location.assign = (u: string) => { went.push(String(u)); };
    if (o.full ?? true) w.localStorage.setItem("chat:full", "true");
  });
  const w = r.window, d = w.document, wait = (ms = 40) => new Promise((x) => setTimeout(x, ms));
  w.matchMedia = (q: string) => ({ get matches() { return matches(q); }, addEventListener: (_: string, f: any) => listeners.push({ q, f }), removeEventListener: (_: string, f: any) => { const i = listeners.findIndex((l) => l.f === f); if (i >= 0) listeners.splice(i, 1); } });
  const setMedia = async (m: Partial<typeof media>) => { Object.assign(media, m); for (const l of [...listeners]) l.f({ matches: matches(l.q) }); await wait(); };
  const confirms: string[] = [];
  w.confirm = (m: string) => { confirms.push(m); return true; };
  const $ = (sel: string) => d.querySelector(sel) as any;
  const all = (sel: string) => [...d.querySelectorAll(sel)] as any[];
  const until = async <T>(get: () => T, what: string): Promise<T> => {
    for (let k = 0; k < 200; k++) { const v = get(); if (v) return v; await wait(25); }
    throw new Error("timed out waiting for " + what);
  };
  const click = async (el: any) => { el.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true })); await wait(); };
  const sec = await until(() => d.getElementById("squads") as any, "the Squads section");
  if (!sec.open) { sec.open = true; sec.dispatchEvent(new w.Event("toggle")); await wait(); }
  const trigger = await until(() => $('button.squad-menu[aria-label="Actions for squad alpha"]'), "the squad row");
  await click(await until(() => trigger.closest(".c-menu")!.querySelector("button.squad-chat") as any, "the 💬"));
  await until(() => $(".chat-modal .chat-log")?.textContent.includes("says hi"), "the chat");
  const side = () => all(".chat-side .chat-mi").map((x) => x.textContent.trim());
  const frame = () => $(".chat-modal iframe.chat-term");
  // The framed page as the chat sees it: a stand-in dsTermEmbed on the frame's window, then its load event.
  const embed = async (st: any = {}, sel = "") => {
    const f = await until(frame, "the frame");
    const calls = { take: 0, end: 0 };
    const state = { device: "laptop", running: true, attached: true, kicked: false, hand: false, idle_s: 43200, note: "", ...st };
    const e = { endAsk: END_ASK, selection: () => sel, end: () => { calls.end++; }, take: () => { calls.take++; }, state: () => ({ ...state }) };
    Object.defineProperty(f, "contentWindow", { value: { dsTermEmbed: e }, configurable: true });
    f.dispatchEvent(new w.Event("load"));
    await wait();
    return { calls, state, f };
  };
  const pick = async () => { await click(await until(() => $(".chat-side .chat-termi"), "the Terminal entry")); return until(frame, "the frame"); };
  return { w, d, $, all, until, click, wait, side, frame, embed, pick, went, confirms, setMedia, turns, close: () => w.happyDOM.close() };
}

test("the Terminal entry comes right after Studio, and only when the terminal is on, off the server, wide and with a mouse", async () => {
  const t = await open();
  try {
    expect(t.side()).toEqual(["+ Start squad", "Studio", "Terminal", "alpha", "beta"]);
  } finally { await t.close(); }
  for (const o of [{ terminal: false }, { url: "http://localhost:8080/" }, { url: "http://127.0.0.1:8080/" }, { fine: false }] as Opts[]) {
    const u = await open(o);
    try {
      expect(u.side()).not.toContain("Terminal");
      expect(u.$(".chat-modal .chat-termi")).toBeNull();
    } finally { await u.close(); }
  }
  const n = await open({ wide: false });
  try { expect(n.$(".chat-side")).toBeNull(); } finally { await n.close(); }
});

test("picking it frames the page in place of the tabs, log, dock and composer, with the header and the panel of the terminal", async () => {
  const t = await open();
  try {
    const f = await t.pick();
    expect(f.getAttribute("src")).toBe("terminal");
    for (const sel of [".chat-tabs", ".chat-wrap", ".chat-log", ".chat-dock", ".qfoot", ".chat-in", ".chat-panel:not(.chat-termpanel)"]) expect(t.$(".chat-modal " + sel)).toBeNull();
    expect(t.$(".chat-modal .mhd .chat-termtitle").textContent).toBe("Terminal · laptop.tail.example");
    expect(t.$(".chat-modal .mhd .chat-sqbtn")).toBeNull();
    expect(t.$(".chat-side .chat-termi").getAttribute("aria-current")).toBe("true");
    expect(t.all('.chat-side [aria-current="true"]').length).toBe(1);
    const { state } = await t.embed();
    const panel = t.$(".chat-termpanel");
    expect(panel.textContent).toContain("laptop");
    expect(panel.textContent).toContain("Running, open here");
    expect(panel.textContent).toContain("Stops after 12 h with nobody attached");
    expect(t.d.activeElement).toBe(f);   // the keys go to the shell once it loads
    // The panel button folds the terminal panel; its fold is its own.
    await t.click(t.$(".chat-modal .mhd .chat-panelbtn"));
    expect(t.$(".chat-termpanel")).toBeNull();
    expect(t.w.localStorage.getItem("chat:term-panel")).toBe("false");
    expect(t.w.localStorage.getItem("chat:panel")).toBeNull();
    expect(state.device).toBe("laptop");
  } finally { await t.close(); }
});

test("the panel and the header note follow dsTermChanged()", async () => {
  const t = await open();
  try {
    await t.pick();
    const { state } = await t.embed();
    expect(typeof t.w.dsTermChanged).toBe("function");
    Object.assign(state, { attached: false, kicked: true, note: "Inserted from the board, not run: check the whole line before Enter" });
    t.w.dsTermChanged();
    await t.wait();
    expect(t.$(".chat-modal .mhd .chat-termnote").textContent).toBe("Inserted from the board, not run: check the whole line before Enter");
    expect(t.$(".chat-termpanel").textContent).toContain("Running, open on another device");
    Object.assign(state, { running: false, kicked: false, note: "" });
    t.w.dsTermChanged();
    await t.wait();
    expect(t.$(".chat-termpanel").textContent).toContain("Not running");
  } finally { await t.close(); }
});

test("Copy with no selection says so in the chat; with one it copies; End asks once with the page's text; both give the frame the keys back", async () => {
  const t = await open();
  try {
    await t.pick();
    const { calls, f } = await t.embed();
    await t.click(t.$(".chat-modal .mhd .chat-termcopy"));
    expect(t.$(".chat-modal .mhd .chat-termnote").textContent).toBe("Select text first");
    expect(t.d.activeElement).toBe(f);
    await t.click(t.$(".chat-termend"));
    expect(t.confirms).toEqual([END_ASK]);
    expect(calls.end).toBe(1);
    expect(t.d.activeElement).toBe(f);
    t.w.confirm = (m: string) => { t.confirms.push(m); return false; };
    await t.click(t.$(".chat-termend"));
    expect(calls.end).toBe(1);
    expect(t.d.activeElement).toBe(f);
  } finally { await t.close(); }
  const u = await open();
  try {
    await u.pick();
    await u.embed({}, "ls -la");
    let copied = "";
    u.d.execCommand = () => { copied = (u.d.querySelector("textarea:last-of-type") as any)?.value ?? "?"; return true; };
    await u.click(u.$(".chat-modal .mhd .chat-termcopy"));
    expect(copied).toBe("ls -la");
    expect(u.$(".chat-modal .mhd .chat-termnote").textContent).toBe("Copied");
  } finally { await u.close(); }
});

test("switching to a squad removes the frame; picking Terminal again mounts a new one", async () => {
  const t = await open();
  try {
    const f = await t.pick();
    await t.click(t.all(".chat-side .chat-mi").find((x) => x.textContent.trim() === "beta"));
    expect(t.frame()).toBeNull();
    await t.until(() => t.$(".chat-modal .chat-log")?.textContent.includes("wt-bt says hi"), "beta's chat");
    expect(t.w.dsTermChanged).toBeUndefined();
    const g = await t.pick();
    expect(g).not.toBe(f);
    // The squad the chat is on, picked in the column: back to its log.
    await t.click(t.all(".chat-side .chat-mi").find((x) => x.textContent.trim() === "beta"));
    expect(t.frame()).toBeNull();
    expect(t.$(".chat-modal .chat-log").textContent).toContain("wt-bt says hi");
  } finally { await t.close(); }
});

test("leaving full screen, narrowing under 900 px or a touch pointer removes the frame and shows the squad it was on", async () => {
  for (const leave of ["full", "narrow", "coarse"]) {
    const t = await open();
    try {
      await t.pick();
      if (leave === "full") await t.click(t.$(".chat-modal .chat-fullbtn"));
      else await t.setMedia(leave === "narrow" ? { wide: false } : { fine: false });
      await t.until(() => !t.frame(), "the frame to go");
      expect(t.$(".chat-modal .chat-log").textContent).toContain("wt-at says hi");
      // Back to full, wide and a mouse: the chat stays on the squad.
      if (leave === "full") await t.click(t.$(".chat-modal .chat-fullbtn"));
      else await t.setMedia({ wide: true, fine: true });
      expect(t.frame()).toBeNull();
    } finally { await t.close(); }
  }
});

test("a reply that lands while the Terminal shows is not marked seen", async () => {
  const t = await open();
  try {
    const seen = () => JSON.parse(t.w.localStorage.getItem("b:chat-seen:fixture/wt-at") ?? "null");
    await t.until(() => seen() === now - 5, "the first reply seen");
    await t.pick();
    t.turns["wt-at"].push({ role: "assistant", text: "new", at: now + 50 });
    await t.wait(3400);   // one poll of the chat (every 3 s) reads the new reply
    expect(seen()).toBe(now - 5);
    // Back on the squad's log, the reply shows and counts as seen.
    await t.click(t.all(".chat-side .chat-mi").find((x) => x.textContent.trim() === "alpha"));
    await t.until(() => seen() === now + 50, "the reply seen once the log shows");
  } finally { await t.close(); }
});

test("a code block's Terminal button switches the chat to the frame; a frame already showing takes the block", async () => {
  const t = await open();
  try {
    await t.click(await t.until(() => t.$(".chat-modal .chat-log .md-code-term"), "the code block's Terminal button"));
    expect(t.went).toEqual([]);
    expect(t.w.sessionStorage.getItem("ds-term-handoff")).toBe("git status");
    expect(t.w.sessionStorage.getItem("ds-term-return")).toBeNull();
    await t.until(t.frame, "the frame");
    const { calls } = await t.embed();
    expect(calls.take).toBe(0);   // a new frame reads the key on load itself
    // A code block inside the chat while the frame shows (a window over the chat, say).
    const box = t.d.createElement("div");
    box.className = "md-code";
    box.innerHTML = "<pre><code>pwd</code></pre><button type=\"button\" class=\"md-code-term\"></button>";
    t.$(".chat-termpanel").appendChild(box);
    await t.click(box.querySelector(".md-code-term"));
    expect(calls.take).toBe(1);
    expect(t.w.sessionStorage.getItem("ds-term-handoff")).toBe("pwd");
    expect(t.went).toEqual([]);
  } finally { await t.close(); }
});

test("a code block's Terminal button in a unit drawn over the chat closes it, so the frame shows", async () => {
  const t = await open();
  try {
    await t.click(await t.until(() => t.$(".chat-panel .chat-ubtn"), "the unit row"));
    const over = await t.until(() => t.$(".chat-modal .chat-over"), "the unit over the chat");
    const box = t.d.createElement("div");
    box.className = "md-code";
    box.innerHTML = "<pre><code>pwd</code></pre><button type=\"button\" class=\"md-code-term\"></button>";
    over.appendChild(box);
    await t.click(box.querySelector(".md-code-term"));
    expect(t.$(".chat-modal .chat-over")).toBeNull();
    await t.until(t.frame, "the frame");
    expect(t.went).toEqual([]);
  } finally { await t.close(); }
});

test("narrow, touch and not full screen: the switcher's Terminal item, after Studio, writes ds-term-return and opens the own page", async () => {
  for (const o of [{ wide: false }, { fine: false }, { full: false }] as Opts[]) {
    const t = await open(o);
    try {
      expect(t.side()).not.toContain("Terminal");
      if (o.fine === false) {
        // Full screen on a wide touch screen has no picker in the title: the same button is in the header.
        expect(t.all(".chat-modal .chat-sqbtn").length).toBe(0);
        await t.click(t.$(".chat-modal .mhd > .chat-termlink"));
      } else {
        await t.click(t.$(".chat-modal .chat-sqbtn"));
        const items = t.all(".chat-sqmenu .chat-mi").map((x) => x.textContent.trim());
        expect(items.slice(0, 4)).toEqual(["Studio", "Terminal", "alpha", "beta"]);
        await t.click(t.$(".chat-sqmenu .chat-termi"));
      }
      expect(t.went).toEqual(["terminal"]);
      expect(JSON.parse(t.w.sessionStorage.getItem("ds-term-return"))).toEqual({ project: "fixture", topic: "alpha", wt: "wt-at", label: "thinker" });
      // The code block's button there still opens the own page.
      t.went.length = 0;
      await t.click(t.$(".chat-modal .chat-log .md-code-term"));
      expect(t.went).toEqual(["terminal"]);
    } finally { await t.close(); }
  }
  const off = await open({ terminal: false, wide: false });
  try {
    await off.click(off.$(".chat-modal .chat-sqbtn"));
    expect(off.$(".chat-sqmenu .chat-termi")).toBeNull();
  } finally { await off.close(); }
});

test("the panel's Open as page writes ds-term-return for the squad the chat is on", async () => {
  const t = await open();
  try {
    await t.pick();
    await t.embed();
    await t.click(t.$(".chat-termpage"));
    expect(t.went).toEqual(["terminal"]);
    expect(JSON.parse(t.w.sessionStorage.getItem("ds-term-return"))).toEqual({ project: "fixture", topic: "alpha", wt: "wt-at", label: "thinker" });
  } finally { await t.close(); }
});
