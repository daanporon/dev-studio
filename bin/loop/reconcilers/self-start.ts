// self-start.ts — the Studio cards of a small plan that started by itself (squad/self-start.ts): what was started, with
// OK and Stop it, and after Stop it what the stop holds and how to release it. One card per plan and per state it can
// be in (its stage); fulfil/studio.ts answers a card, alerts.ts takes down one whose stage passed.
import type { Reconciler } from "../core/plugins.ts";
import { selfStartCards } from "../squad/self-start.ts";
import { alertAction } from "./alerts.ts";

const selfStart: Reconciler = {
  name: "self-start",
  run: ({ store, project }) => selfStartCards(store, project).flatMap(({ d, card: c }) =>
    alertAction(store, { project, squad: null, key: `self-start.${d.id}`, episode: `${c.card}: ${c.stage}`, title: c.title, text: c.text, option: "", why: c.why,
      card: c.card, fields: { self_start: d.id, stage: c.stage, options: c.options, acts_on_answer: true } })),
};
export default selfStart;
