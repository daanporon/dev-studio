// ds mcp — hermes-dev-studio-mcp U2 (KTD4): the MCP clients the operator allows (`mcp_clients`, bin/mcp/clients.ts).
// `client add <name> [--read-only]` puts a client on the list and prints its `dsm_…` token once (it is never
// stored, only its SHA-256); `client rotate <name>` prints a new one, `client list [--all] [--json]` shows the
// list without tokens, `client remove <name>` refuses its token from the next call and keeps the row.
// `ds mcp --client <name>` is the stdio server (U3, KTD5): newline-delimited JSON-RPC on stdin, one reply line per
// request on stdout, logs on stderr only. The client's row is looked up on every message, so a removed client is
// refused on its next call and its read_only applies at once; no token is needed, the process runs as the operator.
import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
import { dbPath, now, open, stateRoot, type Store } from "../loop/core/store.ts";
import { squadRoleHere } from "../loop/messages/messages.ts";
import { parse, print } from "../loop/core/cli.ts";
import { addClient, clientByName, listClients, nameProblem, removeClient, rotateClient, touch, type Client } from "../mcp/clients.ts";
import { PARSE_ERROR, errorReply, handle, type Reply } from "../mcp/protocol.ts";

export const help = "--client <name> (the stdio MCP server) | client add <name> [--read-only] | client rotate <name> | client list [--all] [--json] | client remove <name> — the MCP server and the clients allowed to talk to dev-studio (mcp_clients); a token is printed once";

const USAGE = `usage: ds mcp --client <name>                     (the stdio MCP server for a client on the list; docs/USAGE.md, "Connect an MCP client")
       ds mcp client add <name> [--read-only]   (prints the client's token once; --read-only: the read tools only)
       ds mcp client rotate <name>                (a new token; the old one stops working)
       ds mcp client list [--all] [--json]        (--all: removed clients too; never a token)
       ds mcp client remove <name>                (its token is refused from the next call)`;

const ago = (t: number | null, at: number) => (t === null ? "never used" : `used ${Math.max(0, at - t)}s ago`);
function line(c: Client, at = now()): string {
  return [c.name.padEnd(20), (c.read_only ? "read-only" : "full").padEnd(9), c.removed_at === null ? ago(c.last_used_at, at) : "removed"].join("  ");
}

export async function run(args: string[]): Promise<number> {
  if (args[0] === "--help" || args[0] === "-h") { console.log(USAGE); return 0; }
  if (args[0] !== "client") return serve(args);
  const usage = (why: string) => { console.error(`ds mcp: ${why}\n${USAGE}`); return 2; };
  let p: ReturnType<typeof parse>;
  try { p = parse(args.slice(1), [], ["read-only", "json", "all"]); } catch (e) { return usage((e as Error).message); }
  const { pos, flag } = p;
  const verb = pos[0];
  if (verb === "list") {
    if (pos.length !== 1 || flag.has("read-only")) return usage("list takes only --all and --json");
    const s = open();
    try {
      const rows = listClients(s, { all: flag.has("all") });
      if (flag.has("json")) { print(rows); return 0; }
      if (!rows.length) { console.log("no MCP clients (add one with `ds mcp client add <name>`)"); return 0; }
      for (const c of rows) console.log(line(c));
      return 0;
    } finally { s.close(); }
  }
  if (verb !== "add" && verb !== "rotate" && verb !== "remove")
    return usage(verb ? `unknown subcommand 'client ${verb}'` : "name one of add, rotate, list, remove");
  if (pos.length !== 2) return usage(`${verb} takes one client name`);
  if (flag.has("json") || flag.has("all")) return usage(`${verb} takes no --all or --json`);
  if (verb !== "add" && flag.has("read-only")) return usage("--read-only is for add");
  const by = process.env.DS_WHO || "ds";
  const name = pos[1];
  const s = open();
  try {
    if (verb !== "remove" && refused(s, `client ${verb}`)) return 1;
    if (verb === "remove") {
      const r = removeClient(s, name, { by });
      if (!r.ok) { console.error(`ds mcp: ${r.why}`); return 1; }
      console.log(`client ${name} removed: its token is refused from the next call`);
      return 0;
    }
    const r = verb === "add" ? addClient(s, name, { readOnly: flag.has("read-only"), by }) : rotateClient(s, name, { by });
    if (!r.ok) { console.error(`ds mcp: ${r.why}`); return 1; }
    console.log(`${verb === "add" ? `client ${name} added (${r.client.read_only ? "read-only" : "full"})` : `client ${name}: new token, the old one stops working`}. `
      + "Its token, shown only this once (dev-studio keeps only its hash):");
    console.log(r.token);
    return 0;
  } finally { s.close(); }
}

