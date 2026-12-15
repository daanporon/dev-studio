// terminal-handoff.test.ts — a code block handed from the board to the web terminal (web/terminal-handoff.js and
// web/terminal.js, plan U6, KTD15): the cleaning rules as pure functions, then the terminal page against a stand-in xterm
// (it tracks bracketed paste from the output, as xterm does), socket and clock: the text never runs by itself, goes in
// as one bracketed paste at a prompt that takes one, and one line per tap without a line end everywhere else.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";

const ROOT = join(import.meta.dir, "..", "..");
const HANDOFF = readFileSync(join(ROOT, "web/terminal-handoff.js"), "utf8");
const SCRIPT = readFileSync(join(ROOT, "web/terminal.js"), "utf8");
const HTML = readFileSync(join(ROOT, "web/terminal.html"), "utf8");
const BODY = HTML.match(/<body[^>]*>([\s\S]*)<\/body>/)![1].replace(/<script[\s\S]*?<\/script>/g, "");
const H = (() => { const m: any = { exports: {} }; new Function("module", HANDOFF)(m); return m.exports; })();
const KEY = "ds-term-handoff";
const ON = "\x1b[?2004h", OFF = "\x1b[?2004l", START = "\x1b[200~", END = "\x1b[201~";

test("cleaning: line ends become CR, a tab stays, every other control character goes and is counted", () => {
  expect(H.clean("git status")).toEqual({ text: "git status", removed: 0 });
  expect(H.clean("a\r\nb\nc\rd\u2028e\u2029f")).toEqual({ text: "a\rb\rc\rd\re\rf", removed: 0 });
  expect(H.clean("a\tb")).toEqual({ text: "a\tb", removed: 0 });
  // ESC (so an early end marker loses its ESC), Ctrl-C, Ctrl-D, DEL, a C1 byte (CSI) and NUL
  const c = H.clean("echo \x1b[201~x\x03\x04\x7f\x9b\x00y");
  expect(c).toEqual({ text: "echo [201~xy", removed: 6 });
  expect(c.text).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  // line ends at the very end go, uncounted: a block never ends on Enter
  expect(H.clean("ls\n\n")).toEqual({ text: "ls", removed: 0 });
});

test("a paste is the cleaned text inside the markers; lines turn a tab into a space and carry no line end", () => {
  expect(H.paste("a\rb")).toBe(START + "a\rb" + END);
  expect(H.lines("a\tb\rc")).toEqual(["a b", "c"]);
  expect(H.lines("one")).toEqual(["one"]);
});

test("the size rule is 8 KB of UTF-8, and take reads and deletes the stored text", () => {
  expect(H.tooLong("x".repeat(8192))).toBe(false);
  expect(H.tooLong("x".repeat(8193))).toBe(true);
  expect(H.tooLong("é".repeat(4097))).toBe(true);   // 2 bytes each
  expect(H.bytes("a€😀")).toBe(1 + 3 + 4);
  const store = new Map<string, string>([[KEY, "ls"]]);
  const s = { getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => { store.delete(k); } };
  expect(H.take(s)).toBe("ls");
  expect(store.has(KEY)).toBe(false);
  expect(H.take(s)).toBeNull();
  expect(H.take({ getItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } })).toBeNull();
});

class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  sent: any[] = [];
  onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null;
  binaryType = "";
  constructor(public url: string, list: FakeSocket[], public storedAtOpen: string | null) { list.push(this); }
  send(d: any) { this.sent.push(typeof d === "string" ? JSON.parse(d) : new TextDecoder().decode(d)); }
  close() { if (this.readyState < 2) this.readyState = 2; }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); }
  output(s: string) { this.onmessage?.({ data: new TextEncoder().encode(s).buffer }); }
  closedBy(code: number, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }); }
  // the terminal bytes sent so far (control frames left out)
  bytes() { return this.sent.filter((x) => typeof x === "string"); }
}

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

