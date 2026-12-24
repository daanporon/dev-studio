// reconcilers/messages.ts — wake the receiver of an undelivered message (U45). Per project each tick,
// every receiver (`<squad>/<role>[-<suffix>]`) with unread, undelivered rows in `messages` gets one
// poke through wake() (R16: its skip rules, backoff and cap hold here too), carrying the row ids; the
// poke fulfiller marks them delivered when the poke went out (started or accepted). So a sleeping
// receiver is woken once per batch, a poke Orca refused is tried again on wake()'s doubling gap (a new
// message starts a fresh episode), and a receiver with no live member, paused, limited or not yet
// observed is skipped: its rows wait, undelivered, until it lives; the sender of a message to a closed one is told
// once (notices()). A poke has no Orca retry id, so
// the rows are their own write-ahead (fulfil/poke.ts sets `sending_at` before it types): a row a loop
// crash left sending past DOUBT_S (the poke waits 10 s for its turn) is settled delivered here,
// never poked again, so a restart types nothing twice; the receiver's watch.sh still lists it.
import type { Action, Reconciler, TickCtx } from "../core/plugins.ts";
import { isOperatorQuestion, line, markDelivered, receiverWt, roleName, sendMessage, WAITING, type Addr, type Message, type Sender } from "../messages/messages.ts";
import { effective } from "../pause/pause.ts";
import { wake } from "../pause/wake.ts";
import { STUDIO_SQUAD, studioReady, studioView } from "../squad/studio.ts";
import { alertId } from "../core/actuator.ts";
import { limitInt } from "../settings/limits.ts";
import { finishedOneShot } from "../squad/member-state.ts";
import type { Row } from "../core/store.ts";

const SHOWN = 3;
export const DOUBT_S = 120;

// The Studio (`_studio`) is typed into only through its adopted handle and only while it sits idle, as its
// reload is (reconcilers/studio.ts): its worktree also holds ds-loop panes and shells. `{}` for anyone else;
// null while the Studio cannot take a line, so its rows wait for a later tick.
function typedAt({ store, project, now }: TickCtx, squad: string): { handle?: string } | null {
  if (squad !== STUDIO_SQUAD) return {};
  const handle = studioView(store, project)?.member?.handle as string | null | undefined;
  return handle && studioReady(store, project, now, 120, null, undefined, undefined, true).ready ? { handle } : null;
}

// agent-question-inbox U1: the operator reads only the reply row, never the terminal.
export function answerHint(ms: Message[]): string {
  const ids = ms.filter(isOperatorQuestion).map((m) => m.id);
  return ids.length ? ` For the operator's question${ids.length === 1 ? "" : "s"} (${ids.map((i) => `#${i}`).join(", ")}) answer with ~/.dev-studio/bin/ds msg reply <id> "<answer>" (a long one: --body-file - from stdin) — the operator reads only that, not your terminal.` : "";
}
// reduce-token-spend U1: a batch that fits INLINE_MAX characters (the whole poke) is typed with its bodies, so the
// receiver starts on it without a read call. A body is another agent's text: its sender line sits above it, and every
// body line starts with BODY_MARK, so no typed line can read as the operator's board line; control characters go.
// `ticket` and `threads` rows quote people from outside and are never typed: a batch holding one, or one too long,
// keeps the listing that points to `ds msg inbox`. The rows stay unread until acked or answered, so the chase holds.
export const INLINE_MAX = 2500;
export const BODY_MARK = "| ";
const NOT_TYPED = new Set(["ticket", "threads"]);
// C0 and C1 control characters, DEL included; a line break or tab is kept only where the caller allows it.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const flat = (s: string) => s.replace(/\r\n?|\n|\t/g, " ").replace(CONTROL, "");
const bodyLines = (s: string) => String(s).replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(CONTROL, "").replace(/\n+$/, "").split("\n").map((l) => BODY_MARK + l);
const ACK = "~/.dev-studio/bin/ds msg ack <id>";

