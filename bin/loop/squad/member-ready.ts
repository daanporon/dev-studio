// member-ready.ts — KTD4 (board chat): may the loop type into this member's agent terminal now?
//
// Only when nobody is mid-anything there: the member is not working, its output (and its Claude
// transcript) has been quiet for `quietS`, the screen was read since that output and its prompt row
// is empty, no picker is open (an open picker question for it, or a menu its driver knows on the
// screen), no mail to it is unread, and no earlier typed action for it (an undone answer, poke, keys
// or chat request, or a delivery not yet taken) is ahead of this one. Each refusal names its own why.
// Board keys pass `interrupt`: a live terminal is enough, so an Escape reaches a working member (U19).
// A board chat to a Claude member passes `screenNoise: "ignore"`: output alone does not hold it, only a
// fresh transcript or Claude's working marker on a screen read since that output.
// A Claude member Orca reads `working` whose last turn ended or was interrupted (Esc) and whose screen
// shows an empty prompt with no working marker is not working (stoppedAtPrompt, U4).
// With `endedTurn` (board chat only) such a Claude member's transcript is quiet from the record that ended its
// turn, not from the file's mtime: Claude Code goes on writing bookkeeping lines there while its subagents run.
// A board chat sent with Add to turn passes `live` (fulfil/chat.ts, a Claude member on this host only): a working
// member is ready too, as long as a screen read within LIVE_SCREEN_S shows no menu, dialog or draft.
//
// A member is read by worktree (observed_workers: the worktree's agent terminal, the one the backend's
// poke types into). The Studio is read by its adopted handle only (observed_terminals), since its
// worktree also holds ds-loop panes and shells: studioReady() (studio.ts) is this on that handle plus
// the Studio's own extras.
import { driverModule } from "../drivers/index.ts";
import type { Seat } from "../drivers/types.ts";
import type { Row, Store } from "../core/store.ts";
import { workingOnScreen } from "../../backend/screen.ts";
import { redact } from "../core/redact.ts";
import { openCalls, turnEnded } from "../reconcilers/liveness.ts";

// `working` (live only): a check that holds a plain chat was let through, so the text goes into a running turn.
export type Ready = { ready: boolean; why: string; working?: boolean };
export type ReadyOpts = {
  quietS: number;
  handle?: string | null;   // read this terminal (the Studio's adopted one) instead of the worktree's
  agent?: string | null;    // whose driver knows the menus on the screen
  before?: number | null;   // this request's id: only requests filed before it count as ahead
  // "ignore" (board chat only, fulfil/chat.ts): for a Claude member, recent terminal output alone is
  // not busy. It is busy only while its transcript was written within quietS or the newest screen read,
  // taken after that output, shows Claude's working marker (workingOnScreen). Any other agent keeps the rule.
  screenNoise?: "ignore";
  // Board keys (U19, fulfil/keys.ts): an Escape stops a working member and an arrow or digit picks in its
  // menu, so only a live terminal is needed; working, output, a draft, a picker, a menu, mail and earlier
  // requests do not hold it.
  interrupt?: boolean;
  // Add to turn (message-delivery-status-mismatch U1, fulfil/chat.ts): Claude takes text typed during its turn
  // between two of its steps, so for a Claude agent `busy: working`, `busy: terminal output`, `busy: transcript`,
  // `busy: working on screen` and unread mail do not hold the chat. In place of "screen read since its last
  // output" the newest screen read must be at most LIVE_SCREEN_S old (the Orca observer re-reads a member with
  // an open live chat every SCREEN_EVERY_S); an idle member also keeps the since-its-output rule. No live
  // terminal, a menu, a dialog, a picker, no prompt row, text at the prompt, an earlier request and a delivery not
  // yet taken still refuse. The caller checks the member is on this host (chat/live.ts); any other agent keeps every rule.
  live?: boolean;
  // Board chat only (fulfil/chat.ts): after an ended turn the transcript wait counts from that turn's end, though
  // subagents still run. Moves, reloads and compaction leave it off: they close or rewrite the session under them.
  endedTurn?: boolean;
  // A poke that carries mail (reconcilers/messages.ts): Orca's unread count on the terminal is that mail or a stale
  // one, and only this poke clears it, so waiting for it to reach zero would hold the poke for ever.
  mailOk?: boolean;
};
// How old the screen read may be for a live chat: SCREEN_EVERY_S (observers/orca.ts, 3 s) plus one 5 s tick.
export const LIVE_SCREEN_S = 8;

export { workingOnScreen };

