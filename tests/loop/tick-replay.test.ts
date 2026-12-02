// tick-replay.test.ts — loop-tick-slowdown U2: when a reconciler emits a new episode for a (project, subject, kind)
// whose pending row the `pending` reconciler replays in the same tick, the tick acts only on the new one. Before,
// both were claimed, the row moved back and forth every tick, and each move wrote `action` + `action_pending`.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller, type Result } from "../../bin/loop/core/actuator.ts";
import type { Action, Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import pending from "../../bin/loop/fulfil/pending.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const T = 1_800_000_000;
const SUBJECT = "cleanup:fx";
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

const action = (episode: string): Action => ({ project: "fx", subject: SUBJECT, kind: "tr", episode, payload: { episode } });

// A loop over a reconciler that emits `emit()` (fresh, every tick), the real `pending` reconciler, and a
// fulfiller for kind `tr` that answers `result` (default: the wait a paused project's settle records).
function rig(emit: () => Action[], result: () => Result = () => ({ wait: "paused" })) {
  const d = mkdtempSync(join(tmpdir(), "zztr-"));
  temps.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  const s = open(d);
  stores.push(s);
  importJson(s);
  const acted: string[] = [];
  const f: Fulfiller = { name: "tr", kinds: ["tr"], run: () => [], exec(a) { acted.push(a.episode); return result(); } };
  const fresh: Reconciler = { name: "fresh", run: (c) => c.project === "fx" ? emit() : [] };
  const act = new LoopActuator({ orca: new FakeOrca(), fulfillers: [f] });
  const loop = new Loop(s, { observers: [], reconcilers: [fresh, pending] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async (at: number) => { const r = await loop.tick(at); await act.drain(); return r; };
  const row = () => s.db.query("SELECT episode_key, state, action FROM episodes WHERE project = 'fx' AND subject = ? AND kind = 'action:tr'").get(SUBJECT) as Row | null;
  const events = (kind: string) => (s.db.query("SELECT payload FROM events WHERE kind = ?").all(kind) as Row[])
    .map((e) => JSON.parse(String(e.payload)) as Row).filter((p) => p.subject === SUBJECT);
  return { s, tick, row, events, acted };
}

// The row a paused try left: pending on `episode`, due at `nextAt`, with the wait it ended on.
function pendingOn(s: Store, episode: string, nextAt: number, extra: Record<string, unknown> = { wait: "paused" }): void {
  s.upsert("episodes", { project: "fx", subject: SUBJECT, kind: "action:tr" },
    { episode_key: episode, state: "pending", source: "loop", next_at: nextAt, started_at: T - 60, observed_at: T - 60, action: JSON.stringify({ action: action(episode), tries: 0, ...extra }) });
}

describe("a fresh action and a stale pending replay in one tick", () => {
  test("the row moves to the fresh episode once and stays there; one action event in three ticks", async () => {
    const r = rig(() => [action("report:abc")]);
    pendingOn(r.s, "report:none", T);
    for (const at of [T + 10, T + 20, T + 30]) await r.tick(at);
    expect(r.row()).toMatchObject({ episode_key: "report:abc", state: "pending" });
    expect(r.acted).toEqual(["report:abc", "report:abc", "report:abc"]);
    expect(r.events("action").map((p) => p.episode)).toEqual(["report:abc"]);
    expect(r.events("action_pending").map((p) => p.episode)).toEqual(["report:abc"]);
  });

  test("a pending row with no fresh action next to it is replayed when its next_at comes", async () => {
    const r = rig(() => [], () => ({ done: true }));
    pendingOn(r.s, "e1", T + 15, {});    // a failed send: no wait, retried at next_at
    await r.tick(T + 10);
    expect(r.acted).toEqual([]);
    await r.tick(T + 20);
    expect(r.acted).toEqual(["e1"]);
    expect(r.row()).toMatchObject({ episode_key: "e1", state: "done" });
  });

  test("a fresh action on the replay's own episode is acted once", async () => {
    const r = rig(() => [action("e1")], () => ({ done: true }));
    pendingOn(r.s, "e1", T);
    const rep = await r.tick(T + 10);
    expect(rep.actions.filter((a) => a.subject === SUBJECT)).toHaveLength(2);
    expect(r.acted).toEqual(["e1"]);
    expect(r.row()).toMatchObject({ episode_key: "e1", state: "done" });
  });
});