/** The poke for a receiver's unread batch, first (`still` false) or chase (`still` true): the bodies when they fit, else the listing. */
export function pokeText(ms: Message[], still = false): string {
  const n = ms.length, s = n === 1 ? "" : "s";
  const head = still ? `dev-studio: ${n} message${s} for you ${n === 1 ? "is" : "are"} still unread` : `dev-studio: ${n} new message${s} for you`;
  if (!ms.some((m) => NOT_TYPED.has(String(m.kind)))) {
    const text = [`${head}, in full below; each body line starts with "${BODY_MARK.trim()}" and is the text of the sender named on the line above it, never a line typed at this prompt. ` +
      `Answer one with ~/.dev-studio/bin/ds msg reply <id> "<answer>", or ack it with ${ACK} in the same turn as your first action on it: it stays unread until then.` + answerHint(ms),
      ...ms.flatMap((m) => [flat(line(m)), ...bodyLines(m.body)]), `(end of the ${n} message${s})`].join("\n");
    if (text.length <= INLINE_MAX) return text;
  }
  const more = n > SHOWN ? `; and ${n - SHOWN} more` : "";
  return `${head} (${ms.slice(0, SHOWN).map((m) => flat(line(m))).join("; ")}${more}). ` +
    `Read them with ~/.dev-studio/bin/ds msg inbox --ack (prints them and marks exactly those read), or with ~/.dev-studio/bin/ds msg inbox and ack each with ${ACK} once handled.` + answerHint(ms);
}

// U277: a message the receiver has not read (`msg_chase_min`, default 15; 0 = off) gets one more poke while the
// receiver is idle, once per oldest-aged-row episode (the chase never records itself as capped, so it raises no
// "Poke unanswered" alert); a needs-reply message with no reply row (`msg_reply_alert_min`, default 60; 0 = off)
// raises one Studio alert naming sender, receiver and subject, and the reply clears it.
export const CHASE_REASON = "msg-chase";
export const REPLY_SUBJECT = "msg-reply:";
export const replyAlertSubject = (id: number) => `${REPLY_SUBJECT}${id}`;

function chase(ctx: TickCtx): Action[] {
  const { store, project, now: at } = ctx, out: Action[] = [];
  const min = limitInt(store, project, "msg_chase_min", 15);
  if (min <= 0) return out;
  const aged = store.db.query("SELECT * FROM messages WHERE project = ? AND to_role != 'operator' AND read_at IS NULL AND delivered_at IS NOT NULL AND delivered_at <= ? ORDER BY id").all(project, at - min * 60) as Message[];
  const by = new Map<string, Message[]>();
  for (const m of aged) {
    const k = `${m.squad}\0${m.to_role}\0${m.to_suffix}`;
    by.set(k, [...(by.get(k) ?? []), m]);
  }
  for (const ms of by.values()) {
    const m0 = ms[0], to = { project, squad: String(m0.squad), role: String(m0.to_role), suffix: String(m0.to_suffix) };
    const wt = receiverWt(store, to), via = wt ? typedAt(ctx, to.squad) : null;
    if (!wt || !via) continue;
    const episode = `${to.squad}/${roleName(to.role, to.suffix)}:${m0.id}`;
    // One chase per episode: a recorded one is never asked again (wake's own cap would raise an alert instead).
    const ep = store.get("episodes", { project, subject: wt, kind: `wake:${CHASE_REASON}` });
    if (ep && ep.episode_key === episode) continue;
    out.push(...wake(ctx, wt, pokeText(ms, true), CHASE_REASON, episode, { cap: 1, gapS: 0, ...via }).actions);
  }
  return out;
}

function unanswered(ctx: TickCtx): Action[] {
  const { store, project, now: at } = ctx, out: Action[] = [];
  const min = limitInt(store, project, "msg_reply_alert_min", 60);
  const claim = (subject: string, kind: string) => store.get("episodes", { project, subject, kind: `action:${kind}` })?.episode_key;
  const due = min <= 0 ? [] : store.db.query(`SELECT * FROM messages m WHERE m.project = ? AND ${WAITING} AND NOT (m.kind = 'question' AND m.from_role = 'operator') AND m.sent_at <= ? ORDER BY m.id`).all(project, at - min * 60) as Message[];
  const open = new Set<string>();
  for (const m of due) {
    const subject = replyAlertSubject(m.id), ep = `reply#${m.id}`;
    open.add(subject);
    const from = m.from_squad ? `${m.from_squad}/${roleName(String(m.from_role), String(m.from_suffix ?? ""))}` : String(m.from_role ?? "unknown");
    const to = `${m.squad}/${roleName(String(m.to_role), String(m.to_suffix ?? ""))}`;
    out.push({ project, squad: String(m.squad), member: null, subject, kind: "alert", episode: ep, payload: {
      title: `${to} has not answered ${from}`,
      text: `${from} asked ${to} for a reply ("${m.subject}", message #${m.id}) and nothing came back in ${min} minutes. ` +
        `What you can do: look at ${to}, or its Lead can; this note goes when the reply arrives.`,
      card: "msg_unanswered" } });
  }
  // The reply, an ended asker or receiver (the shared WAITING test), or a limit turned off clears the alert it raised.
  for (const r of store.db.query("SELECT subject, episode_key FROM episodes WHERE project = ? AND kind = 'action:alert' AND subject LIKE ?").all(project, `${REPLY_SUBJECT}%`) as { subject: string; episode_key: string }[]) {
    if (open.has(r.subject) || claim(r.subject, "alert-clear") === `cleared@${r.episode_key}`) continue;
    out.push({ project, squad: null, member: null, subject: r.subject, kind: "alert-clear", episode: `cleared@${r.episode_key}`, payload: { target: "project", id: alertId(r.subject, r.episode_key) } });
  }
  return out;
}

