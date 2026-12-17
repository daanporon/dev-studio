// asked.ts — the operator's questions to squad members and their answers (agent-question-inbox U1).
// A question is a `messages` row (kind `question`, from the operator, needs a reply, to `<project>/<squad>/<role>`);
// the member answers with `ds msg reply <id>` (messages.ts `reply()`), which writes a `reply` row to the receiver
// `operator` of the question's own squad. That row's `read_at` is "the operator has seen this answer": no column.
// The board (GET /api/asked, POST /api/ask, POST /api/asked-seen, POST /api/asked-clear), MCP and `ds ask` / `ds asked`
// share these. A root question's `cleared_at` hides its card (clearAsked): never a delete.
import { randomUUID } from "node:crypto";
import { now, type Row, type Store } from "../core/store.ts";
import { askProblem } from "../chat/limits.ts";
import { STUDIO_SQUAD, studioView } from "../squad/studio.ts";
import { OPERATOR, RECEIVER_RUNNING, receiverWt, roleName, sendMessage, splitRole, type Addr, type Message } from "./messages.ts";

export const PAGE = 50;
export const STATES = ["all", "waiting", "new", "answered", "cleared"] as const;
export type AskState = (typeof STATES)[number];

/** The question text as stored (CR LF and CR become LF, trimmed), or the refusal. */
export function askText(raw: unknown): { text: string } | { error: string } {
  if (typeof raw !== "string") return { error: "text must be a string" };
  const t = raw.replace(/\r\n?/g, "\n").trim(), why = askProblem(raw);
  if (why) return { error: why };
  return t ? { text: t } : { error: "ask something: the text is empty" };
}

/** The project's Studio as a receiver (`_studio` / `studio`): the loop must hold its terminal (the only one it types
 *  a poke into) and the adopted member must run; anything else is refused, so no question waits for nobody. */
function studioTarget(s: Store, project: string, want: string): { to: Addr } | { error: string; status: number } {
  if (want !== "studio") return { status: 400, error: `the Studio is asked as role 'studio', not '${want}'` };
  const v = studioView(s, project);
  if (!v) return { status: 404, error: `project '${project}' has no Studio` };
  const to: Addr = { project, squad: STUDIO_SQUAD, role: "studio", suffix: "" };
  if (!v.member?.handle && v.candidates.length) return { status: 409, error: `the Studio of '${project}' is running but the loop has not adopted its terminal: see its card under Needs you, or ask again in a minute` };
  if (!v.member?.handle || receiverWt(s, to) !== v.wt) return { status: 409, error: `the Studio of '${project}' is not running: start it, then ask again` };
  return { to };
}

/** `thinker` / `builder-u1-x` → the member address in this squad; the refusal when the squad is closed or no such
 *  member runs (an ended member would never answer: the question would sit as `ended` from the start). */
export function askTarget(s: Store, project: string, squad: string, want: string): { to: Addr } | { error: string; status: number } {
  if (squad === STUDIO_SQUAD) return studioTarget(s, project, want);
  const sq = s.get("squads", { project, topic: squad });
  if (!sq) return { status: 404, error: `no squad '${squad}' in '${project}'` };
  if (["gone", "closed", "archived"].includes(String(sq.status ?? ""))) return { status: 409, error: `squad '${squad}' is ${sq.status}` };
  const r = splitRole(want);
  if (!r || r.role === "studio") return { status: 400, error: `'${want}' is no squad member role (lead, thinker, builder, reviewer, tester, researcher)` };
  const to: Addr = { project, squad, ...r };
  if (!receiverWt(s, to)) return { status: 404, error: `no running member '${want}' in squad '${squad}'` };
  return { to };
}

const subjectOf = (text: string) => Array.from(text.split("\n")[0].trim()).slice(0, 80).join("");

/** Store one question from the operator; returns the message row. `via` is `board`, `mcp:<client>` or `ds`.
 *  With `followUp` (followUpThread) it is a follow-up: linked to the answer it follows, its body the operator's text,
 *  the marker line and a quote of the previous question and that answer, its subject `Follow-up: <first line>`. */
