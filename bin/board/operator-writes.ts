// operator-writes.ts — the operator's answer, chat and Start squad rules, shared by the board and the MCP server.
// Every front that writes as the operator (hermes-dev-studio-mcp U1, KTD1): the board (bin/board/board-server.ts, via "board") and the MCP server
// (via "mcp:<client>"). Each write has two halves:
//   <x>Fields(b, via[, o])          the checks that need no loop.db (a refusal here is a 400/403/409 before the store opens)
//   <x>Core(store, b, via[, o])     those checks again, then the loop.db checks and the `requests` row it files
// A refusal is thrown as OperatorRefusal(status, message); the board maps it to `json(status, {error})`.
// The front keeps its own transport rules: the board's same-origin POST (readPost) and its scope, the MCP server's
// client list. An `mcp:*` via is refused what only the board may do: a safety-check (permission) prompt, an
// `lfg` start, attached files and a backend choice.
import { STUDIO_SQUAD } from "../loop/squad/studio.ts";
import type { Row, Store } from "../loop/core/store.ts";
import { cardGrant, useRefused, USE_NOW } from "../loop/capacity/reset-card.ts";
import { answerRefused, openSelfStartCard } from "../loop/squad/self-start.ts";
import { spendCard, spendRefused } from "../loop/squad/spend-card.ts";
import { AUTONOMIES, SQUAD_TYPES, STARTS, TOPIC_RULE, briefError, topicOk } from "../loop/squad/start-rules.ts";
import { answer as answerQuestion, operatorVia, pressRefused, type Via } from "../loop/messages/questions.ts";
import { isHidden } from "../loop/chat/permission.ts";
import { chatProblem } from "../loop/chat/limits.ts";
import { askQuestion, askTarget, askText, clearAnswered, clearAsked, followUpThread, markSeen, newAnswerCount, restoreAsked } from "../loop/messages/asked.ts";
import { roleName } from "../loop/messages/messages.ts";
import { CHAT_FILE_NAME, CHAT_FILES_MAX, START_FILES_MAX, START_TOPIC, chatFileGone } from "../loop/chat/files.ts";
import { chatMember } from "./board-data.ts";
import { KEYCHAIN, keychainFix, loginCommandFor } from "../loop/capacity/login-card.ts";
import { defaultAccount } from "../lib/account-dirs.ts";
import { paused } from "../loop/pause/pause.ts";
import { BACKEND_NAMES, squadBackendRule } from "../backend/registry.ts";
import { studioBackend } from "../loop/squad/studio.ts";
import { openRemoval } from "../loop/squad/project-removal.ts";
import { reviewAsk } from "../loop/squad/self-review.ts";
import { proposalOf, startingProposal, type ProposalRef } from "../loop/squad/proposals.ts";
import { openProposal, sameRepo } from "./needs-rules.ts";

export class OperatorRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const no = (status: number, error: string): never => { throw new OperatorRefusal(status, error); };

export const MAX_BODY = 128 * 1024; // a 32 KiB brief doubles at worst under JSON escaping
export const ANSWER_MAX = 4000;
export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/; // a project label / squad topic: no path separators
/** The `squad` of a question the operator asks: a squad name, or the project's Studio (`_studio`). */
export const isAskSquad = (v: unknown): boolean => typeof v === "string" && (v === STUDIO_SQUAD || NAME.test(v));

export const isMcp = (via: string) => via.startsWith("mcp:");
// A file the board uploaded to `chat-files/<topic>/` is still there (only the board passes one: files are board-only).
export type FileAt = (project: string, topic: string, name: string) => boolean;
export type WriteOpts = { fileAt?: FileAt };

