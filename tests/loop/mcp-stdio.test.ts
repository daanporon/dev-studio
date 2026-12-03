// mcp-stdio.test.ts — hermes-dev-studio-mcp U3: `bin/ds mcp --client <name>` as a real stdio MCP server on a temp
// DS_STATE_ROOT (tests/loop/mcp-fixture.ts). Newline-delimited JSON-RPC in, one JSON line per request out and
// nothing else on stdout; the client's row is checked on every message, so a removal mid-session is refused at once.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Row, Store } from "../../bin/loop/core/store.ts";
import { addClient, removeClient } from "../../bin/mcp/clients.ts";
import { SECRET, SINCE, cleanTemps, fixture } from "./mcp-fixture.ts";

const DS = join(import.meta.dir, "..", "..", "bin", "ds");
const stores: Store[] = [];
const procs: { kill(): void }[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) { try { p.kill(); } catch { /* gone */ } }
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  cleanTemps();
});

function fx(clients: [string, boolean][] = [["hermes", false]]) {
  const f = fixture(); stores.push(f.s);
  for (const [name, readOnly] of clients) { const r = addClient(f.s, name, { readOnly }); if (!r.ok) throw new Error(r.why); }
  return f;
}
function env(root: string): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DS_|ORCA_)/.test(k)) e[k] = v;
  return { ...e, DS_STATE_ROOT: root };
}

// Every line in at once, stdin closed: the replies, stdout and stderr.
async function run(root: string, client: string, lines: (string | object)[]) {
  const p = Bun.spawn([DS, "mcp", "--client", client], { env: env(root), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  procs.push(p);
  for (const l of lines) p.stdin.write((typeof l === "string" ? l : JSON.stringify(l)) + "\n");
  p.stdin.end();
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err, replies: out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) };
}

// One request at a time, waiting for each reply.
function session(root: string, client: string) {
  const p = Bun.spawn([DS, "mcp", "--client", client], { env: env(root), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  procs.push(p);
  const reader = p.stdout.getReader();
  let buf = "";
  const next = async (): Promise<any> => {
    for (;;) {
      const i = buf.indexOf("\n");
      if (i >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); return JSON.parse(l); }
      const { value, done } = await reader.read();
      if (done) throw new Error("stdout closed");
      buf += new TextDecoder().decode(value);
    }
  };
  return {
    async ask(msg: object) { p.stdin.write(JSON.stringify(msg) + "\n"); await p.stdin.flush(); return next(); },
    async close() { p.stdin.end(); return p.exited; },
  };
}

let n = 0;
const rpc = (method: string, params?: object) => ({ jsonrpc: "2.0", id: ++n, method, ...(params ? { params } : {}) });
const tool = (name: string, args: object = {}) => rpc("tools/call", { name, arguments: args });
const req = (s: Store, id: number) => s.db.query("SELECT * FROM requests WHERE id = ?").get(id) as Row;

test("a full client: initialize, list nine tools, read, answer, chat and start a squad", async () => {
  const { root, s } = fx();
  const r = await run(root, "hermes", [
    rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "hermes", version: "0" } }),
    { jsonrpc: "2.0", method: "notifications/initialized" },
    rpc("tools/list"),
    tool("overview"),
    tool("questions", { project: "demo" }),
    tool("squad", { project: "demo", squad: "sq" }),
    tool("answer", { project: "demo", squad: "sq", id: "plan-x", answer: "approved", since: SINCE }),
    tool("chat", { project: "demo", squad: "sq", role: "lead", text: "how is it going?" }),
    tool("start_squad", { project: "demo", text: "build the other thing" }),
    tool("overview", { project: "demo" }),
    tool("start_squad", { project: "demo", text: "an lfg one", autonomy: "lfg" }),
    tool("answer", { project: "demo", squad: "sq", id: "perm-1", answer: "Yes" }),
  ]);
  expect(r.code).toBe(0);
  // Nothing but JSON-RPC on stdout: one reply per request, the notification none.
  expect(r.out.split("\n").filter(Boolean).every((l) => JSON.parse(l).jsonrpc === "2.0")).toBe(true);
  const [init, list, ov, qs, sq, ans, chat, start, ov2, lfg, perm] = r.replies;
  expect(r.replies).toHaveLength(11);
  expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "dev-studio" } });
  expect(list.result.tools.map((t: any) => t.name)).toEqual(["overview", "questions", "squad", "answer", "chat", "start_squad", "propose_squad", "ask", "asked"]);
  expect(ov.result.structuredContent.questions_open).toBe(2);
  const q = qs.result.structuredContent.questions;
  expect(q.find((x: any) => x.id === "perm-1").answerable).toBe(false);
  expect(JSON.stringify(q)).not.toContain(SECRET);
  expect(sq.result.structuredContent.messages[0].body).not.toContain(SECRET);
  expect(sq.result.content[0].text).not.toContain(SECRET);
  expect(req(s, ans.result.structuredContent.request)).toMatchObject({ kind: "answer", requested_by: "mcp:hermes" });
  expect(s.db.query("SELECT answered_via FROM questions WHERE id = 'plan-x' ORDER BY seq DESC LIMIT 1").get()).toEqual({ answered_via: "mcp:hermes" });
  expect(req(s, chat.result.structuredContent.request)).toMatchObject({ kind: "chat", squad: "sq", requested_by: "mcp:hermes" });
  const startRow = req(s, start.result.structuredContent.request);
  expect(startRow).toMatchObject({ kind: "squad-start", project: "demo", requested_by: "mcp:hermes" });
  expect(JSON.parse(String(startRow.payload))).toMatchObject({ by: "mcp:hermes" });
  expect(ov2.result.structuredContent.projects[0].starting).toEqual([{ request: Number(startRow.id), slug: "naming", by: "mcp:hermes", since: expect.any(Number) }]);
  expect(lfg.result).toMatchObject({ isError: true });
  expect(perm.result).toMatchObject({ isError: true });
  // The log is on stderr, with the method and tool but never the operator's text.
  expect(r.err).toContain("tools/call answer ok");
  expect(r.err).not.toContain("how is it going");
  expect(r.err).not.toContain("approved");
});

