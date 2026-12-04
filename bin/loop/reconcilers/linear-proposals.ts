// reconcilers/linear-proposals.ts — a project proposal per Linear ticket someone else assigned you that nothing covers
// yet, withdrawn when that changes (linear-watch U2; the rules are bin/loop/squad/linear-proposals.ts). Each ticket is
// its own subject linear:<ticket>: a `linear.propose` action whose episode starts after the ticket's newest `linear`
// proposal (so a ticket that comes back after a withdraw is filed again), and a `linear.withdraw` action per open
// proposal (episode its id). fulfil/linear-proposals.ts acts them.
//
// The pass reads every unit and squad to know what covers a ticket, so it runs only when its inputs may have moved:
// observed_linear (a poll restamps observed_at), project_proposals, the projects' `linear_watch`, or a new
// DS_LOOP_LINEAR_S window (a squad or unit that came to cover a ticket is seen by the next one).
import type { Reconciler } from "../core/plugins.ts";
import type { Store } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { watchers } from "../observers/linear-watch.ts";
import { linearActions } from "../squad/linear-proposals.ts";

const seen = new WeakMap<Store, Map<string, string>>();

function signature(store: Store, at: number): string {
  const o = store.db.query("SELECT MAX(observed_at) AS t, COUNT(*) AS n FROM observed_linear").get() as { t: number | null; n: number };
  const p = store.db.query("SELECT MAX(updated_at) AS t, COUNT(*) AS n FROM project_proposals").get() as { t: number | null; n: number };
  return JSON.stringify([o.t, o.n, p.t, p.n, [...watchers(store)], Math.floor(at / Math.max(1, envInt("DS_LOOP_LINEAR_S", 600)))]);
}

const linearProposals: Reconciler = {
  name: "linear-proposals",
  run: ({ store, project, now }) => {
    const sig = signature(store, now), mine = seen.get(store) ?? new Map<string, string>();
    seen.set(store, mine);
    if (mine.get(project) === sig) return [];
    const out = linearActions(store, project);
    mine.set(project, sig);
    return out;
  },
};
export default linearProposals;
