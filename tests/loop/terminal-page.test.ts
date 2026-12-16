// terminal-page.test.ts — the web terminal page's own logic (web/terminal.js, plan U4): a reload resumes with the
// attach id the tab holds, the relay's close codes become the page's states, End over a stand-in socket says
// "ended" only when the session did end, and a missed pong reconnects without waiting for a dead socket's close.
// The real page script runs in happy-dom against the real page's markup, with a stand-in xterm, socket, status
// fetch and clock.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = readFileSync(join(ROOT, "web/terminal.js"), "utf8");
const HANDOFF = readFileSync(join(ROOT, "web/terminal-handoff.js"), "utf8");
const BODY = readFileSync(join(ROOT, "web/terminal.html"), "utf8").match(/<body[^>]*>([\s\S]*)<\/body>/)![1].replace(/<script[\s\S]*?<\/script>/g, "");

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  sent: any[] = [];
  onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null;
  binaryType = "";
  constructor(public url: string, list: FakeSocket[]) { list.push(this); }
  send(d: any) { this.sent.push(typeof d === "string" ? JSON.parse(d) : d); }
  // A dead connection: close() only starts the closing handshake, and no close event comes.
  close() { if (this.readyState < 2) this.readyState = 2; }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); }
  closedBy(code: number, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }); }
}

// A clock the test moves by hand: setTimeout and setInterval only fire in advance().
function clock() {
  let now = 0, seq = 0;
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>();
  const add = (fn: () => void, ms: number, every?: number) => { timers.set(++seq, { at: now + (ms || 0), fn, every }); return seq; };
  return {
    setTimeout: (fn: () => void, ms: number) => add(fn, ms),
    setInterval: (fn: () => void, ms: number) => add(fn, ms, ms),
    clear: (id: number) => { timers.delete(id); },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, t] = due;
        now = t.at;
        if (t.every) t.at += t.every; else timers.delete(id);
        t.fn();
      }
      now = end;
    },
  };
}

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

type Opts = {
  url?: string; referrer?: string; back?: () => void; assign?: (u: string) => void; length?: number;
  // The page framed: "same" by a page of its own origin (the full-screen chat, which counts dsTermChanged calls), "other" by another.
  parent?: "same" | "other"; handoff?: boolean; confirm?: () => boolean; selection?: string;
};
async function load(storedId?: string, opts: Opts = {}) {
  const w = new Window({ url: opts.url ?? "http://laptop.tail.example:8080/terminal" });
  const host = { changed: 0, dsTermChanged() { host.changed++; }, location: { origin: "http://laptop.tail.example:8080" } };
  if (opts.parent === "same") Object.defineProperties(w, { top: { value: host }, parent: { value: host } });
  if (opts.parent === "other") {
    const other = { get location(): any { throw new Error("cross-origin"); } };
    Object.defineProperties(w, { top: { value: other }, parent: { value: other } });
  }
  if (opts.referrer) Object.defineProperty(w.document, "referrer", { value: opts.referrer });
  if (opts.assign) (w.location as any).assign = opts.assign;
  const history = { length: opts.length ?? 2, back: opts.back ?? (() => {}) };
  w.document.body.innerHTML = BODY;
  if (storedId) w.sessionStorage.setItem("ds-term-attach", storedId);
  const sockets: FakeSocket[] = [];
  const c = clock();
  class Socket extends FakeSocket { constructor(url: string) { super(url, sockets); } }
  class Terminal {
    cols = 80; rows = 24;
    loadAddon() {} open() {} reset() {} write() {} focus() {}
    onData() {} onBinary() {} onResize() {} attachCustomKeyEventHandler() {}
    hasSelection() { return !!opts.selection; }
    getSelection() { return opts.selection ?? ""; }
    modes = { bracketedPasteMode: false };
  }
  const FitAddon = { FitAddon: class { fit() {} } };
  const fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ on: true, access: { ok: true, device: "laptop" }, session: true, idle_s: 43200 }) });
  const run = new Function("window", "document", "location", "sessionStorage", "navigator", "fetch", "WebSocket", "Terminal", "FitAddon",
    "confirm", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "history",
    (opts.handoff ? HANDOFF : "") + SCRIPT);
  run(w, w.document, w.location, w.sessionStorage, w.navigator, fetch, Socket, Terminal, FitAddon,
    opts.confirm ?? (() => true), c.setTimeout, c.clear, c.setInterval, c.clear, () => 0, () => {}, history);
  await settle();
  const $ = (id: string) => w.document.getElementById(id) as any;
  const page = {
    w, sockets, clock: c, $, host,
    embed: () => (w as any).dsTermEmbed,
    last: () => sockets[sockets.length - 1],
    stored: () => w.sessionStorage.getItem("ds-term-attach"),
    panel: () => ($("panel").hidden ? null : $("panel-text").textContent),
    button: () => ($("panel-btn").hidden ? null : $("panel-btn").textContent),
    strip: () => ($("strip").hidden ? null : $("strip").textContent),
    // Open the newest socket and answer its hello as the holder does.
    async attach(id = "a1") { const s = page.last(); s.open(); s.receive({ t: "hello", v: 1, id, cols: 80, rows: 24 }); await settle(); return s; },
  };
  return page;
}

