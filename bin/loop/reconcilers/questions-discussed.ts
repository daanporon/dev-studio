// questions-discussed — one reminder for a card the operator discussed in the asker's terminal (question-threads U3):
// every open question with a discussedAt (messages/questions.ts) and no reminder yet is listed in one poke per card.
// The reconciler keeps its own record per asking (episodes: subject `<squad>/<id>`, kind `question-discussed`,
// episode_key = asked_at), written once the poke is sent, and never wakes for a question that has it. wake()'s cap
// is no substitute: it keeps one episode per member and reason, so two questions would reset each other, and a card
// rightly left open would end in a "Poke unanswered" alert. A skipped poke writes nothing: a busy role gets it idle.
import { join } from "node:path";
import { discussedAt, entryOf, isObj } from "../messages/questions.ts";
import { wake } from "../pause/wake.ts";
import type { Action, Reconciler } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";

const KIND = "question-discussed";
type Open = { id: string; title: string; asked: number };

const oneLine = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const title = (q: Row) => { const t = oneLine(q.title || q.question); return t.length > 100 ? `${t.slice(0, 99)}…` : t; };

function text(store: Store, project: string, squad: string, qs: Open[]): string {
  const sf = join(store.root, project, "squads", `${squad}.json`), one = qs.length === 1;
  const id = one ? qs[0]!.id : "<id>";
  const named = qs.map((q) => `${q.id} ("${q.title}")`).join(", ");
  return `dev-studio loop: the operator talked with you after you asked ${named}, and ${one ? "it is" : "they are"} still open. ` +
    `${one ? "" : "For each: "}Answered? act on it, then ~/.dev-studio/bin/role/squad-state.sh ${sf} resolve-question ${id} --answer "<their answer>" --via terminal. ` +
    `Moved on? ask the next step with ~/.dev-studio/bin/role/ask-operator.sh ${sf} … --follows ${id} --because "<what they said>", or re-ask under ${id}. ` +
    "Still stands? leave it.";
}

const questionsDiscussed: Reconciler = {
  name: "questions-discussed",
  run(ctx) {
    const { store, project, now } = ctx, out: Action[] = [];
    const cards = new Map<string, { squad: string; wt: string; qs: Open[] }>();
    const rows = store.db.query("SELECT squad, id, asked_at, doc FROM questions WHERE project = ? AND status = 'open' ORDER BY seq").all(project) as Row[];
    for (const r of rows) {
      const q = entryOf(r);
      if (!isObj(q) || discussedAt(store, project, q) === null) continue;
      const squad = String(r.squad), id = String(r.id), wt = String(q.card_wt);
      if (store.get("episodes", { project, subject: `${squad}/${id}`, kind: KIND })?.episode_key === String(r.asked_at)) continue;
      const key = `${squad}\n${wt}`, card = cards.get(key) ?? { squad, wt, qs: [] };
      card.qs.push({ id, title: title(q), asked: Number(r.asked_at) });
      cards.set(key, card);
    }
    for (const { squad, wt, qs } of cards.values()) {
      const episode = `${squad}:${qs.map((q) => q.id).sort().join(",")}@${Math.max(...qs.map((q) => q.asked))}`;
      const w = wake(ctx, wt, text(store, project, squad, qs), KIND, episode);
      out.push(...w.actions);
      if (w.status !== "sent") continue;
      for (const q of qs) store.upsert("episodes", { project, subject: `${squad}/${q.id}`, kind: KIND },
        { squad, episode_key: String(q.asked), state: "sent", source: "loop", started_at: now, observed_at: now });
    }
    return out;
  },
};

export default questionsDiscussed;
