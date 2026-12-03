// proposals.ts — a squad doc's proposals and queued questions, changed and written in one place (squad-proposal-handoff U2).
//   setProposal(doc, id, status, o)     a proposal's status (`dismissed` stamps dismissed_at and why; `spawned` may name spawned_as)
//   dropEntry(doc, id)                  a waiting_on_you entry out (the last one ends waiting-on-you); its card and who else is on it
//   writeSquadDoc(store, …)             load the doc, change it, write it with the store's squad_state fact, answer and sync questions
//   startProposal(store, …)             the squad-start fulfiller's part: the proposal spawned, its questions answered
//   startedTell(id, started)            what the proposing Lead reads about a start (approve-fix and the board's Start)
//   dismissedTell(id, topic, why)       what the proposing Lead reads about a dismissal (dismiss-fix and the board's Dismiss)
//   tellLead(store, …)                  the message to the proposing Lead: one loop.db row per key, no Orca terminal
//   tellLeadFromTerminal(…)             tellLead for approve-fix and dismiss-fix, which hold no store of their own
// A ref with topic "" is a project-level proposal (U10, squad/project-proposals.ts): proposalOf and startProposal read
// and write its `project_proposals` row instead of a squad doc.
// `squad-state.sh set-proposal-status` and `resolve-question` write through these, and so does the `squad-start` fulfiller
// (fulfil/squad-start.ts) inside its own transaction, with the wish and the finish. The fulfiller never shells out to
// squad-state.sh: a child would wait on the loop's write lock.
import { now, open, type Row, type Store } from "../core/store.ts";
import { docRows, pruneSquad } from "../db/import-json.ts";
import { squadDoc } from "../db/export-json.ts";
import * as questions from "../messages/questions.ts";
import { OPERATOR, sendMessage } from "../messages/messages.ts";
import { openProposal } from "../../board/needs-rules.ts";
import { projectProposal, startProjectProposal } from "./project-proposals.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;
export type Answer = { id: string; text: string; via: questions.Via };
export type ProposalRef = { topic: string; id: string };   // topic "": a project-level proposal (U10)

// A squad-start filed for this proposal and not yet done. The Start rules and the board's Dismiss refuse it, so a start
// and a dismiss of one proposal are never both pending; the board's card reads it as "starting".
export const startingProposal = (s: Store, project: string, ref: ProposalRef): boolean =>
  !!s.db.query(`SELECT id FROM requests WHERE kind = 'squad-start' AND project = ? AND done_at IS NULL
    AND json_extract(payload, '$.proposal.topic') = ? AND json_extract(payload, '$.proposal.id') = ?`).get(project, ref.topic, ref.id);
