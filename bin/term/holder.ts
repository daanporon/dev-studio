#!/usr/bin/env bun
// holder.ts — the web terminal's session holder: one login shell in a PTY, kept alive outside the board so the
// session outlives a page reload, a locked phone and a board restart (web terminal KTD1). One per host.
//
//   bun bin/term/holder.ts <socket path> <log path>
//
// It serves WebSockets on the unix socket (folder 0700, socket 0600). Two holders started at once settle it here
// alone (KTD3): under an exclusive flock on session.lock beside the socket, a holder test-connects the socket,
// removes the file when the connect is refused (stale), and binds; one that finds a live socket, or cannot get the
// lock, logs it and exits 0, and whoever started it reaches the one that serves.
//
// On every attach it sends hello, then the last output (a 256 KB ring, cut to a line start), then live output, and
// sets the PTY to the page's size with a size-change signal so a full-screen program repaints (KTD8). One page is
// attached at a time (KTD9): a take-over kicks the attached page, a resume is let in only when no other attach
// came since. It ends on shell exit, an `end` message (from any connection), SIGTERM/SIGINT, or DS_TERM_IDLE_S
// (default 12 hours) with nobody attached (KTD4). An end hangs up the shell's process group and the terminal's
// foreground group and kills what is left of them after 2 s; a `nohup … &` job in its own group keeps running.
//
// The shell is the login shell from the password database (DS_TERM_SHELL overrides it, for tests), started as a
// login shell in the home folder with an environment built from nothing (KTD11). The log holds start, end and
// error lines only, never typed or printed text (KTD17). Frames: bin/term/protocol.ts.
import { dlopen, FFIType } from "bun:ffi";
import { randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { constants, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ServerWebSocket, Subprocess } from "bun";
import { type FromHolder, parseToHolder, PROTOCOL_VERSION } from "./protocol.ts";

export const RING_BYTES = 256 * 1024;
const IDLE_DEFAULT_S = 12 * 60 * 60;
const HELLO_WAIT_MS = 10_000;
const KILL_AFTER_MS = 2_000;
const BASE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** The last output of the shell, at most `cap` bytes; the oldest bytes go first. */
export class Ring {
  private chunks: Uint8Array[] = [];
  private size = 0;
  private cut = false;
  constructor(private readonly cap = RING_BYTES) {}
  push(b: Uint8Array) {
    if (!b.length) return;
    this.chunks.push(b);
    this.size += b.length;
    while (this.size > this.cap) {
      const first = this.chunks[0], over = this.size - this.cap;
      if (first.length <= over) { this.chunks.shift(); this.size -= first.length; }
      else { this.chunks[0] = first.subarray(over); this.size -= over; }
      this.cut = true;
    }
  }
  /** What a new attach gets: everything, or once bytes were dropped, everything after the first line end. */
  replay(): Uint8Array {
    const all = Buffer.concat(this.chunks);
    if (!this.cut) return all;
    const nl = all.indexOf(10);
    return nl < 0 ? new Uint8Array(0) : all.subarray(nl + 1);
  }
}

const LOCK_EX = 2, LOCK_NB = 4, LOCK_UN = 8;
let flockFn: ((fd: number, op: number) => number) | null = null;
function flock(fd: number, op: number): boolean {
  if (!flockFn) {
    for (const lib of ["libc.so.6", "libc.so", "/usr/lib/libSystem.B.dylib"]) {
      try { flockFn = dlopen(lib, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols.flock; break; } catch { /* next */ }
    }
    if (!flockFn) throw new Error("no libc to flock with");
  }
  return flockFn(fd, op) === 0;
}

/** Whether something answers on the unix socket at `path` (a refused or failed connect is no). */
async function answers(path: string): Promise<boolean> {
  try {
    const s = await Promise.race([
      Bun.connect({ unix: path, socket: { data() {}, error() {} } }),
      Bun.sleep(1000).then(() => { throw new Error("timeout"); }),
    ]);
    s.end();
    return true;
  } catch { return false; }
}

/** The login shell: DS_TERM_SHELL, else the password database's, else bash, else sh. */
export function loginShell(): string {
  let pw: string | null = null;
  try { pw = userInfo().shell; } catch { /* no entry */ }
  for (const s of [process.env.DS_TERM_SHELL, pw, "/bin/bash", "/bin/sh"]) if (s && s.startsWith("/") && existsSync(s)) return s;
  return "/bin/sh";
}

/** The shell's environment, an allow-list built from nothing: none of the board's variables get through. */
export function shellEnv(shell: string): Record<string, string> {
  const u = userInfo();
  const env: Record<string, string> = {
    HOME: process.env.HOME || u.homedir,
    USER: u.username,
    LOGNAME: u.username,
    SHELL: shell,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    LANG: process.env.LANG || "C.UTF-8",
    PATH: BASE_PATH,
  };
  const run = `/run/user/${u.uid}`;
  if (existsSync(run)) env.XDG_RUNTIME_DIR = run;
  return env;
}

/** The foreground process group of the shell's terminal, or 0 when it cannot be read. */
function foregroundGroup(pid: number): number {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return Number(f[5]) || 0; // state ppid pgrp session tty_nr tpgid
  } catch { /* not linux */ }
  try { return Number(Bun.spawnSync(["ps", "-o", "tpgid=", "-p", String(pid)]).stdout.toString().trim()) || 0; } catch { return 0; }
}

const signalGroup = (pg: number, sig: NodeJS.Signals) => { if (pg > 1) try { process.kill(-pg, sig); } catch { /* gone */ } };
const groupAlive = (pg: number) => { if (pg <= 1) return false; try { process.kill(-pg, 0); return true; } catch { return false; } };

type Conn = { hello: boolean; timer?: ReturnType<typeof setTimeout> };

async function main(argv: string[]) {
  const [sock, logPath] = argv;
  if (argv.length !== 2 || !sock || !logPath) {
    console.error("usage: holder.ts <socket path> <log path>");
    process.exit(2);
  }
  process.umask(0o077);
  const dir = dirname(sock);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  const log = (line: string) => {
    try { appendFileSync(logPath, `${new Date().toISOString()} [${process.pid}] ${line}\n`, { mode: 0o600 }); } catch { /* nowhere to say it */ }
  };

  // Claim the socket under the lock.
  const lockFd = openSync(join(dir, "session.lock"), "a", 0o600);
  if (!flock(lockFd, LOCK_EX | LOCK_NB)) { log("not started: another holder is starting"); process.exit(0); }
  if (existsSync(sock)) {
    if (await answers(sock)) { log("not started: a holder already serves"); process.exit(0); }
    rmSync(sock, { force: true });
  }

  const ring = new Ring();
  const conns = new Set<ServerWebSocket<Conn>>();
  let attached: ServerWebSocket<Conn> | null = null;
  let lastId: string | null = null;
  let ending = false, finished = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let shellProc: Subprocess | null = null;
  const send = (ws: ServerWebSocket<Conn>, m: FromHolder) => { try { ws.sendText(JSON.stringify(m)); } catch { /* closed */ } };
  const idleS = Number(process.env.DS_TERM_IDLE_S) > 0 ? Number(process.env.DS_TERM_IDLE_S) : IDLE_DEFAULT_S;
  const armIdle = () => { clearTimeout(idle); idle = setTimeout(() => endSession(`nobody attached for ${idleS} s`), idleS * 1000); };

  const resizeAndRepaint = (cols: number, rows: number) => {
    const t = shellProc?.terminal;
    if (!t || !shellProc) return;
    try { t.resize(cols, rows); } catch { /* closed */ }
    signalGroup(foregroundGroup(shellProc.pid), "SIGWINCH");
  };

  const kick = (ws: ServerWebSocket<Conn>) => { send(ws, { t: "kicked" }); try { ws.close(4001, "kicked"); } catch { /* gone */ } };

  Bun.serve<Conn>({
    unix: sock,
    fetch(req, srv) {
      return srv.upgrade(req, { data: { hello: false } }) ? undefined : new Response("websocket only", { status: 400 });
    },
    websocket: {
      open(ws) {
        if (ending) { ws.close(1001, "ending"); return; }
        conns.add(ws);
        ws.data.timer = setTimeout(() => { if (!ws.data.hello) try { ws.close(4002, "no hello"); } catch { /* gone */ } }, HELLO_WAIT_MS);
      },
      message(ws, msg) {
        if (typeof msg !== "string") {
          if (ws === attached && !ending) shellProc?.terminal?.write(msg);
          return;
        }
        const m = parseToHolder(msg);
        if (!m) return;
        if (m.t === "ping") { send(ws, { t: "pong" }); return; }
        if (m.t === "end") { endSession("end message"); return; }
        if (ending) return;
        if (m.t === "resize") { if (ws === attached) resizeAndRepaint(m.cols, m.rows); return; }
        // hello: a resume holds the newest attach id, or it is turned away; a take-over kicks whoever is attached.
        ws.data.hello = true;
        clearTimeout(ws.data.timer);
        let id: string;
        if (m.resume !== undefined) {
          if (m.resume !== lastId) { kick(ws); return; }
          id = m.resume;
          if (attached && attached !== ws) try { attached.close(4003, "resumed elsewhere"); } catch { /* gone */ }
        } else {
          if (attached && attached !== ws) kick(attached);
          id = randomUUID();
          lastId = id;
        }
        attached = ws;
        clearTimeout(idle);
        resizeAndRepaint(m.cols, m.rows);
        send(ws, { t: "hello", v: PROTOCOL_VERSION, id, cols: m.cols, rows: m.rows });
        const replay = ring.replay();
        if (replay.length) ws.sendBinary(replay);
      },
      close(ws) {
        conns.delete(ws);
        clearTimeout(ws.data.timer);
        if (ws === attached) { attached = null; if (!ending) armIdle(); }
      },
    },
  });
  chmodSync(sock, 0o600);
  const ino = statSync(sock).ino;
  flock(lockFd, LOCK_UN);

  // Remove the socket file, under the lock and only while it is still ours: a new holder may already have bound
  // a fresh one at the same path after this one stopped answering.
  const releaseSocket = () => {
    try {
      flock(lockFd, LOCK_EX);
      try { if (statSync(sock).ino === ino) rmSync(sock, { force: true }); } catch { /* already gone */ }
      flock(lockFd, LOCK_UN);
    } catch (e) { log(`error: releasing the socket: ${(e as Error).message}`); }
  };

  const finish = (code: number) => {
    if (finished) return;
    finished = true;
    releaseSocket();
    for (const ws of conns) { send(ws, { t: "exit", code }); try { ws.close(1000, "session ended"); } catch { /* gone */ } }
    log(`end: shell exited with ${code}`);
    // Never server.stop(): Bun's stop unlinks whatever file sits at the path, which may be a new holder's socket.
    // Exit leaves the path alone; the pause lets the exit frames and closes go out first.
    setTimeout(() => process.exit(0), 200);
  };

  function endSession(reason: string) {
    if (ending || finished) return;
    ending = true;
    clearTimeout(idle);
    log(`ending: ${reason}`);
    releaseSocket();
    const p = shellProc;
    if (!p) { finish(0); return; }
    const groups = [...new Set([p.pid, foregroundGroup(p.pid)])];
    for (const g of groups) signalGroup(g, "SIGHUP");
    try { p.terminal?.close(); } catch { /* closed */ }
    const started = Date.now();
    let killed = false;
    const tick = setInterval(() => {
      const left = groups.filter(groupAlive);
      if (p.exitCode !== null || p.signalCode !== null) {
        if (!left.length) { clearInterval(tick); finish(exitCode(p)); return; }
      }
      if (!killed && Date.now() - started >= KILL_AFTER_MS) {
        killed = true;
        for (const g of left) signalGroup(g, "SIGKILL");
        try { p.kill("SIGKILL"); } catch { /* gone */ }
      }
      if (Date.now() - started >= KILL_AFTER_MS + 1000) { clearInterval(tick); finish(exitCode(p)); }
    }, 100);
  }

  const shell = loginShell();
  const env = shellEnv(shell);
  try {
    shellProc = Bun.spawn([shell], {
      argv0: `-${basename(shell)}`,
      cwd: existsSync(env.HOME) ? env.HOME : "/",
      env,
      terminal: {
        cols: 80,
        rows: 24,
        data(_t, d) {
          const b = d.slice();
          ring.push(b);
          if (attached && !ending) try { attached.sendBinary(b); } catch { /* closed */ }
        },
      },
    });
  } catch (e) {
    log(`error: could not start ${shell}: ${(e as Error).message}`);
    releaseSocket();
    process.exit(1);
  }
  log(`start: ${shell} as pid ${shellProc.pid} on ${sock}`);
  shellProc.exited.then(() => { if (!ending) finish(exitCode(shellProc!)); });
  armIdle();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => endSession(sig));
  process.on("uncaughtException", (e) => { log(`error: ${e.message}`); endSession("error"); });
}

/** The shell's exit code; a shell killed by a signal gets 128 plus the signal's number, as a shell reports it. */
function exitCode(p: Subprocess): number {
  if (p.exitCode !== null) return p.exitCode;
  return 128 + (p.signalCode ? constants.signals[p.signalCode] ?? 0 : 0);
}

if (import.meta.main) await main(process.argv.slice(2));
