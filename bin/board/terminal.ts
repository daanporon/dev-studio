// terminal.ts — the web terminal's side of the board server (plan KTD2–KTD8, KTD12, KTD17): the `web_terminal`
// setting, the page and its routes, the relay to the session holder (bin/term/holder.ts), the holder's start and the
// off check. The board server builds one with `terminal({...})` and hands every listener its `websocket` handlers.
//
//   GET /terminal, /terminal.js, /terminal.css,  the page (web/terminal.*, web/terminal-handoff.js) under its own
//       /terminal-handoff.js                     policy (KTD12); served to anyone who can open the board, it holds
//                                                 nothing secret
//   GET /api/terminal/status                     {on: false} or {on: true, access, session, idle_s}: what the page says
//                                                 before it connects (why it cannot, or "Starting…")
//   GET /api/terminal/ws[?start=1]               the socket, checked in this order after the board's Host allow-list:
//                                                 same origin, setting, access (the peer from server.requestIP), then
//                                                 the upgrade. `start=1` (a take-over: first open, Start, Use here) may
//                                                 start a holder; a resume never does and is closed 4404 without one.
//
// The relay passes frames both ways untouched and reads none (KTD6), so typed text reaches no log. The board keeps no
// session state: the holder is found by its socket path (KTD3). This file is the board's one exception to "reads
// loop.db alone": it reads web/terminal* and starts the holder.
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { hostWord } from "../lib/host-settings.ts";
import { openReadOnly, ROOT } from "../loop/core/store.ts";
import { isProc, startUnit, systemdUp } from "../loop/fulfil/board.ts";
import { answers, idleSeconds, sessionLog, sessionSocket, termDir } from "../term/protocol.ts";
import type { TerminalAccess } from "./terminal-access.ts";

export const TERMINAL_EVENTS = ["terminal_started", "terminal_opened", "terminal_closed", "terminal_ended", "terminal_refused"] as const;
export type TerminalEvent = (typeof TERMINAL_EVENTS)[number];

/** The close codes the board sends the page itself; the holder's own (1000 ended, 4001 kicked, 4002 no hello,
 *  4003 resumed elsewhere) pass through as they are. */
export const CLOSE = { off: 4403, noSession: 4404, startFailed: 4500, gone: 4502 } as const;

const HOLDER = join(import.meta.dir, "..", "term", "holder.ts");
const REFUSED_EVERY_MS = 60_000;   // one terminal_refused per peer and reason per minute (KTD17)
const ENDED_DEDUP_MS = 5_000;      // the holder closes every connection at its end: one terminal_ended per board

/** The setting on this machine (env, then the host override, then the default; a project's row is never read). */
export function webTerminal(root: string): "off" | "tailscale" {
  let s: ReturnType<typeof openReadOnly> | null = null;
  try { s = openReadOnly(root); } catch { /* no loop.db yet: the default */ }
  try { return hostWord(s?.db ?? null, "web_terminal") === "tailscale" ? "tailscale" : "off"; } finally { s?.close(); }
}

export type TerminalDeps = {
  root: string;                                          // the state root: the holder's socket and log live under it
  port: number;                                          // this board's port, for the events
  web: string;                                           // the folder of web/terminal.*
  access: (peer: string) => Promise<TerminalAccess>;     // terminalAccess in production; a stand-in in tests
  emit: (kind: TerminalEvent, payload: Record<string, unknown>) => void;
  sameOrigin: (req: Request) => boolean;
  setting?: () => "off" | "tailscale";
  startMs?: number;                                      // how long a start waits for the socket
  checkMs?: number;                                      // the off check's period (KTD4: 15 s)
};

type Conn = { start: boolean; device: string; peer: string; up: WebSocket | null; queue: (string | Buffer)[]; opened: boolean; done: boolean };

// The page's policy (KTD12): no inline script, scripts and xterm's stylesheet from unpkg only, the socket on this Host;
// framed only by a page of the board's own origin, the full-screen chat (KTD16: agent pages run sandboxed, opaque origin).
function policy(host: string): string {
  return [
    "default-src 'none'", "script-src 'self' https://unpkg.com", "style-src 'self' 'unsafe-inline' https://unpkg.com",
    `connect-src 'self' ws://${host} wss://${host}`, "img-src 'self' data:", "font-src 'self' data:",
    "frame-ancestors 'self'", "base-uri 'none'", "form-action 'none'",
  ].join("; ");
}
const FILES: Record<string, [string, string]> = {
  "/terminal": ["terminal.html", "text/html; charset=utf-8"],
  "/terminal.js": ["terminal.js", "text/javascript; charset=utf-8"],
  "/terminal.css": ["terminal.css", "text/css; charset=utf-8"],
  "/terminal-handoff.js": ["terminal-handoff.js", "text/javascript; charset=utf-8"],
};

