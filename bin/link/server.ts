// server.ts — side-loop-host U2 (issue #127, KTD1/KTD2/KTD4): main's link server, its own process beside the board
// (the loop runs it: bin/loop/fulfil/link.ts). Two doors:
//   the network listener   `GET /link` upgrades to a WebSocket a side host dials (bin/link/client.ts); `GET /healthz`
//                          answers {ok, pid} for the loop's ping. It binds loopback and the tailnet address only
//                          (KTD2): any other bind address is refused unless DS_LINK_BIND_ANY=1.
//   the unix socket        `<state root>/link/server.sock`, mode 0600, for processes on main: `POST /request`
//                          {host, ch, body, timeout_ms?} sends one request down that host's link and answers
//                          {ok, body} or {ok:false, error}; `GET /links` lists the hosts whose link is up.
// Before the hello a frame is a join request (U1 `requestJoin`, answered then closed) or a hello. Only an
// `accepted` host that signs main's fresh challenge gets in (U1 `verifyHello`); a wrong link version is refused
// with the fix. Main proves itself too (U12b): a hello carries the side's fresh nonce and X25519 share, and the
// challenge carries main's share and main's signature over both shares and the nonce with main's own key
// (`<root>/link/main.key`, made at start), which every join answer names (`main_key`) so `ds join` can pin it.
// From the challenge on, every frame both ways is sealed with keys from that exchange (`seal.ts`); a frame that
// does not open is refused. A hello with no nonce (a side older than U12b) gets the old unsigned, unsealed link.
// A second connection for a host whose link is still live (heard within DEAD_MS) is refused and
// logged (`host_link_refused`); it never replaces the first. Every PING_MS the server re-reads each linked
// host's row: a host no longer accepted is closed (`host_link_closed`), a link silent for DEAD_MS is marked down
// (`host_link_down`, hosts.unreachable_since = the last time it was heard), else it is pinged. Each hello and
// ping pass records hosts.last_seen_at; the hello also records link_version, up_migration and code_rev (KTD15).
// At its start the server sets every accepted host's unreachable_since to the later of its last pong and the start
// (U13, KTD11): main's own downtime never uses up a host's grace (bin/loop/squad/host-reach.ts reads the row).
// The listener also answers `POST /mcp`, the MCP server over HTTP (hermes-dev-studio-mcp U4, bin/mcp/http.ts): only
// on a loopback or tailnet bind, whatever DS_LINK_BIND_ANY says.
// Run as a script: `bun bin/link/server.ts <binds> <port>`; it exits 75 when a file under bin/link/ or the MCP code
// (`CODE_PATHS`) changes, so the loop restarts it on the new code (uncounted, like the board).
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createPrivateKey } from "node:crypto";
import { join } from "node:path";
import type { ServerWebSocket, Server } from "bun";
import { open, stateRoot, type Store } from "../loop/core/store.ts";
import { tailnetIp } from "../loop/io/tailnet.ts";
import { isHostKey } from "../lib/host-settings.ts";
import { CHALLENGE_BYTES, Challenges, ensureMainKey, nameProblem, parseJoinFrame, requestJoin, signMain, verifyHello } from "./host-keys.ts";
import { b64Bytes, KX_BYTES, newKx, sealer, type Sealer } from "./seal.ts";
import { deadMs, frameLog, JOIN_MAX_BYTES, LINK_VERSION, loadChannels, MAX_FRAME_BYTES, parseFrame, Peer, pingMs, REQUEST_TIMEOUT_MS, type Channel, type Frame } from "./protocol.ts";

import { mcpRoute } from "../mcp/http.ts";
import { socketPath } from "./request.ts";
// The unix-socket client lives in request.ts (role-side code imports it without this server); re-exported here.
export { linkRequest, socketPath } from "./request.ts";

type Conn = { phase: "new" | "challenged" | "up" | "closing"; name: string; nonce: Buffer | null; peer: Peer | null; addr: string; seal: Sealer | null };
type WS = ServerWebSocket<Conn>;

export type LinkServer = {
  /** The TCP port the network listener bound (the asked one, or the one Bun chose for port 0). */
  port: number;
  socket: string;
  /** Main's own public key (U12b): what a side pins at `ds join`. */
  mainKey: { publicKey: string; fingerprint: string };
  /** The hosts whose link is up now, by name. */
  links(): string[];
  /** Send one request to a linked host (what `POST /request` on the unix socket does). */
  request(host: string, ch: string, body: unknown, timeoutMs?: number): Promise<unknown>;
  stop(): Promise<void>;
};