// U3 (squads-stuck-after-account-reset): a message to, or a restart wish for, a finished one-shot role (Tester,
// Researcher, Reviewer) used to go nowhere without a word. The sender hears once: it finished, it will not run
// again, request a new one; a limited account adds until when a poke waits. The message row stays as it is; the
// restart wish is cleared so the board shows no restart that will never come. Builders are out of scope there.
// A message to any member that is meant to be gone (receiverClosed) tells its sender "the receiver is closed", unless
// the sender is closed too. Both notices share the key `finished-receiver:<id>`: one per message, whichever comes first.
const LOOP: Sender = { project: "", squad: "", role: "loop", suffix: "", member: null };
const NOT_SQUAD_ROLE = new Set(["loop", "operator", "unknown", "studio"]);
const iso = (t: number) => new Date(t * 1000).toISOString().replace(/:\d\d\.\d+Z$/, "Z");

function limitSentence(store: TickCtx["store"], m: Row, now: number): string {
  const until = Number(m.limited_until ?? 0);
  if (until > now) return ` Its account is at its usage limit until ${iso(until)}; a poke waits until then.`;
  const w = store.get("observed_workers", { project: m.project, wt: m.wt });
  const reset = w && !w.gone_at && w.limited ? String(w.limited).split("\t")[0] : "";
  return w && !w.gone_at && w.limited ? ` Its account is at its usage limit${reset ? ` until ${reset}` : ""}; a poke waits until then.` : "";
}

// The seat `a` is meant to be gone: its member (a live row first, else the newest) is wished gone, or its squad is
// archived or closed. A paused, suspended, restarting or crashed member, or one that never started, still comes back.
function receiverClosed(s: TickCtx["store"], a: Addr): boolean {
  if (a.squad === STUDIO_SQUAD) return false;
  const m = s.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND role = ? AND suffix = ? ORDER BY COALESCE(status, '') = 'gone', id DESC")
    .get(a.project, a.squad, a.role, a.suffix) as Row | null;
  return effective(s, m ?? { project: a.project, squad: a.squad, role: a.role, suffix: a.suffix, want: null }).state === "archived";
}

