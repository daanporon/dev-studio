// ds mcp — hermes-dev-studio-mcp U2 (KTD4): the MCP clients the operator allows (`mcp_clients`, bin/mcp/clients.ts).
// `client add <name> [--read-only]` puts a client on the list and prints its `dsm_…` token once (it is never
// stored, only its SHA-256); `client rotate <name>` prints a new one, `client list [--all] [--json]` shows the
// list without tokens, `client remove <name>` refuses its token from the next call and keeps the row.
// Without `client`, `ds mcp` is the stdio server, which a later change adds; until then it exits 2.
import { now, open } from "../loop/core/store.ts";
import { parse, print } from "../loop/core/cli.ts";
import { addClient, listClients, removeClient, rotateClient, type Client } from "../mcp/clients.ts";

export const help = "client add <name> [--read-only] | client rotate <name> | client list [--all] [--json] | client remove <name> — the MCP clients allowed to talk to dev-studio (mcp_clients); a token is printed once";

const USAGE = `usage: ds mcp client add <name> [--read-only]   (prints the client's token once; --read-only: the read tools only)
       ds mcp client rotate <name>                (a new token; the old one stops working)
       ds mcp client list [--all] [--json]        (--all: removed clients too; never a token)
       ds mcp client remove <name>                (its token is refused from the next call)`;

const ago = (t: number | null, at: number) => (t === null ? "never used" : `used ${Math.max(0, at - t)}s ago`);
function line(c: Client, at = now()): string {
  return [c.name.padEnd(20), (c.read_only ? "read-only" : "full").padEnd(9), c.removed_at === null ? ago(c.last_used_at, at) : "removed"].join("  ");
}

export async function run(args: string[]): Promise<number> {
  if (args[0] === "--help" || args[0] === "-h") { console.log(USAGE); return 0; }
  if (args[0] !== "client") { console.error("ds mcp: stdio server: not built yet"); return 2; }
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
