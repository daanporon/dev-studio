// unit-holds — a running hold that names an outside PR ends when that PR merges (ds-feedback-triage-plan U9).
// `squad-state set-unit-hold <slug> on --why <text> --pr <owner/repo#n>` on a dispatched unit records
// `running_hold` (squad/running-hold.ts); the github observer watches that PR (observers/github.ts). Once its
// observed_prs row reads MERGED, the hold is dropped from the unit (fact `unit_hold_released`) and the Lead
// gets one message saying so; the unit's usual pokes resume on the next tick. A closed, unmerged PR keeps the
// hold: the Lead decides (set-unit-hold <slug> off). A hold with no PR is released by hand only.
import type { Reconciler } from "../core/plugins.ts";
import type { Row } from "../core/store.ts";
import { sendMessage } from "../messages/messages.ts";
import { runningHold } from "../squad/running-hold.ts";

const unitHolds: Reconciler = {
  name: "unit-holds",
  run({ store, project, now }) {
    const held = store.db.query(`SELECT id, squad, slug, status, doc FROM units WHERE project = ? AND status = 'dispatched' AND doc LIKE '%"running_hold"%' ORDER BY id`).all(project) as Row[];
    for (const u of held) {
      const hold = runningHold(u);
      if (!hold?.pr || store.get("observed_prs", { project, ref: hold.pr })?.state !== "MERGED") continue;
      const squad = String(u.squad), slug = String(u.slug);
      const doc = JSON.parse(String(u.doc)) as Row;
      delete doc.running_hold;
      store.fact("unit_hold_released", [{ table: "units", key: { id: u.id }, set: { doc: JSON.stringify(doc), updated_at: now } }],
        { project, squad, payload: { unit: slug, pr: hold.pr, why: hold.why } });
      sendMessage(store, { to: { project, squad, role: "lead", suffix: "" }, from: { project, squad, role: "loop", suffix: "", member: null },
        subject: `Hold released: ${slug}`,
        body: `${hold.pr} merged, so the loop released the hold on unit ${slug} (${hold.why}). Tell its Builder to carry on; the unit's usual pokes resume now.`,
        key: `unit-hold-released:${squad}/${slug}:${hold.pr}` }, now);
    }
    return [];
  },
};
export default unitHolds;