// One line of operator text, safe to type into a terminal: no newlines, no control characters.
export const oneLine = (v: unknown) => typeof v === "string" ? v.replace(/\s*[\r\n]+\s*/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim() : "";

const one = (s: Store, sql: string, ...a: (string | number | null)[]) => (s.db.query(sql).get(...a) as Row | null) ?? null;
const pendingReq = (s: Store, kind: string, project: string, squad: string | null, field: string, value: string) =>
  one(s, `SELECT id FROM requests WHERE kind = ? AND project = ? AND squad IS ? AND done_at IS NULL AND json_extract(payload, '$.' || ?) = ?`,
    kind, project, squad, field, value);
const file = (s: Store, kind: string, payload: unknown, via: string, o: { project: string; squad?: string | null; member?: string | null }) =>
  s.requestAny(kind, payload, { ...o, by: via }).row;
function checkVia(via: string) {
  if (!operatorVia(via)) throw new Error(`operator-writes: via must be board or mcp:<client>, not ${via}`);
}
// Files ride only on a board write: the board checks each named upload is still there.
function checkFiles(files: unknown, max: number, via: string, o: WriteOpts): string[] {
  const fs = files ?? [];
  if (isMcp(via) && !(Array.isArray(fs) && !fs.length)) no(403, "files can only be attached on the board");
  if (!Array.isArray(fs) || fs.length > max || new Set(fs).size !== fs.length || fs.some((f) => typeof f !== "string" || !CHAT_FILE_NAME.test(f)))
    no(400, `files: at most ${max} distinct file names from /api/chat-file`);
  const names = fs as string[];
  if (!names.length) return names;
  if (!o.fileAt) no(403, "files can only be attached on the board");
  return names;
}
function checkFilesThere(names: string[], project: string, topic: string, o: WriteOpts) {
  for (const n of names) if (!o.fileAt!(project, topic, n)) no(409, chatFileGone(n));
}

// --- answer ------------------------------------------------------------------------------------------------
// {project, topic, id, answer, since?}: `topic` is a squad, or `_studio` for a Studio alert (answering dismisses it).
export type AnswerInput = { project: string; topic: string; id: string; answer: string; since?: unknown };
export function answerFields(b: any, via: string): AnswerInput {
  checkVia(via);
  const { project, topic, id } = b ?? {};
  const ans = oneLine(b?.answer);
  if (!NAME.test(project ?? "") || (topic !== "_studio" && !NAME.test(topic ?? "")) || typeof id !== "string" || !id || id.length > 200)
    no(400, "need project, topic and id");
  // A Studio alert asks nothing: it dismisses with one click, even with an empty answer.
  // An agent question still needs an answer.
  if (ans.length > ANSWER_MAX || (topic !== "_studio" && !ans)) no(400, `answer is empty or longer than ${ANSWER_MAX} characters`);
  return { project, topic, id, answer: ans, since: b.since };
}

export function answerCore(s: Store, b: any, via: string): Row {
  const { project, topic, id, answer: ans, since } = answerFields(b, via);
  // A Studio alert (topic _studio) belongs to the project: answering dismisses it, no agent is typed into.
  if (topic === "_studio") {
    if (!one(s, "SELECT 1 FROM observed_alerts WHERE project = ? AND id = ?", project, id) || pendingReq(s, "dismiss", project, null, "id", id))
      no(409, `alert ${id} is not open (already dismissed?)`);
    // An MCP client sees no toast: a reset card's Use now that cannot run is refused here, and the card stays.
    if (isMcp(via) && ans.trim().toLowerCase() === USE_NOW.toLowerCase()) {
      const reset = cardGrant(JSON.parse(String(one(s, "SELECT doc FROM observed_alerts WHERE project = ? AND id = ?", project, id)?.doc ?? "{}")));
      const why = reset && useRefused(s, reset, Math.floor(Date.now() / 1000));
      if (why) no(409, `free reset not used: ${why}`);
    }
    // And so is a spend card's Resume or Pause it.
    if (isMcp(via) && ans) {
      const spend = spendCard(JSON.parse(String(one(s, "SELECT doc FROM observed_alerts WHERE project = ? AND id = ?", project, id)?.doc ?? "{}")));
      const why = spend && spendRefused(s, project, spend, ans);
      if (why) no(409, `the card stays up: ${why}`);
    }
    // And so is a self-started plan's card: only its own words answer it, and none does while a stop holds a PR.
    if (isMcp(via)) {
      const own = openSelfStartCard(s, project, id), why = own && answerRefused(s, project, own, ans);
      if (why) no(409, `the card stays up: ${why}`);
    }
    // U264: the answer goes along; only the card's own suggestion ("move it") approves a Studio move.
    return file(s, "dismiss", { id, ...(ans ? { answer: ans } : {}) }, via, { project });
  }
  const st = one(s, "SELECT * FROM squads WHERE project = ? AND topic = ?", project, topic) ?? no(409, `no squad ${project}/${topic}`);
  const q = one(s, "SELECT * FROM questions WHERE project = ? AND squad = ? AND id = ? AND status = 'open' ORDER BY seq DESC LIMIT 1", project, topic, id)
    ?? no(409, `question ${id} is not open (already answered?)`);
  // The asking the operator saw: its `since` (epoch seconds or the entry's ISO time) must be the open row's `asked_at`.
  if (since !== undefined && since !== null) {
    const want = typeof since === "number" ? Math.floor(since) : Math.floor(Date.parse(String(since)) / 1000);
    if (!Number.isFinite(want) || want !== (q.asked_at === null || q.asked_at === undefined ? null : Number(q.asked_at)))
      no(409, `question ${id} was answered or asked again; the board has updated`);
  }
  let e: any = {};
  try { e = JSON.parse(String(q.doc ?? "{}")) ?? {}; } catch { /* a bare row */ }
  const picker = e.source === "picker";
  // KTD1: a command that already ran can't be revoked, so a safety-check prompt is answered only on the board or in the terminal.
  if (picker && e.picker_kind === "permission" && isMcp(via)) no(409, "a permission prompt is answered on the board or in the terminal");
  // Only a one-question, single-select picker maps onto one keystroke answer.
  if (picker && e.picker_answerable !== true) no(409, "answer it in the terminal");
  // permission-prompt-needs-you U2: a safety-check prompt takes Yes or No only, and none once the loop
  // refused to press for it (the screen no longer matched): the fulfiller reads the screen before each key.
  if (picker && e.picker_kind === "permission") {
    if (isHidden(String(e.shown ?? ""))) no(409, "the card hides a secret — answer it in the terminal");
    if (ans !== "Yes" && ans !== "No") no(409, "a permission prompt takes Yes or No — answer it in the terminal");
    if (pressRefused(s, project, topic, id, e.tool_use_id)) no(409, "the prompt changed — answer it in the terminal");
  }
  // Keys typed after the picker closed would land in the agent's prompt: the state observer's mirror
  // must say it is open (the answer fulfiller checks the transcript again before each key).
  if (picker) {
    let closed: unknown = null;
    try { closed = JSON.parse(String(one(s, "SELECT doc FROM observed_pickers WHERE project = ? AND squad = ? AND id = ?", project, topic, id)?.doc ?? "{}"))?.closed ?? null; } catch { /* unreadable */ }
    if (closed !== false) no(409, closed ? "that picker is already closed" : "can't tell whether the picker is still open — answer it in the terminal");
  }
  // A picker lives only in its asker's terminal.
  const wt = String((picker ? q.card_wt : q.card_wt || st.lead_wt) ?? "") || no(409, "no agent to send it to (no card or Lead worktree)");
  // Answered here and now: the question leaves the board at once, and a second send finds it closed.
  answerQuestion(s, project, topic, id, ans, via as Via, q.seq as number);
  const choices = picker ? (() => { try { return JSON.parse(String(q.choices ?? "[]")); } catch { return []; } })() : undefined;
  const pick = picker ? { choices, transcript: e.transcript_path, tool_use_id: e.tool_use_id } : {};
  return file(s, "answer", { id, answer: ans, seq: q.seq, card_wt: q.card_wt ?? undefined, via, ...pick }, via, { project, squad: topic, member: wt });
}

// --- chat --------------------------------------------------------------------------------------------------
// {project, topic, wt, text, files?, live?}: topic is a squad, or `_studio` for the project's Studio; wt is the member's
// worktree. The loop types `dev-studio board, the operator says: <text>` into the member's own agent terminal
// (fulfil/chat.ts). `live: true` (Add to turn) asks for it to go into the member's running turn; any other value
// than a boolean is refused. U19: the text may span lines (CR LF and CR become LF, tabs kept); any other control character
// is refused, never flattened.
export type ChatTarget = { project: string; topic: string; wt: string };
export function chatTarget(project: unknown, topic: unknown, wt: unknown): ChatTarget {
  if (typeof project !== "string" || !NAME.test(project) || typeof topic !== "string" || (topic !== "_studio" && !NAME.test(topic))
    || typeof wt !== "string" || !wt || wt.length > 1000)
    no(400, "need project, topic (a squad or _studio) and the member's worktree");
  return { project, topic, wt } as ChatTarget;
}
export const noMember = (t: ChatTarget) => `no live member ${t.wt} in ${t.project}/${t.topic}`;

export type ChatInput = ChatTarget & { text: string; files: string[]; live: boolean };
// The target is checked by the caller first (the board adds its scope between the two).
export function chatFields(t: ChatTarget, b: any, via: string, o: WriteOpts = {}): ChatInput {
  checkVia(via);
  if (typeof b?.text !== "string") no(400, "text must be a string");
  if (b.live != null && typeof b.live !== "boolean") no(400, "live must be true or false");
  const raw = b.text.replace(/\r\n?/g, "\n"), why = chatProblem(raw);
  if (why) no(400, why);
  const files = checkFiles(b.files, CHAT_FILES_MAX, via, o);
  const text = raw.trim();
  if (!text && !files.length) no(400, "say something");
  checkFilesThere(files, t.project, t.topic, o);
  return { ...t, text, files, live: b.live === true };
}

// `/login` from the board chat (macos-keychain): typed into the agent it would open a login dialog nobody sees, so it is
// refused with the repair for that member: the keychain fix when it cannot reach the keychain, else its account's login command.
function loginAnswer(s: Store, t: ChatTarget): string {
  const studio = t.topic === "_studio", squad = studio ? STUDIO_SQUAD : t.topic;
  const m = s.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC LIMIT 1").get(t.project, squad, t.wt) as Row | null;
  const ep = s.db.query("SELECT state, episode_key FROM episodes WHERE project = ? AND subject = ? AND kind = 'limited'").get(t.project, t.wt) as Row | null;
  const typed = "/login is not typed into an agent from the board.";
  if (ep?.state === KEYCHAIN)
    return `${typed} This one cannot reach the Mac's login keychain, so a login does not help. To repair it, ${keychainFix(s, t.project, [{ w: { squad, m }, studio }])}.`;
  // The account it is stopped on (the episode's key), else the one it was started on, else the default.
  const [held, heldAccount] = ep?.state === "login" ? String(ep.episode_key ?? "").split("|")[0].split("/") : [];
  const agent = held || String(m?.agent ?? "") || "claude";
  if (agent === "muse") return `${typed} Muse keeps one login per host: log in with Muse itself in a terminal.`;
  const account = heldAccount || String(m?.account ?? "") || defaultAccount(s.root, agent).account;
  return `${typed} To log its account in again, run \`${loginCommandFor(s, agent, account).cmd}\` in a terminal, or press Log in again on the board.`;
}

export function chatCore(s: Store, b: any, via: string, o: WriteOpts = {}): Row {
  const t = chatTarget(b?.project, b?.topic, b?.wt);
  const { text, files, live } = chatFields(t, b, via, o);
  const m = chatMember(s, t.project, t.topic, t.wt) ?? no(404, noMember(t));
  if (/^\/login$/i.test(text) && !files.length) no(409, loginAnswer(s, t));
  if (t.topic !== "_studio" && paused(s, m as { project: string })) no(409, "this member is paused or resuming; use Resume before chatting");
  return file(s, "chat", { text, via, ...(files.length ? { files } : {}), ...(live ? { live } : {}) }, via, { project: t.project, squad: t.topic, member: t.wt });
}

// --- ask --------------------------------------------------------------------------------------------------
// {project, squad, role?, text}: one question to a running squad member (`role` is `thinker` by default, or
// `<role>[-<suffix>]`), kept as a `messages` row (asked.ts). It writes loop.db at once, not a request: nothing is typed
// into a terminal here, and waking the member is the messages reconciler's job, with its own pause rules. The via (`board`
// or `mcp:<client>`) goes on the row's `message_sent` event. The answer is the member's `ds msg reply`; the 202 carries
// the question's message id.
// {follow_up: <answer id>, text, project?, squad?, role?} (agent-question-inbox U5): a follow-up under that answer, to
// the thread's member (asked.ts followUpThread); project, squad and role come from the thread, and one given that
// differs is refused.
export type AskInput = { project: string; squad: string; role: string; text: string; follow_up?: number };
export function askFields(b: any, via: string): AskInput {
  checkVia(via);
  const fu = b?.follow_up ?? null;
  if (fu !== null && !(Number.isInteger(fu) && fu > 0)) no(400, "follow_up is the id of the answer you follow up on");
  // A follow-up takes its member from the thread: nothing defaults, and only what is given is checked.
  const project = b?.project ?? null, squad = b?.squad ?? b?.topic ?? null, role = b?.role ?? (fu ? null : squad === STUDIO_SQUAD ? "studio" : "thinker");
  const bad = (v: unknown) => !NAME.test(typeof v === "string" ? v : ""), badSquad = (v: unknown) => !isAskSquad(v);
  if (fu ? (project !== null && bad(project)) || (squad !== null && badSquad(squad)) : bad(project) || badSquad(squad)) no(400, "need project and squad");
  if (role !== null && (typeof role !== "string" || !/^[a-z]+(-[A-Za-z0-9._-]+)?$/.test(role) || role.length > 80)) no(400, "role is a squad member's role, e.g. thinker or builder-<unit>");
  const t = askText(b?.text);
  if ("error" in t) no(400, t.error);
  return { project: project ?? "", squad: squad ?? "", role: role ?? "", text: (t as { text: string }).text, ...(fu ? { follow_up: fu } : {}) };
}
export function askCore(s: Store, b: any, via: string): Row {
  const f = askFields(b, via);
  if (f.follow_up) {
    const t = followUpThread(s, f.follow_up);
    if ("error" in t) return no(t.status, t.error);
    const th = { project: t.to.project, squad: t.to.squad, role: roleName(t.to.role, t.to.suffix) };
    for (const k of ["project", "squad", "role"] as const)
      if (f[k] && f[k] !== th[k]) no(409, `#${f.follow_up} is in ${th.project}/${th.squad}/${th.role}: a follow-up goes to the same member (ask ${f[k]} a new question instead)`);
    return askQuestion(s, { to: t.to, text: f.text, via, followUp: t });
  }
  const to = askTarget(s, f.project, f.squad, f.role);
  if ("error" in to) no(to.status, to.error);
  return askQuestion(s, { to: (to as { to: any }).to, text: f.text, via });
}

// {project?, ids}: the operator has seen the answers to these questions (their message ids); the chip drops by the
// count. Only the board's page of the list sends it; an MCP read tool marks seen itself (asked.ts markSeen).
export function seenFields(b: any, via: string): { project?: string; ids: number[] } {
  checkVia(via);
  const ids = b?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every(isId)) no(400, "ids: 1 to 200 question ids");
  if (b.project != null && !NAME.test(b.project)) no(400, "bad project");
  return { ids, ...(b.project ? { project: b.project } : {}) };
}
export function seenCore(s: Store, b: any, via: string): { seen: number[]; new_answers: number } {
  const f = seenFields(b, via);
  const seen = markSeen(s, f.ids, f.project ? { project: f.project } : {});
  return { seen, new_answers: newAnswerCount(s, f.project ? { project: f.project } : {}) };
}

