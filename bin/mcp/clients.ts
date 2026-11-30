// clients.ts — hermes-dev-studio-mcp U2 (KTD2, KTD4): the MCP clients the operator allows, in `mcp_clients`
// (migration 0069). Each client has a name and a token; only the token's SHA-256 is stored, so the token is
// shown once (`ds mcp client add` / `rotate`) and can never be read back.
//   addClient      a new active row; an active row with that name is refused. A removed row of that name stays.
//   rotateClient   a new token for an active row (the old one stops at once)
//   removeClient   sets removed_at: the token is refused from the next call; the row stays as the record
//   listClients    active rows (all rows with `all`), never the hash
//   clientByName   the active row of a name (the stdio server checks it on every call)
//   verifyToken    the active client a bearer token belongs to, else null (the /mcp route)
//   anyActiveClient  whether any row is active (link_listen auto)
//   touch          last_used_at, written at most once a minute per client
import { createHash, randomBytes } from "node:crypto";
import { now, type Store } from "../loop/core/store.ts";

export const TOKEN_PREFIX = "dsm_";
/** `dsm_` + 32 random bytes in base64url (43 characters); redact.ts knows the same shape. */
export const TOKEN_RE = /^dsm_[A-Za-z0-9_-]{43}$/;
export const NAME_RE = /^[a-z0-9-]{1,40}$/;
export const TOUCH_EVERY_S = 60;

export type Client = { id: number; name: string; read_only: boolean; created_at: number; removed_at: number | null; last_used_at: number | null };
export type Result<T> = ({ ok: true } & T) | { ok: false; why: string };

const COLS = "id, name, read_only, created_at, removed_at, last_used_at";

/** Null when `name` is a valid client name, else why not. */
export function nameProblem(name: unknown): string | null {
  return typeof name === "string" && NAME_RE.test(name) ? null : "a client name is 1-40 lowercase letters, digits and '-'";
}

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
const newToken = (): string => TOKEN_PREFIX + randomBytes(32).toString("base64url");

function client(r: Record<string, unknown> | null): Client | null {
  if (!r) return null;
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return { id: Number(r.id), name: String(r.name), read_only: Number(r.read_only) === 1, created_at: Number(r.created_at), removed_at: n(r.removed_at), last_used_at: n(r.last_used_at) };
}

/** The active row of `name`, or null. */
export function clientByName(s: Store, name: string): Client | null {
  return client(s.db.query(`SELECT ${COLS} FROM mcp_clients WHERE name = ? AND removed_at IS NULL`).get(name) as Record<string, unknown> | null);
}

export function addClient(s: Store, name: string, opts: { readOnly?: boolean; by?: string } = {}, at = now()): Result<{ client: Client; token: string }> {
  const bad = nameProblem(name);
  if (bad) return { ok: false, why: bad };
  const by = opts.by ?? "ds";
  const read_only = opts.readOnly ? 1 : 0;
  return s.tx(() => {
    if (clientByName(s, name)) return { ok: false as const, why: `client ${name} is already on the list (rotate its token, or remove it first)` };
    const token = newToken();
    s.db.run("INSERT INTO mcp_clients (name, token_hash, read_only, created_at) VALUES (?, ?, ?, ?)", [name, hashToken(token), read_only, at]);
    s.fact("mcp_client_added", [], { payload: { name, read_only, by } });
    return { ok: true as const, client: clientByName(s, name)!, token };
  });
}

export function rotateClient(s: Store, name: string, opts: { by?: string } = {}): Result<{ client: Client; token: string }> {
  const by = opts.by ?? "ds";
  return s.tx(() => {
    const c = clientByName(s, name);
    if (!c) return { ok: false as const, why: `no client ${name}` };
    const token = newToken();
    s.db.run("UPDATE mcp_clients SET token_hash = ? WHERE id = ?", [hashToken(token), c.id]);
    s.fact("mcp_client_rotated", [], { payload: { name, by } });
    return { ok: true as const, client: c, token };
  });
}

export function removeClient(s: Store, name: string, opts: { by?: string } = {}, at = now()): Result<{ client: Client }> {
  const by = opts.by ?? "ds";
  return s.tx(() => {
    const c = clientByName(s, name);
    if (!c) return { ok: false as const, why: `no client ${name}` };
    s.db.run("UPDATE mcp_clients SET removed_at = ? WHERE id = ?", [at, c.id]);
    s.fact("mcp_client_removed", [], { payload: { name, by } });
    return { ok: true as const, client: { ...c, removed_at: at } };
  });
}

/** The active clients by name; with `all`, removed rows too (newest first within a name). Never the hash. */
export function listClients(s: Store, opts: { all?: boolean } = {}): Client[] {
  const where = opts.all ? "" : "WHERE removed_at IS NULL";
  return (s.db.query(`SELECT ${COLS} FROM mcp_clients ${where} ORDER BY name, id DESC`).all() as Record<string, unknown>[]).map((r) => client(r)!);
}

/** The active client `token` belongs to, or null. No cache: a removed or rotated token fails on its next call. */
export function verifyToken(s: Store, token: unknown): { name: string; read_only: boolean } | null {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const c = client(s.db.query(`SELECT ${COLS} FROM mcp_clients WHERE token_hash = ? AND removed_at IS NULL`).get(hashToken(token)) as Record<string, unknown> | null);
  return c ? { name: c.name, read_only: c.read_only } : null;
}

/** True when any client is active (the link listener's `auto` runs for it, bin/loop/fulfil/link.ts). */
export function anyActiveClient(s: Store): boolean {
  return !!s.db.query("SELECT 1 FROM mcp_clients WHERE removed_at IS NULL LIMIT 1").get();
}

/** Records a call by the active client `name`, at most once every TOUCH_EVERY_S. True when it wrote. */
export function touch(s: Store, name: string, at = now()): boolean {
  const r = s.db.run("UPDATE mcp_clients SET last_used_at = ? WHERE name = ? AND removed_at IS NULL AND (last_used_at IS NULL OR last_used_at <= ?)",
    [at, name, at - TOUCH_EVERY_S]);
  return r.changes > 0;
}