test("the tab's first open takes over; the holder's attach id is kept for a reload", async () => {
  const p = await load();
  expect(p.sockets.length).toBe(1);
  expect(p.last().url).toBe("ws://laptop.tail.example:8080/api/terminal/ws?start=1");
  p.last().open();
  expect(p.last().sent[0]).toEqual({ t: "hello", v: 1, cols: 80, rows: 24 });
  p.last().receive({ t: "hello", v: 1, id: "a7", cols: 80, rows: 24 });
  expect(p.stored()).toBe("a7");
  expect(p.strip()).toBeNull();
});

test("a reload resumes the attach id this tab held and never asks for a new session", async () => {
  const p = await load("a7");
  expect(p.last().url).toBe("ws://laptop.tail.example:8080/api/terminal/ws");
  p.last().open();
  expect(p.last().sent[0]).toEqual({ t: "hello", v: 1, cols: 80, rows: 24, resume: "a7" });
});

test("the relay's close codes become the page's states", async () => {
  const cases: [number, string, string | null][] = [
    [4001, "Opened elsewhere", "Use here"],
    [4003, "Opened elsewhere", "Use here"],
    [1000, "Session ended.", "Start"],
    [4404, "Session ended. No session is running.", "Start"],
    [4403, "The terminal is off", "Try again"],
    [4500, "The session could not start: no pty.", "Start"],
  ];
  for (const [code, text, button] of cases) {
    const p = await load();
    await p.attach();
    p.last().closedBy(code, code === 4500 ? "no pty" : "");
    expect(p.panel()).toContain(text);
    expect(p.button()).toBe(button);
    if (code === 4403) expect(p.$("panel-text").querySelector("code").textContent).toBe("ds host set local web_terminal tailscale");
    if (code === 1000 || code === 4404) expect(p.stored()).toBeNull();
    if (code === 4001) expect(p.stored()).toBe("a1");
  }
  // Any other close (the board restarting, the network): reconnect as a resume, no panel.
  const p = await load();
  await p.attach("a3");
  p.last().closedBy(1006);
  expect(p.panel()).toBeNull();
  expect(p.strip()).toBe("Reconnecting…");
  p.clock.advance(0);
  await settle();
  expect(p.sockets.length).toBe(2);
  expect(p.last().url).toBe("ws://laptop.tail.example:8080/api/terminal/ws");
});

test("End while not attached says ended only when the stand-in socket's close says the session ended", async () => {
  for (const [code, ended] of [[1000, true], [1001, true], [4404, true], [1006, false], [4403, false]] as [number, boolean][]) {
    const p = await load();
    await p.attach("a5");
    p.last().closedBy(1006);   // reconnecting: no open socket
    p.$("end").click();
    const fallback = p.last();
    expect(fallback.url).toBe("ws://laptop.tail.example:8080/api/terminal/ws");
    fallback.open();
    expect(fallback.sent).toEqual([{ t: "end" }]);
    fallback.closedBy(code);
    if (ended) {
      expect(p.panel()).toContain("Session ended.");
      expect(p.stored()).toBeNull();
    } else {
      expect(p.panel()).toBeNull();
      expect(p.stored()).toBe("a5");
      expect(p.$("state").textContent).toBe("End did not reach the session; it is still running. Try again.");
    }
  }
});