// {project?, squad?, ids?, restore?, answered?, keep?} (questions-pane-content-leak U2): the operator clears these cards from the
// Questions page (`ids`, their root question ids), brings them back (`ids` with `restore: true`), or clears every
// answered card (`answered: true`, of `squad` when given). Exactly one of `ids` and `answered`; nothing is deleted.
// `keep` (U5, only with `answered`) names cards that stay: the ones the page shows as new.
const isId = (n: unknown) => Number.isInteger(n) && (n as number) > 0;
export type ClearFields = { project?: string; squad?: string; ids?: number[]; restore?: boolean; answered?: boolean; keep?: number[] };
export function clearFields(b: any, via: string): ClearFields {
  checkVia(via);
  const ids = b?.ids, answered = b?.answered === true, restore = b?.restore === true;
  if ((ids != null) === answered) no(400, "send ids (question ids) or answered: true, not both");
  if (ids != null && (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every(isId))) no(400, "ids: 1 to 200 question ids");
  if (b.restore != null && typeof b.restore !== "boolean") no(400, "restore is true or false");
  if (restore && answered) no(400, "restore takes ids, not answered");
  const keep = b?.keep;
  if (keep != null && !answered) no(400, "keep goes with answered: true");
  if (keep != null && (!Array.isArray(keep) || !keep.every(isId))) no(400, "keep: question ids");
  if (b.project != null && !NAME.test(b.project)) no(400, "bad project");
  if (b.squad != null && !isAskSquad(b.squad)) no(400, "bad squad");
  return { ...(ids != null ? { ids } : { answered: true }), ...(restore ? { restore } : {}), ...(keep != null ? { keep } : {}),
    ...(b.project ? { project: b.project } : {}), ...(b.squad ? { squad: b.squad } : {}) };
}
export function clearCore(s: Store, b: any, via: string): { cleared: number[]; new_answers: number } | { restored: number[]; new_answers: number } {
  const f = clearFields(b, via), o = { ...(f.project ? { project: f.project } : {}), ...(f.squad ? { squad: f.squad } : {}) };
  const new_answers = () => newAnswerCount(s, f.project ? { project: f.project } : {});
  if (f.restore) { const restored = restoreAsked(s, f.ids!, o); return { restored, new_answers: new_answers() }; }
  const cleared = f.answered ? clearAnswered(s, o, undefined, f.keep) : clearAsked(s, f.ids!, o);
  return { cleared, new_answers: new_answers() };
}

