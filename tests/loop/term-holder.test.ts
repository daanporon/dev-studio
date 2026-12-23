// term-holder.test.ts — the web terminal's session holder (bin/term/holder.ts): a login shell in a PTY on a
// private unix socket, with replay, one attached page at a time, and its three ends (shell exit, `end`, idle).
// Each test runs real holders on a temp state root with a temp HOME and DS_TERM_SHELL=/bin/bash, and stops only
// the processes it started.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { Ring, RING_BYTES } from "../../bin/term/holder.ts";
import { parseToHolder, PROTOCOL_VERSION, sessionLog, sessionSocket, termDir } from "../../bin/term/protocol.ts";

const HOLDER = join(import.meta.dir, "..", "..", "bin", "term", "holder.ts");
const temps: string[] = [];
const procs: Subprocess[] = [];
const clients: Client[] = [];
const pids: number[] = [];

afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  for (const p of procs.splice(0)) { try { p.kill("SIGKILL"); } catch { /* gone */ } }
  for (const pid of pids.splice(0)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function until(cond: () => boolean, ms = 3000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

type Env = Record<string, string>;
function setup() {
  const root = mkdtempSync(join(tmpdir(), "dsterm-"));
  temps.push(root);
  const home = join(root, "home");
  mkdirSync(home);
  const sock = sessionSocket(root), log = sessionLog(root);
  const start = (env: Env = {}) => {
    const p = Bun.spawn([process.execPath, HOLDER, sock, log], {
      env: { ...process.env, HOME: home, DS_TERM_SHELL: "/bin/bash", ...env },
      stdin: "ignore", stdout: "ignore", stderr: "ignore",
    });
    procs.push(p);
    return p;
  };
  return { root, home, sock, log, start };
}

/** A page's side of the socket: collects controls and decodes the terminal bytes. */
class Client {
  ws: WebSocket;
  controls: Record<string, unknown>[] = [];
  frames: ("text" | "binary")[] = [];
  out = "";
  firstBinary: Uint8Array | null = null;
  closed = false;
  private dec = new TextDecoder();
  constructor(sock: string) {
    this.ws = new WebSocket(`ws+unix://${sock}`);
    this.ws.binaryType = "arraybuffer";
    this.ws.onmessage = (e) => {
      if (typeof e.data === "string") { this.frames.push("text"); this.controls.push(JSON.parse(e.data)); return; }
      const b = new Uint8Array(e.data as ArrayBuffer);
      this.frames.push("binary");
      this.firstBinary ??= b;
      this.out += this.dec.decode(b, { stream: true });
    };
    this.ws.onclose = () => { this.closed = true; };
    clients.push(this);
  }
  static async open(sock: string): Promise<Client> {
    // The socket file can be there before the holder listens on it: try again until it accepts.
    const end = Date.now() + 3000;
    for (;;) {
      const c = new Client(sock);
      if (await new Promise<boolean>((res) => { c.ws.onopen = () => res(true); c.ws.onerror = () => res(false); })) return c;
      if (Date.now() >= end) throw new Error("no connect");
      await Bun.sleep(20);
    }
  }
  json(m: unknown) { this.ws.send(JSON.stringify(m)); }
  hello(cols = 80, rows = 24, resume?: string) { this.json({ t: "hello", v: PROTOCOL_VERSION, cols, rows, ...(resume ? { resume } : {}) }); }
  type(s: string) { this.ws.send(new TextEncoder().encode(s)); }
  control(t: string) { return this.controls.find((c) => c.t === t); }
  async waitControl(t: string, ms = 3000) { await until(() => !!this.control(t), ms, `control ${t}`); return this.control(t)!; }
  async waitOut(re: RegExp, ms = 3000) { await until(() => re.test(this.out), ms, `output ${re}`); return re.exec(this.out)!; }
  close() { try { this.ws.close(); } catch { /* closed */ } }
}

/** Start a holder and attach a first page to it. */
async function attached(env: Env = {}) {
  const s = setup();
  const holder = s.start(env);
  await until(() => existsSync(s.sock), 3000, "the socket");
  const a = await Client.open(s.sock);
  a.hello();
  await a.waitControl("hello");
  return { ...s, holder, a };
}

describe("the session holder", () => {
  test("a shell answers, on a 0600 socket in a 0700 folder", async () => {
    const { a, sock, root } = await attached();
    a.type("echo $((40+2))\r");
    await a.waitOut(/\b42\b/);
    expect(statSync(sock).mode & 0o777).toBe(0o600);
    expect(statSync(termDir(root)).mode & 0o777).toBe(0o700);
  });

  test("a resize reaches the PTY", async () => {
    const { a } = await attached();
    a.json({ t: "resize", cols: 120, rows: 40 });
    a.type("stty size\r");
    await a.waitOut(/40 120/);
  });

  test("a new attach gets hello, then the earlier output, then live output", async () => {
    const { a, sock } = await attached();
    a.type("sleep 0.3; echo $((100+23))\r");
    a.close();
    await Bun.sleep(700);
    const b = await Client.open(sock);
    b.hello();
    await b.waitOut(/\b123\b/);
    expect(b.frames[0]).toBe("text");
    expect(b.controls[0]).toMatchObject({ t: "hello", v: PROTOCOL_VERSION, cols: 80, rows: 24 });
    expect(new TextDecoder().decode(b.firstBinary!)).toContain("123");
    b.type("echo $((6*7))\r");
    await b.waitOut(/\b42\b/);
  });

  test("the replay is at most the ring and starts at a line start", async () => {
    const { a, sock } = await attached();
    a.type("seq 1 70000; echo end-$((500+55))\r");
    await a.waitOut(/end-555/, 4000);
    const b = await Client.open(sock);
    b.hello();
    await until(() => !!b.firstBinary, 3000, "the replay");
    const replay = b.firstBinary!;
    expect(replay.length).toBeLessThanOrEqual(RING_BYTES);
    expect(replay.length).toBeGreaterThan(RING_BYTES - 100);
    const lines = new TextDecoder().decode(replay).split("\r\n");
    expect(lines[0]).toMatch(/^\d+$/);
    expect(Number(lines[1])).toBe(Number(lines[0]) + 1);
  });

  test("a take-over kicks the attached page", async () => {
    const { a, sock } = await attached();
    const b = await Client.open(sock);
    b.hello();
    await b.waitControl("hello");
    await a.waitControl("kicked");
    await until(() => a.closed, 3000, "the kicked page to close");
    b.type("echo $((40+2))\r");
    await b.waitOut(/\b42\b/);
  });

  test("a resume is let in only when no other attach came since", async () => {
    const { a, sock } = await attached();
    const aId = (a.control("hello") as { id: string }).id;
    a.close();
    await until(() => a.closed);
    const b = await Client.open(sock);
    b.hello();
    const bId = (await b.waitControl("hello") as { id: string }).id;
    expect(bId).not.toBe(aId);
    const a2 = await Client.open(sock);
    a2.hello(80, 24, aId);
    await a2.waitControl("kicked");
    await until(() => a2.closed);
    expect(a2.control("hello")).toBeUndefined();
    expect(b.closed).toBe(false);
    b.type("echo $((40+2))\r");
    await b.waitOut(/\b42\b/);
    // B drops and comes back with its own id, nobody attached in between: accepted, same id.
    b.close();
    await until(() => b.closed);
    const b2 = await Client.open(sock);
    b2.hello(80, 24, bId);
    expect(await b2.waitControl("hello")).toMatchObject({ id: bId });
    expect(b2.control("kicked")).toBeUndefined();
  });

  test("exit 3 in the shell: exit with code 3, the socket gone, the holder ended", async () => {
    const { a, sock, holder } = await attached();
    a.type("exit 3\r");
    expect(await a.waitControl("exit")).toMatchObject({ code: 3 });
    await until(() => holder.exitCode !== null, 3000, "the holder to exit");
    expect(existsSync(sock)).toBe(false);
  });

  test("end while a program runs: the holder and the program are gone within 3 s", async () => {
    const { a, holder, sock } = await attached();
    a.type("sh -c 'echo P=$$; exec sleep 1000'\r");
    const pid = Number((await a.waitOut(/P=(\d+)/))[1]);
    pids.push(pid);
    expect(alive(pid)).toBe(true);
    const t0 = Date.now();
    a.json({ t: "end" });
    await a.waitControl("exit");
    await until(() => holder.exitCode !== null && !alive(pid), 3000, "the holder and the sleep to end");
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(existsSync(sock)).toBe(false);
  });

  test("an end from a connection that never attached ends the session", async () => {
    const { holder, sock } = await attached();
    const x = await Client.open(sock);
    x.json({ t: "end" });
    await until(() => holder.exitCode !== null, 3000, "the holder to exit");
  });

  test("an ending holder leaves the socket of the holder that followed it", async () => {
    const s = await attached();
    // A program that ignores the hangup keeps the first holder in its 2 s wait before the kill.
    s.a.type("sh -c 'trap \"\" HUP; echo P=$$; exec sleep 1000'\r");
    pids.push(Number((await s.a.waitOut(/P=(\d+)/))[1]));
    s.a.json({ t: "end" });
    await until(() => !existsSync(s.sock), 1000, "the first holder to let the socket go");
    const next = s.start();
    await until(() => existsSync(s.sock), 1000, "the next holder's socket");
    expect(s.holder.exitCode).toBeNull();
    await until(() => s.holder.exitCode !== null, 4000, "the first holder to exit");
    expect(next.exitCode).toBeNull();
    expect(existsSync(s.sock)).toBe(true);
    const c = await Client.open(s.sock);
    c.hello();
    await c.waitControl("hello");
  });

  test("a nohup job outlives the end", async () => {
    const { a, holder, home } = await attached();
    a.type("nohup sh -c 'echo $$ > n.pid; exec sleep 1000' >/dev/null 2>&1 & echo $((40+2))\r");
    await a.waitOut(/\b42\b/);
    // 42 says only that bash forked the job: on a loaded runner the job itself can write its pid much later.
    await until(() => existsSync(join(home, "n.pid")) && readFileSync(join(home, "n.pid"), "utf8").trim() !== "", 15_000, "the job's pid");
    const pid = Number(readFileSync(join(home, "n.pid"), "utf8").trim());
    pids.push(pid);
    a.json({ t: "end" });
    await until(() => holder.exitCode !== null, 4000, "the holder to exit");
    expect(alive(pid)).toBe(true);
  });

  test("idle: nobody attached ends the session; an attached page keeps it", async () => {
    const lone = setup();
    const h1 = lone.start({ DS_TERM_IDLE_S: "1" });
    const { holder: h2 } = await attached({ DS_TERM_IDLE_S: "1" });
    await until(() => h1.exitCode !== null, 3000, "the idle holder to end");
    expect(h2.exitCode).toBeNull();
    expect(readFileSync(lone.log, "utf8")).toContain("nobody attached");
  });

  test("two holders on one path: exactly one serves", async () => {
    const s = setup();
    const h = [s.start(), s.start()];
    await until(() => h.some((p) => p.exitCode !== null), 3000, "one holder to give up");
    await Bun.sleep(300);
    expect(h.filter((p) => p.exitCode === null)).toHaveLength(1);
    expect(h.find((p) => p.exitCode !== null)!.exitCode).toBe(0);
    const c = await Client.open(s.sock);
    c.hello();
    await c.waitControl("hello");
  });

  test("two holders against a stale socket file: one serves and its socket stays", async () => {
    const s = setup();
    mkdirSync(termDir(s.root), { recursive: true, mode: 0o700 });
    // A server killed hard leaves its socket file behind; a connect to it is refused.
    const dead = Bun.spawn([process.execPath, "-e", `Bun.serve({ unix: ${JSON.stringify(s.sock)}, fetch: () => new Response("") }); setInterval(() => {}, 1000);`], { stdout: "ignore", stderr: "ignore" });
    procs.push(dead);
    await until(() => existsSync(s.sock), 3000, "the stale socket");
    dead.kill("SIGKILL");
    await dead.exited;
    expect(existsSync(s.sock)).toBe(true);
    const h = [s.start(), s.start()];
    await until(() => h.some((p) => p.exitCode !== null), 3000, "one holder to give up");
    await Bun.sleep(300);
    expect(h.filter((p) => p.exitCode === null)).toHaveLength(1);
    expect(existsSync(s.sock)).toBe(true);
    const c = await Client.open(s.sock);
    c.hello();
    await c.waitControl("hello");
  });

  test("the shell gets a clean login environment in the home folder", async () => {
    const { a, home } = await attached({ DS_SECRET_X: "1", DS_STATE_ROOT: tmpdir(), ORCA_X: "1" });
    a.type("shopt -q login_shell && echo L=$((1+1)); env | grep -cE '^(DS|ORCA)_' | sed 's/^/N=/'; printf 'H=%s|T=%s|S=%s|W=%s\\n' \"$HOME\" \"$TERM\" \"$SHELL\" \"$(pwd)\"\r");
    const m = await a.waitOut(/H=([^%|\s]+)\|T=([^%|\s]+)\|S=([^%|\s]+)\|W=([^%|\s]+)/);
    await a.waitOut(/N=\d+/);
    expect(a.out).toMatch(/L=2/);
    expect(/N=(\d+)/.exec(a.out)![1]).toBe("0");
    expect(m.slice(1)).toEqual([home, "xterm-256color", "/bin/bash", home]);
  });

  test("neither typed nor printed text reaches the holder's log", async () => {
    const { a, holder, log } = await attached();
    const typed = `TYPED_${process.pid}_mark`, printed = `PRINTED_${process.pid}_mark`;
    a.type(`: ${typed}; printf '%s_%s\\n' PRINTED ${process.pid}_mark\r`);
    await a.waitOut(new RegExp(`^${printed}`, "m"));
    a.json({ t: "end" });
    await until(() => holder.exitCode !== null, 4000, "the holder to exit");
    const text = readFileSync(log, "utf8");
    expect(text).toContain("start:");
    expect(text).toContain("end:");
    expect(text).not.toContain(typed);
    expect(text).not.toContain(printed);
  });
});

describe("the ring", () => {
  test("keeps everything until it is full", () => {
    const r = new Ring(16);
    r.push(new TextEncoder().encode("ab\ncd"));
    expect(new TextDecoder().decode(r.replay())).toBe("ab\ncd");
  });
  test("once cut, keeps at most its size and starts after a line end", () => {
    const r = new Ring(10);
    for (const s of ["one\n", "two\n", "three\n", "four\n"]) r.push(new TextEncoder().encode(s));
    // The last 10 bytes are "hree\nfour\n"; the cut line "hree" goes.
    expect(new TextDecoder().decode(r.replay())).toBe("four\n");
  });
  test("a cut ring without a line end replays nothing", () => {
    const r = new Ring(4);
    r.push(new TextEncoder().encode("abcdefgh"));
    expect(r.replay().length).toBe(0);
  });
});

describe("the protocol", () => {
  test("parses the page's controls and refuses the rest", () => {
    expect(parseToHolder(JSON.stringify({ t: "hello", v: 1, cols: 80, rows: 24 }))).toEqual({ t: "hello", v: 1, cols: 80, rows: 24 });
    expect(parseToHolder(JSON.stringify({ t: "hello", v: 1, cols: 80, rows: 24, resume: "x" }))).toMatchObject({ resume: "x" });
    expect(parseToHolder(JSON.stringify({ t: "hello", v: 1, cols: 0, rows: 24 }))).toBeNull();
    expect(parseToHolder(JSON.stringify({ t: "resize", cols: 120, rows: 40 }))).toEqual({ t: "resize", cols: 120, rows: 40 });
    expect(parseToHolder(JSON.stringify({ t: "resize", cols: "120", rows: 40 }))).toBeNull();
    expect(parseToHolder(JSON.stringify({ t: "end" }))).toEqual({ t: "end" });
    expect(parseToHolder(JSON.stringify({ t: "rm" }))).toBeNull();
    expect(parseToHolder("not json")).toBeNull();
  });
});

