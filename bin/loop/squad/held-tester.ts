// held-tester.ts — ds-feedback-triage-plan U20: a Tester kept up for hand testing. `ds request tester --hold`
// wishes it with `hold: true` in its payload (as `main_only` is kept), and a hold given to a Tester already
// running patches its payload the same way (holdTester), without a new start. A held Tester
//   - is not closed when its pass ends (reconcilers/members.ts: the Orca and the off-Orca retire skip it),
//   - may `ds expose` on a done squad, and its entries do not end because the squad is done
//     (squad/exposed.ts closingRefusal, reconcilers/exposed.ts goneWhy): they end when it stops,
// until the operator stops it (`close-role.sh <project> <topic> tester-<suffix>`) or the squad closes.
import { now, type Row, type Store } from "../core/store.ts";

const payloadOf = (m: Row): Row => { try { return JSON.parse(String(m.want_payload ?? "{}")) ?? {}; } catch { return {}; } };

/** A Tester still wished running with a hold. */
export function heldTester(m: Row | null | undefined): boolean {
  return !!m && m.role === "tester" && m.want === "running" && payloadOf(m).hold === true;
}

/** The open member row on worktree `wt` of a squad, when it is a held Tester. */
export function heldOwner(store: Store, project: string, squad: string, wt: string): boolean {
  if (!wt) return false;
  const m = store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND wt = ? AND COALESCE(status, '') != 'gone' ORDER BY id DESC LIMIT 1")
    .get(project, squad, wt) as Row | null;
  return heldTester(m);
}

/** Hold a Tester already wished running: its payload gains `hold`, its wish stays as it is (no new start).
 *  False when it was held already. */
export function holdTester(store: Store, m: Row, by: string): boolean {
  if (heldTester(m)) return false;
  const payload = JSON.stringify({ ...payloadOf(m), hold: true });
  store.fact("tester_held", [{ table: "members", key: { id: m.id }, set: { want_payload: payload, updated_at: now() } }],
    { project: String(m.project), squad: String(m.squad), member: m.wt ? String(m.wt) : null, payload: { id: Number(m.id), suffix: String(m.suffix ?? ""), by } });
  return true;
}
