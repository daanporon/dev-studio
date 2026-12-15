// board-terminal.test.ts — the board's web terminal (bin/board/terminal.ts, plan U4): the `web_terminal` setting and
// who may change it, the routes' refusals in their order, the page's policy, and the relay to a real session holder
// (start, round trip, board restart, stale socket, turned off while attached). Typed text reaches no log.
//
// Two harnesses. The real board server on 127.0.0.1 with a stand-in `tailscale` on PATH, so the real access check
// refuses the loopback peer as `local`. And the terminal factory on its own Bun.serve with an allowing access check
// (127.0.0.1 is never allowed for real), driving real holders started detached (DS_BOARD_SYSTEMD=0) with
// DS_TERM_SHELL=/bin/bash and a temp HOME. Each test stops only the processes it started.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { buildBoard } from "../../bin/board/board-data.ts";
import fulfiller from "../../bin/loop/fulfil/host.ts";
import { limitValueProblem } from "../../bin/lib/operator.ts";
import { CLOSE, terminal, type TerminalEvent } from "../../bin/board/terminal.ts";
import { answers, sessionSocket, termDir } from "../../bin/term/protocol.ts";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const temps: string[] = [];
const cleanup: (() => unknown)[] = [];
const pids: number[] = [];

afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) { try { await f(); } catch { /* gone */ } }
  for (const pid of pids.splice(0)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

async function until(cond: () => boolean | Promise<boolean>, ms = 5000, what = "condition"): Promise<void> {
  for (const end = Date.now() + ms; !(await cond()); await Bun.sleep(25)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

function stateRoot() {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(tmpdir(), "boardterm-")); temps.push(root);
  const conv = mkdtempSync(join(tmpdir(), "boardterm-conv-")); temps.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  cleanup.push(() => s.close());
  const setHost = (value: string) => s.db.run("INSERT OR REPLACE INTO host_config (host, key, value, set_at) VALUES ('local', 'web_terminal', ?, 1)", [value]);
  const events = () => (s.db.query("SELECT kind, payload FROM events WHERE kind LIKE 'terminal_%' ORDER BY id").all() as { kind: string; payload: string }[])
    .map((e) => ({ kind: e.kind, ...JSON.parse(e.payload) }));
  return { root, s, setHost, events };
}

// The real board server, with a `tailscale` that answers status for a node whose tailnet address is not 127.0.0.1.
async function boardServer(root: string) {
  const bin = mkdtempSync(join(tmpdir(), "boardterm-bin-")); temps.push(bin);
  writeFileSync(join(bin, "tailscale"), `#!/bin/sh
case "$1" in
  status) echo '{"Self":{"TailscaleIPs":["100.64.0.9"],"UserID":7,"Tags":null}}' ;;
  ip) echo 100.64.0.9 ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(bin, "tailscale"), 0o755);
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port; probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const server = Bun.spawn([process.execPath, join(REPO, "bin/board/board-server.ts"), "127.0.0.1", String(port),
    join(REPO, "web/board.html"), join(REPO, "bin/board/board-data.ts"), "p"],
  { env: { ...process.env, DS_STATE_ROOT: root, PATH: `${bin}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
  cleanup.push(async () => { server.kill(); await server.exited; });
  await until(async () => { try { return (await fetch(url + "/healthz")).ok; } catch { return false; } }, 10_000, "the board");
  const ws = (headers: Record<string, string> = { Origin: url }) =>
    fetch(url + "/api/terminal/ws?start=1", { headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers } });
  const status = async () => (await (await fetch(url + "/api/terminal/status")).json()) as any;
  return { url, port, ws, status };
}

test("web_terminal is off by default: no Terminal on the board, the socket answers 403, no holder starts", async () => {
  const f = stateRoot();
  expect((buildBoard("p", "", f.root) as any).terminal).toBe(false);
  const b = await boardServer(f.root);
  expect(await b.status()).toEqual({ on: false });
  const r = await b.ws();
  expect(r.status).toBe(403);
  expect(await r.text()).toBe("the terminal is off\n");
  expect(existsSync(termDir(f.root))).toBe(false);
  expect(f.events()).toEqual([]);
});

test("only a shell turns it on: the board's set to tailscale is 409, off and reset are taken; a project row is ignored", async () => {
  const f = stateRoot();
  const b = await boardServer(f.root);
  const post = (body: unknown) => fetch(b.url + "/api/host", { method: "POST", headers: { Origin: b.url, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const on = await post({ action: "set", host: "local", key: "web_terminal", value: "tailscale" });
  expect(on.status).toBe(409);
  expect(((await on.json()) as any).error).toContain("ds host set local web_terminal tailscale");
  expect((await post({ action: "set", host: "local", key: "web_terminal", value: "off" })).status).toBe(202);
  f.s.db.run("DELETE FROM requests");
  expect((await post({ action: "reset", host: "local", key: "web_terminal" })).status).toBe(202);
  // The loop's side is the second lock: a request that slipped past the board still never turns it on.
  const exec = (value?: string) => (fulfiller as any).exec({ kind: "host-key", project: null, payload: { host: "local", key: "web_terminal", ...(value ? { value } : {}) }, id: 1, subject: "x" }, { store: f.s, now: NOW, done: () => {} });
  expect((await exec("tailscale")).failed).toContain("turned on from a shell");
  // `ds host set` checks the value.
  expect(limitValueProblem("web_terminal", "tailscale")).toBe("");
  expect(limitValueProblem("web_terminal", "on")).toContain("off or tailscale");
  // A project's limits row is never read for a host key.
  f.s.db.run("INSERT OR REPLACE INTO config (project, file, key, value, observed_at) VALUES ('p', 'limits.conf', 'web_terminal', 'tailscale', 1)");
  expect(await b.status()).toEqual({ on: false });
  expect((buildBoard("p", "", f.root) as any).terminal).toBe(false);
});

test("turned on, the real access check refuses 127.0.0.1 as local, logged once a minute; bad Origin and Host first", async () => {
  const f = stateRoot();
  f.setHost("tailscale");
  expect((buildBoard("p", "", f.root) as any).terminal).toBe(true);
  const b = await boardServer(f.root);
  expect(await b.status()).toEqual({ on: true, access: { ok: false, reason: "local" }, session: false, idle_s: 12 * 60 * 60 });
  for (let i = 0; i < 11; i++) {
    const r = await b.ws();
    expect(r.status).toBe(403);
    expect(await r.text()).toBe("refused: local\n");
  }
  expect(f.events()).toEqual([{ kind: "terminal_refused", reason: "local", peer: "127.0.0.1", port: b.port }]);
  for (const origin of ["http://evil.example", "null"]) expect(await (await b.ws({ Origin: origin })).text()).toBe("forbidden origin\n");
  expect(await (await b.ws({})).text()).toBe("forbidden origin\n");
  const host = await b.ws({ Origin: "http://evil.example", Host: "evil.example" });
  expect([host.status, await host.text()]).toEqual([403, "forbidden host\n"]);
  expect(f.events().length).toBe(1);
  expect(existsSync(termDir(f.root))).toBe(false);
});

test("GET /terminal: its own policy (framed only by the board's origin, no inline script, the socket on this Host) and no inline script in the page", async () => {
  const f = stateRoot();
  const b = await boardServer(f.root);
  const r = await fetch(b.url + "/terminal");
  expect(r.status).toBe(200);
  const csp = r.headers.get("Content-Security-Policy") ?? "";
  // The full-screen chat frames it (terminal in the chat U8, KTD16); other sites stay refused, and the pages that carry
  // agent HTML run sandboxed in an opaque origin (pinned in board-review-page.test.ts and tests/board-serve.sh).
  expect(csp).toContain("frame-ancestors 'self'");
  expect(csp).not.toContain("frame-ancestors 'none'");
  expect(csp).toMatch(/script-src 'self' https:\/\/unpkg\.com(;|$)/);
  expect(csp).toContain(`connect-src 'self' ws://127.0.0.1:${b.port} wss://127.0.0.1:${b.port}`);
  expect(r.headers.get("Cache-Control")).toBe("no-store");
  const page = await r.text();
  for (const tag of page.match(/<script\b[^>]*>/g) ?? []) expect(tag).toContain(" src=");
  expect(page).not.toMatch(/\son[a-z]+=/);
  for (const p of ["/terminal.js", "/terminal.css"]) expect((await fetch(b.url + p)).status).toBe(200);
});

// --- the relay, against real holders --------------------------------------------------------------------------

type Ev = { kind: TerminalEvent } & Record<string, unknown>;
function relay(root: string, events: Ev[], setting: { v: "off" | "tailscale" }) {
  const term = terminal({
    root, port: 1, web: join(REPO, "web"), emit: (kind, payload) => {
      events.push({ kind, ...payload });
      if (kind === "terminal_started" && typeof payload.pid === "number") pids.push(payload.pid);
    },
    access: async () => ({ ok: true, device: "laptop" }), sameOrigin: () => true, setting: () => setting.v, checkMs: 200,
  });
  const server = Bun.serve<any>({
    hostname: "127.0.0.1", port: 0, websocket: term.websocket,
    fetch: async (req, srv) => { const t = await term.get(req, new URL(req.url), srv); return t === null ? new Response("not found", { status: 404 }) : t; },
  });
  const stop = () => { term.stop(); server.stop(true); };
  cleanup.push(stop);
  const connect = (start = true) => new Page(`ws://127.0.0.1:${server.port}/api/terminal/ws${start ? "?start=1" : ""}`);
  return { term, server, stop, connect };
}

class Page {
  ws: WebSocket;
  out = "";
  controls: any[] = [];
  closed: { code: number; reason: string } | null = null;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = "arraybuffer";
    const dec = new TextDecoder();
    this.ws.onopen = () => this.ws.send(JSON.stringify({ t: "hello", v: 1, cols: 80, rows: 24 }));
    this.ws.onmessage = (e) => {
      if (typeof e.data === "string") this.controls.push(JSON.parse(e.data));
      else this.out += dec.decode(new Uint8Array(e.data as ArrayBuffer), { stream: true });
    };
    this.ws.onclose = (e) => { this.closed = { code: e.code, reason: e.reason }; };
    cleanup.push(() => this.ws.close());
  }
  hello = () => until(() => this.controls.some((c) => c.t === "hello"), 15_000, "the holder's hello");
  type(s: string) { this.ws.send(new TextEncoder().encode(s)); }
  sees = (s: string) => until(() => this.out.includes(s), 10_000, `'${s}' on the screen`);
}

function relaySetup() {
  const f = stateRoot();
  const home = join(f.root, "home"); mkdirSync(home);
  const savedHome = process.env.HOME;
  cleanup.push(() => { process.env.HOME = savedHome; });
  Object.assign(process.env, { DS_BOARD_SYSTEMD: "0", DS_TERM_SHELL: "/bin/bash", HOME: home });
  // Console output of the relay, to check typed text never reaches it.
  const logs: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ["log", "error", "warn"] as const) console[k] = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); orig[k](...a); };
  cleanup.push(() => Object.assign(console, orig));
  const events: Ev[] = [];
  const setting = { v: "tailscale" as "off" | "tailscale" };
  const end = async () => {
    if (!(await answers(sessionSocket(f.root)))) return;
    const w = new WebSocket(`ws+unix://${sessionSocket(f.root)}`);
    await new Promise<void>((r) => { w.onopen = () => w.send(JSON.stringify({ t: "end" })); w.onclose = () => r(); setTimeout(r, 3000); });
  };
  cleanup.push(end);
  return { ...f, events, setting, logs, home };
}

test("status carries idle_s, the same value the holder ends on: DS_TERM_IDLE_S=1 ends a detached session within seconds", async () => {
  const r = relaySetup();
  process.env.DS_TERM_IDLE_S = "1";
  cleanup.push(() => { delete process.env.DS_TERM_IDLE_S; });
  const t = relay(r.root, r.events, r.setting);
  const status = async () => (await (await fetch(`http://127.0.0.1:${t.server.port}/api/terminal/status`)).json()) as any;
  expect(await status()).toEqual({ on: true, access: { ok: true, device: "laptop" }, session: false, idle_s: 1 });
  const page = t.connect();
  await page.hello();
  page.ws.close();
  await until(async () => !(await answers(sessionSocket(r.root))), 8000, "the detached holder to end after 1 s");
  expect((await status()).session).toBe(false);
});

// Every regular file under the state root (loop.db and the holder's log included), its bytes as text.
function filesUnder(dir: string): string {
  let all = "";
  for (const e of readdirSync(dir)) {
    const p = join(dir, e), st = lstatSync(p);
    if (st.isDirectory()) all += filesUnder(p);
    else if (st.isFile()) all += readFileSync(p, "latin1");
  }
  return all;
}

test("an allowed attach starts a holder and round-trips; typed and printed text reach no log, event or file", async () => {
  const r = relaySetup();
  const t = relay(r.root, r.events, r.setting);
  const resume = t.connect(false);
  await until(() => resume.closed !== null, 5000, "a resume with no session to close");
  expect(resume.closed!.code).toBe(CLOSE.noSession);
  expect(r.events).toEqual([]);

  const page = t.connect();
  await page.hello();
  page.type("echo zq-$((6*7))-ok\r");
  await page.sees("zq-42-ok");
  page.type(": zq-typed-8193\r");
  page.type("printf 'zq-out-%s\\n' 5521\r");
  await page.sees("zq-out-5521");
  expect(r.events.map((e) => e.kind)).toEqual(["terminal_started", "terminal_opened"]);
  expect(r.events[0]).toMatchObject({ via: "detached", port: 1 });
  expect(r.events[1]).toEqual({ kind: "terminal_opened", device: "laptop", peer: "127.0.0.1", port: 1 });
  page.ws.close();
  await until(() => r.events.some((e) => e.kind === "terminal_closed"), 5000, "terminal_closed");
  expect(r.events.at(-1)).toMatchObject({ kind: "terminal_closed", device: "laptop", peer: "127.0.0.1" });

  rmSync(r.home, { recursive: true, force: true });   // the shell's history file is the shell's, not a log
  const seen = JSON.stringify(r.events) + r.logs.join("\n") + filesUnder(r.root);
  for (const marker of ["zq-typed-8193", "zq-out-5521", "zq-42-ok"]) expect(seen).not.toContain(marker);
}, 40_000);

test("the session outlives a board restart: a new relay on the same root reaches the same shell", async () => {
  const r = relaySetup();
  const a = relay(r.root, r.events, r.setting);
  const p1 = a.connect();
  await p1.hello();
  p1.type("export ZQV=kept-1\r");
  p1.type("echo set-$ZQV\r");
  await p1.sees("set-kept-1");
  a.stop();
  await until(() => p1.closed !== null, 5000, "the old board's page to close");

  const b = relay(r.root, r.events, r.setting);
  const p2 = b.connect(false);   // a reconnect resumes and never starts a holder
  await p2.hello();
  p2.type("echo now-$ZQV\r");
  await p2.sees("now-kept-1");
  expect(r.events.filter((e) => e.kind === "terminal_started").length).toBe(1);
}, 40_000);

test("a stale socket file left by a dead holder: the next take-over starts a new holder", async () => {
  const r = relaySetup();
  const sock = sessionSocket(r.root);
  mkdirSync(termDir(r.root), { recursive: true, mode: 0o700 });
  const dead = Bun.spawn([process.execPath, "-e", `Bun.serve({ unix: ${JSON.stringify(sock)}, fetch: () => new Response("") }); setInterval(() => {}, 1000);`], { stdout: "ignore", stderr: "ignore" });
  cleanup.push(() => dead.kill("SIGKILL"));
  await until(() => existsSync(sock), 5000, "the stale socket");
  dead.kill("SIGKILL");
  await dead.exited;
  expect(await answers(sock)).toBe(false);

  const t = relay(r.root, r.events, r.setting);
  const page = t.connect();
  await page.hello();
  page.type("echo fresh-$((1+1))\r");
  await page.sees("fresh-2");
  expect(r.events.map((e) => e.kind)).toEqual(["terminal_started", "terminal_opened"]);
}, 40_000);

test("turned off while attached: the page is closed 4403, the holder ends, terminal_ended is logged once", async () => {
  const r = relaySetup();
  const t = relay(r.root, r.events, r.setting);
  const page = t.connect();
  await page.hello();
  r.setting.v = "off";
  await until(() => page.closed !== null, 5000, "the page to close");
  expect(page.closed!.code).toBe(CLOSE.off);
  await until(async () => !(await answers(sessionSocket(r.root))), 10_000, "the holder to end");
  await Bun.sleep(400);   // two more checks: still one terminal_ended
  expect(r.events.filter((e) => e.kind === "terminal_ended")).toEqual([{ kind: "terminal_ended", reason: "setting off", port: 1 }]);
}, 40_000);