// --- the stdio server ---------------------------------------------------------------------------------------
/** Not on the list (or removed): the JSON-RPC error a request gets. */
// feedback-fixes-plan U1: an MCP client answers for the operator (an Approve on the loop's PR question releases a unit
// marked for a person's approval), so a squad role neither serves one nor adds or rotates a client's token. The
// operator and the Studio still may (messages.ts squadRoleHere).
function refused(s: Store, what: string): boolean {
  const role = squadRoleHere(s);
  if (role) console.error(`ds mcp: ${what} refused — ${role} is a squad role; an MCP client is the operator's, never a squad role's`);
  return !!role;
}

export const NOT_LISTED = -32001;

type Who = { name: string; read_only: boolean } | null;
// The client's active row, read on every message; touch() records the call (at most once a minute).
function lookUp(name: string, root: string): Who {
  if (!existsSync(dbPath(root))) return null;
  const s = open(root);
  try {
    const c = clientByName(s, name);
    if (c) touch(s, name);
    return c ? { name: c.name, read_only: c.read_only } : null;
  } finally { s.close(); }
}

async function serve(args: string[]): Promise<number> {
  let p: ReturnType<typeof parse>;
  const usage = (why: string) => { console.error(`ds mcp: ${why}\n${USAGE}`); return 2; };
  try { p = parse(args, ["client"], []); } catch (e) { return usage((e as Error).message); }
  const name = p.opt.client;
  if (p.pos.length || !name) return usage("name the client: ds mcp --client <name>");
  const bad = nameProblem(name);
  if (bad) return usage(bad);
  const root = stateRoot();
  if (existsSync(dbPath(root))) {
    const s = open(root);
    try { if (refused(s, "--client")) return 1; } finally { s.close(); }
  }
  const listed = (() => { try { return lookUp(name, root); } catch (e) { console.error(`ds mcp: loop.db: ${e}`); return null; } })();
  if (!listed) {
    console.error(`ds mcp: client ${name} is not on the list (ds mcp client add ${name})`);
    return 1;
  }
  // stdout carries only JSON-RPC: anything an imported module prints goes to stderr.
  const out = process.stdout;
  console.log = console.info = console.debug = console.error;
  const log = (line: string) => process.stderr.write(`ds mcp ${name}: ${line}\n`);
  log(`serving${listed.read_only ? " (read-only)" : ""}`);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line) continue;
    let msg: any, parsed = true;
    try { msg = JSON.parse(line); } catch { parsed = false; }
    let who: Who = null;
    try { who = lookUp(name, root); } catch (e) { log(`loop.db: ${e}`); }
    let reply: Reply | null;
    if (!parsed) reply = errorReply(null, PARSE_ERROR, "parse error: not JSON");
    else if (!who) {
      // A removed client: its requests are refused, its notifications dropped.
      const isRequest = !!msg && typeof msg === "object" && "id" in msg;
      const id = typeof msg?.id === "string" || typeof msg?.id === "number" ? msg.id : null;
      reply = isRequest ? errorReply(id, NOT_LISTED, `client ${name} is not on the list (removed?)`) : null;
    } else {
      const t0 = Date.now();
      reply = handle(msg, { via: `mcp:${who.name}`, readOnly: who.read_only, onUnexpected: (e) => log(`internal error: ${(e as Error)?.stack ?? e}`) });
      // The method and tool only: never the arguments (an answer or a message is the operator's text).
      const what = `${String(msg?.method ?? "?")}${msg?.method === "tools/call" ? ` ${String(msg?.params?.name ?? "?")}` : ""}`;
      const status = reply?.error ? `error ${reply.error.code}` : (reply?.result as any)?.isError ? "refused" : "ok";
      if (reply) log(`${what} ${status} ${Date.now() - t0}ms`);
    }
    if (reply) out.write(JSON.stringify(reply) + "\n");
  }
  return 0;
}