export function askQuestion(s: Store, o: { to: Addr; text: string; via: string; followUp?: Thread }): Message {
  const f = o.followUp;
  const { message } = sendMessage(s, {
    to: o.to, from: { project: o.to.project, squad: null, role: OPERATOR, suffix: "", member: null },
    subject: subjectOf(f ? `Follow-up: ${o.text}` : o.text), body: f ? followUpBody(o.text, f) : o.text, kind: "question", needsReply: true,
    replyTo: f ? f.answer.id : null, key: `ask:${randomUUID()}`, via: o.via,
  });
  return message;
}

// --- follow-ups (agent-question-inbox U5) ------------------------------------------------------------------------
// A follow-up is a question whose `reply_to` is the answer row it follows (never the question: `reply_to = question`
// is what makes a row an answer, here and in messages.ts ANSWERED_BY). A thread is a root question (`reply_to` NULL)
// and every follow-up reached by walking question → answer → follow-up. Its body carries the earlier question and
// answer after a fixed marker line, so a cleared member still knows what "yes, do that" means; readers show only the
// part before the marker (askedText), and a quote is always cut text, so quotes never nest.
export const MARKER = /\n*^--- earlier in this thread: #\d+ \/ #\d+ ---$/m;
export const QUOTE_MAX = 1500;
/** The operator's own text of a question body: the part before the follow-up marker. */
export const askedText = (body: string) => { const m = MARKER.exec(body); return m ? body.slice(0, m.index) : body; };

export type Thread = {
  root: Row; to: Addr; question: { id: number; text: string }; answer: { id: number; body: string; by: string };
};
const quote = (t: string) => t.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
function followUpBody(text: string, t: Thread): string {
  const cut = Array.from(t.answer.body), long = cut.length > QUOTE_MAX;
  const ans = long ? `${cut.slice(0, QUOTE_MAX).join("").trimEnd()}\n… (the rest: ds msg show ${t.answer.id})` : t.answer.body;
  return `${text}\n\n--- earlier in this thread: #${t.question.id} / #${t.answer.id} ---\nThe operator asked (#${t.question.id}):\n${quote(t.question.text)}\n\n`
    + `${t.answer.by} answered (#${t.answer.id}):\n${quote(ans)}`;
}

// The thread of every root the `roots` condition selects, as (qid, root) pairs: the root and its follow-ups.
const ANSWER_OF = (q: string) => `a.reply_to = ${q} AND a.kind = 'reply' AND a.to_role = 'operator'`;
const THREAD = (roots: string) => `WITH RECURSIVE th(qid, root) AS (
    SELECT m.id, m.id FROM messages m WHERE ${ASKED} AND m.reply_to IS NULL${roots}
    UNION
    SELECT f.id, th.root FROM th JOIN messages a ON ${ANSWER_OF("th.qid")}
      JOIN messages f ON f.reply_to = a.id AND f.kind = 'question' AND f.from_role = 'operator')`;

/** The root question of question `q` (itself when it is a root); null when a link on the way is no thread link. */
function rootOf(s: Store, q: Row): Row | null {
  for (let i = 0; i < 1000 && q; i++) {
    if (!isAsked(q)) return null;
    if (q.reply_to == null) return q;
    const a = s.get("messages", { id: Number(q.reply_to) }) as Row | null;
    if (!a || a.kind !== "reply" || a.to_role !== OPERATOR) return null;
    q = s.get("messages", { id: Number(a.reply_to) }) as Row;
  }
  return null;
}

/** Answer `id` → the thread a follow-up on it joins: its root, the member it goes to (the root's: same role and
 *  suffix), and the question and answer it quotes. Refused: an id that is no answer to a question the operator asked
 *  (404), a thread whose newest question still waits (409), an answer that is not the thread's newest (409), and a
 *  member that no longer runs (askTarget). Every front (board, `ds ask --follow-up`, MCP) calls this one. */