// --- Start squad -------------------------------------------------------------------------------------------
// The start dialog's fields (contract of board-start-squad-box U1): {project, text, slug?, type?, autonomy?, start?,
// backend?, files?, proposal?}. Over `mcp:*` a squad runs `checkpoints` with the Studio's backend and no files: lfg (no plan
// approval) is picked on the board only. `proposal` {topic, id} (squad-proposal-handoff U2): the open proposal of squad
// `topic` in the same project this start answers; the fulfiller marks it spawned and answers its questions. Topic ""
// (U10): the project's own proposal (an MCP client's, or a squad's of another project), which an `mcp:*` start may not answer.
export const START_ENUMS = { type: SQUAD_TYPES, autonomy: AUTONOMIES, start: [...STARTS, "auto"], backend: BACKEND_NAMES } as const;
export type StartFields = { framing: string; slug?: string; type?: string; autonomy?: string; start?: string; backend?: string; files?: string[]; proposal?: ProposalRef };

export function startFields(b: any, via: string, o: WriteOpts = {}): StartFields & { project: string } {
  checkVia(via);
  const project = b?.project;
  if (!NAME.test(project ?? "")) no(400, "need project");
  if (typeof b.text !== "string") no(400, "say what the squad should do: the text is empty");
  // CRLF and a lone CR become LF; nothing else changes.
  const framing = b.text.replace(/\r\n?/g, "\n");
  const badBrief = briefError(framing);
  if (badBrief) no(400, badBrief);
  const out: StartFields = { framing };
  if (b.slug != null && b.slug !== "") {
    if (!topicOk(b.slug)) no(400, TOPIC_RULE);
    out.slug = b.slug;
  }
  for (const k of ["type", "autonomy", "start", "backend"] as const) {
    if (b[k] == null || b[k] === "") continue;
    const ok = START_ENUMS[k] as readonly string[];
    if (typeof b[k] !== "string" || !ok.includes(b[k])) no(400, `${k} must be one of ${ok.join(", ")}`);
    out[k] = b[k];
  }
  if (out.start === "auto") delete out.start;
  if (out.start && out.type === "testing") no(400, "a testing squad has no start");
  if (isMcp(via)) {
    if (out.autonomy === "lfg") no(403, "an lfg squad (no plan approval) can only be started on the board");
    if (out.backend) no(403, "the backend is picked on the board; leave it out to use the Studio's");
  }
  // chat-image-upload U4: names of files uploaded to `chat-files/_start/` (names only, never a path).
  const files = checkFiles(b.files, START_FILES_MAX, via, o);
  checkFilesThere(files, project, START_TOPIC, o);
  if (files.length) out.files = files;
  if (b.proposal != null) {
    const { topic, id } = typeof b.proposal === "object" ? b.proposal : ({} as Record<string, unknown>);
    if (typeof topic !== "string" || (topic !== "" && !NAME.test(topic)) || typeof id !== "string" || !id || id.length > 200)
      no(400, "proposal needs the proposing squad's topic, or \"\" for the project's own proposal, and the proposal's id");
    // U10: a project-level proposal (an MCP client's, or another project's squad's) starts only from the board's Start box, where the operator reads its text.
    if (topic === "" && isMcp(via)) no(403, `proposal ${id} is the project's own proposal: only the board's Start box starts it`);
    out.proposal = { topic, id };
  }
  return { project, ...out };
}

