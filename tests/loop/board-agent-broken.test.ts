// The board's one rule for a broken agent (the robot with X eyes): every state that is one, and every state that must not be.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { open } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

type Case = { pick?: string; member?: Record<string, unknown>; crashes?: number; restarted?: boolean; squad?: string; want?: string; result?: string; unit?: Record<string, unknown>; worker?: Record<string, unknown> | null; host?: Record<string, unknown>; unplaced?: boolean };
const broken = (c: Case): boolean => member(c)?.broken === true;
function member(c: Case): any {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(tmpdir(), "agent-broken-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "agent-broken-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  const wt = c.unplaced ? null : `${c.host ? "side-1" : "local"}::/w/u1`;
  if (c.host) s.upsert("hosts", { name: "side-1" }, { status: "accepted", public_key: "k", requested_at: NOW - 600, last_seen_at: NOW - 5, ...c.host });
  const unit = { slug: "u1", status: "dispatched", builder_wt: wt, title: "t", ...c.unit };
  const doc = { topic: "one", members: [{ role: "builder", suffix: "u1", wt }], units: [unit], waiting_on_you: [] };
  s.upsert("squads", { project: "p", topic: "one" }, { status: c.squad ?? "running", doc, observed_at: NOW, updated_at: NOW });
  s.upsert("members", { id: 1 }, { project: "p", squad: "one", role: "builder", suffix: "u1", wt, ...(c.host ? { host: "side-1" } : {}), want: c.want ?? "running", want_result: c.result ?? null, doc: { role: "builder", suffix: "u1" }, status: "running", observed_at: NOW, updated_at: NOW });
  if (c.member) s.upsert("members", { id: 1 }, c.member);
  if (c.pick) s.db.run("INSERT INTO picks (project, member, role, reason, wait_until, picked_at) VALUES ('p', 1, 'builder', ?, ?, ?)", [c.pick, NOW, NOW]);
  if (c.crashes) s.upsert("episodes", { project: "p", subject: "one.builder-u1", kind: "crash" }, { squad: "one", count: c.crashes, started_at: NOW - 60, source: "loop", observed_at: NOW });
  if (c.restarted) s.upsert("episodes", { project: "p", subject: "member:1", kind: "restarted" }, { squad: "one", started_at: NOW - 60, source: "loop", observed_at: NOW });
  s.upsert("units", { project: "p", squad: "one", slug: "u1" }, { status: String(unit.status), hold: c.unit?.hold ? 1 : 0, builder_wt: wt, doc: unit, tier: "standard", ord: 1, observed_at: NOW, updated_at: NOW });
  const worker = c.worker === undefined ? { state: "idle", gone_at: NOW - 30 } : c.worker;
  if (worker && wt) s.upsert("observed_workers", { project: "p", wt }, { observed_at: NOW, ...worker });
  const b = buildBoard("p", "", root) as any;
  const squad = b.squads.find((q: any) => q.topic === "one");
  if (!squad) return null;   // a closed squad is not on the board at all
  const m = squad.members.find((m: any) => m.role === "builder");
  if (!m) throw new Error("no builder on the board: " + JSON.stringify(squad.members));
  return m;
}

for (const [name, c] of [
  ["gone while the loop wants it running", {}],
  ["the loop gave up starting it", { unplaced: true, result: "failed: no such account" }],
] as [string, Case][]) test(`broken: ${name}`, () => expect(broken(c)).toBe(true));

for (const [name, c] of [
  ["working", { worker: { state: "working" } }],
  ["not placed yet, nothing failed", { unplaced: true }],
  ["finished: the loop wants it gone", { want: "gone" }],
  ["stopped on purpose", { want: "stopped" }],
  ["its unit is done", { unit: { status: "done" } }],
  ["its unit is cancelled", { unit: { status: "cancelled" } }],
  ["its unit is held", { unit: { hold: true } }],
  ["its unit waits on something outside the squad", { unit: { running_hold: { why: "waits for a release" } } }],
  ["suspended squad", { squad: "suspended" }],
  ["squad on hold", { squad: "on-hold" }],
  ["done squad", { squad: "done" }],
  ["closed squad", { squad: "closed" }],
  ["archived squad", { squad: "archived" }],
  ["state unknown", { worker: null }],
  ["side host out of reach", { host: { unreachable_since: NOW - 120 } }],
] as [string, Case][]) test(`not broken: ${name}`, () => expect(broken(c)).toBe(false));

// The chat's robot line: what the loop does about the agent that is gone.
for (const [name, c, down] of [
  ["gone, the loop starts it again", {}, { kind: "retry" }],
  ["gone, a restart is pending", { member: { placed_at: NOW - 600, restart_at: NOW - 5 } }, { kind: "starting" }],
  ["gone, the board asked for a start", { member: { placed_at: NOW - 600, want_at: NOW - 5, want_by: "board" } }, { kind: "starting" }],
  ["gone, waiting for a seat", { pick: "WAIT slot: 4 of 4 Builders" }, { kind: "slot" }],
  ["gone, waiting on the host brake", { pick: "WAIT host: load is high" }, { kind: "slot" }],
  ["the loop gave up", { result: "failed: no such account\nmore" }, { kind: "failed", why: "no such account" }],
  ["gave up with a restart still pending", { result: "failed: no such account", member: { placed_at: NOW - 600, restart_at: NOW - 5 } }, { kind: "failed", why: "no such account" }],
  ["crash-capped", { crashes: 3 }, { kind: "failed", why: "it stopped three times in a row right after starting" }],
  ["gone again soon after a restart: the loop tries again later, it has not given up", { restarted: true }, { kind: "retry" }],
  ["side host out of reach", { host: { unreachable_since: NOW - 120 } }, { kind: "host", why: "side-1" }],
  ["working", { worker: { state: "working" } }, undefined],
  ["finished", { want: "gone" }, undefined],
  ["held", { unit: { hold: true } }, undefined],
  ["suspended", { squad: "suspended" }, undefined],
  ["out of reach but suspended", { squad: "suspended", host: { unreachable_since: NOW - 120 } }, undefined],
  ["state unknown", { worker: null }, undefined],
] as [string, Case, unknown][]) test(`down: ${name}`, () => expect(member(c)?.down).toEqual(down as any));
