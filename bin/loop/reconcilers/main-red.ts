// main-red.ts — what the loop does while a repo's default branch is red (squad/main-health.ts says when it is).
//
//   card     one Studio card per red spell of a workflow, on the project that owns the repo, with the answers Start a
//            fix, Someone else has it and Ignore until green (fulfil/studio.ts answers it, alerts.ts drops it once a run
//            passed). A day after "Someone else has it" or Dismiss it comes back once, as a reminder. No setting turns
//            it off: Ignore until green does, for one workflow.
//   message  each live Lead of a squad in that repo, in any project, is told once per spell not to ask the operator and
//            not to start a fix, whatever the operator answered; the squad that Start a fix started is not.
import type { Action, Reconciler } from "../core/plugins.ts";
import type { Store } from "../core/store.ts";
import { sendMessage } from "../messages/messages.ts";
import { cardDue, isRed, MAIN_CARD, mainCard, mains, runUrl, type Main } from "../squad/main-health.ts";
import { alertAction } from "./alerts.ts";

function card(store: Store, project: string, m: Main): Action[] {
  const due = cardDue(m);
  if (!due) return [];
  const c = mainCard(m, due === "reminder"), key = `main-red.${m.subject.replace(/[^A-Za-z0-9._-]+/g, "-")}`, spell = m.health.spell!.run;
  return alertAction(store, { project, squad: null, key, episode: due === "reminder" ? `${spell}:reminder` : String(spell), title: c.title, text: c.text,
    option: "", why: c.why, card: MAIN_CARD, fields: c.fields });
}

function liveLeads(store: Store, project: string, repo: string): string[] {
  const rows = store.db.query(`SELECT DISTINCT s.topic FROM squads s
    JOIN config c ON c.project = s.project AND c.file = 'github' AND c.key = 'repo:' || s.repo AND c.value = ?
    JOIN members m ON m.project = s.project AND m.squad = s.topic AND m.role = 'lead' AND COALESCE(m.status, '') NOT IN ('gone', 'closed')
    WHERE s.project = ? AND COALESCE(s.status, '') NOT IN ('closed', 'gone', 'done') AND COALESCE(s.want, '') != 'gone' ORDER BY s.topic`).all(repo, project) as { topic: string }[];
  return rows.map((r) => r.topic);
}

function tellLeads(store: Store, project: string, m: Main, now: number): void {
  const { name, branch, last, spell } = m.health, s = spell!;
  for (const squad of liveLeads(store, project, m.repo)) {
    if (s.fix?.project === project && s.fix.topic === squad) continue;
    sendMessage(store, {
      to: { project, squad, role: "lead", suffix: "" }, from: { project, squad, role: "loop", suffix: "", member: null },
      subject: `Main is red: ${name}`,
      body: `The workflow ${name} fails on ${branch} of ${m.repo}: ${runUrl(m.repo, last.id)}\n`
        + "The operator was told on a board card. Do not ask the operator about it and do not start a fix. A unit that is red only because of this waits for it: `squad-state.sh <state> wait-on <unit> main --why \"<why>\"` pauses its Builder, frees the seat and starts it again once main is green. Go on with work it does not block.",
      key: `main-red:${m.subject}:${s.run}:${project}/${squad}`,
    }, now);
  }
}

const mainRed: Reconciler = {
  name: "main-red",
  run({ store, project, now }) {
    const out: Action[] = [];
    for (const m of mains(store)) {
      const s = m.health.spell;
      if (!s || !isRed(m)) continue;
      if (s.project === project) out.push(...card(store, project, m));
      tellLeads(store, project, m, now);
    }
    return out;
  },
};
export default mainRed;