// `board` names the project whose board held it, when that is not the Lead's own (proposal-home U2).
export const startedTell = (id: string, started: string, board?: string) => ({ subject: `proposal ${id} started`,
  body: `proposal ${id}${board ? ` on ${board}'s board` : ""} started as ${started}` });
export const dismissedTell = (id: string, topic: string, why: string, board?: string) => ({ subject: `proposal ${id} dismissed`,
  body: `operator dismissed proposal ${id}${board ? ` on ${board}'s board` : ""} (${topic}): ${why}. Don't propose it again unless asked; journal it.` });

export type Told = { told: true } | { told: false; told_why: string };
// A row, not send-role.sh: the loop's own children have no Orca terminal, and send-role.sh refuses a suspended squad,
// whose Lead reads its inbox on resume.
// Never throws: the action it reports already stands, so a row that could not be written is said in the result.
export function tellLead(s: Store, project: string, squad: string, m: { subject: string; body: string; key: string }, at: number): Told {
  try {
    sendMessage(s, { to: { project, squad, role: "lead", suffix: "" }, from: { project, squad: null, role: OPERATOR, suffix: "", member: null }, ...m }, at);
    return { told: true };
  } catch (e) { return { told: false, told_why: (e as Error)?.message ?? String(e) }; }
}

// The terminal's key has the board's shape with the time where the board has its request id: the commands only tell
// after they changed the proposal, and a restored proposal dismissed or started again is a new message.
export function tellLeadFromTerminal(project: string, squad: string, event: "started" | "dismissed", id: string, m: { subject: string; body: string }): Told {
  let s: Store | undefined;
  try {
    s = open();
    return tellLead(s, project, squad, { ...m, key: `proposal-${event}:${project}/${squad}:${id}:terminal-${Date.now()}` }, now());
  } catch (e) { return { told: false, told_why: (e as Error)?.message ?? String(e) }; }
  finally { s?.close(); }
}

export const PROPOSAL_STATUSES = ["proposed", "approved", "spawned", "dismissed"] as const;

const arr = (v: unknown): Doc[] => (Array.isArray(v) ? v : []);
// Doc timestamps read the wall clock, as squad-state.sh's always did (DS_NOW pins only db times).
const nowDate = () => new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

export function setProposal(doc: Doc, id: string, status: string, o: { why?: string; spawned_as?: string } = {}): void {
  doc.proposed_squads = arr(doc.proposed_squads).map((p) => {
    if (p?.id !== id) return p;
    const { dismissed_at: _da, why: _w, ...rest } = p;
    if (status === "dismissed") return { ...rest, status, dismissed_at: nowDate(), why: o.why ?? "" };
    return { ...rest, status, ...(o.spawned_as ? { spawned_as: o.spawned_as } : {}) };
  });
}

// `wt` is the entry's card (ask-operator.sh's NEEDS YOU note), "" when it has none; `left` counts the entries still on it.
export function dropEntry(doc: Doc, id: string): { wt: string; left: number } {
  const wy = arr(doc.waiting_on_you);
  const card = wy.find((e) => e?.id === id)?.card_wt;
  const wt = card === undefined || card === null || card === false ? "" : typeof card === "string" ? card : JSON.stringify(card, null, 2);
  doc.waiting_on_you = wy.filter((e) => e?.id !== id);
  if (doc.status === "waiting-on-you" && doc.waiting_on_you.length === 0) doc.status = "running";
  return { wt, left: arr(doc.waiting_on_you).filter((e) => e?.card_wt === card).length };
}

// One write of a squad doc through the store, in one transaction (nested in the caller's when it has one).
export function writeSquadDoc<T>(store: Store, project: string, topic: string, change: (doc: Doc) => T,
  o: { cmd: string; args: string[]; answers?: Answer[]; load?: () => Doc }): T {
  return store.tx(() => {
    const doc = o.load ? o.load() : (squadDoc(store, project, topic) ?? {});
    const out = change(doc);
    store.fact("squad_state", docRows(project, topic, doc, now()), { project, squad: topic, payload: { cmd: o.cmd, args: o.args } });
    store.db.run("UPDATE members SET status = 'running' WHERE project = ? AND squad = ? AND doc IS NOT NULL AND (status IS NULL OR status = 'gone')", [project, topic]);
    pruneSquad(store, project, topic, doc);
    for (const a of o.answers ?? []) questions.answer(store, project, topic, a.id, a.text, a.via);
    questions.sync(store, project, topic, arr(doc.waiting_on_you));
    return out;
  });
}

// A live squad's proposal by id: the squad not closed, its doc still in the store. Topic "": the project's own
// proposal (squad null), in a squad proposal's shape (`topic` its slug); null when the project is unknown.
export function proposalOf(store: Store, project: string, topic: string, id: string): { squad: Row | null; proposal: Doc | null } | null {
  if (topic === "") {
    if (!store.db.query("SELECT 1 FROM projects WHERE label = ?").get(project)) return null;
    const p = projectProposal(store.db, project, id);
    return { squad: null, proposal: p && { id: p.id, topic: p.slug, framing: p.framing, status: p.status, type: p.type, start: p.start,
      autonomy: p.autonomy, from: p.from, spawned_as: p.spawned_as, why: p.why } };
  }
  const squad = store.db.query("SELECT * FROM squads WHERE project = ? AND topic = ? AND doc IS NOT NULL AND COALESCE(status, '') != 'closed'").get(project, topic) as Row | null;
  if (!squad) return null;
  let doc: Doc = {};
  try { doc = JSON.parse(String(squad.doc)) ?? {}; } catch { /* no proposals */ }
  return { squad, proposal: arr(doc.proposed_squads).find((p) => p?.id === id) ?? null };
}

// The squad-start fulfiller's write, inside its transaction: refused (nothing written) when the proposal is gone or no
// longer open; otherwise the proposal is `spawned` as `started`, and the question under its id (a testing ask, as
// approve-fix answers it) and its `answers` question are answered `started squad <started>`. Returns the cards those
// questions sat on, for the caller to clear after the commit.
export function startProposal(store: Store, project: string, ref: ProposalRef, started: string, via: questions.Via): { error: string } | { cards: string[] } {
  if (ref.topic === "") return startProjectProposal(store, project, ref.id, started);
  return store.tx(() => {
    const found = proposalOf(store, project, ref.topic, ref.id);
    if (!found?.proposal) return { error: `squad ${ref.topic} has no proposal ${ref.id}` };
    if (!openProposal(found.proposal)) return { error: `proposal ${ref.id} is already ${found.proposal.status}` };
    const answers = found.proposal.answers;
    const ids = [...new Set([ref.id, ...(typeof answers === "string" && answers ? [answers] : [])])];
    const text = `started squad ${started}`, cards: string[] = [];
    writeSquadDoc(store, project, ref.topic, (d) => {
      setProposal(d, ref.id, "spawned", { spawned_as: started });
      for (const q of ids) { const { wt } = dropEntry(d, q); if (wt && !cards.includes(wt)) cards.push(wt); }
    }, { cmd: "squad-start", args: [ref.id, started], answers: ids.map((id) => ({ id, text, via })) });
    return { cards };
  });
}