// The request kinds that type into a member's terminal.
export const TYPED_KINDS = ["answer", "poke", "keys", "chat"] as const;

const parse = (s: unknown): Row => { try { const o = JSON.parse(String(s ?? "")); return o && typeof o === "object" ? o : {}; } catch { return {}; } };

// The prompt row's text: the last screen row that is a prompt (`>`, `❯` or `›`, inside a box or
// not). "" for an empty prompt, null when no prompt row shows.
// A prompt's greyed hint is not a draft: Codex shows "Ask Codex to do anything" on an empty prompt.
const PLACEHOLDER_RE = /^Ask Codex to do anything$/;
export function promptDraft(tail: string): string | null {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*[│┃|]?\s*[>❯›](?:\s(.*?))?\s*[│┃|]?\s*$/.exec(lines[i]!);
    if (m) { const t = (m[1] ?? "").trim(); return PLACEHOLDER_RE.test(t) ? "" : t; }
  }
  return null;
}

// The prompt's text as the board shows it, and as a Clear press names it back (fulfil/keys.ts): redacted and
// cut to 200 characters; "" when there is none. Only the prompt's own row: later rows of a long draft are not read.
export function shownDraft(tail: string): string {
  const d = Array.from(redact(promptDraft(tail) ?? ""));
  return d.length > 200 ? `${d.slice(0, 200).join("")}…` : d.join("");
}

// answerMenu reads only the screen; the driver is built on a seat that is never called.
const NO_SEAT: Seat = {
  squad: { project: "", topic: "", run_id: null, repo: null, lead_wt: null },
  call: () => Promise.reject(new Error("member-ready: no seat")),
  send: () => Promise.reject(new Error("member-ready: no seat")),
};
function menuOn(agent: string | null | undefined, tail: string): boolean {
  try { return driverModule(agent).make(NO_SEAT).answerMenu(tail) != null; } catch { return false; }
}

// A Claude dialog the driver does not answer. It can sit above an empty prompt box (the "Teach auto
// mode" one does) while taking the keys, so its footer counts when only blank rows and rules lie
// between it and the prompt, or when no prompt row follows it. A quoted footer higher up does not.
const FOOTER_RE = /^\s*Enter to confirm · Esc to cancel\s*$/;
const GAP_RE = /^[\s─━▔]*$/;
export function dialogOpen(agent: string | null | undefined, tail: string): boolean {
  if ((agent || "claude") !== "claude") return false;
  const lines = tail.split("\n");
  const at = lines.findLastIndex((l) => FOOTER_RE.test(l));
  if (at < 0) return false;
  const after = lines.slice(at + 1);
  const prompt = after.findIndex((l) => promptDraft(l) !== null);
  return prompt < 0 || after.slice(0, prompt).every((l) => GAP_RE.test(l));
}

// studio-hung-agent-broken U4: a Claude member Orca still reads `working` after an Esc (no Stop hook
// runs, so Orca keeps `working` until the next turn ends) is not working when its screen and transcript
// agree: the newest screen read, taken since its last output, shows an empty prompt and no working
// marker, and its transcript's last turn ended or was interrupted (liveness.ts turnEnded). Cheap checks
// first, the transcript parse last. No transcript, or a screen older than the output: still working.
// turnEnded reads the worktree's newest transcript; when that is a headless run's (sdk-cli, e.g. a review
// in the same worktree) it says nothing about the member's own turn, so the member stays working.
function stoppedAtPrompt(store: Store, wt: string, agent: string | null | undefined, out: number, tail: string, tailAt: number | null): boolean {
  if ((agent || "claude") !== "claude") return false;
  if (tailAt == null || tailAt < out) return false;
  if (promptDraft(tail) !== "" || workingOnScreen(tail)) return false;
  const newest = store.db.query("SELECT entrypoint FROM observed_transcripts WHERE wt = ? ORDER BY mtime DESC").get(wt) as { entrypoint: string | null } | null;
  if (!newest || newest.entrypoint === "sdk-cli") return false;
  return turnEnded(store, wt);
}

