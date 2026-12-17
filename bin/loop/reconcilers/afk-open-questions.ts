// afk-open-questions — a second look at the questions already open when an AFK spell starts (conventions/afk.md):
// each Thinker and Lead with such a card gets one poke naming them, so the low and medium ones are decided (asked
// again under the same id with --afk-risk) and the high ones stay. Left alone: a card asked during the spell or
// already rated, a picker or permission prompt, a PR question, a loop or sweep card, and `lfg` squads.
// The record is per member (episodes: subject = its wt, kind `afk-open-questions`, episode_key = the spell id),
// written once the poke is sent, as in questions-discussed; a skipped poke writes nothing, so a busy role gets it
// once idle.
import { join } from "node:path";
import { entryOf, isObj, shortTitle } from "../messages/questions.ts";
import { wake } from "../pause/wake.ts";
import { afkLine, afkSpell } from "../squad/afk.ts";
import type { Action, Reconciler, TickCtx } from "../core/plugins.ts";
import type { Row } from "../core/store.ts";

const KIND = "afk-open-questions";
type Card = { squad: string; wt: string; role: string; ids: string[]; named: string[] };

function openCards({ store, project }: TickCtx, since: number): Card[] {
  const rows = store.db.query(`SELECT q.squad, q.id, q.asked_at, q.doc, s.doc AS squad_doc FROM questions q
    JOIN squads s ON s.project = q.project AND s.topic = q.squad
    WHERE q.project = ? AND q.status = 'open' ORDER BY q.seq`).all(project) as Row[];
  const cards = new Map<string, Card>();
  for (const r of rows) {
    const q = entryOf(r);
    if (!isObj(q) || Number(r.asked_at ?? 0) > since) continue;
    if (q.source === "picker" || q.picker_kind || q.pr != null || q.afk_risk || q.asker === "loop" || q.asker === "sweep") continue;
    if (JSON.parse(String(r.squad_doc ?? "{}")).autonomy === "lfg") continue;
    const squad = String(r.squad), asker = String(q.asker ?? "").startsWith("thinker") ? "thinker" : "lead";
    const members = store.db.query(`SELECT role, wt FROM members WHERE project = ? AND squad = ? AND role IN ('lead', 'thinker')
      AND wt IS NOT NULL AND COALESCE(status, '') != 'gone' ORDER BY id DESC`).all(project, squad) as Row[];
    // The card's own worktree says who asked; a card with none of theirs goes by its asker.
    const own = members.filter((m) => m.wt === q.card_wt);
    const m = own.find((x) => x.role === asker) ?? own[0] ?? members.find((x) => x.role === asker);
    if (!m) continue;
    const wt = String(m.wt), key = `${squad}\n${wt}`;
    const card = cards.get(key) ?? { squad, wt, role: String(m.role), ids: [], named: [] };
    card.ids.push(String(r.id));
    card.named.push(`${r.id} ("${shortTitle(q)}")`);
    cards.set(key, card);
  }
  return [...cards.values()];
}

function text({ store, project, now }: TickCtx, c: Card): string {
  const head = `dev-studio loop: ${afkLine(store, project, now)}. Still open from before: ${c.named.join(", ")}. ` +
    "Look at each again with the rules in ~/.dev-studio/conventions/afk.md: a high one (cannot be undone, security or access, " +
    "other people, a new squad, something nobody asked for outside the plan's goal, the operator wants to choose) stays on the board, leave it. " +
    "A follow-up (fix, file or drop) and a plan change of about one unit that serves the approved plan's goal are medium, " +
    "unless the high list in that file applies (cost, secrets, held work, something parked or declined). " +
    "Rate what happens if your recommended option is taken; a high one stops the work that rests on it, and if you would carry on " +
    "with your pick anyway, decide it as medium (--unit or --doc) when the rules allow, else that work waits. ";
  if (c.role === "lead") {
    return head + "A Lead only says high: send each low or medium one to your Thinker to decide, with its id, options and your " +
      `recommendation: ~/.dev-studio/bin/role/send-role.sh ${c.squad} thinker "<subject>" "<body>".`;
  }
  const sf = join(store.root, project, "squads", `${c.squad}.json`);
  return head + `Decide each low or medium one: ask it again under the same id with ~/.dev-studio/bin/role/ask-operator.sh ${sf} <id> thinker ` +
    '<true|false> … --recommend <n|label> --why "<why>" --afk-risk low|medium --risk-why "<one line>" [--unit <slug> | --doc <plan>].';
}

const afkOpenQuestions: Reconciler = {
  name: KIND,
  run(ctx) {
    const { store, project, now } = ctx, out: Action[] = [];
    const spell = afkSpell(store, project, now);
    if (!spell) return out;
    const key = String(spell.id);
    for (const c of openCards(ctx, spell.started_at)) {
      const record = { project, subject: c.wt, kind: KIND };
      if (store.get("episodes", record)?.episode_key === key) continue;
      const w = wake(ctx, c.wt, text(ctx, c), KIND, `${key}:${c.ids.sort().join(",")}`);
      out.push(...w.actions);
      if (w.status !== "sent") continue;
      store.upsert("episodes", record, { squad: c.squad, episode_key: key, state: "sent", source: "loop", started_at: now, observed_at: now });
    }
    return out;
  },
};
export default afkOpenQuestions;
