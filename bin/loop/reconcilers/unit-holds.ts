// unit-holds — a running hold that names an outside PR ends when that PR merges (ds-feedback-triage-plan U9).
// `squad-state set-unit-hold <slug> on --why <text> --pr <owner/repo#n>` on a dispatched unit records
// `running_hold` (squad/running-hold.ts); the github observer watches that PR (observers/github.ts). Once its
// observed_prs row reads MERGED, the hold is dropped from the unit (fact `unit_hold_released`) and the Lead
// gets one message saying so; the unit's usual pokes resume on the next tick. A closed, unmerged PR keeps the
// hold: the Lead decides (set-unit-hold <slug> off). A hold with `until` (an epoch) is dropped the same way once that
// time passes (fact reason "time"), and the Lead hears the PR's state. A hold with neither is released by hand only.
import type { Reconciler } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { sendMessage } from "../messages/messages.ts";
import { blockerKinds } from "../squad/blocker-kinds.ts";
import { localTime, runningHold } from "../squad/running-hold.ts";

// The unit's own PR as the Lead should read it: its state and the blocker kinds on it.
function prState(store: Store, project: string, doc: Row, squad: string, slug: string): string {
  const n = Number(doc.pr);
  if (!n) return "not open yet";
  const pr = store.db.query("SELECT * FROM observed_prs WHERE project = ? AND pr = ? AND (ref = ? OR ref LIKE ?) LIMIT 1").get(project, n, `${squad}/${slug}`, `%#${n}`) as Row | null;
  if (!pr) return `#${n}, not seen yet`;
  const kinds = blockerKinds(pr);
  return `#${n} ${String(pr.state ?? "").toLowerCase() || "open"}${kinds.length ? ` with ${kinds.join(", ")}` : ", no blockers"}`;
}

// dependency-waits.ts took the held unit's Builder off its seat for another unit.
const gaveSeat = (store: Store, project: string, squad: string, slug: string): boolean => !!store.db.query(`SELECT 1 FROM pause_intents, json_each(prerequisites) p
  WHERE project = ? AND squad = ? AND source = 'dependency' AND cleared_at IS NULL AND p.value ->> 'kind' = 'hold' AND p.value ->> 'slug' = ?`).get(project, squad, slug);

const unitHolds: Reconciler = {
  name: "unit-holds",
  run({ store, project, now }) {
    const held = store.db.query(`SELECT id, squad, slug, status, doc FROM units WHERE project = ? AND status = 'dispatched' AND doc LIKE '%"running_hold"%' ORDER BY id`).all(project) as Row[];
    for (const u of held) {
      const hold = runningHold(u);
      if (!hold) continue;
      const merged = !!hold.pr && store.get("observed_prs", { project, ref: hold.pr })?.state === "MERGED";
      const timed = !!hold.until && hold.until <= now;
      if (!merged && !timed) continue;
      const squad = String(u.squad), slug = String(u.slug);
      const doc = JSON.parse(String(u.doc)) as Row;
      delete doc.running_hold;
      store.fact("unit_hold_released", [{ table: "units", key: { id: u.id }, set: { doc: JSON.stringify(doc), updated_at: now } }],
        { project, squad, payload: { unit: slug, ...(hold.pr ? { pr: hold.pr } : {}), why: hold.why, ...(merged ? {} : { reason: "time" }) } });
      const body = merged
        ? `${hold.pr} merged, so the loop released the hold on unit ${slug} (${hold.why}). Tell its Builder to carry on; the unit's usual pokes resume now.`
        : `The hold on ${slug} (${hold.why}) ended at ${localTime(hold.until!)}. Its PR is ${prState(store, project, doc, squad, slug)}; the loop's usual pokes start again now.${gaveSeat(store, project, squad, slug) ? " Its Builder gave up its seat to another unit; the loop starts it again when a seat is free." : ""}`;
      sendMessage(store, { to: { project, squad, role: "lead", suffix: "" }, from: { project, squad, role: "loop", suffix: "", member: null },
        subject: `Hold released: ${slug}`, body,
        key: `unit-hold-released:${squad}/${slug}:${merged ? hold.pr : `until-${hold.until}`}` }, now);
    }
    return [];
  },
};
export default unitHolds;
