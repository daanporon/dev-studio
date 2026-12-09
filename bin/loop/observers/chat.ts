// chat.ts — each live member's recent conversation into observed_chat (crew-terminal-access U1, KTD1–3),
// the only thing the board's chat panel reads.
//
// Project scope, every tick. A live member is a members row not gone whose worktree the Orca observer
// still sees (observed_workers.gone_at NULL). Its agent picks a reader under bin/loop/chat/ (READERS),
// which names the transcript to read (Claude: observed_transcripts, never `sdk-cli`; Codex:
// observed_rollouts) and turns its lines into turns. An agent with no reader, or no transcript yet, gets
// one `screen` turn from the observed screen tail. A new provider is a new reader file in READERS.
//
// Reads are incremental: one stat per member, and only the bytes appended since `read_to` when the
// size moved (an idle squad's tick reads no content and writes no row). An append to a followed path is
// read whole, in chunks of READ_WINDOW with a half line carried across chunks (a compaction can write
// 1 MB at once). A first read, a new path, a shrunk file or an append over FOLLOW_MAX starts at most
// READ_WINDOW before the end, never at byte 0, and drops the cut first line; a half-written last line
// is held back until it completes. Text is redacted
// before it is written (chat/redact.ts) and capped to 20 turns / 16 KB (chat/turns.ts).
// History survives a new session and a gone blip (chat-duplicate-messages-glitch U2). A path change moves
// forward only (U4): the member's chat leaves the path it follows only for a file whose first record is
// later than the followed file's, so two transcripts that both keep growing never flip it back and forth
// (an unreadable start falls back to the newer mtime). A new transcript path
// for a member that has turns carries them over, dropping from the new window any turn already carried: the old turns, a `marker` turn "new session" at the first
// new turn's time, then the new file's turns, and one `chat_reset` event (reason `new-session`). A member that
// leaves the live set keeps its turns with gone_at set while a members row for its worktree is still live (the
// Orca pass missed it for a moment: event `gone`); on return from the same path the read follows on from
// read_to, so no turn repeats (event `back`). A member that really ended keeps its row with gone_at set and turns
// emptied, on the tick its members row is marked gone (only `ds remove-project` deletes it).
import { closeSync, openSync, readSync, statSync } from "node:fs";
import * as claude from "../chat/claude.ts";
import * as codex from "../chat/codex.ts";
import { screenTurns } from "../chat/screen.ts";
import { basename } from "node:path";
import { capTurns, epoch, jsonLines, NEW_SESSION, remark, type Turn } from "../chat/turns.ts";
import type { Observer, TickCtx } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";

export type Reader = { agent: string; pathFor(store: Store, project: string, wt: string): string | null; parse(text: string): Turn[] };
export const READERS: Reader[] = [claude, codex];

export const READ_WINDOW = 256 * 1024;
export const FOLLOW_MAX = 32 * 1024 * 1024;   // an append over this jumps to the end window, as before

const START_BYTES = 16 * 1024;
// The time of a transcript's first record that has one, from its first few KB; null when none can be read.
function readStart(p: string): number | null {
  try {
    const fd = openSync(p, "r");
    try {
      const buf = Buffer.alloc(START_BYTES), n = readSync(fd, buf, 0, START_BYTES, 0);
      const text = buf.subarray(0, n).toString("utf8");
      for (const j of jsonLines(text.slice(0, text.lastIndexOf("\n") + 1))) {
        const at = epoch(j.timestamp);
        if (at != null) return at;
      }
      return null;
    } finally { closeSync(fd); }
  } catch { return null; }
}

function chunk(p: string, from: number, len: number): Buffer {
  const fd = openSync(p, "r");
  try {
    const buf = Buffer.alloc(len);
    return buf.subarray(0, readSync(fd, buf, 0, len, from));
  } finally { closeSync(fd); }
}

const parseTurns = (s: unknown): Turn[] => {
  try { const a = JSON.parse(String(s ?? "[]")); return Array.isArray(a) ? a as Turn[] : []; } catch { return []; }
};

type Live = { wt: string; agent: string | null; worker: Row };

const squadOf = (store: Store, project: string, wt: string) =>
  (store.db.query("SELECT squad FROM members WHERE project = ? AND wt = ? ORDER BY id DESC LIMIT 1").get(project, wt) as { squad: string | null } | null)?.squad ?? null;