export function followUpThread(s: Store, id: number): Thread | { error: string; status: number } {
  const a = Number.isInteger(id) && id > 0 ? s.get("messages", { id }) as Row | null : null;
  const q = a && a.kind === "reply" && a.to_role === OPERATOR && a.reply_to != null ? s.get("messages", { id: Number(a.reply_to) }) as Row | null : null;
  const root = q ? rootOf(s, q) : null;
  if (!a || !q || !root) return { status: 404, error: `#${id} is no answer to a question you asked` };
  const t = s.db.query(`${THREAD(" AND m.id = ?")} SELECT (SELECT MAX(qid) FROM th) AS q,
      (SELECT MAX(a.id) FROM th JOIN messages a ON ${ANSWER_OF("th.qid")} WHERE th.qid = (SELECT MAX(qid) FROM th)) AS last_a,
      (SELECT MAX(a.id) FROM th JOIN messages a ON ${ANSWER_OF("th.qid")}) AS a`).get(Number(root.id)) as Row;
  if (t.last_a == null) return { status: 409, error: `the thread still waits for an answer to #${t.q}: follow up once it is answered` };
  if (Number(t.a) !== id) return { status: 409, error: `#${id} is not the newest answer in its thread: follow up on #${t.a}` };
  const to = askTarget(s, String(root.project), String(root.squad), roleName(String(root.to_role), String(root.to_suffix ?? "")));
  if ("error" in to) return to;
  return { root, to: to.to, question: { id: Number(q.id), text: askedText(String(q.body ?? "")) },
    answer: { id, body: String(a.body ?? ""), by: roleName(String(a.from_role ?? q.to_role), String(a.from_suffix ?? "")) } };
}

// One question row with its answers' counts and the state the board marks it with: `new` (an answer not seen),
// `answered` (all answers seen), `waiting` (no answer, the member runs), `ended` (no answer, the member ended).
// A card is a thread: its state is `new` when any answer in it is unseen, else its newest question's; its activity
// is its newest question or answer.
const ASKED = "m.kind = 'question' AND m.from_role = 'operator'";
const TA = `th JOIN messages a ON ${ANSWER_OF("th.qid")} WHERE th.root = m.id`;
const BASE = (roots = "") => `${THREAD(roots)}, card AS (SELECT m.*,
    (SELECT COUNT(*) FROM ${TA}) AS n_answers,
    (SELECT COUNT(*) FROM ${TA} AND a.read_at IS NULL) AS n_unseen,
    (SELECT MAX(qid) FROM th WHERE th.root = m.id) AS last_q,
    MAX(COALESCE((SELECT MAX(a.sent_at) FROM ${TA}), 0), (SELECT MAX(q.sent_at) FROM th JOIN messages q ON q.id = th.qid WHERE th.root = m.id)) AS activity,
    ${RECEIVER_RUNNING} AS running
  FROM messages m WHERE ${ASKED} AND m.reply_to IS NULL${roots})`;
// A card the operator cleared and nothing happened in since (questions-pane-content-leak U2): every list leaves it out
// but `cleared`, and so does the chip. A later answer or follow-up moves `activity` past `cleared_at`: shown again.
const HIDDEN = "(cleared_at IS NOT NULL AND cleared_at >= activity)";
const STATE = `CASE WHEN n_unseen > 0 THEN 'new' WHEN EXISTS (SELECT 1 FROM messages a WHERE ${ANSWER_OF("card.last_q")}) THEN 'answered'
  WHEN running THEN 'waiting' ELSE 'ended' END`;
const stateOf = (answers: Answer[], running: boolean): Asked["state"] =>
  answers.length ? (answers.some((a) => !a.seen) ? "new" : "answered") : running ? "waiting" : "ended";

export type Answer = { id: number; body: string; answered_at: number; seen: boolean };
export type FollowUp = { id: number; text: string; asked_at: number; state: Asked["state"]; answers: Answer[] };
export type Asked = {
  id: number; project: string; squad: string; to: string; subject: string; text: string; asked_at: number; activity: number;
  state: "waiting" | "new" | "answered" | "ended"; seen: boolean; answers: Answer[]; follow_ups: FollowUp[];
};

/** The `<activity>:<id>` cursor of a row, and its parse (null: malformed). */
export const cursorOf = (r: { activity: number; id: number }) => `${r.activity}:${r.id}`;
export function parseCursor(v: unknown): { activity: number; id: number } | null {
  const m = /^(\d{1,15}):(\d{1,15})$/.exec(String(v ?? ""));
  return m ? { activity: Number(m[1]), id: Number(m[2]) } : null;
}

/** The operator's cards (a root question and its follow-ups), latest activity first (the thread's newest question or answer), a page at a time.
 *  `before` is the previous page's `older` cursor. `state` leaves out the rest: `waiting`, `new` (an answer not seen),
 *  `answered` (every answer seen); `all` also holds `ended`. Each leaves out a cleared card (HIDDEN); `cleared` lists only
 *  those. `older` is the cursor of the next page, null at the end. */
