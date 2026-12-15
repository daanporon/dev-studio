// terminal-keys.test.ts — the web terminal's phone input (web/terminal.js, plan U5): the key table as a pure function, and the
// text box, key row, Ctrl latch, copy sheet and the return from a locked phone against a stand-in xterm and socket in happy-dom.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = readFileSync(join(ROOT, "web/terminal.js"), "utf8");
const BODY = readFileSync(join(ROOT, "web/terminal.html"), "utf8").match(/<body[^>]*>([\s\S]*)<\/body>/)![1].replace(/<script[\s\S]*?<\/script>/g, "");

const keys = (() => { const m: any = { exports: {} }; new Function("module", SCRIPT)(m); return m.exports; })();

test("Ctrl plus a character is its control byte", () => {
  expect(keys.ctrlByte("c")).toBe("\x03");
  expect(keys.ctrlByte("C")).toBe("\x03");
  expect(keys.ctrlByte("d")).toBe("\x04");
  expect(keys.ctrlByte("z")).toBe("\x1a");
  expect(keys.ctrlByte("[")).toBe("\x1b");
  expect(keys.ctrlByte("?")).toBe("\x7f");
  expect(keys.ctrlByte("1")).toBeNull();
  expect(keys.ctrlByte("cc")).toBeNull();
});

test("Esc, Tab and the arrows, in both cursor modes", () => {
  expect(keys.keyBytes("esc", false)).toBe("\x1b");
  expect(keys.keyBytes("tab", false)).toBe("\t");
  expect(keys.keyBytes("up", false)).toBe("\x1b[A");
  expect(keys.keyBytes("down", false)).toBe("\x1b[B");
  expect(keys.keyBytes("right", false)).toBe("\x1b[C");
  expect(keys.keyBytes("left", false)).toBe("\x1b[D");
  expect(keys.keyBytes("up", true)).toBe("\x1bOA");
  expect(keys.keyBytes("left", true)).toBe("\x1bOD");
  expect(keys.keyBytes("f5", false)).toBeNull();
});

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  sent: any[] = [];
  onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null;
  binaryType = "";
  constructor(public url: string, list: FakeSocket[]) { list.push(this); }
  send(d: any) { this.sent.push(typeof d === "string" ? JSON.parse(d) : new TextDecoder().decode(d)); }
  close() { if (this.readyState < 2) this.readyState = 2; }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); }
  closedBy(code: number, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }); }
}
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

async function load(opts: { coarse?: boolean; appCursor?: boolean; lines?: string[]; stored?: string } = {}) {
  const w: any = new Window({ url: "http://laptop.tail.example:8080/terminal" });
  w.document.body.innerHTML = BODY;
  w.matchMedia = () => ({ matches: opts.coarse !== false });
  if (opts.stored) w.sessionStorage.setItem("ds-term-attach", opts.stored);
  const sockets: FakeSocket[] = [];
  const timers: (() => void)[] = [];
  const onResize: any[] = [];
  const lines = opts.lines ?? [];
  class Terminal {
    cols = 80; rows = 24; modes = { applicationCursorKeysMode: !!opts.appCursor };
    textarea = w.document.createElement("textarea");
    buffer = { active: { length: lines.length, getLine: (i: number) => ({ isWrapped: false, translateToString: () => lines[i] }) } };
    loadAddon() {} open() {} reset() {} write() {} focus() {}
    onData(f: any) { (this as any).data = f; } onBinary() {} onResize(f: any) { onResize.push(f); } attachCustomKeyEventHandler() {}
    hasSelection() { return false; }
  }
  const fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ on: true, access: { ok: true, reason: "" }, session: true }) });
  let term: any;
  const T: any = function () { term = new Terminal(); return term; };
  const FitAddon = { FitAddon: class { fit() {} } };
  const run = new Function("window", "document", "location", "sessionStorage", "navigator", "fetch", "WebSocket", "Terminal", "FitAddon",
    "confirm", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", SCRIPT);
  class Socket extends FakeSocket { constructor(url: string) { super(url, sockets); } }
  run(w, w.document, w.location, w.sessionStorage, w.navigator, fetch, Socket, T, FitAddon,
    () => true, (f: () => void) => { timers.push(f); return timers.length; }, () => {}, () => 0, () => {}, () => 0, () => {});
  await settle();
  const $ = (id: string) => w.document.getElementById(id) as any;
  const page = {
    w, sockets, $, term: () => term, timers,
    last: () => sockets[sockets.length - 1],
    async attach(id = "a1") { const s = page.last(); s.open(); s.receive({ t: "hello", v: 1, id, cols: 80, rows: 24 }); await settle(); s.sent.length = 0; return s; },
    type(text: string) { $("tbox").value = text; $("tbox").dispatchEvent(new w.Event("input")); },
    tap(id: string) { $(id).dispatchEvent(new w.Event("click", { bubbles: true })); },
    key(name: string) { page.w.document.querySelector(`[data-key=${name}]`).dispatchEvent(new w.Event("click", { bubbles: true })); },
  };
  return page;
}

