// mcp-http.test.ts — hermes-dev-studio-mcp U4 (KTD3, KTD6): `POST /mcp` on the link listener (bin/mcp/http.ts routed
// by bin/link/server.ts), started in process on 127.0.0.1 port 0 over a fixture state (tests/loop/mcp-fixture.ts).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Row, Store } from "../../bin/loop/core/store.ts";
import { codeStamp, startLinkServer, type LinkServer } from "../../bin/link/server.ts";
import { addClient, removeClient } from "../../bin/mcp/clients.ts";
import { linkWish } from "../../bin/loop/fulfil/link.ts";
import { SINCE, cleanTemps, fixture } from "./mcp-fixture.ts";

const ROOT = join(import.meta.dir, "..", "..");
const saved: Record<string, string | undefined> = {};
const ENV = { DS_LINK_BIND_ANY: undefined, DS_LIMIT_LINK_LISTEN: undefined, DS_LIMIT_LINK_PORT: undefined, DS_NOW: undefined };
beforeAll(() => { for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
afterAll(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

const servers: LinkServer[] = [], stores: Store[] = [], temps: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  cleanTemps();
  delete process.env.DS_LINK_BIND_ANY;
});

async function up(binds = "127.0.0.1") {
  const f = fixture(); stores.push(f.s);
  const full = addClient(f.s, "hermes"), ro = addClient(f.s, "phone", { readOnly: true });
  if (!full.ok || !ro.ok) throw new Error("addClient");
  const log: string[] = [];
  const srv = await startLinkServer({ root: f.root, store: f.s, binds, port: 0, log: (l) => log.push(l) });
  servers.push(srv);
  const host = binds.split(" ")[0];
  return { ...f, srv, log, token: full.token, roToken: ro.token, url: `http://${host}:${srv.port}` };
}

let n = 0;
const rpc = (method: string, params?: object) => ({ jsonrpc: "2.0", id: ++n, method, ...(params ? { params } : {}) });
const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${url}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

test("a listed client lists the tools and answers a question as via mcp:<name>; the log holds neither token nor answer", async () => {
  const { url, token, s, log } = await up();
  const init = await post(url, rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } }), auth(token));
  expect(init.status).toBe(200);
  expect(init.headers.get("content-type")).toContain("application/json");
  expect(init.headers.get("mcp-session-id")).toBeNull();
  expect((await init.json()).result.protocolVersion).toBe("2025-03-26");
  const list = await (await post(url, rpc("tools/list"), auth(token))).json();
  expect(list.result.tools.map((t: any) => t.name)).toEqual(["overview", "questions", "squad", "answer", "chat", "start_squad", "propose_squad", "ask", "asked"]);
  const answerText = "approved-zq7";
  const ans = await post(url, rpc("tools/call", { name: "answer", arguments: { project: "demo", squad: "sq", id: "plan-x", answer: answerText, since: SINCE } }), auth(token));
  expect(ans.status).toBe(200);
  const body = await ans.json();
  expect(body.result.isError).toBeFalsy();
  expect(s.db.query("SELECT answered_via FROM questions WHERE id = 'plan-x' ORDER BY seq DESC LIMIT 1").get()).toEqual({ answered_via: "mcp:hermes" });
  expect((s.db.query("SELECT last_used_at FROM mcp_clients WHERE name = 'hermes'").get() as Row).last_used_at).toBeGreaterThan(0);
  const all = log.join("\n");
  expect(all).toContain("mcp hermes tools/call answer 200");
  expect(all).not.toContain(token);
  expect(all).not.toContain(answerText);
});

test("401 without a token, with a wrong one and with a removed one", async () => {
  const { url, token, s } = await up();
  const none = await post(url, rpc("tools/list"));
  expect(none.status).toBe(401);
  expect(none.headers.get("www-authenticate")).toBe("Bearer");
  expect((await post(url, rpc("tools/list"), auth("dsm_" + "A".repeat(43)))).status).toBe(401);
  expect((await post(url, rpc("tools/list"), auth("not-a-token"))).status).toBe(401);
  expect((await post(url, rpc("tools/list"), auth(token))).status).toBe(200);
  expect(removeClient(s, "hermes").ok).toBe(true);
  expect((await post(url, rpc("tools/list"), auth(token))).status).toBe(401);
});

test("403 with an Origin header, 405 to GET and DELETE, 202 for a notification, 400 and 413 on bad bodies", async () => {
  const { url, token } = await up();
  expect((await post(url, rpc("ping"), { ...auth(token), origin: "http://evil.example" })).status).toBe(403);
  for (const method of ["GET", "DELETE"]) {
    const r = await fetch(`${url}/mcp`, { method, headers: auth(token) });
    expect(r.status).toBe(405);
  }
  const note = await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, auth(token));
  expect(note.status).toBe(202);
  expect(await note.text()).toBe("");
  const bad = await post(url, "{not json", auth(token));
  expect(bad.status).toBe(400);
  expect((await bad.json()).error.code).toBe(-32700);
  expect((await post(url, "x".repeat(200 * 1024), auth(token))).status).toBe(413);
});

