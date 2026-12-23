// typed.ts — when the loop last typed a message into a member (Bun): one `episodes` row per member (subject its
// worktree, kind `typed`, observed_at the time), written by the actuator's driver() after every poke that was
// not refused and by fulfil/keys.ts for a line submitted from the board. Only the quiet poke reads it (reconcilers/liveness.ts), so an agent that was just spoken to is not
// asked if it is stuck. It is no `deliveries` row on purpose: poke.ts verify() types an unverified delivery again,
// and the hung clock (quietSince) counts deliveries, so a hung agent that keeps being poked would never restart.
import type { Store } from "../core/store.ts";

const KIND = "typed";

export function noteTyped(store: Store, project: string, squad: string | null, wt: string, at: number): void {
  store.upsert("episodes", { project, subject: wt, kind: KIND }, { squad, state: "typed", started_at: at, ended_at: at, source: "loop", observed_at: at });
}

/** Epoch s the loop last typed into the member on `wt`; 0 when it never did. */
export function lastTyped(store: Store, project: string, wt: string): number {
  return Number(store.get("episodes", { project, subject: wt, kind: KIND })?.observed_at ?? 0) || 0;
}