test("Send puts Enter after the text and empties the box; empty Send is Enter alone; Type is the text alone", async () => {
  const p = await load();
  const s = await p.attach();
  p.type("ls"); p.tap("tsend");
  expect(s.sent).toEqual(["ls\r"]);
  expect(p.$("tbox").value).toBe("");
  s.sent.length = 0;
  p.tap("tsend");
  expect(s.sent).toEqual(["\r"]);
  s.sent.length = 0;
  p.type("q"); p.tap("ttype");
  expect(s.sent).toEqual(["q"]);
  expect(p.$("tbox").value).toBe("");
  s.sent.length = 0;
  p.tap("ttype");   // Type with nothing typed sends nothing
  expect(s.sent).toEqual([]);
});

test("Send while the page is reconnecting sends nothing and keeps the text", async () => {
  const p = await load();
  const s = await p.attach();
  s.closedBy(1006);
  expect(p.$("strip").textContent).toBe("Reconnecting…");
  p.type("ls"); p.tap("tsend");
  expect(s.sent).toEqual([]);
  expect(p.$("tbox").value).toBe("ls");
});

test("Ctrl latches for the next character and is released", async () => {
  const p = await load();
  const s = await p.attach();
  p.key("ctrl");
  expect(p.$("key-ctrl").getAttribute("aria-pressed")).toBe("true");
  p.type("c");
  expect(s.sent).toEqual(["\x03"]);
  expect(p.$("tbox").value).toBe("");
  expect(p.$("key-ctrl").getAttribute("aria-pressed")).toBe("false");
  s.sent.length = 0;
  p.type("c");   // released: the next c is plain text
  expect(s.sent).toEqual([]);
  expect(p.$("tbox").value).toBe("c");
  // Ctrl then a key typed in the terminal itself
  p.key("ctrl");
  p.term().data("d");
  expect(s.sent).toEqual(["\x04"]);
});

test("the arrows follow the program's cursor mode", async () => {
  for (const [app, up] of [[false, "\x1b[A"], [true, "\x1bOA"]] as const) {
    const p = await load({ appCursor: app });
    const s = await p.attach();
    p.key("up");
    p.key("esc"); p.key("tab");
    expect(s.sent).toEqual([up, "\x1b", "\t"]);
  }
});

test("Copy with no selection opens the sheet with the last 500 lines as text; Copy all copies it", async () => {
  const lines = Array.from({ length: 600 }, (_, i) => "line " + i).concat(["", "  "]);
  const p = await load({ lines });
  await p.attach();
  expect(p.$("sheet").hidden).toBe(true);
  p.tap("copy");
  expect(p.$("sheet").hidden).toBe(false);
  const text = p.$("sheet-text").textContent as string;
  const got = text.split("\n");
  expect(got.length).toBe(498);   // 500 lines minus the two blank ones at the end
  expect(got[0]).toBe("line 102");
  expect(got[got.length - 1]).toBe("line 599");
  p.tap("sheet-close");
  expect(p.$("sheet").hidden).toBe(true);
});

test("the laptop layout keeps Copy as it was: no selection says so and opens no sheet", async () => {
  const p = await load({ coarse: false });
  await p.attach();
  p.tap("copy");
  expect(p.$("sheet").hidden).toBe(true);
  expect(p.$("state").textContent).toBe("Select text first");
});

test("a phone that comes back from a lock reconnects at once as a resume, without a tap", async () => {
  const p = await load();
  const s = await p.attach("a9");
  Object.defineProperty(p.w.document, "visibilityState", { configurable: true, get: () => "hidden" });
  s.closedBy(1006);   // the lock drops the socket; hidden, so no retry is scheduled
  expect(p.sockets.length).toBe(1);
  Object.defineProperty(p.w.document, "visibilityState", { configurable: true, get: () => "visible" });
  p.w.document.dispatchEvent(new p.w.Event("visibilitychange"));
  await settle();
  expect(p.sockets.length).toBe(2);
  expect(p.last().url).toBe("ws://laptop.tail.example:8080/api/terminal/ws");   // no ?start=1: a resume
  p.last().open();
  expect(p.last().sent[0]).toEqual({ t: "hello", v: 1, cols: 80, rows: 24, resume: "a9" });
});

test("a kicked page stays put on return and a refused resume shows Use here", async () => {
  const p = await load();
  const s = await p.attach("a9");
  s.receive({ t: "kicked" });
  Object.defineProperty(p.w.document, "visibilityState", { configurable: true, get: () => "visible" });
  p.w.document.dispatchEvent(new p.w.Event("visibilitychange"));
  await settle();
  expect(p.sockets.length).toBe(1);
  expect(p.$("panel-btn").textContent).toBe("Use here");
  const q = await load({ stored: "old" });
  q.last().open();
  q.last().closedBy(4003);
  expect(q.$("panel-text").textContent).toContain("Opened elsewhere");
  expect(q.$("panel-btn").textContent).toBe("Use here");
});
