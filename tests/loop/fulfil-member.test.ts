// fulfil-member.test.ts — walkOne (the fresh walk of one worktree) and U39 (a start that lands on a worktree
// path a gone row of its squad still holds). U39 starts on the run-free contract seed
// (tests/loop/contract-seed.ts); the U21c cases test only Orca and are in fulfil-member-run.test.ts (U17f).
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import decider from "../../bin/loop/core/decide.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import type { Fulfiller } from "../../bin/loop/core/actuator.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { FakeBackend } from "../../bin/loop/fakes/orca.ts";
import { accountBlock } from "../../bin/loop/capacity/pick.ts";
import { walkOne } from "../../bin/loop/squad/old-gone.ts";
import { seed, startable, T } from "./contract-seed.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const WS = "0a1b2c3d-0000-4000-8000-00000000d3a0::/home/user/orca/workspaces/demo";
const ACCT = "6b9a19e7-e78f-4a78-ba77-b573b3c9f95d";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzloop-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}
const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
const member = (s: Store, id: number) => s.db.query("SELECT * FROM members WHERE id = ?").get(id) as Row & { wt: string };
const path = (suffix: string) => `/home/user/orca/workspaces/demo/ds-dev-studio-builder-${suffix}-demo`;

describe("walkOne", () => {
  test("a process in a nested member worktree is that worktree's, not this one's", async () => {
    const s = imported(), orca = new FakeBackend();
    const outer = `${WS}/ds-dev-studio-builder-outer-demo`;
    s.db.run("INSERT INTO members (project, squad, role, suffix, wt, agent, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', 'inner', ?, 'claude', ?, ?)", [`${outer}/inner`, T, T]);
    orca.procs = [{ cwd: `${path("outer")}/inner/src`, agent: "claude", account: ACCT, kind: "main" },
      { cwd: path("outer"), agent: "claude", account: ACCT, kind: "sub" }];
    expect(await walkOne(s, orca, outer)).toBe("none");
    orca.procs.push({ cwd: path("outer"), agent: "claude", account: ACCT, kind: "main" });
    expect(await walkOne(s, orca, outer)).toBe("running");
    expect(await walkOne(s, orca, "no-path-id")).toBe("failed");
  });
});

// U39: a start that lands on a worktree path a gone row of its squad still holds.
describe("U39: a re-added member on a gone member's worktree path", () => {
  const add = (s: Store, suffix: string, wt: string | null, status: string | null) => {
    s.db.run("INSERT INTO members (project, squad, role, suffix, wt, status, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', ?, ?, ?, ?, ?)", [suffix, wt, status, T, T]);
    return Number((s.db.query("SELECT id FROM members WHERE suffix = ?").get(suffix) as Row).id);
  };
  // A start of the "new" row on its own contract seed, `prepare`d first.
  const started = async (prepare: (s: Store) => void = () => {}) => {
    const r = seed({ caps: { turn_confirm: "native" } });
    startable(r);
    const newId = add(r.s, "new", null, null);
    prepare(r.s);
    r.s.want("member", String(newId), "running", { payload: { why: "phase", prompt: "build" } });
    await r.loop([decider, ...fulfillers], fulfillers).tick(T);
    return { r, s: r.s, newId };
  };
  const landing = async (status: string) => {
    // Learn the path a start of suffix "new" gets in a clean seed.
    const probe = await started();
    const at = member(probe.s, probe.newId).wt;
    let oldId = 0, W = "";
    const { s, newId } = await started((s) => {
      W = at.replace(probe.r.d, process.env.DS_STATE_ROOT!);
      oldId = add(s, "old", W, status);
    });
    return { s, W, oldId, newId };
  };
  test("a gone holder gives the path up: the start runs, the old wt is NULL, the event records it", async () => {
    const { s, W, oldId, newId } = await landing("gone");
    expect(member(s, newId).status).toBe("running");
    expect(member(s, newId).wt).toBe(W);
    expect(member(s, oldId).wt).toBeNull();
    const ev = s.db.query("SELECT payload FROM events WHERE kind = 'member_wt_released'").all() as Row[];
    expect(ev).toHaveLength(1);
    expect(JSON.parse(String(ev[0].payload))).toEqual({ old_member: oldId, new_member: newId, wt: W });
  });
  test("a live holder is still a clash: no release, the start does not end running", async () => {
    const s0 = await landing("running");
    expect(s0.s.db.query("SELECT 1 FROM events WHERE kind = 'member_wt_released'").all()).toHaveLength(0);
    expect(member(s0.s, s0.oldId).wt).toBe(s0.W);
    expect(member(s0.s, s0.newId).status).not.toBe("running");
  });
});

