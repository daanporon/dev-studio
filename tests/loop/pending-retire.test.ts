// pending-retire.test.ts — loop-tick-slowdown U1: retireCapacityFacts reads a pending row's wait from its own
// action JSON, searches `events` only for a legacy row without one (once per row), and the tick times it as `retire`.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Actuator } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { retireCapacityFacts } from "../../bin/loop/fulfil/pending.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const T = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function imported(): Store {
  const d = mkdtempSync(join(tmpdir(), "zzpr-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  return s;
}

function pendingRow(s: Store, subject: string, nextAt: number, extra: Record<string, unknown>): void {
  const action = { project: "fx", subject, kind: "poke", episode: "e1" };
  s.upsert("episodes", { project: "fx", subject, kind: "action:poke" },
    { episode_key: "e1", state: "pending", source: "actuator", next_at: nextAt, started_at: T, observed_at: T, action: JSON.stringify({ action, tries: 0, ...extra }) });
}
const nextAt = (s: Store, subject: string) =>
  (s.db.query("SELECT next_at FROM episodes WHERE project = 'fx' AND subject = ? AND kind = 'action:poke'").get(subject) as Row).next_at;

// Every SQL text the store's query() is given while fn runs.
function queries(s: Store, fn: () => void): string[] {
  const seen: string[] = [], orig = s.db.query.bind(s.db);
  s.db.query = ((sql: string) => { seen.push(sql); return orig(sql); }) as typeof s.db.query;
  try { fn(); } finally { s.db.query = orig; }
  return seen;
}

describe("retireCapacityFacts", () => {
  test("a capacity wait in the row's own action clears next_at; a paused one keeps it; events are not searched", () => {
    const s = imported();
    pendingRow(s, "fx.a", T + 600, { wait: "no account free" });
    pendingRow(s, "fx.b", T + 900, { wait: `WAIT ${T + 900}\nreset at 10:00` });
    pendingRow(s, "fx.c", T + 300, { wait: "paused" });
    const sql = queries(s, () => retireCapacityFacts(s));
    expect(nextAt(s, "fx.a")).toBeNull();
    expect(nextAt(s, "fx.b")).toBeNull();
    expect(nextAt(s, "fx.c")).toBe(T + 300);
    expect(sql.filter((q) => /\bevents\b/.test(q))).toEqual([]);
  });

  test("a legacy row without wait falls back to its last action_pending event, searched once", () => {
    const s = imported();
    pendingRow(s, "fx.old", T + 600, {});
    pendingRow(s, "fx.retry", T + 600, {});
    s.event("action_pending", { project: "fx", payload: { kind: "poke", subject: "fx.old", episode: "e1", wait: "no room until 10:00" } });
    s.event("action_pending", { project: "fx", payload: { kind: "poke", subject: "fx.retry", episode: "e1", wait: "no account free" } });
    s.event("action_pending", { project: "fx", payload: { kind: "poke", subject: "fx.retry", episode: "e1", retry: "send failed" } });
    const first = queries(s, () => retireCapacityFacts(s));
    expect(nextAt(s, "fx.old")).toBeNull();
    expect(nextAt(s, "fx.retry")).toBe(T + 600);     // its last settlement was a retry, which owns its backoff
    expect(first.filter((q) => /\bevents\b/.test(q)).length).toBe(2);
    const again = queries(s, () => retireCapacityFacts(s));
    expect(again.filter((q) => /\bevents\b/.test(q))).toEqual([]);
    expect(nextAt(s, "fx.retry")).toBe(T + 600);
  });
});

describe("the tick", () => {
  test("a slow tick's tick_slow names the retire step", async () => {
    const s = imported();
    const act: Actuator = { act: () => {} };
    const l = new Loop(s, { observers: [{ name: "o", run: () => Bun.sleep(15) }], reconcilers: [] }, act, { tickS: 0.005, projects: () => ["fx"] });
    await l.tick(T);
    const ev = s.db.query("SELECT payload FROM events WHERE kind = 'tick_slow'").get() as Row;
    expect((JSON.parse(String(ev.payload)).top as { step: string }[]).map((t) => t.step)).toContain("retire");
  });
});