test("a missed pong drops the socket and reconnects at once, without waiting for its close event", async () => {
  const p = await load();
  const s = await p.attach("a9");
  p.clock.advance(20000);
  expect(s.sent[s.sent.length - 1]).toEqual({ t: "ping" });
  p.clock.advance(9999);
  expect(p.strip()).toBeNull();
  p.clock.advance(1);
  expect(p.strip()).toBe("Reconnecting…");
  expect(s.readyState).toBe(2);   // closing, and its close event never comes
  p.clock.advance(0);
  await settle();
  expect(p.sockets.length).toBe(2);
  expect(p.last().url).toBe("ws://laptop.tail.example:8080/api/terminal/ws");
  p.last().open();
  expect(p.last().sent[0]).toMatchObject({ t: "hello", resume: "a9" });
});

test("a pong in time keeps the attach", async () => {
  const p = await load();
  const s = await p.attach();
  p.clock.advance(20000);
  s.receive({ t: "pong" });
  p.clock.advance(15000);
  expect(p.strip()).toBeNull();
  expect(p.sockets.length).toBe(1);
});

// web-terminal-server-access U7: the header reads like the chat's and the × goes back.
test("the header reads Terminal · host, with a DNS name and with an IP literal", async () => {
  const a = await load();
  expect(a.$("title").textContent).toBe("Terminal · laptop.tail.example");
  expect(a.w.document.title).toBe("Terminal · laptop.tail.example");
  const b = await load(undefined, { url: "http://100.64.0.7:8080/terminal" });
  expect(b.$("title").textContent).toBe("Terminal · 100.64.0.7");
});

test("the header has Copy, End and a × (aria-label Close) at the right end, and no ← Board link", async () => {
  const p = await load();
  const hdr = p.w.document.querySelector(".thdr")!;
  const ids = [...hdr.querySelectorAll("button")].map((b: any) => b.id);
  expect(ids).toEqual(["copy", "end", "board-link"]);
  expect(p.$("board-link").getAttribute("aria-label")).toBe("Close");
  expect(p.$("board-link").textContent).toBe("×");
  expect(hdr.textContent).not.toContain("← Board");
});

test("× with a referrer from this origin goes back; with none or another origin it goes to ./", async () => {
  const log: string[] = [];
  const mk = (referrer?: string, length = 2) => load(undefined, { referrer, length, back: () => log.push("back"), assign: (u) => log.push("assign " + u) });
  for (const [ref, len, want] of [
    ["http://laptop.tail.example:8080/", 2, "back"],
    [undefined, 2, "assign ./"],
    ["http://evil.example/", 2, "assign ./"],
    ["http://laptop.tail.example:8080/", 1, "assign ./"],
  ] as const) {
    log.length = 0;
    const p = await mk(ref, len);
    p.$("board-link").click();
    expect(log).toEqual([want]);
  }
});

// web-terminal-server-access U8: framed by the full-screen chat, the page hides its header and the chat drives it through
// window.dsTermEmbed (KTD17, KTD18); a frame of another origin is not embedded.
test("framed by a page of its own origin: .embedded, and the chat hears each change and reads the state", async () => {
  const p = await load(undefined, { parent: "same" });
  expect(p.w.document.documentElement.classList.contains("embedded")).toBe(true);
  expect(p.host.changed).toBeGreaterThan(0);                 // the status call landed
  expect(p.embed().state()).toMatchObject({ device: "laptop", running: true, attached: false, kicked: false, hand: false, idle_s: 43200 });
  await p.attach();
  expect(p.embed().state().attached).toBe(true);
  const before = p.host.changed;
  p.last().closedBy(4001);
  expect(p.host.changed).toBeGreaterThan(before);
  expect(p.embed().state()).toMatchObject({ attached: false, kicked: true });
  p.last().closedBy(1000);
});

test("not framed, or framed by another origin: no .embedded", async () => {
  for (const parent of [undefined, "other"] as const) {
    const p = await load(undefined, { parent });
    expect(p.w.document.documentElement.classList.contains("embedded")).toBe(false);
    expect(p.host.changed).toBe(0);
  }
});