export function startCore(s: Store, b: any, via: string, o: WriteOpts = {}): Row {
  const { project, ...sf } = startFields(b, via, o);
  if (!one(s, "SELECT 1 AS x FROM projects WHERE label = ?", project)) no(409, `no project ${project} on this board`);
  const removing = openRemoval(s, project);
  if (removing !== null) no(409, `'${project}' is being removed (request ${removing})`);
  // U33, U57: the Studio's backend is not a choice; another one is refused with the `ds up --backend` line.
  if (sf.backend) {
    const refused = squadBackendRule({ backend: sf.backend, studioBackend: studioBackend(s.get("projects", { label: project })), project });
    if (refused) no(409, refused);
  }
  if (sf.proposal) checkProposal(s, project, sf.proposal);
  // board-actions-as-wishes U6: a Start is the loop's own request (bin/loop/fulfil/squad-start.ts), no Studio line.
  if (one(s, "SELECT id FROM requests WHERE kind = 'squad-start' AND project = ? AND done_at IS NULL AND json_extract(payload, '$.framing') = ?", project, sf.framing))
    no(409, "already starting a squad with this brief");
  if (sf.slug && (one(s, "SELECT 1 AS x FROM squads WHERE project = ? AND topic = ?", project, sf.slug) || pendingReq(s, "squad-start", project, null, "slug", sf.slug)))
    no(409, `squad ${sf.slug} already exists in ${project}; pick another name, or leave it blank`);
  return file(s, "squad-start", { ...sf, by: via }, via, { project });
}