// A members row for the worktree that is not gone and not wanted gone: the member is still there to come back.
const stillMember = (store: Store, project: string, wt: string) =>
  !!store.db.query("SELECT 1 FROM members WHERE project = ? AND wt = ? AND COALESCE(status, '') != 'gone' AND COALESCE(want, '') != 'gone' LIMIT 1").get(project, wt);

function liveMembers(store: Store, project: string): Live[] {
  const rs = store.db.query(`SELECT DISTINCT m.wt AS wt, COALESCE(w.agent, m.agent) AS agent FROM members m
    JOIN observed_workers w ON w.project = m.project AND w.wt = m.wt
    WHERE m.project = ? AND m.wt IS NOT NULL AND COALESCE(m.status, '') != 'gone' AND w.gone_at IS NULL AND COALESCE(m.host, '') NOT IN (SELECT name FROM hosts) ORDER BY m.wt`)
    .all(project) as { wt: string; agent: string | null }[];
  const seen = new Set<string>();
  return rs.filter((r) => !seen.has(r.wt) && seen.add(r.wt))
    .map((r) => ({ ...r, worker: store.get("observed_workers", { project, wt: r.wt }) as Row }));
}

export function chatObserver(opts: { log?: (line: string) => void; followMax?: number } = {}): Observer {
  const log = opts.log ?? ((l: string) => console.error(l));
  const followMax = opts.followMax ?? FOLLOW_MAX;
  const jumped = new Set<string>();   // paths whose over-ceiling append was logged
  const failing = new Set<string>();   // paths whose last read failed: logged once until a read works

  const starts = new Map<string, { mtime: number; at: number | null }>();   // startOf: by path and mtime
  function startOf(p: string): number | null {
    let mtime: number;
    try { mtime = statSync(p).mtimeMs; } catch { return null; }
    const hit = starts.get(p);
    if (hit && hit.mtime === mtime) return hit.at;
    const at = readStart(p);
    starts.set(p, { mtime, at });
    return at;
  }

  function write(store: Store, project: string, wt: string, prev: Row | null, at: number, set: Row & { turns: Turn[] }) {
    const turns = JSON.stringify(set.turns);
    const updated = prev && prev.turns === turns && prev.gone_at == null ? prev.updated_at : at;
    store.upsert("observed_chat", { project, wt }, { ...set, turns, updated_at: updated, gone_at: null });
  }

  function transcript(store: Store, project: string, m: Live, reader: Reader, picked: string, prev: Row | null, at: number) {
    let path = picked;
    // Forward only: a live transcript row moves to another path only when that session started later.
    if (prev != null && prev.source === "transcript" && prev.path && prev.path !== picked
        && (prev.gone_at == null || parseTurns(prev.turns).length > 0)) {
      const was = startOf(String(prev.path)), now = startOf(picked);
      if (was != null && now != null && now <= was) path = String(prev.path);
    }
    let size: number;
    try { size = statSync(path).size; } catch (e) { return fail(path, e); }
    // A row back from gone_at with turns left follows on like a live one; a really closed row has none.
    const kept = prev != null && prev.source === "transcript" && parseTurns(prev.turns).length > 0;
    const same = prev != null && prev.source === "transcript" && prev.path === path && (prev.gone_at == null || kept);
    if (same && Number(prev!.size) === size) {          // nothing new: stat only, no transcript read
      const old = parseTurns(prev!.turns), fixed = remark(old);   // a row from before U7: mark its typed lines once
      if (prev!.gone_at != null || fixed.some((t, i) => t !== old[i])) write(store, project, m.wt, prev, at, { agent: m.agent, source: "transcript", path, size, read_to: prev.read_to, turns: fixed });
      return;
    }
    const readTo = same ? Number(prev!.read_to ?? 0) : 0;
    const follow = same && readTo <= size && size - readTo <= followMax;
    if (follow) {
      jumped.delete(path);
      let pos = readTo, pending = Buffer.alloc(0), turns = remark(parseTurns(prev!.turns));
      try {
        while (pos < size) {
          const b = chunk(path, pos, Math.min(READ_WINDOW, size - pos));
          if (b.length === 0) break;
          pos += b.length;
          pending = pending.length ? Buffer.concat([pending, b]) : b;
          const e = pending.lastIndexOf(0x0a) + 1;       // a half line is carried to the next chunk
          if (e > 0) { turns = capTurns([...turns, ...reader.parse(pending.subarray(0, e).toString("utf8"))]); pending = pending.subarray(e); }
        }
      } catch (e) { return fail(path, e); }
      failing.delete(path);
      write(store, project, m.wt, prev, at, { agent: m.agent, source: "transcript", path, size, read_to: pos - pending.length, turns });
      return;
    }
    if (same && readTo <= size && !jumped.has(path)) {
      jumped.add(path);
      log(`chat: ${path} grew ${Math.round((size - readTo) / 1048576)} MB in one tick; read the last ${READ_WINDOW / 1024} KB`);
    }
    const from = Math.max(0, size - READ_WINDOW);
    let buf: Buffer;
    try { buf = chunk(path, from, size - from); } catch (e) { return fail(path, e); }
    failing.delete(path);
    // A start inside the file begins mid-line: skip to the next line.
    const nl = buf.indexOf(0x0a), skip = from > 0 ? (nl < 0 ? buf.length : nl + 1) : 0;
    const end = buf.lastIndexOf(0x0a) + 1;           // a half-written last line waits for its newline
    const text = end > skip ? buf.subarray(skip, end).toString("utf8") : "";
    let fresh = reader.parse(text);
    let base = same && size >= readTo ? remark(parseTurns(prev!.turns)) : [];
    if (kept && !same && prev!.path && prev!.path !== path) {   // a new file: the old turns, a marker, the new turns
      const old = remark(parseTurns(prev!.turns));
      const seen = new Set(old.map((t) => `${t.role}\u0000${t.at}\u0000${t.text}`));
      fresh = fresh.filter((t) => !seen.has(`${t.role}\u0000${t.at}\u0000${t.text}`));
      base = [...old, { role: "marker", text: NEW_SESSION, at: fresh.find((t) => t.at != null)?.at ?? at }];
      store.event("chat_reset", { project, squad: squadOf(store, project, m.wt), member: m.wt,
        payload: { reason: "new-session", from: basename(String(prev!.path)), to: basename(path), kept: old.length } });
    }
    write(store, project, m.wt, prev, at, { agent: m.agent, source: "transcript", path, size,
      read_to: end > skip ? from + end : Math.max(from + skip, readTo), turns: capTurns([...base, ...fresh]) });
  }

  function fail(path: string, e: unknown) {
    if (failing.has(path)) return;
    failing.add(path);
    log(`chat: cannot read ${path}: ${e instanceof Error ? e.message : String(e)} (last turns kept)`);
  }

  return {
    name: "chat",
    run(ctx: TickCtx) {
      const { store, project, now: at } = ctx;
      const live = liveMembers(store, project);
      store.tx(() => {
        for (const m of live) {
          const prev = store.get("observed_chat", { project, wt: m.wt });
          const reader = READERS.find((r) => r.agent === m.agent);
          const path = reader?.pathFor(store, project, m.wt) ?? null;
          if (reader && path) transcript(store, project, m, reader, path, prev, at);
          else write(store, project, m.wt, prev, at, { agent: m.agent, source: "screen", path: null, size: null, read_to: null, turns: screenTurns(m.worker) });
          const n = prev && prev.gone_at != null ? parseTurns(prev.turns).length : 0;   // back from a blip: once, when the row is written again
          if (n && store.get("observed_chat", { project, wt: m.wt })?.gone_at == null)
            store.event("chat_reset", { project, squad: squadOf(store, project, m.wt), member: m.wt, payload: { reason: "back", kept: n } });
        }
        const keep = new Set(live.map((m) => m.wt));
        const ended = store.db.query("SELECT wt, gone_at, turns FROM observed_chat WHERE project = ? AND host = 'local' AND (gone_at IS NULL OR turns != '[]')").all(project) as { wt: string; gone_at: number | null; turns: string }[];
        for (const { wt, gone_at, turns } of ended) {
          if (keep.has(wt)) continue;
          const n = parseTurns(turns).length, stays = stillMember(store, project, wt);
          if (gone_at == null) {
            store.upsert("observed_chat", { project, wt }, { gone_at: at, ...(stays ? {} : { turns: "[]" }) });
            if (n) store.event("chat_reset", { project, squad: squadOf(store, project, wt), member: wt, payload: { reason: "gone", kept: stays ? n : 0 } });
          } else if (!stays) store.upsert("observed_chat", { project, wt }, { turns: "[]" });
        }
      });
    },
  };
}

export default chatObserver();