test("version negotiation: both known versions, else the newest", async () => {
  const { root } = fx();
  const r = await run(root, "hermes", ["2025-06-18", "2025-03-26", "2024-11-05"].map((v) => rpc("initialize", { protocolVersion: v })));
  expect(r.replies.map((x) => x.result.protocolVersion)).toEqual(["2025-06-18", "2025-03-26", "2025-06-18"]);
});

test("JSON-RPC errors: -32700, -32600, -32601, -32602", async () => {
  const { root } = fx();
  const r = await run(root, "hermes", ["{not json", { jsonrpc: "1.0", id: 1, method: "ping" }, rpc("resources/list"),
    tool("nope"), tool("squad", { project: "demo" }), rpc("ping")]);
  expect(r.replies.map((x) => x.error?.code ?? "ok")).toEqual([-32700, -32600, -32601, -32602, -32602, "ok"]);
});

test("an unexpected error is -32603 and the server keeps serving", async () => {
  const { root } = fx();
  // overview reads the requests table directly (the open squad-starts): with it gone the read throws.
  const s = stores[0];
  s.db.run("ALTER TABLE requests RENAME TO requests_gone");
  const r = await run(root, "hermes", [tool("overview"), rpc("ping")]);
  expect(r.replies[0].error).toEqual({ code: -32603, message: "internal error" });
  expect(r.replies[1].result).toEqual({});
  expect(r.err).toContain("internal error");
});

test("a read-only client lists four tools and is refused answer and start_squad", async () => {
  const { root, s } = fx([["phone", true]]);
  const r = await run(root, "phone", [rpc("tools/list"), tool("answer", { project: "demo", squad: "sq", id: "plan-x", answer: "approved" }),
    tool("start_squad", { project: "demo", text: "x" }), tool("questions")]);
  expect(r.replies[0].result.tools.map((t: any) => t.name)).toEqual(["overview", "questions", "squad", "asked"]);
  expect(r.replies[1].result).toMatchObject({ isError: true, content: [{ text: "this client is read-only: it can't answer, chat, ask, or start or propose a squad" }] });
  expect(r.replies[2].result).toMatchObject({ isError: true });
  expect(r.replies[3].result.isError).toBeUndefined();
  expect(s.db.query("SELECT COUNT(*) AS n FROM requests").get()).toEqual({ n: 0 });
});

test("an unknown or removed client is refused at start", async () => {
  const { root, s } = fx([["hermes", false], ["old", false]]);
  removeClient(s, "old");
  for (const name of ["nobody", "old"]) {
    const r = await run(root, name, [rpc("ping")]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain(`client ${name} is not on the list`);
  }
  expect((await run(root, "Bad Name", [])).code).toBe(2);
});

test("a client removed mid-session is refused on its next call", async () => {
  const { root, s } = fx();
  const c = session(root, "hermes");
  expect((await c.ask(rpc("tools/list"))).result.tools).toHaveLength(9);
  removeClient(s, "hermes");
  const r = await c.ask(rpc("tools/list"));
  expect(r.error).toMatchObject({ code: -32001, message: "client hermes is not on the list (removed?)" });
  expect(await c.close()).toBe(0);
});
