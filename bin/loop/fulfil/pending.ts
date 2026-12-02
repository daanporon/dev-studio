// fulfil/pending.ts — the actions the actuator left `pending` (a failed send, no free slot), acted again once their next_at comes. The tick's claim lets the same episode
// through only in that state, and the tick skips a replay whose own reconciler emits a newer episode in the same tick.
import type { Action, Reconciler } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";

// Rows whose wait the events table was searched for already (per store: "<id>\0<episode>"). A row without
// `wait` in its action never gains a capacity wait there: a later wait is written into the action itself.
const looked = new WeakMap<Store, Set<string>>();

// The wait text that set this pending row's clock. The actuator's settle stores it in the action JSON; a
// legacy row written before that has it only in its last `action_pending` event, searched once per process.
function waitOf(store: Store, row: Row): unknown {
  let saved: { wait?: unknown } | null = null;
  try { saved = JSON.parse(String(row.action)); } catch { /* unreadable: treat as legacy */ }
  if (saved && typeof saved.wait === "string") return saved.wait;
  const seen = looked.get(store) ?? new Set<string>(), key = `${row.id}\0${row.episode_key}`;
  looked.set(store, seen);
  if (seen.has(key)) return null;
  seen.add(key);
  // Only the last settlement identifies the clock's cause: a backend retry after a WAIT still owns its backoff.
  const ev = store.db.query(`SELECT payload FROM events WHERE project = ? AND kind = 'action_pending'
    AND json_extract(payload, '$.subject') = ? AND json_extract(payload, '$.kind') = ?
    AND json_extract(payload, '$.episode') = ? ORDER BY id DESC LIMIT 1`)
    .get(row.project, row.subject, String(row.kind).slice(7), row.episode_key) as { payload: string } | null;
  return ev ? JSON.parse(ev.payload).wait : null;
}

export function retireCapacityFacts(store: Store): void {
  // Retire the old capacity-only facts. At-limit flags and usage/reset observations stay intact.
  store.db.run("DELETE FROM episodes WHERE kind IN ('park', 'acctwait')");
  store.db.run("DELETE FROM episodes WHERE kind = 'action:poke' AND json_valid(action) AND json_extract(action, '$.action.payload.reason') = 'acctwait'");
  store.db.run("UPDATE units SET wait_until = NULL WHERE wait_until IS NOT NULL");
  store.db.run("UPDATE members SET status = 'idle' WHERE status = 'waiting'");
  const old = store.db.query("SELECT * FROM episodes WHERE kind LIKE 'action:%' AND state = 'pending' AND action IS NOT NULL AND next_at IS NOT NULL").all() as Row[];
  for (const row of old) {
    const wait = waitOf(store, row);
    if (typeof wait !== "string") continue;
    const until = /^WAIT (\d+)\b/m.exec(wait)?.[1];
    const capacity = /^(no account free$|no room until )/.test(wait)
      || (until != null && Number(until) === Number(row.next_at));
    if (!capacity) continue;
    store.db.run("UPDATE episodes SET next_at = NULL WHERE id = ?", [row.id as number]);
  }
}

// The actions this reconciler replayed. The tick drops a replay when another reconciler emits a different
// episode for the same (project, subject, kind) in that tick: the fresh one replaced it (loop-tick-slowdown U2).
// Kept out of the action itself, so nothing about the replay reaches the episode row or an event.
const replays = new WeakSet<Action>();
export const isReplay = (a: Action): boolean => replays.has(a);

const pending: Reconciler = {
  name: "pending",
  scope: "host",
  run(ctx) {
    const rows = ctx.store.db.query("SELECT action FROM episodes WHERE kind LIKE 'action:%' AND state = 'pending' AND action IS NOT NULL AND COALESCE(next_at, 0) <= ? ORDER BY id")
      .all(ctx.now) as { action: string }[];
    return rows.map((r) => {
      const a = (JSON.parse(r.action) as { action: Action }).action;
      replays.add(a);
      return a;
    });
  },
};
export default pending;
