// http.ts — hermes-dev-studio-mcp U4 (KTD3, KTD6): the MCP server over Streamable HTTP, stateless. The link server
// (bin/link/server.ts) routes `/mcp` on its network listener here; the JSON-RPC itself is protocol.ts, as over stdio.
//   bind     403 on a listener whose address is not loopback or this host's tailnet address, even under
//            DS_LINK_BIND_ANY: that opt-out widens only `/link`, whose frames are sealed; `/mcp` is plain HTTP with a
//            reusable token
//   Origin   403 on any request that carries one (a browser; this blocks DNS rebinding). Native clients send none.
//   method   POST only; GET and DELETE (and anything else) get 405. No Mcp-Session-Id: every POST stands alone.
//   token    `Authorization: Bearer dsm_…` picks the active `mcp_clients` row (verifyToken, no cache); none or a
//            wrong or removed one gets 401 with `WWW-Authenticate: Bearer`. The row's read_only applies.
//   body     one JSON-RPC message of at most MAX_BODY bytes (413 above); not JSON gets 400 with a -32700 reply.
//   reply    application/json with the reply; a notification (or a client's reply) gets 202 with no body. A tool
//            that throws something other than a refusal gets 500 with a -32603 reply; so does any other throw.
// The log line names the client, method, tool, status and time: never the token, the arguments or the reply.
import { MAX_BODY } from "../board/operator-writes.ts";
import type { Store } from "../loop/core/store.ts";
import { touch, verifyToken } from "./clients.ts";
import { errorReply, handle, INTERNAL_ERROR, PARSE_ERROR, type Reply } from "./protocol.ts";

export type McpRouteCtx = {
  store: Store;
  /** The state root the tools read and write (each call opens loop.db there). */
  root: string;
  /** True when the listener that took the request is bound to loopback or the tailnet address (strict, no opt-out). */
  strict: boolean;
  log: (line: string) => void;
};

const text = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } });
const rpc = (status: number, reply: Reply) => Response.json(reply, { status });

/** The bearer token of a request, or null. */
export function bearer(req: Request): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get("authorization") ?? "");
  return m ? m[1] : null;
}

/** Answers one request to `/mcp`. Never throws: an unexpected error is a 500. */
export async function mcpRoute(req: Request, ctx: McpRouteCtx): Promise<Response> {
  const t0 = Date.now();
  let who = "-", what = "-";
  const done = (r: Response, status = String(r.status)) => { ctx.log(`mcp ${who} ${what} ${status} ${Date.now() - t0}ms`); return r; };
  try {
    if (!ctx.strict) return done(text(403, "/mcp answers on a loopback or tailnet listener only\n"));
    if (req.headers.has("origin")) return done(text(403, "/mcp refuses browser requests (an Origin header)\n"));
    if (req.method !== "POST") return done(text(405, "POST one JSON-RPC message to /mcp\n", { allow: "POST" }));
    const client = verifyToken(ctx.store, bearer(req));
    if (!client) return done(text(401, "an MCP client token is required (ds mcp client add <name>)\n", { "www-authenticate": "Bearer" }));
    who = client.name;
    try { touch(ctx.store, client.name); } catch (e) { ctx.log(`mcp ${who}: last_used_at: ${(e as Error).message}`); }
    const declared = Number(req.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY) return done(text(413, `the body is over ${MAX_BODY} bytes\n`));
    const raw = await req.arrayBuffer();
    if (raw.byteLength > MAX_BODY) return done(text(413, `the body is over ${MAX_BODY} bytes\n`));
    let msg: any;
    try { msg = JSON.parse(new TextDecoder().decode(raw)); } catch { return done(rpc(400, errorReply(null, PARSE_ERROR, "parse error: not JSON")), "400 parse"); }
    what = `${String(msg?.method ?? "?")}${msg?.method === "tools/call" ? ` ${String(msg?.params?.name ?? "?")}` : ""}`;
    let unexpected = false;
    const reply = handle(msg, {
      via: `mcp:${client.name}`, readOnly: client.read_only, root: ctx.root,
      onUnexpected: (e) => { unexpected = true; ctx.log(`mcp ${who} ${what}: internal error: ${(e as Error)?.stack ?? e}`); },
    });
    if (!reply) return done(new Response(null, { status: 202 }));
    if (unexpected) return done(rpc(500, reply));
    const status = reply.error ? `200 error ${reply.error.code}` : (reply.result as any)?.isError ? "200 refused" : "200";
    return done(rpc(200, reply), status);
  } catch (e) {
    ctx.log(`mcp ${who} ${what}: internal error: ${(e as Error)?.stack ?? e}`);
    return done(rpc(500, errorReply(null, INTERNAL_ERROR, "internal error")));
  }
}