test("a read-only client lists the read tools and cannot answer", async () => {
  const { url, roToken, s } = await up();
  const list = await (await post(url, rpc("tools/list"), auth(roToken))).json();
  expect(list.result.tools.map((t: any) => t.name)).toEqual(["overview", "questions", "squad", "asked"]);
  const ans = await (await post(url, rpc("tools/call", { name: "answer", arguments: { project: "demo", squad: "sq", id: "plan-x", answer: "approved" } }), auth(roToken))).json();
  expect(ans.result.isError).toBe(true);
  expect(s.db.query("SELECT answered_via FROM questions WHERE id = 'plan-x' ORDER BY seq DESC LIMIT 1").get()).toEqual({ answered_via: null });
});

test("403 on a listener bound off loopback/tailnet under DS_LINK_BIND_ANY; /link is untouched", async () => {
  process.env.DS_LINK_BIND_ANY = "1";
  const { url, token } = await up("127.0.0.2");
  expect((await post(url, rpc("tools/list"), auth(token))).status).toBe(403);
  expect((await fetch(`${url}/link`)).status).toBe(426);
});

test("a throwing tool answers 500 and the listener keeps serving /mcp, /link and /healthz", async () => {
  const { url, token, s } = await up();
  s.db.run("ALTER TABLE requests RENAME TO requests_gone"); // overview reads requests: the read throws
  const r = await post(url, rpc("tools/call", { name: "overview", arguments: {} }), auth(token));
  expect(r.status).toBe(500);
  expect((await r.json()).error.code).toBe(-32603);
  expect((await (await post(url, rpc("ping"), auth(token))).json()).result).toEqual({});
  expect((await fetch(`${url}/link`)).status).toBe(426);
  expect((await fetch(`${url}/healthz`)).status).toBe(200);
});

test("link_listen auto runs the listener while an MCP client is active", () => {
  const f = fixture(); stores.push(f.s);
  expect(linkWish(f.s, 100).want).toBe("stopped");
  expect(addClient(f.s, "hermes").ok).toBe(true);
  expect(linkWish(f.s, 101).want).toBe("running");
  process.env.DS_LIMIT_LINK_LISTEN = "off";
  try { expect(linkWish(f.s, 102).want).toBe("stopped"); } finally { delete process.env.DS_LIMIT_LINK_LISTEN; }
  expect(removeClient(f.s, "hermes").ok).toBe(true);
  expect(linkWish(f.s, 103).want).toBe("stopped");
});

test("codeStamp covers bin/link, bin/mcp and the board files the tools call", () => {
  const base = codeStamp(join(ROOT, "bin"));
  expect(base).toBeGreaterThan(0);
  const bin = mkdtempSync(join(tmpdir(), "zzmcpstamp-")); temps.push(bin);
  for (const p of ["link/server.ts", "mcp/tools.ts", "board/operator-writes.ts", "board/board-data.ts", "board/board-server.ts"]) cpSync(join(ROOT, "bin", p), join(bin, p));
  const old = new Date(Date.now() - 3600_000);
  for (const p of ["link/server.ts", "mcp/tools.ts", "board/operator-writes.ts", "board/board-data.ts", "board/board-server.ts"]) utimesSync(join(bin, p), old, old);
  const stamp = codeStamp(bin);
  utimesSync(join(bin, "board/board-server.ts"), new Date(), new Date());
  expect(codeStamp(bin)).toBe(stamp); // not watched
  for (const p of ["mcp/tools.ts", "board/operator-writes.ts", "board/board-data.ts"]) {
    const before = codeStamp(bin);
    const t = new Date(before + 60_000);
    utimesSync(join(bin, p), t, t);
    expect(codeStamp(bin)).toBeGreaterThan(before);
  }
});

test("the server script exits 75 after an MCP file changes", async () => {
  const tree = mkdtempSync(join(tmpdir(), "zzmcpcode-")); temps.push(tree);
  cpSync(join(ROOT, "bin"), join(tree, "bin"), { recursive: true });
  const state = mkdtempSync(join(tmpdir(), "zzmcpstate-")); temps.push(state);
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = probe.port; probe.stop(true);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DS_|ORCA_)/.test(k)) env[k] = v;
  const p = Bun.spawn([process.execPath, join(tree, "bin", "link", "server.ts"), "127.0.0.1", String(port)], { env: { ...env, DS_STATE_ROOT: state }, stdout: "pipe", stderr: "pipe" });
  try {
    let healthy = false;
    for (let i = 0; i < 200 && !healthy; i++) { try { healthy = (await fetch(`http://127.0.0.1:${port}/healthz`)).ok; } catch { await Bun.sleep(50); } }
    expect(healthy).toBe(true);
    const t = new Date(Date.now() + 60_000);
    utimesSync(join(tree, "bin", "mcp", "tools.ts"), t, t);
    const code = await Promise.race([p.exited, Bun.sleep(15_000).then(() => -1)]);
    expect(code).toBe(75);
  } finally { p.kill(); await p.exited; }
}, 30_000);
