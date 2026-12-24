// fulfil/pending.ts — the actions the actuator left `pending` (a failed send, no free slot), acted again once their next_at comes. The tick's claim lets the same episode
// through only in that state, and the tick skips a replay whose own reconciler emits a newer episode in the same tick.
import type { Action, Reconciler } from "../core/plugins.ts";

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