// A moved member's old limit must not follow it: the pick reads members.limited_until against the account it is on now.
describe("a start clears the member's old limit", () => {
  test("the account it started on stays pickable for the next limited member", async () => {
    const r = seed({ caps: { turn_confirm: "native" } });
    startable(r);
    r.s.db.run("INSERT INTO members (project, squad, role, suffix, limited_until, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', 'new', ?, ?, ?)", [T + 3600, T, T]);
    const id = Number((r.s.db.query("SELECT id FROM members WHERE suffix = 'new'").get() as Row).id);
    r.s.want("member", String(id), "running", { payload: { why: "limit", prompt: "build" } });
    await r.loop([decider, ...fulfillers], fulfillers).tick(T);
    const m = member(r.s, id);
    expect(m.status).toBe("running");
    expect(m.account).toBeTruthy();
    expect(m.limited_until).toBeNull();
    expect(accountBlock(r.s, String(m.agent), String(m.account), T, [], "fx")).toBeNull();
  });
});

// A pin written while a start is out: the new process is younger than the pin's restart wish.
describe("a pin set while a start is in flight", () => {
  // A new Builder wished running on its own contract seed.
  const wished = () => {
    const r = seed({ caps: { turn_confirm: "native" } });
    startable(r);
    r.s.db.run("INSERT INTO members (project, squad, role, suffix, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', 'new', ?, ?)", [T, T]);
    const id = Number((r.s.db.query("SELECT id FROM members WHERE suffix = 'new'").get() as Row).id);
    r.s.want("member", String(id), "running", { payload: { why: "phase", prompt: "build" } });
    return { r, id };
  };
  const clock = async (run: () => Promise<void>) => {
    const was = process.env.DS_NOW;
    try { await run(); }
    finally { if (was === undefined) delete process.env.DS_NOW; else process.env.DS_NOW = was; }
  };
  // One start of it, `during` run after the loop chose its placement, before the start lands.
  const started = async (during: (s: Store, id: string) => void) => {
    const { r, id } = wished();
    let done = false;
    r.hooks.before = (op) => {
      if (op !== "terminal.create" || done) return;
      done = true;
      process.env.DS_NOW = String(T + 3);
      during(r.s, String(id));
      process.env.DS_NOW = String(T + 27);   // the new process begins here, after the write
    };
    await clock(() => r.loop([decider, ...fulfillers], fulfillers).tick(T));
    expect(done).toBe(true);
    return member(r.s, id);
  };
  test("a pin naming another model still asks for a restart after the start", async () => {
    const m = await started((s, id) => s.pin(id, { model: "zzother" }, { by: "lead" }));
    expect(m.status).toBe("running");
    expect(m.model).not.toBe("zzother");
    expect(Number(m.restart_at)).toBeGreaterThan(T + 27);
    expect(m.restart_mode).toBe("idle");
  });
  test("a pin naming another account asks too", async () => {
    const m = await started((s, id) => s.pin(id, { account: "zz-acct" }, { by: "lead" }));
    expect(m.status).toBe("running");
    expect(Number(m.restart_at)).toBeGreaterThan(T + 27);
  });
  test("a pin the start already honours is not asked again", async () => {
    const landed = String((await started(() => {})).model);
    const m = await started((s, id) => s.pin(id, { model: landed }, { by: "lead" }));
    expect(Number(m.restart_at)).toBe(T + 3);   // the pin's own wish, which this start meets
  });
  test("a pin older than the placement is not asked again", async () => {
    const m = await started((s, id) => s.db.run("INSERT INTO overrides (member, model, scope, set_at) VALUES (?, 'zzother', 'member', ?)",
      [`fx/demo/builder/new`, T - 100]));
    expect(m.status).toBe("running");
    expect(m.restart_at).toBeNull();
  });
  test("a pin set while a pending start waits for its retry still asks for a restart", async () => {
    const { r, id } = wished();
    let tries = 0;
    r.hooks.before = (op) => {
      if (op === "terminal.create" && ++tries === 1) throw new Error("zz lost answer");
    };
    const loop = r.loop([decider, ...fulfillers], fulfillers);
    await clock(async () => {
      process.env.DS_NOW = String(T);
      await loop.tick(T);
      process.env.DS_NOW = String(T + 3);
      r.s.pin(String(id), { model: "zzother" }, { by: "lead" });
      for (let at = T + 1000; at <= T + 4000 && member(r.s, id).status !== "running"; at += 1000) {
        process.env.DS_NOW = String(at);
        await loop.tick(at);
      }
    });
    const m = member(r.s, id);
    expect(tries).toBe(2);
    expect(m.status).toBe("running");
    expect(m.model).not.toBe("zzother");
    expect(Number(m.restart_at)).toBeGreaterThanOrEqual(Number(m.placed_at));
  });
  test("no pin: no restart wish", async () => {
    expect((await started(() => {})).restart_at).toBeNull();
  });
});