export function memberReady(store: Store, project: string, wt: string, now: number, o: ReadyOpts): Ready {
  const no = (why: string): Ready => ({ ready: false, why });
  const claude = (o.agent || "claude") === "claude", live = !!o.live && claude;
  let out: number, tail: string, tailAt: number | null, unread: number, busy = false;
  if (o.handle) {
    const t = store.db.query("SELECT tail, tail_at, doc FROM observed_terminals WHERE project = ? AND handle = ? AND gone_at IS NULL").get(project, o.handle) as Row | null;
    if (!t) return no(`terminal ${o.handle} is gone`);
    if (o.interrupt) return { ready: true, why: "live terminal" };
    const doc = parse(t.doc);
    out = Number(doc.last_output_at ?? 0); tail = String(t.tail ?? ""); tailAt = t.tail_at == null ? null : Number(t.tail_at); unread = Number(doc.unread ?? 0);
    // Written by the contract observer only (a Studio off Orca): a long tool call leaves the output old.
    if (doc.state === "working" && !stoppedAtPrompt(store, wt, o.agent, out, tail, tailAt)) { if (!live) return no("busy: working"); busy = true; }
  } else {
    const w = store.db.query("SELECT state, last_output_at, tail, tail_at, unread, gone_at FROM observed_workers WHERE project = ? AND wt = ?").get(project, wt) as Row | null;
    if (!w || w.gone_at != null) return no("no live terminal");
    if (o.interrupt) return { ready: true, why: "live terminal" };
    out = Number(w.last_output_at ?? 0); tail = String(w.tail ?? ""); tailAt = w.tail_at == null ? null : Number(w.tail_at); unread = Number(w.unread ?? 0);
    if (w.state === "working" && !stoppedAtPrompt(store, wt, o.agent, out, tail, tailAt)) { if (!live) return no("busy: working"); busy = true; }
  }
  const noise = (o.screenNoise === "ignore" || live) && claude;
  if (!noise && now - out < o.quietS) return no("busy: terminal output");
  const tr = store.db.query("SELECT MAX(mtime) AS m FROM observed_transcripts WHERE project = ? AND wt = ? AND COALESCE(entrypoint, '') != 'sdk-cli'").get(project, wt) as { m: number | null };
  let wrote = tr.m;
  if (wrote != null && now - wrote < o.quietS && o.endedTurn && stoppedAtPrompt(store, wt, o.agent, out, tail, tailAt)) wrote = openCalls(store, wt)?.endedAt ?? wrote;
  if (wrote != null && now - wrote < o.quietS) { if (!live) return no("busy: transcript"); busy = true; }
  if (live) {
    if (tailAt == null || now - tailAt > LIVE_SCREEN_S) return no(`screen not read in the last ${LIVE_SCREEN_S} s`);
    if (workingOnScreen(tail)) busy = true;
    if (!busy && tailAt < out) return no("screen not read since its last output");
  } else {
    if (tailAt == null || tailAt < out) return no("screen not read since its last output");
    if (noise && workingOnScreen(tail)) return no("busy: working on screen");
  }
  // Before the prompt checks: a dialog's selected option reads as a draft.
  if (menuOn(o.agent, tail)) return no("a menu is open");
  if (dialogOpen(o.agent, tail)) return no("a dialog is open");
  const draft = promptDraft(tail);
  if (draft === null) return no("no prompt on screen");
  if (draft) return no("text at the prompt");
  if (unread > 0 && !live && !o.mailOk) return no("unread mail");
  const asker = [wt, ...(o.handle ? [o.handle] : [])];
  const picker = store.db.query(`SELECT 1 FROM questions q WHERE q.project = ? AND q.status = 'open' AND json_extract(q.doc, '$.tool_use_id') IS NOT NULL
      AND (q.asker IN (${asker.map(() => "?").join(", ")}) OR q.card_wt = ?)
      AND NOT EXISTS (SELECT 1 FROM observed_pickers p WHERE p.project = q.project AND p.id = q.id AND json_extract(p.doc, '$.closed') = 1) LIMIT 1`)
    .get(project, ...asker, wt);
  if (picker) return no("a picker is open");
  const kinds = TYPED_KINDS.map(() => "?").join(", ");
  const first = store.db.query(`SELECT kind FROM requests WHERE project = ? AND member = ? AND done_at IS NULL AND kind IN (${kinds}) AND (? IS NULL OR id < ?) ORDER BY id LIMIT 1`)
    .get(project, wt, ...TYPED_KINDS, o.before ?? null, o.before ?? null) as { kind: string } | null;
  // The chat panel lists chats only, so a loop request that holds the queue is named.
  if (first) return no(first.kind === "chat" ? "an earlier message waits" : `a loop message goes first (${first.kind})`);
  if (store.db.query("SELECT 1 FROM deliveries WHERE project = ? AND member = ? AND state = 'accepted' LIMIT 1").get(project, wt)) return no("an earlier message is not taken yet");
  return busy ? { ready: true, why: "working", working: true } : { ready: true, why: "idle" };
}
