// asked.ts — the operator's questions to squad members and their answers (agent-question-inbox U1).
// A question is a `messages` row (kind `question`, from the operator, needs a reply, to `<project>/<squad>/<role>`);
// the member answers with `ds msg reply <id>` (messages.ts `reply()`), which writes a `reply` row to the receiver
// `operator` of the question's own squad. That row's `read_at` is "the operator has seen this answer": no column.
// The board (GET /api/asked, POST /api/ask, POST /api/asked-seen), MCP and `ds ask` / `ds asked` share these.
import { randomUUID } from "node:crypto";
import type { Row, Store } from "../core/store.ts";
import { askProblem } from "../chat/limits.ts";
import { OPERATOR, RECEIVER_RUNNING, receiverWt, roleName, sendMessage, splitRole, type Addr, type Message } from "./messages.ts";

export const PAGE = 50;
export const STATES = ["all", "waiting", "new", "answered"] as const;
export type AskState = (typeof STATES)[number];

/** The question text as stored (CR LF and CR become LF, trimmed), or the refusal. */
export function askText(raw: unknown): { text: string } | { error: string } {
  if (typeof raw !== "string") return { error: "text must be a string" };
  const t = raw.replace(/\r\n?/g, "\n").trim(), why = askProblem(raw);
  if (why) return { error: why };
  return t ? { text: t } : { error: "ask something: the text is empty" };
}

/** `thinker` / `builder-u1-x` → the member address in this squad; the refusal when the squad is closed or no such
 *  member runs (an ended member would never answer: the question would sit as `ended` from the start). */