// The page with `handed` stored as a code block's text (undefined: none), at `url`.
async function load(handed?: string, opts: { url?: string; storedId?: string } = {}) {
  const w = new Window({ url: opts.url ?? "http://laptop.tail.example:8080/terminal" });
  w.document.body.innerHTML = BODY;
  if (handed !== undefined) w.sessionStorage.setItem(KEY, handed);
  if (opts.storedId) w.sessionStorage.setItem("ds-term-attach", opts.storedId);
  const sockets: FakeSocket[] = [], requests: string[] = [];
  const c = clock();
  class Socket extends FakeSocket { constructor(url: string) { super(url, sockets, w.sessionStorage.getItem(KEY)); requests.push(url); } }
  // xterm as far as the page reads it: bracketed paste follows the output (DECSET 2004), reset clears it, and
  // write's callback runs once what was written before is parsed.
  class Terminal {
    cols = 80; rows = 24; modes = { bracketedPasteMode: false, applicationCursorKeysMode: false };
    loadAddon() {} open() {} focus() {}
    reset() { this.modes.bracketedPasteMode = false; }
    write(d: any, done?: () => void) {
      const s = typeof d === "string" ? d : new TextDecoder().decode(d);
      for (const m of s.matchAll(/\x1b\[\?2004([hl])/g)) this.modes.bracketedPasteMode = m[1] === "h";
      done?.();
    }
    onData() {} onBinary() {} onResize() {} attachCustomKeyEventHandler() {}
    hasSelection() { return false; }
  }
  const FitAddon = { FitAddon: class { fit() {} } };
  const fetch = (u: string) => { requests.push(String(u)); return Promise.resolve({ ok: true, json: () => Promise.resolve({ on: true, access: { ok: true, reason: "" }, session: true }) }); };
  const run = new Function("window", "document", "location", "sessionStorage", "navigator", "fetch", "WebSocket", "Terminal", "FitAddon",
    "confirm", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", HANDOFF + "\n" + SCRIPT);
  run(w, w.document, w.location, w.sessionStorage, w.navigator, fetch, Socket, Terminal, FitAddon,
    () => true, c.setTimeout, c.clear, c.setInterval, c.clear, () => 0, () => {});
  await settle();
  const $ = (id: string) => w.document.getElementById(id) as any;
  const page = {
    w, sockets, requests, clock: c, $,
    last: () => sockets[sockets.length - 1],
    box: () => ($("hand").hidden ? null : { text: $("hand-text").textContent, note: $("hand-note").textContent, insert: $("hand-insert").hidden ? null : $("hand-insert").textContent, disabled: !!$("hand-insert").disabled }),
    // Open the newest socket, answer its hello as the holder does, then send the replay (one frame, as the holder does).
    async attach(replay = "", id = "a1") {
      const s = page.last(); s.open(); s.receive({ t: "hello", v: 1, id, cols: 80, rows: 24 });
      if (replay) s.output(replay);
      await settle();
      return s;
    },
  };
  return page;
}

test("the entry is read and deleted before the status call and the socket; the first attach is a take-over; a reload inserts nothing", async () => {
  const p = await load("git status", { storedId: "old" });
  expect(p.w.sessionStorage.getItem(KEY)).toBeNull();
  expect(p.last().storedAtOpen).toBeNull();
  expect(p.last().url).toBe("ws://laptop.tail.example:8080/api/terminal/ws?start=1");   // a take-over, not a resume of "old"
  p.last().open();
  expect(p.last().sent[0]).toEqual({ t: "hello", v: 1, cols: 80, rows: 24 });
  // no request carries the text
  expect(p.requests.join(" ")).not.toContain("git");
  expect(p.box()!.text).toBe("git status");
  // a reload: no entry, no box, a resume
  const again = await load(undefined, { storedId: "a1" });
  expect(again.box()).toBeNull();
  expect(again.last().url).toBe("ws://laptop.tail.example:8080/api/terminal/ws");
});

test("bracketed paste on, one line: one frame with the markers and no Enter after it; the box closes", async () => {
  const p = await load("git status");
  const s = await p.attach("$ " + ON);
  expect(s.bytes()).toEqual([]);   // nothing before xterm has the replay parsed
  p.clock.advance(200);
  expect(s.bytes()).toEqual([START + "git status" + END]);
  expect(p.box()).toBeNull();
  expect(p.$("state").textContent).toContain("not run");
  p.clock.advance(5000);
  expect(s.bytes().length).toBe(1);   // never again, and never an Enter
});

test("bracketed paste on, three lines: one frame, every line end inside the markers", async () => {
  const p = await load("cd /tmp\nls -la\necho done");
  const s = await p.attach("$ " + ON);
  p.clock.advance(200);
  const frames = s.bytes();
  expect(frames).toEqual([START + "cd /tmp\rls -la\recho done" + END]);
  for (const f of frames) expect(f.slice(0, START.length) + f.slice(-END.length)).toBe(START + END);
});

test("bracketed paste off, three lines: nothing is sent; one line per tap, with no line end, the next after the operator's Enter", async () => {
  const p = await load("cd /tmp\nls -la\necho done");
  const s = await p.attach("top - 10:00:00 up 3 days");
  p.clock.advance(3100);
  expect(s.bytes()).toEqual([]);
  expect(p.box()).toMatchObject({ insert: "Insert line 1 of 3", disabled: false });
  expect(p.box()!.note).toContain("Check the whole line before Enter");
  p.$("hand-insert").click();
  expect(s.bytes()).toEqual(["cd /tmp"]);
  expect(p.box()).toMatchObject({ insert: "Insert line 2 of 3", disabled: true });
  p.$("hand-insert").click();   // waits for Enter
  expect(s.bytes()).toEqual(["cd /tmp"]);
  // the phone's Send with an empty box is the operator's Enter too
  p.$("tsend").click();
  expect(s.bytes()).toEqual(["cd /tmp", "\r"]);
  expect(p.box()).toMatchObject({ insert: "Insert line 2 of 3", disabled: false });
  p.$("hand-insert").click();
  p.$("tsend").click();
  p.$("hand-insert").click();
  expect(s.bytes()).toEqual(["cd /tmp", "\r", "ls -la", "\r", "echo done"]);
  expect(p.box()).toBeNull();   // the last line went in; the box is gone
});

test("control characters: removed, counted on the box, and the frame holds no control byte but the markers and CR", async () => {
  const p = await load("echo a\x1b[201~b\x03\x04\x7f\x9b\u2028echo c");
  expect(p.box()!.note).toContain("5 control characters removed");
  expect(p.box()!.text).toBe("echo a[201~b\necho c");
  const s = await p.attach(ON);
  p.clock.advance(200);
  const [f] = s.bytes();
  expect(f).toBe(START + "echo a[201~b\recho c" + END);
  const inner = f.slice(START.length, -END.length);
  expect(inner).not.toMatch(/[\x00-\x0c\x0e-\x1f\x7f-\x9f]/);
});

test("bracketed paste off, a line with a tab: it arrives as a space", async () => {
  const p = await load("printf '%s'\tx");
  const s = await p.attach("$ ");
  p.clock.advance(3100);
  expect(p.box()!.insert).toBe("Insert");
  p.$("hand-insert").click();
  expect(s.bytes()).toEqual(["printf '%s' x"]);
  expect(p.box()).toBeNull();
});

test("a fresh session whose prompt turns the mode on after 1 s: inserted by itself; never on within 3 s: the box waits", async () => {
  const p = await load("whoami");
  const s = await p.attach("");
  p.clock.advance(1000);
  expect(s.bytes()).toEqual([]);
  s.output("me@box:~$ " + ON);
  p.clock.advance(200);
  expect(s.bytes()).toEqual([START + "whoami" + END]);

  const q = await load("whoami");
  const t = await q.attach("");
  q.clock.advance(2500);
  expect(q.box()!.note).toContain("Waiting for the shell's prompt");
  q.clock.advance(600);
  t.output("me@box:~$ " + ON);   // after the 3 s window: nothing goes in by itself
  q.clock.advance(500);
  expect(t.bytes()).toEqual([]);
  expect(q.box()!.insert).toBe("Insert");
});

test("a replay whose mode change was cut, or a prompt that later ran a program: the mode reads off and the text waits", async () => {
  const p = await load("ls");
  const s = await p.attach("me@box:~$ ls\r\nfile\r\nme@box:~$ ");   // the ring lost its oldest bytes, the DECSET with them
  p.clock.advance(3100);
  expect(s.bytes()).toEqual([]);
  expect(p.box()!.insert).toBe("Insert");

  const q = await load("ls");
  const t = await q.attach("$ " + ON + "top\r\n" + OFF + "top - 10:00:00");
  q.clock.advance(3100);
  expect(t.bytes()).toEqual([]);
});

test("9 KB of text: nothing is inserted and the page says to use Copy", async () => {
  const p = await load("x".repeat(9 * 1024));
  const s = await p.attach(ON);
  p.clock.advance(3100);
  expect(s.bytes()).toEqual([]);
  expect(p.box()).toMatchObject({ text: "", insert: null });
  expect(p.box()!.note).toContain("use Copy");
  p.$("hand-discard").click();
  expect(p.box()).toBeNull();
});

test("an address cannot plant a command: /terminal#cmd= and ?cmd= insert nothing", async () => {
  for (const url of ["http://laptop.tail.example:8080/terminal#cmd=whoami", "http://laptop.tail.example:8080/terminal?cmd=whoami"]) {
    const p = await load(undefined, { url });
    const s = await p.attach(ON);
    p.clock.advance(3100);
    expect(s.bytes()).toEqual([]);
    expect(p.box()).toBeNull();
  }
});

test("the box stays through a kick and Use here looks for the prompt again; Discard sends nothing", async () => {
  const p = await load("make test");
  const s = await p.attach("");
  s.receive({ t: "kicked" });
  await settle();
  expect(p.$("panel-btn").textContent).toBe("Use here");
  expect(p.box()!.text).toBe("make test");
  p.clock.advance(4000);
  p.$("panel-btn").click();
  await settle();
  const t = await p.attach("$ " + ON, "a2");
  expect(t.url).toContain("?start=1");
  p.clock.advance(200);
  expect(t.bytes()).toEqual([START + "make test" + END]);

  const q = await load("rm -rf build");
  const u = await q.attach("$ ");
  q.$("hand-discard").click();
  u.output(ON);
  q.clock.advance(5000);
  expect(u.bytes()).toEqual([]);
  expect(q.box()).toBeNull();
});

test("the page loads the rules before its own script, from this origin", () => {
  const a = HTML.indexOf('<script src="terminal-handoff.js"></script>'), b = HTML.indexOf('<script src="terminal.js"></script>');
  expect(a).toBeGreaterThan(0);
  expect(a).toBeLessThan(b);
});