export function askedList(s: Store, o: { project?: string; squad?: string; state?: AskState; before?: string; limit?: number } = {}):
  { asked: Asked[]; older: string | null; new_answers: number } | { error: string } {
  const limit = Math.min(Math.max(Math.floor(o.limit ?? PAGE), 1), 200);
  const where: string[] = [], args: (string | number)[] = [];
  if (o.project) { where.push("project = ?"); args.push(o.project); }
  if (o.squad) { where.push("squad = ?"); args.push(o.squad); }
  if (o.state && !(STATES as readonly string[]).includes(o.state)) return { error: `state is one of ${STATES.join(", ")}` };
  where.push(o.state === "cleared" ? HIDDEN : `NOT ${HIDDEN}`);
  if (o.state && o.state !== "all" && o.state !== "cleared") { where.push("state = ?"); args.push(o.state); }
  if (o.before !== undefined && o.before !== "") {
    const c = parseCursor(o.before);
    if (!c) return { error: "before is <activity>:<id>, the older cursor of the previous page" };
    where.push("(activity < ? OR (activity = ? AND id < ?))"); args.push(c.activity, c.activity, c.id);
  }
  const rows = s.db.query(`${BASE()} SELECT * FROM (SELECT *, ${STATE} AS state FROM card) WHERE ${where.join(" AND ")}
    ORDER BY activity DESC, id DESC LIMIT ${limit + 1}`).all(...args) as Row[];
  const page = rows.slice(0, limit), ids = page.map((r) => Number(r.id));
  // The page's threads: every question (root or follow-up) with its answers, oldest first.
  const answers = new Map<number, Answer[]>(), ups = new Map<number, Row[]>();
  if (ids.length) {
    const marks = ids.map(() => "?").join(",");
    for (const q of s.db.query(`${THREAD(` AND m.id IN (${marks})`)} SELECT th.root, q.* FROM th JOIN messages q ON q.id = th.qid WHERE th.qid != th.root ORDER BY q.id`).all(...ids) as Row[])
      ups.set(Number(q.root), [...(ups.get(Number(q.root)) ?? []), q]);
    for (const a of s.db.query(`${THREAD(` AND m.id IN (${marks})`)} SELECT a.* FROM th JOIN messages a ON ${ANSWER_OF("th.qid")} ORDER BY a.id`).all(...ids) as Row[]) {
      const k = Number(a.reply_to);
      answers.set(k, [...(answers.get(k) ?? []), { id: Number(a.id), body: String(a.body ?? ""), answered_at: Number(a.sent_at), seen: a.read_at != null }]);
    }
  }
  const asked = page.map((r): Asked => ({
    id: Number(r.id), project: String(r.project), squad: String(r.squad), to: roleName(String(r.to_role), String(r.to_suffix ?? "")),
    subject: String(r.subject ?? ""), text: askedText(String(r.body ?? "")), asked_at: Number(r.sent_at), activity: Number(r.activity),
    state: String(r.state) as Asked["state"], seen: Number(r.n_answers) > 0 && Number(r.n_unseen) === 0, answers: answers.get(Number(r.id)) ?? [],
    follow_ups: (ups.get(Number(r.id)) ?? []).map((f) => {
      const as = answers.get(Number(f.id)) ?? [];
      return { id: Number(f.id), text: askedText(String(f.body ?? "")), asked_at: Number(f.sent_at), state: stateOf(as, !!Number(r.running)), answers: as };
    }),
  }));
  return { asked, older: rows.length > limit ? cursorOf(asked[asked.length - 1]) : null, new_answers: newAnswerCount(s, { project: o.project }) };
}

/** The shown cards (thread roots, not HIDDEN) with an answer anywhere in the thread the operator has not seen: the
 *  board's chip, which so equals the number of `new` cards askedList shows. */
export function newAnswerCount(s: Store, o: { project?: string } = {}): number {
  const r = s.db.query(`${BASE(o.project ? " AND m.project = ?" : "")} SELECT COUNT(*) AS n FROM card WHERE n_unseen > 0 AND NOT ${HIDDEN}`)
    .get(...(o.project ? [o.project, o.project] : [])) as Row | null;
  return Number(r?.n ?? 0);
}

