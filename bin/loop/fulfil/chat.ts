// fulfil/chat.ts — kind `chat` (KTD5, board chat): a message from the operator (U19: it may span lines;
// the backend pastes it whole, so the lines arrive as one message), typed into a
// member's own agent terminal as `dev-studio board, the operator says: <text>`, only once the member
// is ready (memberReady, member-ready.ts; for the Studio studioReady on its adopted handle; for a Claude member
// recent output alone does not hold it, only a fresh transcript or the working marker on screen). Payload
// {text, via?, files?}; `files` are stored file names (chat/files.ts, at most 4, text may then be empty):
// each is resolved inside the squad's chat-files folder and the line ends with ` [images attached; open each
// with your file-reading tool: <abs path>, …]` for the images, then ` [files attached; read each with your
// file-reading tool: <abs path>, …]` for text files and PDFs; a missing file or a bad name fails and types nothing. Member and squad sit on the row. The loop types it; the board only files the row.
//
// The request's `result` (JSON) says where the message is, for the board's chat panel:
//   {"state":"typing","at":…,"since"?:…,"failed_since"?:…,"batch"?:[ids],"with"?:<leader id>}
//                                               the line is being typed right now (written before the poke, on the
//                                               leader and every chat of its batch); carries the queued clocks. The board
//                                               shows it as "typing…" for 60 s, then as a stalled queued send. A poke that
//                                               throws writes every chat of the batch back to queued, so Cancel returns
//   {"state":"queued","why":…,"since"?:…,"failed_since"?:…}   not typed yet, and why; rewritten only when it changes
//                                               (a chat the loop held back for a slot before its first try: HELD_WHY)
//   {"state":"queued","why":"send failed[: <cause>]","failing":true,"failed_since":…,"retry_at"?:…,"since"?:…}
//                                               the send itself failed; tried again at retry_at (CHAT_RETRY_S later,
//                                               Send now sooner). No retry_at: the cause is one classify() calls
//                                               permanent or a wait, which keeps the refusal path
//   {"ok":false,"error":"never sent: <cause>"}  still failing chat_queue_min after the first failure (failed_since);
//                                               the member's next chat then leads
//   {"ok":true,"state":"sent"|"turn started",…} typed; `delivery` names the deliveries row of a send the
//                                               agent only accepted, which poke.ts's verify turns into
//                                               verified (turn started) or escalates
//   {"ok":true,"state":"added to turn","live":true,"delivery":…,…}
//                                               typed into a running turn (Add to turn, below); its `chat-live`
//                                               delivery's verify rewrites the state to "taken" once the member's
//                                               transcript shows the line (chat/taken.ts), or escalates
//   {"ok":false,"error":"never ready: …"}       failed with the last why after chat_queue_min of waiting
//                                               on the member itself (not on a pause or an earlier chat)
// One member's queued chats are typed together: the oldest (the leader) is the only action, and once the
// member is ready the later ones join it, in id order, as one line (texts joined by a blank line, files in
// one suffix) until one does not fit (batchOf). A typed batch finishes every chat in it with the same result;
// the leader's adds `batch: [ids]`, each other one's `with: <leader id>`. A waiting chat that will join says
// `goes with the earlier message`. chat-now flags the named chat and every earlier open one, so it reaches
// the leader. A paused member's chat stays queued and is never typed. A chat to a non-hub member (not Lead,
// Thinker or Studio) also appends one line per chat to state/<label>/crew-chat.md, which the squad Lead's next
// watch tick shows under CREW CHAT: (bin/commands/watch-ts.ts) — a log line, never mail, so nothing wakes it.
//
// Add to turn (message-delivery-status-mismatch U1): a chat whose payload has `live: true` (the board's or MCP's
// chat, or a `chat-live` control on a waiting one) goes into a working Claude member's running turn, as text typed
// into Claude Code while it works: Claude reads it between two of its steps. memberReady's `live` lets the member's
// working, output, transcript and unread mail through, but not a menu, a dialog, a draft or a stale screen (it keeps
// trying each tick, and goes at the turn's end at the latest). Only a Claude member on this host, on any backend
// (chat/live.ts): a Codex or Muse member, the Studio or a member on a side host waits for the turn as a plain chat,
// and its why says so. A live
// chat also skips the quiet window, as Send now does. Its earlier open chats are flagged live at the next run(),
// so they go first in the same line, oldest first (a live chat never jumps them). Typed while the member worked,
// its result is `added to turn` with a `chat-live` delivery, whatever the poke answered (a turn that ended just
// before still reads `turn started`); poke.ts's verify reads the transcript for the take.
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { failRequest, finishRequest, memberAt, requestActions, type Fulfiller, type Held } from "../core/actuator.ts";
import { limitInt } from "../settings/limits.ts";
import { TYPED_KINDS, memberReady } from "../squad/member-ready.ts";
import { reopenOnChat } from "../squad/chat-reopen.ts";
import { paused } from "../pause/pause.ts";
import type { Action } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { STUDIO_SQUAD, studioReady, studioView } from "../squad/studio.ts";
import { payloadOf } from "../core/kinds.ts";
import { deliver } from "./poke.ts";
import { studioType } from "../squad/studio-send.ts";
import { STUDIO_MEMBER, sendFailed, sendOk } from "../squad/send-fail.ts";
import { chatLine } from "../chat/turns.ts";
import { CHAT_FILES_MAX, FILES_MARK, IMAGES_MARK, chatFileKind, chatFilePath } from "../chat/files.ts";
import { redact } from "../chat/redact.ts";
import { CHAT_MAX, chatProblem } from "../chat/limits.ts";
import { classify } from "../io/refusals.ts";
import { liveRefusal } from "../chat/live.ts";

