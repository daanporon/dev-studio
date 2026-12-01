// board-host-logins.test.ts — side-loop-host U35: the board shows each host's logins. Settings → Accounts names
// every host holding a login for an account and lists a side host's login no account has (folder only, no Add);
// Settings → Hosts has a Logins line per side host. Built from a scratch loop.db.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { buildBoard, hostsJson } from "../../bin/board/board-data.ts";
import { accept, requestJoin } from "../../bin/link/host-keys.ts";
import { generateKeyPairSync } from "node:crypto";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [];
// setup() clears every DS_/ORCA_ variable; put them back so later files in the same bun process keep
// the preload's (DS_LOOP_DB_TEMPLATE, DS_TOKEN_DIR, ...).
const ENV0 = { ...process.env };
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) if (!(k in ENV0)) delete process.env[k];
  Object.assign(process.env, ENV0);
});

function setup() {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "hostlogins-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "hostlogins-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  const key = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");
  expect(requestJoin(s, { name: "macbook-pro", public_key: key }, NOW - 600).ok).toBe(true);
  expect(accept(s, "macbook-pro", { seats: 2 }, NOW - 500).ok).toBe(true);
  s.upsert("accounts", { agent: "claude", account: "system" }, { source: "system", login_id: "aaaa1111bbbb2222", observed_at: NOW });
  s.upsert("observed_accounts", { agent: "claude", account: "system" }, { observed_at: NOW });
  const fold = (agent: string, path: string, login: string | null, loggedIn: number) =>
    s.upsert("observed_account_folders", { dir: `macbook-pro::${path}` }, { agent, host: "macbook-pro", login_id: login, logged_in: loggedIn, observed_at: NOW - 30 });
  fold("claude", "/Users/me/.claude", "aaaa1111bbbb2222", 1);
  fold("codex", "/Users/me/.codex", "cccc3333dddd4444", 1);
  fold("muse", "/Users/me/.muse", null, 0);
  s.upsert("account_folders", { agent: "claude", account: "system", host: "macbook-pro" }, { dir: "/Users/me/.claude", observed_at: NOW });
  return { root };
}

test("the account row names every host holding a login; an unmatched side login is folder only with its host", () => {
  const { root } = setup();
  const b = buildBoard("p", "", root) as any;
  const sys = b.accounts.find((a: any) => a.account === "system");
  expect([sys.tag, ...sys.hosts].join(" · ")).toBe("system · main · macbook-pro");
  const lone = b.account_folders.filter((f: any) => f.host === "macbook-pro");
  expect(lone).toHaveLength(1);
  expect(lone[0]).toMatchObject({ agent: "codex", tag: "macbook-pro", folder: "/Users/me/.codex" });
});

test("the Hosts data: claude -> system, codex -> login not on the list, muse -> not logged in", () => {
  const { root } = setup();
  const d = hostsJson("p", root) as any;
  const e = Object.fromEntries(d.hosts.find((h: any) => h.name === "macbook-pro").logins.entries.map((x: any) => [x.agent, x]));
  expect(e.claude).toMatchObject({ state: "account", account: "system" });
  expect(e.codex.state).toBe("unlisted");
  expect(e.muse.state).toBe("none");
  expect(d.hosts[0].logins).toBeNull();
});