// dev-studio-self-improvement-loop U3: Settings → Self-review's "Start a self-review now" {project}. The block check
// runs here, so a refusal is a 409 and files nothing; else a `review-start` request the loop fulfils.
export function reviewFields(b: any, via: string): { project: string } {
  checkVia(via);
  if (!NAME.test(b?.project ?? "")) no(400, "need project");
  return { project: b.project };
}

export function reviewCore(s: Store, b: any, via: string): Row {
  const out = reviewAsk(s, reviewFields(b, via).project, via);
  return out.ok ? out.row : no(409, out.why);
}

// squad-proposal-handoff U2: a Start that answers a proposal is refused, before anything is filed, unless the proposal is
// open in a live squad of this project, for this project's repo, and no start or dismiss of it is still pending. A
// project-level proposal (topic "", U10) is always for the project's home repo.
function checkProposal(s: Store, project: string, ref: ProposalRef) {
  const found = proposalOf(s, project, ref.topic, ref.id);
  const p = found?.proposal ?? no(409, ref.topic === "" ? `${project} has no project proposal ${ref.id}` : `squad ${ref.topic} has no proposal ${ref.id} in ${project}`);
  if (!openProposal(p)) no(409, `proposal ${ref.id} is already ${p.status}`);
  const home = (s.get("projects", { label: project }) as Row | null)?.home_repo;
  if (found!.squad && !sameRepo(p.repo, { home, label: project, squadRepo: found!.squad.repo }))
    no(409, `proposal ${ref.id} is for another repo (${String(p.repo ?? "none")}): start it from a terminal`);
  if (startingProposal(s, project, ref)) no(409, `already starting proposal ${ref.id}`);
  if (pendingReq(s, "proposal-dismiss", project, ref.topic, "id", ref.id)) no(409, `proposal ${ref.id} is being dismissed`);
}