export function askTarget(s: Store, project: string, squad: string, want: string): { to: Addr } | { error: string; status: number } {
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

/** Store one question from the operator; returns the message row. `via` is `board`, `mcp:<client>` or `ds`. */
export function askQuestion(s: Store, o: { to: Addr; text: string; via: string }): Message {
  const { message } = sendMessage(s, {
    to: o.to, from: { project: o.to.project, squad: null, role: OPERATOR, suffix: "", member: null },
    subject: subjectOf(o.text), body: o.text, kind: "question", needsReply: true, key: `ask:${randomUUID()}`, via: o.via,
  });
  return message;
}

// One question row with its answers' counts and the state the board marks it with: `new` (an answer not seen),
// `answered` (all answers seen), `waiting` (no answer, the member runs), `ended` (no answer, the member ended).
const ANS = "a.reply_to = m.id AND a.kind = 'reply' AND a.to_role = 'operator'";
const ASKED = "m.kind = 'question' AND m.from_role = 'operator'";
const BASE = `SELECT m.*,
    (SELECT COUNT(*) FROM messages a WHERE ${ANS}) AS n_answers,
    (SELECT COUNT(*) FROM messages a WHERE ${ANS} AND a.read_at IS NULL) AS n_unseen,
    COALESCE((SELECT MAX(a.sent_at) FROM messages a WHERE ${ANS}), m.sent_at) AS activity,
    ${RECEIVER_RUNNING} AS running
  FROM messages m WHERE ${ASKED}`;
const STATE = "CASE WHEN n_answers > 0 THEN CASE WHEN n_unseen > 0 THEN 'new' ELSE 'answered' END WHEN running THEN 'waiting' ELSE 'ended' END";

export type Answer = { id: number; body: string; answered_at: number; seen: boolean };
export type Asked = {
  id: number; project: string; squad: string; to: string; subject: string; text: string; asked_at: number; activity: number;
  state: "waiting" | "new" | "answered" | "ended"; seen: boolean; answers: Answer[];
};

/** The `<activity>:<id>` cursor of a row, and its parse (null: malformed). */
export const cursorOf = (r: { activity: number; id: number }) => `${r.activity}:${r.id}`;
export function parseCursor(v: unknown): { activity: number; id: number } | null {
  const m = /^(\d{1,15}):(\d{1,15})$/.exec(String(v ?? ""));
  return m ? { activity: Number(m[1]), id: Number(m[2]) } : null;
}

/** The operator's questions, latest activity first (the newest answer's time, else the question's), a page at a time.
 *  `before` is the previous page's `older` cursor. `state` leaves out the rest: `waiting`, `new` (an answer not seen),
 *  `answered` (every answer seen); `all` also holds `ended`. `older` is the cursor of the next page, null at the end. */
export function askedList(s: Store, o: { project?: string; squad?: string; state?: AskState; before?: string; limit?: number } = {}):
  { asked: Asked[]; older: string | null; new_answers: number } | { error: string } {
  const limit = Math.min(Math.max(Math.floor(o.limit ?? PAGE), 1), 200);
  const where: string[] = [], args: (string | number)[] = [];
  if (o.project) { where.push("project = ?"); args.push(o.project); }
  if (o.squad) { where.push("squad = ?"); args.push(o.squad); }
  if (o.state && o.state !== "all") {
    if (!(STATES as readonly string[]).includes(o.state)) return { error: `state is one of ${STATES.join(", ")}` };
    where.push("state = ?"); args.push(o.state);
  }
  if (o.before !== undefined && o.before !== "") {
    const c = parseCursor(o.before);
    if (!c) return { error: "before is <activity>:<id>, the older cursor of the previous page" };
    where.push("(activity < ? OR (activity = ? AND id < ?))"); args.push(c.activity, c.activity, c.id);
  }
  const rows = s.db.query(`SELECT * FROM (SELECT *, ${STATE} AS state FROM (${BASE})) ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY activity DESC, id DESC LIMIT ${limit + 1}`).all(...args) as Row[];
  const page = rows.slice(0, limit), ids = page.map((r) => Number(r.id));
  const answers = new Map<number, Answer[]>();
  if (ids.length) {
    for (const a of s.db.query(`SELECT * FROM messages a WHERE a.kind = 'reply' AND a.to_role = 'operator' AND a.reply_to IN (${ids.map(() => "?").join(",")}) ORDER BY a.id`).all(...ids) as Row[]) {
      const k = Number(a.reply_to);
      answers.set(k, [...(answers.get(k) ?? []), { id: Number(a.id), body: String(a.body ?? ""), answered_at: Number(a.sent_at), seen: a.read_at != null }]);
    }
  }
  const asked = page.map((r): Asked => ({
    id: Number(r.id), project: String(r.project), squad: String(r.squad), to: roleName(String(r.to_role), String(r.to_suffix ?? "")),
    subject: String(r.subject ?? ""), text: String(r.body ?? ""), asked_at: Number(r.sent_at), activity: Number(r.activity),
    state: String(r.state) as Asked["state"], seen: Number(r.n_answers) > 0 && Number(r.n_unseen) === 0, answers: answers.get(Number(r.id)) ?? [],
  }));
  return { asked, older: rows.length > limit ? cursorOf(asked[asked.length - 1]) : null, new_answers: newAnswerCount(s, { project: o.project }) };
}

/** The questions with an answer the operator has not seen: the board's chip. */
export function newAnswerCount(s: Store, o: { project?: string } = {}): number {
  const r = s.db.query(`SELECT COUNT(*) AS n FROM messages m WHERE ${ASKED}${o.project ? " AND m.project = ?" : ""}
    AND EXISTS (SELECT 1 FROM messages a WHERE ${ANS} AND a.read_at IS NULL)`).get(...(o.project ? [o.project] : [])) as Row | null;
  return Number(r?.n ?? 0);
}

/** The operator has seen the answers to these questions: their reply rows get `read_at`. Returns the questions
 *  that had unseen answers (the chip drops by that many); others, or questions of another project, are left alone. */
export function markSeen(s: Store, ids: number[], o: { project?: string } = {}, at = Math.floor(Date.now() / 1000)): number[] {
  const hit = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0).filter((id) => {
    const m = s.get("messages", { id }) as Row | null;
    return m && isAsked(m) && (!o.project || m.project === o.project)
      && !!s.db.query("SELECT 1 FROM messages a WHERE a.reply_to = ? AND a.kind = 'reply' AND a.to_role = 'operator' AND a.read_at IS NULL").get(id);
  });
  if (!hit.length) return [];
  const rows = s.db.query(`SELECT id, project, squad FROM messages WHERE reply_to IN (${hit.map(() => "?").join(",")}) AND kind = 'reply' AND to_role = 'operator' AND read_at IS NULL`).all(...hit) as Row[];
  s.fact("answers_seen", rows.map((r) => ({ table: "messages", key: { id: Number(r.id) }, set: { read_at: at } })),
    { project: String(rows[0].project), squad: String(rows[0].squad), payload: { questions: hit, answers: rows.map((r) => Number(r.id)) } });
  return hit;
}
const isAsked = (m: Row) => m.kind === "question" && m.from_role === OPERATOR;