/** The operator has seen the answers of these cards (root question ids): every unseen answer in each root's thread
 *  gets `read_at`. Returns the roots that had unseen answers (the chip drops by that many); a follow-up's id, or a
 *  question of another project, is left alone. */
export function markSeen(s: Store, ids: number[], o: { project?: string } = {}, at = Math.floor(Date.now() / 1000)): number[] {
  const roots = rootsOf(s, ids, o).map((m) => Number(m.id));
  if (!roots.length) return [];
  const rows = s.db.query(`${THREAD(` AND m.id IN (${roots.map(() => "?").join(",")})`)} SELECT a.id, a.project, a.squad, th.root FROM th
    JOIN messages a ON ${ANSWER_OF("th.qid")} WHERE a.read_at IS NULL ORDER BY a.id`).all(...roots) as Row[];
  const hit = roots.filter((id) => rows.some((r) => Number(r.root) === id));
  if (!hit.length) return [];
  s.fact("answers_seen", rows.map((r) => ({ table: "messages", key: { id: Number(r.id) }, set: { read_at: at } })),
    { project: String(rows[0].project), squad: String(rows[0].squad), payload: { questions: hit, answers: rows.map((r) => Number(r.id)) } });
  return hit;
}
const isAsked = (m: Row) => m.kind === "question" && m.from_role === OPERATOR;
type Scope = { project?: string; squad?: string };
/** The ids among `ids` that are root questions the operator asked (of `project` and `squad` when given), each once. */
function rootsOf(s: Store, ids: number[], o: Scope): Row[] {
  return [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0).map((id) => s.get("messages", { id }) as Row | null)
    .filter((m): m is Row => !!m && isAsked(m) && m.reply_to == null && (!o.project || m.project === o.project) && (!o.squad || m.squad === o.squad));
}
/** Set `cleared_at` on these roots: one fact per project, so a board scoped to a project sees its own event. */
function writeCleared(s: Store, kind: "asked_cleared" | "asked_restored", roots: Row[], at: number | null): number[] {
  const by = new Map<string, Row[]>();
  for (const m of roots) by.set(String(m.project), [...(by.get(String(m.project)) ?? []), m]);
  for (const [project, ms] of by) {
    const squads = new Set(ms.map((m) => String(m.squad)));
    s.fact(kind, ms.map((m) => ({ table: "messages", key: { id: Number(m.id) }, set: { cleared_at: at } })),
      { project, squad: squads.size === 1 ? [...squads][0] : null, payload: { questions: ms.map((m) => Number(m.id)) } });
  }
  return roots.map((m) => Number(m.id));
}

/** The operator clears these cards (root question ids) from the Questions page: `cleared_at` hides each until a newer
 *  answer or follow-up (HIDDEN). Returns the roots it cleared; a follow-up's id, or a question of another project (or
 *  squad, when given), is left alone (as markSeen does). Nothing is deleted. */
export function clearAsked(s: Store, ids: number[], o: Scope = {}, at = now()): number[] {
  return writeCleared(s, "asked_cleared", rootsOf(s, ids, o), at);
}

/** The operator brings these cleared cards back: `cleared_at` is NULL again. Returns the roots that were cleared. */
export function restoreAsked(s: Store, ids: number[], o: Scope = {}): number[] {
  return writeCleared(s, "asked_restored", rootsOf(s, ids, o).filter((m) => m.cleared_at != null), null);
}

/** Clear every shown card whose state is `answered` (of `project` and `squad` when given), not just one page of them.
 *  `keep` are root ids left alone: the cards the board still shows as new, whose answers its page load marked seen. */
export function clearAnswered(s: Store, o: Scope = {}, at = now(), keep: number[] = []): number[] {
  const kept = new Set(keep);
  const where = [`NOT ${HIDDEN}`, `(${STATE}) = 'answered'`], args: string[] = [];
  if (o.project) { where.push("project = ?"); args.push(o.project); }
  if (o.squad) { where.push("squad = ?"); args.push(o.squad); }
  const ids = (s.db.query(`${BASE()} SELECT id FROM card WHERE ${where.join(" AND ")} ORDER BY id`).all(...args) as Row[]).map((r) => Number(r.id)).filter((id) => !kept.has(id));
  return ids.length ? clearAsked(s, ids, o, at) : [];
}