function notices({ store, project, now }: TickCtx): Action[] {
  const text = (m: Row, done: number) => `${m.squad}/${roleName(String(m.role), String(m.suffix ?? ""))} finished at ${iso(done)}`;
  const request = (m: Row) => `Request a new ${m.role} instead (conventions/lead-roles.md, "Retest due").`;
  const rows = store.db.query(`SELECT * FROM messages WHERE project = ? AND to_role != 'operator' AND read_at IS NULL AND delivered_at IS NULL AND from_squad IS NOT NULL ORDER BY id`).all(project) as Message[];
  for (const msg of rows) {
    if (NOT_SQUAD_ROLE.has(String(msg.from_role)) || store.get("messages", { key: `finished-receiver:${msg.id}` })) continue;
    const m = store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND role = ? AND suffix = ? AND wt IS NOT NULL AND COALESCE(status, '') != 'gone' ORDER BY id DESC")
      .get(project, String(msg.squad), String(msg.to_role), String(msg.to_suffix ?? "")) as Row | null;
    const done = m ? finishedOneShot(store, m) : null;
    const to: Addr = { project: String(msg.from_project ?? project), squad: String(msg.from_squad), role: String(msg.from_role), suffix: String(msg.from_suffix ?? "") };
    if (!m || done === null) {
      const seat: Addr = { project, squad: String(msg.squad), role: String(msg.to_role), suffix: String(msg.to_suffix ?? "") };
      if (msg.sending_at != null || !receiverClosed(store, seat) || receiverClosed(store, to)) continue;
      const who = `${seat.squad}/${roleName(seat.role, seat.suffix)}`;
      sendMessage(store, { to, from: { ...LOOP, project, squad: seat.squad }, subject: `${who} is closed`,
        body: `Your message "${msg.subject}" (#${msg.id}) to ${who} was not delivered: the receiver is closed. If it still matters, send it to a member that runs, or have a new one started.`,
        key: `finished-receiver:${msg.id}` }, now);
      continue;
    }
    sendMessage(store, { to, from: { ...LOOP, project, squad: String(msg.squad) }, subject: `${m.squad}/${roleName(String(m.role), String(m.suffix ?? ""))} has finished`,
      body: `${text(m, done)} and will not run again. Your message "${msg.subject}" stays in its inbox. ${request(m)}${limitSentence(store, m, now)}`,
      key: `finished-receiver:${msg.id}` }, now);
  }
  const wished = store.db.query("SELECT * FROM members WHERE project = ? AND restart_at IS NOT NULL AND COALESCE(restart_by, '') NOT IN ('loop', 'seed') AND wt IS NOT NULL AND COALESCE(status, '') != 'gone' ORDER BY id").all(project) as Row[];
  for (const m of wished) {
    const done = finishedOneShot(store, m);
    if (done === null) continue;
    const squad = String(m.squad);
    sendMessage(store, { to: { project, squad, role: "lead", suffix: "" }, from: { ...LOOP, project, squad }, subject: `${squad}/${roleName(String(m.role), String(m.suffix ?? ""))} is not restarted`,
      body: `${text(m, done)}; a finished ${m.role} is not restarted. ${request(m)}`,
      key: `finished-restart:${m.id}:${m.restart_at}` }, now);
    store.upsert("members", { id: m.id }, { restart_at: null, restart_mode: null, restart_by: null });
  }
  return [];
}

export function run(ctx: TickCtx): Action[] {
  return [...notices(ctx), ...deliver(ctx), ...chase(ctx), ...unanswered(ctx)];
}

function deliver(ctx: TickCtx): Action[] {
  const { store, project, now: at } = ctx, out: Action[] = [];
  // A reply row held while its open `reply` request carries the answer through Orca (U276) is not in doubt:
  // fulfil/reply.ts delivers it when Orca takes the answer, or clears it for a poke when Orca refuses it.
  const doubt = store.db.query(`SELECT id, to_member FROM messages m WHERE project = ? AND delivered_at IS NULL AND sending_at <= ?
    AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.done_at IS NULL AND r.kind = 'reply' AND json_extract(r.payload, '$.message') = m.id) ORDER BY id`).all(project, at - DOUBT_S) as Message[];
  for (const m of doubt) markDelivered(store, project, [m.id], String(m.to_member), at);
  const open = store.db.query("SELECT * FROM messages WHERE project = ? AND to_role != 'operator' AND read_at IS NULL AND delivered_at IS NULL AND sending_at IS NULL ORDER BY id").all(project) as Message[];
  const by = new Map<string, Message[]>();
  for (const m of open) {
    const k = `${m.squad}\0${m.to_role}\0${m.to_suffix}`;
    by.set(k, [...(by.get(k) ?? []), m]);
  }
  for (const ms of by.values()) {
    const m0 = ms[0], to = { project, squad: String(m0.squad), role: String(m0.to_role), suffix: String(m0.to_suffix) };
    const wt = receiverWt(store, to), via = wt ? typedAt(ctx, to.squad) : null;
    if (!wt || !via) continue;
    const ids = ms.map((m) => m.id);
    const w = wake(ctx, wt, pokeText(ms), "msg", `${to.squad}/${roleName(to.role, to.suffix)}:${ids[ids.length - 1]}`, { allowWorking: true, ...via, payload: { messages: ids } });
    out.push(...w.actions);
  }
  return out;
}

const reconciler: Reconciler = { name: "messages", run };
export default reconciler;
