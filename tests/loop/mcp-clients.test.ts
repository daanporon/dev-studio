// mcp-clients.test.ts — hermes-dev-studio-mcp U2 (KTD4): the MCP client list. `ds mcp client add` prints a
// `dsm_…` token once and stores only its SHA-256; `list` never shows a token; `verifyToken` accepts that token
// and nothing else; `remove` makes it refuse the token and keeps the row, and a re-add makes a new row;
// `rotate` swaps the token; read_only is carried; redact() hides a token.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { redact, REDACTED } from "../../bin/loop/core/redact.ts";
import {
  addClient, clientByName, hashToken, listClients, nameProblem, removeClient, rotateClient, TOKEN_RE, touch, TOUCH_EVERY_S, verifyToken,
} from "../../bin/mcp/clients.ts";

const DS = join(import.meta.dir, "..", "..", "bin", "ds");
const T0 = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function temp(): string { const d = mkdtempSync(join(tmpdir(), "zzmcp-")); temps.push(d); return d; }
function store(root = temp()): Store { const s = open(root); stores.push(s); return s; }
const rows = (s: Store): Row[] => s.db.query("SELECT * FROM mcp_clients ORDER BY id").all() as Row[];
const events = (s: Store, kind: string): Row[] => s.db.query("SELECT * FROM events WHERE kind = ? ORDER BY id").all(kind) as Row[];
const token = (r: ReturnType<typeof addClient>): string => { if (!r.ok) throw new Error(r.why); return r.token; };