export function terminal(d: TerminalDeps) {
  const setting = d.setting ?? (() => webTerminal(d.root));
  const sock = sessionSocket(d.root);
  const conns = new Set<ServerWebSocket<Conn>>();
  const refusedAt = new Map<string, number>();
  let endedAt = 0;
  let starting: Promise<string | null> | null = null;   // at most one start in flight per board (KTD3)

  const say = (status: number, body: string) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  const ended = (reason: string) => {
    if (Date.now() - endedAt < ENDED_DEDUP_MS) return;
    endedAt = Date.now();
    d.emit("terminal_ended", { reason, port: d.port });
  };
  const refuse = (reason: string, peer: string) => {
    const k = `${peer}\0${reason}`, now = Date.now();
    if (now - (refusedAt.get(k) ?? -Infinity) >= REFUSED_EVERY_MS) {
      refusedAt.set(k, now);
      for (const [key, at] of refusedAt) if (now - at >= REFUSED_EVERY_MS) refusedAt.delete(key);
      d.emit("terminal_refused", { reason, peer, port: d.port });
    }
  };

  // Start a holder and wait for its socket; the error to show on the page, or null once one answers (KTD2, KTD3).
  async function startHolder(): Promise<string | null> {
    mkdirSync(termDir(d.root), { recursive: true, mode: 0o700 });
    const out = join(termDir(d.root), "holder.out");
    const argv = [process.execPath, HOLDER, sock, sessionLog(d.root)];
    const env: Record<string, string> = {};
    for (const k of ["HOME", "LANG", "PATH", "DS_TERM_IDLE_S", "DS_TERM_SHELL"]) if (process.env[k]) env[k] = process.env[k]!;
    let via: Record<string, unknown>;
    if (systemdUp()) {
      const unit = `ds-term-${Date.now()}`;
      const h = await startUnit(unit, argv, env, out, (pid) => isProc(pid, /holder\.ts/), ["KillMode=process"]);
      if (!h) return `systemd did not start the terminal's unit ${unit}; see journalctl --user -u ${unit}`;
      via = { via: "unit", unit, pid: h.pid };
    } else {
      const fd = openSync(out, "a", 0o600);
      let pid: number;
      try {
        const p = Bun.spawn(argv, { cwd: ROOT, env, stdio: ["ignore", fd, fd], detached: true });
        p.unref();
        pid = p.pid;
      } finally { closeSync(fd); }
      via = { via: "detached", pid };
    }
    for (const end = Date.now() + (d.startMs ?? 10_000); Date.now() < end; await Bun.sleep(100)) {
      if (await answers(sock)) { d.emit("terminal_started", { ...via, port: d.port }); return null; }
    }
    return "the terminal's session did not start in time; see term/holder.log under the state root";
  }

  const closeConn = (ws: ServerWebSocket<Conn>, code: number, reason: string) => {
    try { ws.close(code, reason.slice(0, 120)); } catch { /* gone */ }
  };

  async function attach(ws: ServerWebSocket<Conn>) {
    if (!(await answers(sock))) {
      if (!ws.data.start) { closeConn(ws, CLOSE.noSession, "no session"); return; }
      starting ??= startHolder().finally(() => { starting = null; });
      const why = await starting;
      if (why) { closeConn(ws, CLOSE.startFailed, why); return; }
    }
    if (ws.data.done) return;
    const up = new WebSocket(`ws+unix://${sock}`);
    up.binaryType = "arraybuffer";
    ws.data.up = up;
    up.onopen = () => {
      if (ws.data.done) { up.close(); return; }
      ws.data.opened = true;
      d.emit("terminal_opened", { device: ws.data.device, peer: ws.data.peer, port: d.port });
      for (const m of ws.data.queue.splice(0)) up.send(m);
    };
    up.onmessage = (e) => {
      if (typeof e.data === "string") ws.sendText(e.data);
      else ws.sendBinary(new Uint8Array(e.data as ArrayBuffer));
    };
    up.onclose = (e) => {
      if (e.code === 1000) ended("session ended");
      // 1005/1006 (no code, dropped) cannot be sent on: the page hears "gone" and reconnects.
      closeConn(ws, e.code === 1000 || (e.code >= 4000 && e.code < 5000) || e.code === 1001 ? e.code : CLOSE.gone, e.reason || "session gone");
    };
  }

  const websocket: WebSocketHandler<Conn> = {
    // KTD8: the page pings every 20 s; Bun's own pings and this limit keep a quiet socket open, and a browser that
    // lets more than 1 MB pile up is closed (it reconnects and gets the ring).
    idleTimeout: 60,
    sendPings: true,
    maxPayloadLength: 1024 * 1024,
    backpressureLimit: 1024 * 1024,
    closeOnBackpressureLimit: true,
    open(ws) {
      conns.add(ws);
      void attach(ws);
    },
    message(ws, m) {
      const up = ws.data.up;
      if (up && up.readyState === WebSocket.OPEN) up.send(m);
      else ws.data.queue.push(m);
    },
    close(ws, code) {
      ws.data.done = true;
      conns.delete(ws);
      try { ws.data.up?.close(); } catch { /* gone */ }
      if (ws.data.opened) d.emit("terminal_closed", { device: ws.data.device, peer: ws.data.peer, port: d.port, code });
    },
  };

  // The read routes; null when the path is not the terminal's.
  async function get(req: Request, url: URL, server: Server<any>): Promise<Response | undefined | null> {
    const path = url.pathname;
    const file = FILES[path];
    if (file) {
      let body: string;
      try { body = readFileSync(join(d.web, file[0]), "utf8"); } catch (e) { return say(500, `terminal page unreadable: ${e}\n`); }
      const headers: Record<string, string> = { "Content-Type": file[1], "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
      if (path === "/terminal") headers["Content-Security-Policy"] = policy((req.headers.get("Host") || "").toLowerCase());
      return new Response(body, { headers });
    }
    if (path === "/api/terminal/status") {
      if (setting() !== "tailscale") return Response.json({ on: false }, { headers: { "Cache-Control": "no-store" } });
      const a = await d.access(server.requestIP(req)?.address ?? "");
      return Response.json({ on: true, access: a.ok ? { ok: true, device: a.device } : { ok: false, reason: a.reason }, session: await answers(sock), idle_s: idleSeconds() }, { headers: { "Cache-Control": "no-store" } });
    }
    if (path === "/api/terminal/ws") {
      if (!d.sameOrigin(req)) return say(403, "forbidden origin\n");
      if (setting() !== "tailscale") return say(403, "the terminal is off\n");
      const peer = server.requestIP(req)?.address ?? "";
      const a = await d.access(peer);
      if (!a.ok) { refuse(a.reason, peer); return say(403, `refused: ${a.reason}\n`); }
      const data: Conn = { start: url.searchParams.get("start") === "1", device: a.device, peer, up: null, queue: [], opened: false, done: false };
      return (server as Server<Conn>).upgrade(req, { data }) ? undefined : say(400, "websocket only\n");
    }
    return null;
  }

  // KTD4: every board checks the setting every 15 s; off closes this board's connections and tells a live holder to end.
  async function checkOff(): Promise<void> {
    if (setting() === "tailscale") return;
    for (const ws of [...conns]) closeConn(ws, CLOSE.off, "the terminal was turned off");
    if (!(await answers(sock))) return;
    await new Promise<void>((resolve) => {
      const w = new WebSocket(`ws+unix://${sock}`);
      const done = () => { clearTimeout(t); resolve(); };
      const t = setTimeout(() => { try { w.close(); } catch { /* gone */ } done(); }, 3000);
      w.onopen = () => { w.send(JSON.stringify({ t: "end" })); ended("setting off"); };
      w.onclose = done;
      w.onerror = done;
    });
  }
  let checking = false;
  const timer = setInterval(() => {
    if (checking) return;
    checking = true;
    checkOff().catch(() => {}).finally(() => { checking = false; });
  }, d.checkMs ?? 15_000);

  return { get, websocket, checkOff, stop: () => clearInterval(timer) };
}
