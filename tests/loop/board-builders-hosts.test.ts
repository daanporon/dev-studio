// board-builders-hosts.test.ts — side-loop-host U36: the Builders tile counts main's seats and every accepted side host's;
// a draining or offline host adds its used seats but not its free ones; with no side host the header has no host fields.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { open } from "../../bin/loop/core/store.ts";
import { buildBoard } from "../../bin/board/board-data.ts";
import { accept, requestJoin } from "../../bin/link/host-keys.ts";
import { codeRev } from "../../bin/link/client.ts";
import { LINK_VERSION } from "../../bin/link/protocol.ts";
import { UP_MIGRATION } from "../../bin/link/replica.ts";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function setup() {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "boardseats-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "boardseats-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  s.upsert("config", { project: "p", file: "limits.conf", key: "max_builders" }, { value: "2", observed_at: 1 });
  const key = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const side = (name: string, seats: number) => {
    expect(requestJoin(s, { name, public_key: key }, NOW - 600).ok).toBe(true);
    expect(accept(s, name, { seats }, NOW - 500).ok).toBe(true);
    s.upsert("hosts", { name }, { last_seen_at: NOW - 5, link_version: LINK_VERSION, up_migration: UP_MIGRATION, code_rev: codeRev() });
  };
  const place = (name: string) => {
    s.upsert("squads", { project: "p", topic: "one" }, { status: "running", doc: { topic: "one", members: [], units: [], waiting_on_you: [] }, observed_at: NOW, updated_at: NOW });
    s.upsert("members", { id: 1 }, { project: "p", squad: "one", role: "builder", suffix: "u1", host: name, want: "running", status: "running", observed_at: NOW, updated_at: NOW });
  };
  return { s, side, place, header: () => (buildBoard("p", "", root) as any).header };
}

test("no side host: the header has no host fields", () => {
  const f = setup();
  const h = f.header();
  expect(h.builders_total).toBe(2);
  expect(h).not.toHaveProperty("builders_hosts");
  expect(h).not.toHaveProperty("builders_all");
});

test("one side host with one seat: free, then draining, then offline", () => {
  const f = setup();
  f.side("box-a", 1);
  let h = f.header();
  expect(h.builders_all).toEqual({ used: 0, total: 3 });
  expect(h.builders_hosts).toEqual([{ name: "box-a", used: 0, seats: 1, total: 1, state: null, holders: [] }]);

  f.place("box-a");
  h = f.header();
  expect(h.builders_all).toEqual({ used: 1, total: 3 });
  expect(h.builders_hosts[0]).toMatchObject({ used: 1, seats: 1, holders: ["one/u1"] });

  f.s.upsert("hosts", { name: "box-a" }, { drain: 1 });
  h = f.header();
  expect(h.builders_hosts[0]).toMatchObject({ state: "draining", total: 1 });
  expect(h.builders_all).toEqual({ used: 1, total: 3 });

  f.s.upsert("hosts", { name: "box-a" }, { drain: 0, unreachable_since: NOW - 60 });
  h = f.header();
  expect(h.builders_hosts[0]).toMatchObject({ state: "offline", total: 1 });
});

test("a draining host with no builder adds none of its free seats", () => {
  const f = setup();
  f.side("box-a", 2);
  f.s.upsert("hosts", { name: "box-a" }, { drain: 1 });
  const h = f.header();
  expect(h.builders_hosts[0]).toMatchObject({ used: 0, seats: 2, total: 0, state: "draining" });
  expect(h.builders_all).toEqual({ used: 0, total: 2 });
});

test("a project with side_hosts off: the hosts' free seats leave the total, seats in use still count", () => {
  const f = setup();
  f.side("box-a", 2);
  f.place("box-a");
  f.s.upsert("config", { project: "p", file: "limits.conf", key: "side_hosts" }, { value: "off", observed_at: 1 });
  const h = f.header();
  expect(h.builders_hosts[0]).toMatchObject({ used: 1, total: 1, state: "off for this project" });
  expect(h.builders_all).toEqual({ used: 1, total: 3 });
  // The host's own trouble is still named: members there carry on after the switch.
  f.s.upsert("hosts", { name: "box-a" }, { unreachable_since: NOW - 60 });
  expect(f.header().builders_hosts[0]).toMatchObject({ used: 1, total: 1, state: "offline" });
});