function ds(root: string, ...args: string[]): { code: number; out: string; err: string } {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DS_MEMBER|DS_WT|DS_GEN|DS_NOW|DS_WHO)$/.test(k)) env[k] = v;
  const r = Bun.spawnSync([DS, "mcp", ...args], { env: { ...env, DS_STATE_ROOT: root }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
}

describe("mcp clients: the list and its tokens", () => {
  test("add prints a dsm_ token once and stores only its hash", () => {
    const s = store();
    const t = token(addClient(s, "phone", { by: "op" }, T0));
    expect(t).toMatch(TOKEN_RE);
    expect(t.length).toBe(47);
    const [r] = rows(s);
    expect(r).toMatchObject({ name: "phone", token_hash: hashToken(t), read_only: 0, created_at: T0, removed_at: null, last_used_at: null });
    expect(JSON.stringify(rows(s))).not.toContain(t);
    expect(JSON.stringify(s.db.query("SELECT * FROM events").all())).not.toContain(t);
    expect(events(s, "mcp_client_added").map((e) => JSON.parse(String(e.payload)))).toEqual([{ name: "phone", read_only: 0, by: "op" }]);
  });

  test("verifyToken accepts that token and nothing else; read_only is carried", () => {
    const s = store();
    const full = token(addClient(s, "phone", {}, T0));
    const ro = token(addClient(s, "hermes", { readOnly: true }, T0));
    expect(verifyToken(s, full)).toEqual({ name: "phone", read_only: false });
    expect(verifyToken(s, ro)).toEqual({ name: "hermes", read_only: true });
    const other = "dsm_" + "A".repeat(43);
    for (const bad of [other, full.slice(0, -1), full + "x", full.replace("dsm_", "dsx_"), "", null, undefined, 42, hashToken(full)])
      expect(verifyToken(s, bad)).toBeNull();
    expect(clientByName(s, "hermes")?.read_only).toBe(true);
    expect(listClients(s).map((c) => [c.name, c.read_only])).toEqual([["hermes", true], ["phone", false]]);
  });

  test("an active name is refused; the name rule holds", () => {
    const s = store();
    token(addClient(s, "phone", {}, T0));
    const dup = addClient(s, "phone", {}, T0);
    expect(dup.ok).toBe(false);
    expect(rows(s).length).toBe(1);
    for (const bad of ["", "Phone", "a b", "a_b", "x".repeat(41), "dsm/1", "é"]) {
      expect(nameProblem(bad)).not.toBeNull();
      expect(addClient(s, bad, {}, T0).ok).toBe(false);
    }
    for (const good of ["a", "my-phone-2", "x".repeat(40)]) expect(nameProblem(good)).toBeNull();
  });

  test("remove refuses the token at once and keeps the row; re-adding makes a new row", () => {
    const s = store();
    const old = token(addClient(s, "phone", {}, T0));
    expect(removeClient(s, "phone", { by: "op" }, T0 + 10).ok).toBe(true);
    expect(verifyToken(s, old)).toBeNull();
    expect(clientByName(s, "phone")).toBeNull();
    expect(listClients(s)).toEqual([]);
    expect(removeClient(s, "phone", {}, T0 + 11).ok).toBe(false);
    expect(rotateClient(s, "phone").ok).toBe(false);
    expect(touch(s, "phone", T0 + 12)).toBe(false);
    const fresh = token(addClient(s, "phone", {}, T0 + 20));
    expect(verifyToken(s, fresh)).toEqual({ name: "phone", read_only: false });
    expect(verifyToken(s, old)).toBeNull();
    expect(rows(s).map((r) => [r.name, r.removed_at])).toEqual([["phone", T0 + 10], ["phone", null]]);
    expect(listClients(s, { all: true }).map((c) => c.removed_at)).toEqual([null, T0 + 10]);
    expect(events(s, "mcp_client_removed").length).toBe(1);
  });

  test("rotate swaps the token of an active row; a missing name is refused", () => {
    const s = store();
    const old = token(addClient(s, "phone", { readOnly: true }, T0));
    const r = rotateClient(s, "phone");
    if (!r.ok) throw new Error(r.why);
    expect(r.token).not.toBe(old);
    expect(verifyToken(s, old)).toBeNull();
    expect(verifyToken(s, r.token)).toEqual({ name: "phone", read_only: true });
    expect(rows(s).length).toBe(1);
    expect(rotateClient(s, "nobody").ok).toBe(false);
    expect(events(s, "mcp_client_rotated").length).toBe(1);
  });

  test("touch writes last_used_at at most once a minute", () => {
    const s = store();
    token(addClient(s, "phone", {}, T0));
    expect(touch(s, "phone", T0 + 1)).toBe(true);
    expect(touch(s, "phone", T0 + TOUCH_EVERY_S)).toBe(false);
    expect(touch(s, "phone", T0 + 1 + TOUCH_EVERY_S)).toBe(true);
    expect(clientByName(s, "phone")?.last_used_at).toBe(T0 + 1 + TOUCH_EVERY_S);
    expect(touch(s, "nobody", T0)).toBe(false);
  });

  test("redact() hides a dsm_ token, alone and in a header", () => {
    const s = store();
    const t = token(addClient(s, "phone", {}, T0));
    expect(redact(`here is the token ${t} for hermes`)).toBe(`here is the token ${REDACTED} for hermes`);
    expect(redact(`curl -H "Authorization: Bearer ${t}" http://box:7790/mcp`)).not.toContain(t);
    expect(redact(`{"headers":{"X":"${t}"}}`)).not.toContain(t);
  });
});

describe("ds mcp client", () => {
  test("add prints the token once, list never shows it, remove refuses it, add twice is refused", () => {
    const root = temp();
    const add = ds(root, "client", "add", "phone");
    expect(add.code).toBe(0);
    const t = add.out.trim().split("\n").pop()!;
    expect(t).toMatch(TOKEN_RE);
    expect(ds(root, "client", "add", "phone").code).toBe(1);
    const list = ds(root, "client", "list");
    expect(list.code).toBe(0);
    expect(list.out).toContain("phone");
    expect(list.out).toContain("full");
    expect(list.out).not.toContain("dsm_");
    const json = ds(root, "client", "list", "--json");
    expect(JSON.parse(json.out).map((c: Row) => c.name)).toEqual(["phone"]);
    expect(json.out).not.toContain("token");
    const s = store(root);
    expect(verifyToken(s, t)?.name).toBe("phone");
    expect(ds(root, "client", "remove", "phone").code).toBe(0);
    expect(verifyToken(s, t)).toBeNull();
    expect(ds(root, "client", "list").out).toContain("no MCP clients");
    expect(ds(root, "client", "list", "--all").out).toContain("removed");
  });

  test("--read-only, rotate, usage errors and the stdio server without a client", () => {
    const root = temp();
    expect(ds(root, "client", "add", "hermes", "--read-only").out).toContain("read-only");
    const rot = ds(root, "client", "rotate", "hermes");
    expect(rot.code).toBe(0);
    expect(verifyToken(store(root), rot.out.trim().split("\n").pop())).toEqual({ name: "hermes", read_only: true });
    expect(ds(root, "client", "rotate", "hermes", "--read-only").code).toBe(2);
    expect(ds(root, "client", "add").code).toBe(2);
    expect(ds(root, "client", "frob", "x").code).toBe(2);
    expect(ds(root, "client", "add", "Bad_Name").code).toBe(1);
    const stdio = ds(root);
    expect(stdio.code).toBe(2);
    expect(stdio.err).toContain("name the client: ds mcp --client <name>");
  });
});