test("the chat's End ends without the page's own confirm; the page's End still asks", async () => {
  const p = await load(undefined, { parent: "same", confirm: () => false });
  const s = await p.attach();
  p.$("end").click();
  expect(s.sent.some((m: any) => m.t === "end")).toBe(false);
  p.embed().end();
  expect(s.sent[s.sent.length - 1]).toEqual({ t: "end" });
  s.closedBy(1000);
  expect(p.embed().state()).toMatchObject({ running: false, attached: false });
});

test("the chat's Copy reads the terminal's selection, empty with none", async () => {
  expect((await load(undefined, { parent: "same", selection: "ls -la" })).embed().selection()).toBe("ls -la");
  expect((await load(undefined, { parent: "same" })).embed().selection()).toBe("");
});

test("take() shows a block stored while the frame was showing; attached it waits for the prompt, kicked it takes over", async () => {
  const p = await load(undefined, { parent: "same", handoff: true });
  await p.attach();
  p.embed().take();                                           // nothing stored: nothing happens
  expect(p.$("hand").hidden).toBe(true);
  p.w.sessionStorage.setItem("ds-term-handoff", "echo hi\n");
  p.embed().take();
  expect(p.w.sessionStorage.getItem("ds-term-handoff")).toBeNull();
  expect(p.$("hand").hidden).toBe(false);
  expect(p.$("hand-text").textContent).toBe("echo hi");
  expect(p.embed().state().hand).toBe(true);
  expect(p.sockets.length).toBe(1);                           // attached: no new socket, and nothing sent yet
  expect(p.last().sent).toEqual([{ t: "hello", v: 1, cols: 80, rows: 24 }]);
  p.last().closedBy(4001);                                    // opened elsewhere
  p.w.sessionStorage.setItem("ds-term-handoff", "pwd");
  p.embed().take();
  await settle();
  expect(p.$("hand-text").textContent).toBe("pwd");
  expect(p.sockets.length).toBe(2);
  expect(p.last().url).toBe("ws://laptop.tail.example:8080/api/terminal/ws?start=1");
});

test("take() on an attached frame whose program has no bracketed paste, given three lines: nothing sent, one line per tap", async () => {
  const p = await load(undefined, { parent: "same", handoff: true });
  const s = await p.attach();
  p.w.sessionStorage.setItem("ds-term-handoff", "cd /tmp\nls\npwd");
  p.embed().take();
  p.clock.advance(5000);   // the 3 s window ends with no bracketed-paste prompt seen
  expect(s.sent).toEqual([{ t: "hello", v: 1, cols: 80, rows: 24 }]);
  expect(p.$("hand-insert").hidden).toBe(false);
  expect(p.$("hand-insert").textContent).toBe("Insert line 1 of 3");
});

// The phone's safe areas (the Home Screen app). The layout itself is measured in tests/browser/board-phone.ts, terminal-home-screen.
const HTML = readFileSync(join(ROOT, "web/terminal.html"), "utf8");
const CSS = readFileSync(join(ROOT, "web/terminal.css"), "utf8");

test("the viewport line covers the safe areas, or every env(safe-area-inset-*) is 0 on an iPhone", () => {
  expect(HTML.match(/<meta name="viewport" content="([^"]*)"/)![1].split(/,\s*/)).toContain("viewport-fit=cover");
});

test("the header takes the top inset; header, key area and terminal take the side insets; the key area the bottom one", () => {
  for (const side of ["top", "right", "bottom", "left"]) expect(CSS).toContain(`--sa${side[0]}: env(safe-area-inset-${side}, 0px)`);
  expect(CSS).toContain(".thdr { padding: calc(4px + var(--sat)) calc(8px + var(--sar)) 4px calc(8px + var(--sal)); }");
  expect(CSS).toContain("padding: 4px calc(4px + var(--sar)) calc(4px + var(--sab)) calc(4px + var(--sal));");
  expect(CSS).toContain("margin: 0 var(--sar) 0 var(--sal);");
  expect(CSS).toContain(".kb-open .tphone { padding-bottom: 4px; }");
  expect(CSS).toContain(":root.embedded { --sat: 0px; --sar: 0px; --sab: 0px; --sal: 0px; }");
});
