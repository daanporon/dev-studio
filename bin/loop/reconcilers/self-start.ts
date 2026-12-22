// self-start.ts — the Studio cards of a small plan that started by itself (squad/self-start.ts): what was started, with
// OK and Stop it, and after Stop it what the stop holds and how to release it. One card per plan and per state it can
// be in (its stage); fulfil/studio.ts answers a card, alerts.ts takes down one whose stage passed. A stopped plan that is
// still approved (the take-back of the press failed) gets a `plan-revoke` request, one open at a time, until it is not.
import type { Reconciler } from "../core/plugins.ts";
import type { Store } from "../core/store.ts";
import { selfStartCards, STARTED_CARD, STOP_WHY, STOPPED_CARD, stoppedButApproved } from "../squad/self-start.ts";
import { alertAction } from "./alerts.ts";

const asked = (s: Store, project: string, squad: string, plan: string): boolean =>
  s.db.query("SELECT 1 FROM requests WHERE kind = 'plan-revoke' AND project = ? AND squad = ? AND done_at IS NULL AND json_extract(payload, '$.plan') = ?").get(project, squad, plan) !== null;

const selfStart: Reconciler = {
  name: "self-start",
  run: ({ store, project }) => {
    for (const { squad, plan } of stoppedButApproved(store, project))
      if (!asked(store, project, squad, plan)) store.request("plan-revoke", { plan, why: STOP_WHY }, { project, squad, by: "loop:self-start" });
    return selfStartCards(store, project).flatMap(({ d, card: c }) =>
      alertAction(store, { project, squad: null, key: `self-start.${d.id}`, episode: `${c.card}: ${c.stage}`, title: c.title, text: c.text, option: "", why: c.why,
        card: c.card === STARTED_CARD ? STARTED_CARD : STOPPED_CARD, fields: { self_start: d.id, stage: c.stage, options: c.options, acts_on_answer: true } }));
  },
};
export default selfStart;
