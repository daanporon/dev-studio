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

async function load(storedId?: string, opts: { url?: string; referrer?: string; back?: () => void; assign?: (u: string) => void; length?: number } = {}) {
  const w = new Window({ url: opts.url ?? "http://laptop.tail.example:8080/terminal" });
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
    hasSelection() { return false; }
  }
  const FitAddon = { FitAddon: class { fit() {} } };
  const fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ on: true, access: { ok: true, reason: "" }, session: true }) });
  const run = new Function("window", "document", "location", "sessionStorage", "navigator", "fetch", "WebSocket", "Terminal", "FitAddon",
    "confirm", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "history", SCRIPT);
  run(w, w.document, w.location, w.sessionStorage, w.navigator, fetch, Socket, Terminal, FitAddon,
    () => true, c.setTimeout, c.clear, c.setInterval, c.clear, () => 0, () => {}, history);
  await settle();
  const $ = (id: string) => w.document.getElementById(id) as any;
  const page = {
    w, sockets, clock: c, $,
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
