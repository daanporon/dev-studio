// fulfil/tracker.ts — kind `tracker.comment` (linear-tracker U4): post one stop's comment on its unit's ticket,
// built when it runs (squad/tracker.ts stopComment: why it stopped, what is left, branch and PR). A failed post
// retries; given up, it raises one card for the unit (episode tracker-comment) and a `tracker_comment_failed` event.
import type { Exec, Fulfiller, Result } from "../core/actuator.ts";
import { alert } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { payloadOf } from "../core/kinds.ts";
import { ticketOf } from "../../tracker/tracker.ts";
import { stopComment, subjectOf } from "../squad/tracker.ts";

async function post(a: Action, x: Exec): Promise<Result> {
  const { store } = x, p = payloadOf<"tracker.comment">(a), squad = String(a.squad ?? "");
  const tracker = x.act.tracker(store, a.project);
  if (!tracker) return { dropped: "tracker none" };
  const ticket = ticketOf(store.get("units", { project: a.project, squad, slug: p.unit }));
  const body = ticket ? stopComment(store, a.project, squad, p.unit, p.stop, p.ref) : null;
  if (!ticket || !body) return { dropped: "no ticket or no stop record" };
  const r = await tracker.comment(ticket, body);
  if (!r.ok) return { retry: r.error };
  store.event("tracker_commented", { project: a.project, squad, unit: p.unit, payload: { ticket, stop: p.stop, ref: p.ref, tracker: tracker.name } });
  return { done: true, result: `commented on ${ticket}` };
}

const trackerComment: Fulfiller = {
  name: "tracker",
  kinds: ["tracker.comment"],
  run: () => [],
  exec(a, x) {
    const p = payloadOf<"tracker.comment">(a);
    if (!a.project || !a.squad || !p.unit || !p.stop || !p.ref) return { failed: "a tracker comment needs a project, squad, unit, stop and ref" };
    return { background: post(a, x) };
  },
  async giveUp(a, x, why) {
    const p = payloadOf<"tracker.comment">(a), squad = String(a.squad ?? "");
    x.store.event("tracker_comment_failed", { project: a.project, squad, unit: p.unit, payload: { stop: p.stop, ref: p.ref, error: why } });
    const o = await alert(x.store, a.project, subjectOf(squad, p.unit), "tracker-comment",
      `The loop could not post the ${p.stop} comment on the ticket of ${p.unit}: ${why}. Add the note to the ticket by hand, or fix the tracker setup (docs/USAGE.md, "Tickets in Linear").`,
      { title: "Tracker comment failed", fields: { kind: "tracker", squad, unit: p.unit, stop: p.stop }, who: { squad, unit: p.unit } });
    return o.code === 0;
  },
};
export default trackerComment;