export { CHAT_MAX };
// A chat is a message the operator watches, so a failed send is not left to the background retry clock (retryGap).
export const CHAT_RETRY_S = 30;
const HUB = new Set(["lead", "thinker", "studio"]);

const parse = (s: unknown): Row => { try { const o = JSON.parse(String(s ?? "")); return o && typeof o === "object" ? o : {}; } catch { return {}; } };

// The result a request was last queued with, {} when none.
// Usage-limit kinds only: pool, gone, disabled, credits and login keep the ready check's own path.
const LIMIT_KINDS = new Set(["dialog", "notice", "weekly", "usage"]);
// "HH:MM" of the end of the member's open usage-limit episode, else null.
function limitHold(store: Store, project: string, wt: string, now: number): string | null {
  const ep = store.get("episodes", { project, subject: wt, kind: "limited" });
  if (!ep || !LIMIT_KINDS.has(String(ep.state)) || Number(ep.ended_at ?? 0) <= now) return null;
  const d = new Date(Number(ep.ended_at) * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
const queued = (r: Row | null): Row => { const o = parse(r?.result); return o.state === "queued" ? o : {}; };

// `since` (exec only): when the member's own readiness started to be waited on. A chat held back by
// a pause or an earlier chat (run()) has none, so its chat_queue_min starts once it is next in line.
// `failed_since` (exec only): the first failed send, kept across retries and readiness waits.
// `failing` (exec only): the send itself failed; `retry_at` is its next try.
type Queued = { since?: number; failed_since?: number; failing?: boolean; retry_at?: number };
function queue(store: Store, id: number, why: string, q: Queued = {}): void {
  const r = store.get("requests", { id });
  const last = queued(r);
  if (!r || r.done_at != null || (last.why === why && (last.failing === true) === !!q.failing && last.retry_at === q.retry_at)) return;
  store.upsert("requests", { id }, { result: JSON.stringify({ state: "queued", why, ...(q.failing ? { failing: true } : {}),
    ...(q.since != null ? { since: q.since } : {}), ...(q.failed_since != null ? { failed_since: q.failed_since } : {}), ...(q.retry_at != null ? { retry_at: q.retry_at } : {}) }) });
}
// Held back before its first try (message-delivery-status-mismatch U3): the loop had no free slot, or its member had
// another action running. Written only over no result or one of these, so a readiness why, a failing or typing result
// and the give-up clock (`since`) stay as they are.
const HELD_WHY: Record<Held, string> = { slots: "the loop is busy; this goes when a slot is free", busy: "another action for this agent is running" };
const HELD_WHYS = new Set(Object.values(HELD_WHY));
function heldBack(store: Store, id: number, held: Held): void {
  const r = store.get("requests", { id });
  if (!r || r.done_at != null) return;
  if (r.result != null && String(r.result) !== "" && !HELD_WHYS.has(String(queued(r).why))) return;
  queue(store, id, HELD_WHY[held]);
}
const clock = (v: unknown): number | undefined => (v == null ? undefined : Number(v));
// The `since` / `failed_since` clocks of a request, from its queued or its typing result.
function clocks(r: Row | null): { since?: number; failed_since?: number } {
  const o = parse(r?.result), c = o.state === "queued" || o.state === "typing" ? o : {};
  return { since: clock(c.since), failed_since: clock(c.failed_since) };
}

// A send of chat `id` failed with `cause` ("" when the backend gave none). `refusal` is the text the actuator
// classes: what it calls permanent or a wait goes that way; anything else is tried again in CHAT_RETRY_S
// until chat_queue_min after the first failure. `fixable` too: its fix rebinds the loop's own pane, not the member's.
function failedSend(store: Store, project: string, id: number, cause: string, refusal: string, now: number): { wait: string; at: number } | { retry: string } | { failed: string } {
  const was = clocks(store.get("requests", { id })), failed_since = was.failed_since ?? now;
  if (now - failed_since >= limitInt(store, project, "chat_queue_min", 30) * 60) return { failed: `never sent: ${cause || "send failed"}` };
  const why = cause ? `send failed: ${cause}` : "send failed";
  const cls = classify(refusal), at = cls === "permanent" || cls === "wait" ? undefined : now + CHAT_RETRY_S;
  queue(store, id, why, { failing: true, since: was.since, failed_since, retry_at: at });
  return at == null ? { retry: refusal } : { wait: why, at };
}

// The crew-chat.md line: `- <iso> operator → <topic>/<role[-suffix]>: <text, first 200 chars>`.
function crewLog(store: Store, project: string, topic: string, role: string, suffix: string, text: string, at: number, images = 0, files = 0): void {
  const iso = new Date(at * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  const who = `${topic}/${role}${suffix ? `-${suffix}` : ""}`;
  const plus = (n: number, word: string) => n ? ` (+${n} ${word}${n === 1 ? "" : "s"})` : "";
  appendFileSync(join(store.root, project, "crew-chat.md"), `- ${iso} operator → ${who}: ${Array.from(text.replace(/\s*\n\s*/g, " ↵ ")).slice(0, 200).join("")}${plus(images, "image")}${plus(files, "file")}\n`);
}

// What one chat request carries.
const textOf = (p: Row) => String(p.text ?? "").trim();
const filesOf = (p: Row): unknown[] => (Array.isArray(p.files) ? p.files : []);
const joinTexts = (texts: string[]) => texts.filter(Boolean).join("\n\n");
const LOOP_KINDS = TYPED_KINDS.filter((k) => k !== "chat");

// The later open chats that are typed along with `lead`, oldest first. It stops at the first one that does
// not fit, which waits for the next round: a loop request for the member was filed between the leader and it
// (never jumped), it is not a sendable chat, or the joined text or file count passes a chat's limits.
// `usable` (exec) also stops at a file that is not stored any more, so that chat fails on its own as leader.
function batchOf(store: Store, lead: Row, usable: (name: unknown) => boolean = () => true): Row[] {
  const out: Row[] = [], id = Number(lead.id), first = parse(lead.payload);
  const later = store.db.query("SELECT * FROM requests WHERE done_at IS NULL AND kind = 'chat' AND project = ? AND member = ? AND id > ? ORDER BY id").all(lead.project as string, lead.member as string, id) as Row[];
  if (!later.length) return out;
  const loop = store.db.query(`SELECT MIN(id) AS id FROM requests WHERE project = ? AND member = ? AND done_at IS NULL AND kind IN (${LOOP_KINDS.map(() => "?").join(", ")}) AND id > ?`)
    .get(lead.project as string, lead.member as string, ...LOOP_KINDS, id) as { id: number | null };
  const texts = [textOf(first)];
  let files = filesOf(first).length;
  for (const r of later) {
    const p = parse(r.payload), text = textOf(p), names = filesOf(p);
    if (loop.id != null && Number(r.id) > loop.id) break;
    if ((!text && !names.length) || chatProblem(joinTexts([...texts, text])) || files + names.length > CHAT_FILES_MAX || !names.every(usable)) break;
    texts.push(text); files += names.length; out.push(r);
  }
  return out;
}

// The chat ids whose line is being typed right now. A cancel of one comes too late: its text is in that line.
const typing = new WeakMap<Store, Set<number>>();

// chat-cancel / chat-now (U4) / chat-live (Add to turn): act on the named chat request of the same project. A chat already done (typed,
// failed or cancelled) is left alone; the control request says so in its result, and the board answers 409 first.
function control(a: Action, store: Store, now: number): { done: true; result: string } | { failed: string } {
  const p = payloadOf<"chat-cancel">(a), t = store.get("requests", { id: p.chat });
  if (!t || t.kind !== "chat" || t.project !== a.project) return { failed: `no chat request ${p.chat} in ${a.project}` };
  if (a.kind === "chat-dismiss") {
    // chat-multiline-send-fails U2: take a failed or cancelled send out of the chat panel (chatJson leaves a dismissed one out).
    const res = parse(t.result);
    if (t.done_at == null || !(res.ok === false || res.state === "cancelled")) return { failed: `chat request ${p.chat} is not a failed or cancelled send` };
    if (res.dismissed_at == null) store.upsert("requests", { id: p.chat }, { result: JSON.stringify({ ...res, dismissed_at: now }) });
    finishRequest(store, a, { ok: true, state: "dismissed" }, now);
    return { done: true, result: "dismissed" };
  }
  if (t.done_at != null || (a.kind === "chat-cancel" && typing.get(store)?.has(p.chat))) { finishRequest(store, a, { ok: true, state: "already done" }, now); return { done: true, result: "already done" }; }
  if (a.kind === "chat-cancel") {
    finishRequest(store, { ...a, kind: "chat", payload: { request: p.chat } } as Action, { ok: false, state: "cancelled" }, now);
  } else {
    // Every earlier open chat of the member too: the leader's flag is the one that skips the quiet window.
    const ahead = store.db.query("SELECT id, payload FROM requests WHERE done_at IS NULL AND kind = 'chat' AND project = ? AND member IS ? AND id <= ?").all(a.project, t.member as string | null, p.chat) as Row[];
    const flag = a.kind === "chat-live" ? { live: true } : { now: true };
    for (const r of ahead) {
      store.upsert("requests", { id: Number(r.id) }, { payload: JSON.stringify({ ...parse(r.payload), ...flag }) });
      // A send waiting for its next try (after a failure) is due at once.
      store.db.run("UPDATE episodes SET next_at = ? WHERE project = ? AND subject = ? AND kind = 'action:chat' AND state = 'pending'", [now, a.project, `req:${r.id}`]);
    }
  }
  finishRequest(store, a, { ok: true, state: a.kind === "chat-cancel" ? "cancelled" : a.kind === "chat-now" ? "now" : "live" }, now);
  return { done: true, result: a.kind };
}

const chat: Fulfiller = {
  name: "chat",
  scope: "host",
  kinds: ["chat", "chat-cancel", "chat-now", "chat-live", "chat-dismiss"],

  run(ctx) {
    const { store } = ctx, out: Action[] = requestActions(ctx, ["chat-cancel", "chat-now", "chat-live", "chat-dismiss"]), first = new Set<string>(), along = new Set<number>();
    const rows = store.db.query("SELECT * FROM requests WHERE done_at IS NULL AND kind = 'chat' ORDER BY id").all() as Row[];
    // A live chat flags every earlier open chat of its member live, as chat-live does, so they go in its line.
    const live = new Set<string>();
    for (const r of [...rows].reverse()) {
      const k = `${r.project}|${r.member}`, p = parse(r.payload);
      if (p.live === true) live.add(k);
      else if (live.has(k)) { r.payload = JSON.stringify({ ...p, live: true }); store.upsert("requests", { id: Number(r.id) }, { payload: r.payload }); }
    }
    for (const r of rows) {
      const id = Number(r.id), project = String(r.project ?? ""), squad = (r.squad as string | null) ?? null, member = (r.member as string | null) ?? null;
      const k = `${project}|${member}`;
      if (first.has(k)) { if (typing.get(store)?.has(id)) continue; queue(store, id, along.has(id) ? "goes with the earlier message" : "an earlier message waits"); continue; }
      first.add(k);
      for (const f of batchOf(store, r)) along.add(Number(f.id));
      if (member && squad !== STUDIO_SQUAD && paused(store, { project, squad, member })) { queue(store, id, "paused"); continue; }
      out.push({ project, squad, member, subject: `req:${id}`, kind: "chat", episode: `req:${id}`, payload: { ...parse(r.payload), text: redact(String(parse(r.payload).text ?? "")), request: id } });   // the action and its events never hold a raw secret; exec types the request row's text
    }
    return out;
  },

  heldBack(a, x, held) {
    const id = a.kind === "chat" ? payloadOf<"chat">(a).request : null;
    if (id != null) heldBack(x.store, id, held);
  },

  async exec(a, x) {
    if (a.kind !== "chat") return control(a, x.store, x.now);
    const p = payloadOf<"chat">(a), wt = a.member, { store, now } = x, id = p.request ?? null;
    if (id != null && store.get("requests", { id })?.done_at != null) return { done: true, result: "already done" };   // cancelled (or finished) while this action waited
    const lead = id == null ? null : store.get("requests", { id });
    const row = parse(lead?.payload);
    const text = String(row.text ?? p.text ?? "").trim();
    const names: unknown[] = Array.isArray(row.files) ? row.files : Array.isArray(p.files) ? p.files : [];
    if (!wt || (!text && !names.length) || id == null) return { failed: "a chat needs a member, text or files, and its request" };
    const why = chatProblem(text);
    if (why) return { failed: why };
    if (names.length > CHAT_FILES_MAX) return { failed: `a chat carries at most ${CHAT_FILES_MAX} files` };
    const paths: string[] = [], docs: string[] = [];
    for (const n of names) {
      const f = typeof n === "string" ? chatFilePath(store.root, a.project, a.squad ?? "", n) : null;
      if (!f) return { failed: `file name ${JSON.stringify(n)} is not a stored chat file` };
      const word = chatFileKind(n as string) === "image" ? "image" : "file";
      if (!existsSync(f)) return { failed: `${word} ${n} was removed before it was sent` };
      (word === "image" ? paths : docs).push(f);
    }
    const studio = a.squad === STUDIO_SQUAD;
    const m = studio ? null : memberAt(store, a, wt);
    // Before the ready check: a member sitting in Claude's limit menu is never ready, and only a running squad's
    // member is moved off the limited account.
    if (m && a.squad) reopenOnChat(store, a.project, a.squad, m.role, now);
    // A member (or the Studio) at its usage limit cannot answer: the chat waits for the limit to end, and chat_queue_min starts after it.
    const resets = m || studio ? limitHold(store, a.project, wt, now) : null;
    if (resets) {
      const why = `waiting for the usage limit (resets ${resets})`;
      const r = store.get("requests", { id });
      if (queued(r).why !== why || queued(r).since != null) store.upsert("requests", { id }, { result: JSON.stringify({ state: "queued", why }) });
      return { wait: `queued: ${why}` };
    }
    // Screen noise alone never holds a chat to a Claude member (memberReady's screenNoise); other agents keep the quiet window.
    // Send now (U4): the operator asked to skip the quiet windows only; the screen read, the prompt, picker and earlier-request checks stay.
    // Add to turn: only a Claude member on this host (chat/live.ts); anyone else waits as for a plain chat, and the why says so.
    const offLive = row.live !== true ? null
      : liveRefusal(a.squad ?? null, m?.agent, (store.db.query("SELECT host FROM members WHERE project = ? AND wt = ? ORDER BY id DESC").get(a.project, wt) as Row | null)?.host);
    const live = row.live === true && offLive == null;
    const quietS = row.now === true || live ? 0 : limitInt(store, a.project, "chat_quiet_s", 10);
    const ready = studio ? studioReady(store, a.project, now, quietS, id, "ignore", true)
      : memberReady(store, a.project, wt, now, { quietS, agent: m!.agent, before: id, screenNoise: "ignore", live, endedTurn: true });
    if (!ready.ready) {
      const was = clocks(store.get("requests", { id })), since = was.since ?? now;
      const why = offLive ? `${ready.why} · ${offLive}` : ready.why;
      if (now - since >= limitInt(store, a.project, "chat_queue_min", 30) * 60) return { failed: `never ready: ${why}` };
      queue(store, id, why, { since, failed_since: was.failed_since });
      return { wait: `queued: ${why}` };
    }
    // The member is ready: its later queued chats that fit go in the same line.
    const stored = (n: unknown) => { const f = typeof n === "string" ? chatFilePath(store.root, a.project, a.squad ?? "", n) : null; return !!f && existsSync(f); };
    const along = lead ? batchOf(store, lead, stored) : [];
    const texts = [text];
    for (const r of along) {
      const q = parse(r.payload);
      texts.push(textOf(q));
      for (const n of filesOf(q) as string[]) (chatFileKind(n) === "image" ? paths : docs).push(chatFilePath(store.root, a.project, a.squad ?? "", n)!);
    }
    const joined = joinTexts(texts);
    const marks = [paths.length ? `${IMAGES_MARK}${paths.join(", ")}]` : "", docs.length ? `${FILES_MARK}${docs.join(", ")}]` : ""];
    const line = chatLine([joined, ...marks].filter(Boolean).join(" "));
    // Every chat of the batch is done with the one result, in one transaction.
    const finish = (result: Row) => store.tx(() => {
      finishRequest(store, a, along.length ? { ...result, batch: [id, ...along.map((r) => Number(r.id))] } : result, now);
      for (const r of along) finishRequest(store, { ...a, payload: { request: Number(r.id) } } as Action, { ...result, with: id }, now);
    });
    const seat = x.act.seat(store, a.project, a.squad ?? m?.squad ?? null, `${a.subject}:${a.episode}`, wt, now);
    const held = typing.get(store) ?? new Set<number>(), ids = [id, ...along.map((r) => Number(r.id))];
    typing.set(store, held);
    // The board sees "typing" while the poke is awaited (outside any transaction); a poke that throws puts every chat back to queued.
    const whileTyping = async <R>(send: () => Promise<R>): Promise<R> => {
      const own = new Map(ids.map((i) => [i, clocks(store.get("requests", { id: i }))] as const));
      for (const i of ids) {
        held.add(i);
        const c = own.get(i)!;
        store.upsert("requests", { id: i }, { result: JSON.stringify({ state: "typing", at: now, ...(c.since != null ? { since: c.since } : {}), ...(c.failed_since != null ? { failed_since: c.failed_since } : {}),
          ...(i === id ? (along.length ? { batch: ids } : {}) : { with: id }) }) });
      }
      try { return await send(); }
      catch (e) {
        const err = redact(e instanceof Error ? e.message : String(e));
        for (const i of ids) { const c = own.get(i)!; queue(store, i, `send failed: ${err}`, { failing: true, since: c.since, failed_since: c.failed_since ?? now }); }
        throw e;
      }
      finally { for (const i of ids) held.delete(i); }
    };
    if (studio) {
      // The Studio's adopted handle only, as poke.ts does: its worktree also holds ds-loop panes and shells.
      const h = studioView(store, a.project)?.member?.handle as string | null;
      if (!h) return { retry: "no Studio terminal adopted" };
      const r = await whileTyping(() => studioType(seat, h, line));
      if (r.code !== 0) {
        const err = redact((r.err || r.out || "").trim() || `poke-terminal exit ${r.code}`);
        sendFailed(store, a.project, STUDIO_MEMBER, err, now);
        return failedSend(store, a.project, id, err, `poke-terminal ${h}: not sent: ${err}`, now);
      }
      sendOk(store, a.project, STUDIO_MEMBER, now);
      finish({ ok: true, state: "sent", delivered: "sent" });
      return { done: true, result: "sent" };
    }
    // The cause: a contract driver names it (pokeError); the Orca drivers only answer failed, so the backend's
    // own error is read off the send.
    let sendErr = "";
    const drv = x.act.driver({ ...seat, send: async (op, args, extra) => {
      const o = await seat.send(op, args, extra);
      if (o.code !== 0 && o.code !== 3) sendErr = (o.err || o.out || "").trim();
      return o;
    } }, m!.agent);
    const r = await whileTyping(() => drv.poke(m!, line));
    if (r === "failed") {
      const cause = redact(drv.pokeError ?? sendErr.replace(/^orca adapter: poke: /, "").replace(` for ${wt}`, ""));
      sendFailed(store, a.project, wt, cause || "send failed", now);
      return failedSend(store, a.project, id, cause, `chat ${wt}: not sent${cause ? `: ${cause}` : ""}`, now);
    }
    sendOk(store, a.project, wt, now);
    // Typed into a running turn: no turn starts for it, so its proof is the transcript (poke.ts, chat-live).
    const midTurn = ready.working === true;
    const delivery = midTurn || r === "accepted"
      ? deliver(store, { project: a.project, squad: a.squad ?? m!.squad, member: wt, kind: midTurn ? "chat-live" : "chat", text: line, request: id }, now) : null;
    finish({ ok: true, state: r === "started" ? "turn started" : midTurn ? "added to turn" : "sent", ...(midTurn ? { live: true } : {}), delivered: r, delivery });
    if (m!.role && !HUB.has(m!.role)) {
      // One line per chat, so the 200 characters of one never hide the next from the Lead.
      try {
        for (const [i, q] of [{ files: names }, ...along.map((r) => parse(r.payload))].entries()) {
          const own = filesOf(q) as string[], images = own.filter((n) => chatFileKind(n) === "image").length;
          crewLog(store, a.project, a.squad ?? m!.squad, m!.role, m!.suffix, texts[i], now, images, own.length - images);
        }
      }
      catch (e) { store.event("plugin_error", { project: a.project, payload: { plugin: "chat", error: `crew-chat.md: ${e instanceof Error ? e.message : String(e)}` } }); }
    }
    return { done: true, result: r };
  },

  giveUp: (a, x, why) => failRequest(a, x, why),
};
export default chat;