/** The bind addresses the link may listen on: loopback and this host's tailnet address (KTD2). `strict` ignores
 * DS_LINK_BIND_ANY: `/mcp` answers only on such a listener (hermes-dev-studio-mcp KTD3). */
export function allowedBind(addr: string, strict = false): boolean {
  if (!strict && process.env.DS_LINK_BIND_ANY === "1") return true;
  if (addr === "127.0.0.1" || addr === "::1" || addr === "localhost") return true;
  const t = tailnetIp();
  return !!t && addr === t;
}

/** Start the link server for state root `root`. Throws when a bind address is not allowed or nothing binds. */
export async function startLinkServer(opts: { root?: string; binds: string; port: number; store?: Store; channels?: Map<string, Channel>; log?: (line: string) => void }): Promise<LinkServer> {
  const root = opts.root ?? stateRoot();
  const binds = opts.binds.split(/\s+/).filter(Boolean);
  const refused = binds.filter((b) => !allowedBind(b));
  if (!binds.length) throw new Error("link: no bind address");
  if (refused.length) throw new Error(`link: refusing to bind ${refused.join(", ")}: the link listens on loopback and the tailnet address only (DS_LINK_BIND_ANY=1 allows others)`);
  const store = opts.store ?? open(root);
  const ownStore = !opts.store;
  const channels = opts.channels ?? await loadChannels("main");
  const challenges = new Challenges();
  const mainKey = ensureMainKey(root);
  const mainPrivate = createPrivateKey(readFileSync(mainKey.file, "utf8"));
  const live = new Map<string, WS>();
  const sec = () => Math.floor(Date.now() / 1000);

  const fact = (kind: string, payload: Record<string, unknown>) => { try { store.fact(kind, [], { payload }); } catch (e) { console.error(`link: ${kind}: ${(e as Error).message}`); } };
  const sendTo = (ws: WS, f: Frame) => { ws.send(ws.data.seal ? ws.data.seal.seal(f) : JSON.stringify(f)); };
  const refuse = (ws: WS, why: string) => { ws.data.phase = "closing"; try { sendTo(ws, { t: "refused", why }); ws.close(1008, why.slice(0, 120)); } catch { /* gone */ } };
  const isLive = (ws: WS | undefined) => !!ws && ws.data.phase === "up" && !!ws.data.peer && Date.now() - ws.data.peer.lastHeard < deadMs();

  /** The hello's `env` as stored: only `[host]` keys with a short string value (U17), NULL when none. */
  function reportedEnv(v: unknown): string | null {
    if (!v || typeof v !== "object") return null;
    const kept = Object.entries(v).filter(([k, x]) => isHostKey(k) && typeof x === "string" && x.length <= 500);
    return kept.length ? JSON.stringify(Object.fromEntries(kept)) : null;
  }

  function hostUp(ws: WS, f: Frame): void {
    const name = ws.data.name;
    const at = sec();
    store.db.run("UPDATE hosts SET last_seen_at = ?, link_version = ?, up_migration = ?, code_rev = ?, env = ?, unreachable_since = NULL WHERE name = ?",
      [at, String(f.link_version ?? ""), String(f.up_migration ?? "") || null, String(f.code_rev ?? "") || null, reportedEnv(f.env), name]);
    // U15: the host fenced itself while the link was down (its push and close are done): main fences it too, now.
    // A time main already cleared (`host.return` keeps the newest in fence_cleared_at) is not a new fence: the host
    // reports it again until its own link is up, and a second fence under a done `host.return` episode never clears.
    const fenced = Number(f.fenced_at);
    if (Number.isInteger(fenced) && fenced > 0 && fenced <= at + 60) {
      const cleared = Number(store.get("hosts", { name })?.fence_cleared_at ?? 0);
      if (fenced > cleared) {
        store.db.run("UPDATE hosts SET fenced_at = COALESCE(fenced_at, ?) WHERE name = ?", [fenced, name]);
        fact("host_reported_fence", { name, fenced_at: fenced });
      } else fact("host_fence_report_ignored", { name, fenced_at: fenced, cleared_at: cleared });
    }
    ws.data.phase = "up";
    ws.data.peer = new Peer((fr) => sendTo(ws, fr), channels, { host: name, end: "main", root, store }, "m", frameLog((l) => console.error(`${name}: ${l}`)));
    live.set(name, ws);
    fact("host_link_up", { name, addr: ws.data.addr, link_version: String(f.link_version ?? ""), code_rev: String(f.code_rev ?? "") });
    sendTo(ws, { t: "welcome", host: name, link_version: LINK_VERSION });
  }

  async function onMessage(ws: WS, raw: string | Buffer): Promise<void> {
    const c = ws.data;
    if (c.phase === "closing") return;
    const opened = c.seal ? c.seal.open(typeof raw === "string" ? raw : raw.toString("utf8")) : raw;
    if (opened === null) { refuse(ws, "a frame that is not sealed with this link's keys"); return; }
    const f = parseFrame(opened, c.phase === "up" ? MAX_FRAME_BYTES : JOIN_MAX_BYTES);
    if ("bad" in f) { refuse(ws, String(f.bad)); return; }
    if (c.phase === "up") {
      if (!(await c.peer!.onFrame(f))) refuse(ws, `unexpected frame '${f.t}'`);
      return;
    }
    if (c.phase === "new" && f.t === "join") {
      const j = parseJoinFrame(JSON.stringify({ name: f.name, public_key: f.public_key }));
      const r = j.ok ? requestJoin(store, j) : j;
      c.phase = "closing";
      sendTo(ws, { ...(r.ok ? { t: "joined", ok: true, name: r.name, fingerprint: r.fingerprint, created: r.created } : { t: "joined", ok: false, why: r.why }), main_key: mainKey.publicKey });
      ws.close(1000, "join answered");
      return;
    }
    if (c.phase === "new" && f.t === "hello") {
      const bad = nameProblem(f.name);
      if (bad) { refuse(ws, bad); return; }
      // U12b: the side's nonce and key share, signed below with main's share so the side knows this is main and
      // both ends hold the link's frame keys. A side older than U12b sends neither.
      const sideNonce = f.nonce === undefined ? null : b64Bytes(f.nonce, CHALLENGE_BYTES);
      if (f.nonce !== undefined && !sideNonce) { refuse(ws, `a hello nonce is ${CHALLENGE_BYTES} bytes, base64`); return; }
      const sideKx = sideNonce ? b64Bytes(f.kx, KX_BYTES) : null;
      if (sideNonce && !sideKx) { refuse(ws, `a hello with a nonce carries a ${KX_BYTES}-byte key share (kx), base64`); return; }
      c.name = String(f.name);
      const nonce = challenges.issue(c.name);
      c.nonce = nonce;
      c.phase = "challenged";
      if (!sideNonce || !sideKx) { sendTo(ws, { t: "challenge", nonce: nonce.toString("base64"), link_version: LINK_VERSION }); return; }
      const kx = newKx();
      const seal = sealer(kx.privateKey, sideKx, sideNonce, nonce, "main");
      if (!seal) { refuse(ws, "the hello's key share is not usable"); return; }
      const bound = Buffer.concat([sideNonce, sideKx, Buffer.from(kx.share, "base64")]);
      sendTo(ws, { t: "challenge", nonce: nonce.toString("base64"), link_version: LINK_VERSION, kx: kx.share,
        main_signature: signMain(mainPrivate, bound, nonce, LINK_VERSION, c.name) });
      c.seal = seal;   // from here on every frame both ways is sealed
      return;
    }
    if (c.phase === "challenged" && f.t === "auth") {
      const nonce = c.nonce!;
      c.nonce = null;
      if (String(f.link_version ?? "") !== LINK_VERSION) {
        challenges.take(c.name, nonce);
        refuse(ws, `link version ${String(f.link_version ?? "?")} on ${c.name}, main speaks ${LINK_VERSION}: update dev-studio on the side host (git pull, then restart its loop)`);
        return;
      }
      const v = verifyHello(store, challenges, { name: c.name, nonce, linkVersion: String(f.link_version), signature: String(f.signature ?? "") });
      if (!v.ok) { refuse(ws, v.why); return; }
      const old = live.get(c.name);
      if (old && old !== ws && isLive(old)) {
        fact("host_link_refused", { name: c.name, addr: c.addr, why: "a live link for this host is already open" });
        refuse(ws, `host ${c.name} already has a live link`);
        return;
      }
      if (old && old !== ws) dropLink(old, "replaced by a new hello after it went silent", false);
      hostUp(ws, f);
      return;
    }
    refuse(ws, `unexpected frame '${f.t}' before the hello`);
  }

  // A link ends: its waiting requests fail, the map forgets it, and (when `down`) the host's unreachable clock starts.
  function dropLink(ws: WS, why: string, down: boolean, kind = "host_link_down"): void {
    const c = ws.data, name = c.name;
    const wasUp = c.phase === "up";
    c.phase = "closing";
    c.peer?.close(`link: ${why}`);
    if (live.get(name) === ws) live.delete(name);
    try { ws.close(1001, why.slice(0, 120)); } catch { /* gone */ }
    if (!wasUp) return;
    const heard = Math.floor((c.peer?.lastHeard ?? Date.now()) / 1000);
    if (down) store.db.run("UPDATE hosts SET last_seen_at = ?, unreachable_since = COALESCE(unreachable_since, ?) WHERE name = ?", [heard, heard, name]);
    fact(kind, { name, why });
  }

  // Every PING_MS: removed or no longer accepted → closed; silent for DEAD_MS → down; else last seen + a ping.
  const tick = setInterval(() => {
    const at = Date.now();
    for (const [name, ws] of [...live]) {
      const row = store.get("hosts", { name });
      if (!row || row.status !== "accepted") {
        try { sendTo(ws, { t: "refused", why: `host ${name} was removed on main` }); } catch { /* gone */ }
        dropLink(ws, `host ${name} is ${row?.status ?? "gone"}`, false, "host_link_closed");
        continue;
      }
      const p = ws.data.peer!;
      if (at - p.lastHeard >= deadMs()) { dropLink(ws, `silent for ${Math.round((at - p.lastHeard) / 1000)} s`, true); continue; }
      store.db.run("UPDATE hosts SET last_seen_at = ? WHERE name = ?", [Math.floor(p.lastHeard / 1000), name]);
      try { sendTo(ws, { t: "ping", at }); } catch { /* the close handler settles it */ }
    }
  }, pingMs());

  const websocket = {
    maxPayloadLength: MAX_FRAME_BYTES + 128,   // a sealed frame's `<seq>.<mac>.` prefix
    idleTimeout: 0,
    sendPings: false,
    // A socket that has not finished its hello within DEAD_MS is closed (idleTimeout is off, so nothing else would).
    open(ws: WS) { setTimeout(() => { if (ws.data.phase === "new" || ws.data.phase === "challenged") refuse(ws, `no hello and auth within ${Math.round(deadMs() / 1000)} s`); }, deadMs()); },
    message(ws: WS, m: string | Buffer) { onMessage(ws, m).catch((e) => { console.error(`link: ${(e as Error).message}`); refuse(ws, "internal error"); }); },
    close(ws: WS, code: number, reason: string) {
      const c = ws.data;
      if (c.phase === "up" && live.get(c.name) === ws) dropLink(ws, "the side closed the link", true);
      // U12b: a side that refuses main (its pin, e.g. a side joined before U12b with none) closes 4001 with why.
      if (c.phase === "challenged" && code === 4001) fact("host_link_refused", { name: c.name, addr: c.addr, why: `the side refused main: ${String(reason).slice(0, 200)}` });
      c.phase = "closing";
    },
  };
  const mcpLog = opts.log ?? ((line: string) => console.error(line));
  const fetchTcp = (req: Request, srv: Server<Conn>, strict: boolean): Response | Promise<Response> | undefined => {
    const u = new URL(req.url);
    if (u.pathname === "/mcp") return mcpRoute(req, { store, root, strict, log: mcpLog });
    if (u.pathname === "/healthz") return Response.json({ ok: true, pid: process.pid, link_version: LINK_VERSION });
    if (u.pathname === "/link") {
      const addr = srv.requestIP(req)?.address ?? "";
      if (srv.upgrade(req, { data: { phase: "new", name: "", nonce: null, peer: null, addr, seal: null } satisfies Conn })) return undefined;
      return new Response("a WebSocket upgrade is expected", { status: 426 });
    }
    return new Response("not found", { status: 404 });
  };

  const servers: Server<Conn>[] = [];
  let port = opts.port;
  const errors: string[] = [];
  for (const hostname of binds) {
    const strict = allowedBind(hostname, true); // `/mcp` answers on this listener only when its address is strict
    try {
      const s = Bun.serve<Conn, never>({ hostname, port, fetch: (req, srv) => fetchTcp(req, srv, strict), websocket, idleTimeout: 30 });
      servers.push(s);
      port = s.port ?? port;      // port 0: the rest bind the one Bun chose
    } catch (e) { errors.push(`${hostname}: ${(e as Error).message}`); }
  }
  if (!servers.length) { clearInterval(tick); if (ownStore) store.close(); throw new Error(`link: could not bind port ${opts.port} (${errors.join("; ")})`); }
  // U13 (KTD11): no link is up yet, so every accepted host is unreachable from now; its clock starts at the later of
  // its last pong and this start, so main's own downtime does not use up a host's grace. A hello clears it.
  const started = sec();
  store.db.run("UPDATE hosts SET unreachable_since = MAX(COALESCE(last_seen_at, 0), ?) WHERE status = 'accepted'", [started]);

  const request = async (host: string, ch: string, body: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> => {
    const ws = live.get(host);
    if (!ws || !isLive(ws)) throw new Error(`link: host ${host} is not linked`);
    return ws.data.peer!.request(ch, body, timeoutMs);
  };

  // The unix socket for processes on main.
  const sock = socketPath(root);
  mkdirSync(join(root, "link"), { recursive: true, mode: 0o700 });
  rmSync(sock, { force: true });
  const local = Bun.serve({
    unix: sock,
    // No idle timeout (Bun's default is 10 s): a /request answers when the side host does, and a host job runs for
    // minutes. linkRequest and the peer's own request timeout bound the wait.
    idleTimeout: 0,
    async fetch(req: Request) {
      const u = new URL(req.url);
      if (req.method === "GET" && u.pathname === "/links") return Response.json({ ok: true, links: [...live.keys()].filter((h) => isLive(live.get(h))).sort() });
      if (req.method === "POST" && u.pathname === "/request") {
        let b: { host?: unknown; ch?: unknown; body?: unknown; timeout_ms?: unknown };
        try { b = await req.json() as typeof b; } catch { return Response.json({ ok: false, error: "the request is JSON" }, { status: 400 }); }
        if (typeof b.host !== "string" || typeof b.ch !== "string") return Response.json({ ok: false, error: "name host and ch" }, { status: 400 });
        try { return Response.json({ ok: true, body: await request(b.host, b.ch, b.body ?? null, Number(b.timeout_ms) || REQUEST_TIMEOUT_MS) }); }
        catch (e) { return Response.json({ ok: false, error: (e as Error).message }); }
      }
      return new Response("not found", { status: 404 });
    },
  // bun's types leave idleTimeout out for a unix socket.
  } as unknown as Parameters<typeof Bun.serve>[0]);
  chmodSync(sock, 0o600);

  return {
    port,
    socket: sock,
    mainKey: { publicKey: mainKey.publicKey, fingerprint: mainKey.fingerprint },
    links: () => [...live.keys()].filter((h) => isLive(live.get(h))).sort(),
    request,
    async stop() {
      clearInterval(tick);
      for (const ws of [...live.values()]) { ws.data.peer?.close("link: main stopped"); ws.data.phase = "closing"; try { ws.close(1001, "main stopped"); } catch { /* gone */ } }
      live.clear();
      for (const s of servers) s.stop(true);
      local.stop(true);
      rmSync(sock, { force: true });
      if (ownStore) store.close();
    },
  };
}


// The code this process runs that a restart should pick up: bin/link/, and the MCP route's own code (bin/mcp/ and
// the board files its tools call; hermes-dev-studio-mcp KTD3). Paths are relative to bin/.
export const CODE_PATHS = ["link", "mcp", "board/operator-writes.ts", "board/board-data.ts"];

/** The newest mtime of the .ts files under `CODE_PATHS` of `bin` (a missing path counts 0). */
export function codeStamp(bin = join(import.meta.dir, "..")): number {
  const stamp = (p: string): number => {
    try {
      const st = statSync(p);
      if (!st.isDirectory()) return p.endsWith(".ts") ? st.mtimeMs : 0;
      return readdirSync(p).reduce((m, e) => Math.max(m, stamp(join(p, e))), 0);
    } catch { return 0; } // removed meanwhile
  };
  return Math.max(0, ...CODE_PATHS.map((p) => stamp(join(bin, p))));
}

if (import.meta.main) {
  const [binds = "127.0.0.1", portArg = ""] = process.argv.slice(2);
  const port = Number(portArg);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) { console.error(`link: usage: server.ts <binds> <port> (port '${portArg}')`); process.exit(2); }
  let srv: LinkServer;
  try { srv = await startLinkServer({ binds, port }); }
  catch (e) { console.error((e as Error).message); process.exit(1); }
  console.log(`link: listening on ${binds.split(/\s+/).filter(Boolean).map((b) => `${b}:${srv.port}`).join(" ")}, local socket ${srv.socket} (pid ${process.pid})`);
  const stamp = codeStamp();
  setInterval(async () => {
    if (codeStamp() === stamp) return;
    console.log("link: code under bin/link or the MCP code changed, exiting 75 for the loop to restart on it");
    await srv.stop();
    process.exit(75);
  }, 5000);
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, async () => { await srv.stop(); process.exit(0); });
}
