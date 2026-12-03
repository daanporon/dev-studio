// protocol.ts — hermes-dev-studio-mcp U3 (KTD5): the MCP server's JSON-RPC 2.0, hand-written and transport-agnostic.
// `handle(msg, ctx)` takes one parsed message and returns its reply, or null for a notification. The stdio front
// (bin/commands/mcp.ts) and the HTTP route (bin/link/server.ts, a later change) both call it.
//   initialize                 answers with the client's protocol version when it is one of VERSIONS, else the newest
//   notifications/initialized  and every other notification: no reply
//   ping                       {}
//   tools/list                 the tools this client may call (a read-only client gets the read tools only)
//   tools/call                 runs one tool (bin/mcp/tools.ts); a refusal is a result with isError, not an error
// Errors: -32700 parse, -32600 invalid request, -32601 unknown method, -32602 bad params (unknown tool, arguments
// that do not match the tool's input schema), -32603 an unexpected throw. Batches (JSON arrays) are invalid: the
// 2025-06-18 revision dropped them.
import { callTool, listTools, toolByName, type ToolCtx } from "./tools.ts";

export const VERSIONS = ["2025-06-18", "2025-03-26"] as const;
export const SERVER_INFO = { name: "dev-studio", version: "1" };
export const PARSE_ERROR = -32700, INVALID_REQUEST = -32600, METHOD_NOT_FOUND = -32601, INVALID_PARAMS = -32602, INTERNAL_ERROR = -32603;

export type Id = string | number | null;
export type Reply = { jsonrpc: "2.0"; id: Id; result?: unknown; error?: { code: number; message: string } };
export type Ctx = ToolCtx & {
  /** Called when a tools/call throws something that is not a refusal: the stdio front logs it, HTTP answers 500. */
  onUnexpected?: (e: unknown) => void;
};

export const errorReply = (id: Id, code: number, message: string): Reply => ({ jsonrpc: "2.0", id, error: { code, message } });
const ok = (id: Id, result: unknown): Reply => ({ jsonrpc: "2.0", id, result });

const isId = (v: unknown): v is string | number => typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

export function handle(msg: unknown, ctx: Ctx): Reply | null {
  if (!msg || typeof msg !== "object" || Array.isArray(msg))
    return errorReply(null, INVALID_REQUEST, Array.isArray(msg) ? "invalid request: batches are not supported" : "invalid request: not a JSON-RPC object");
  const m = msg as Record<string, unknown>;
  const hasId = "id" in m;
  // A reply from the client (to a request we never send) is dropped, like a notification.
  if (!("method" in m) && hasId && ("result" in m || "error" in m)) return null;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string" || (hasId && !isId(m.id)))
    return errorReply(hasId && isId(m.id) ? m.id : null, INVALID_REQUEST, "invalid request: need jsonrpc \"2.0\", a method and a string or number id");
  if (!hasId) return null; // a notification: notifications/initialized, notifications/cancelled, … need no reply
  const id = m.id as string | number;
  const params = m.params;
  if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params)))
    return errorReply(id, INVALID_PARAMS, "params must be an object");
  const p = (params ?? {}) as Record<string, unknown>;
  switch (m.method) {
    case "initialize": {
      const asked = p.protocolVersion;
      const version = typeof asked === "string" && (VERSIONS as readonly string[]).includes(asked) ? asked : VERSIONS[0];
      return ok(id, {
        protocolVersion: version, capabilities: { tools: {} }, serverInfo: SERVER_INFO,
        instructions: "dev-studio: the operator's squads of coding agents. Read with overview, questions and squad. "
          + "answer, chat and start_squad act as the operator: relay only what the operator told you in their own words. "
          + "propose_squad files your own suggestion, which waits on the board for the operator: nothing starts until they press Start.",
      });
    }
    case "ping": return ok(id, {});
    case "tools/list": return ok(id, { tools: listTools(ctx.readOnly) });
    case "tools/call": {
      const name = p.name;
      if (typeof name !== "string" || !toolByName(name)) return errorReply(id, INVALID_PARAMS, `unknown tool ${typeof name === "string" ? name : "(no name)"}`);
      const args = p.arguments ?? {};
      if (!args || typeof args !== "object" || Array.isArray(args)) return errorReply(id, INVALID_PARAMS, "arguments must be an object");
      const bad = argsProblem(name, args as Record<string, unknown>);
      if (bad) return errorReply(id, INVALID_PARAMS, bad);
      try { return ok(id, callTool(name, args as Record<string, unknown>, ctx)); } catch (e) {
        ctx.onUnexpected?.(e);
        return errorReply(id, INTERNAL_ERROR, "internal error");
      }
    }
    default: return errorReply(id, METHOD_NOT_FOUND, `method not found: ${m.method}`);
  }
}

// The arguments against the tool's input schema: required properties present, each known property of its type,
// nothing unknown. Values (a project that does not exist, an answer too long) are the tool's to refuse.
function argsProblem(name: string, args: Record<string, unknown>): string | null {
  const schema = toolByName(name)!.inputSchema;
  for (const k of schema.required ?? []) if (args[k] === undefined || args[k] === null) return `${name}: missing ${k}`;
  for (const [k, v] of Object.entries(args)) {
    const prop = schema.properties[k];
    if (!prop) return `${name}: unknown argument ${k}`;
    if (v === undefined || v === null) continue;
    const types = Array.isArray(prop.type) ? prop.type : [prop.type];
    if (!types.some((t) => (t === "number" ? typeof v === "number" && Number.isFinite(v) : typeof v === t))) return `${name}: ${k} must be ${types.join(" or ")}`;
  }
  return null;
}
