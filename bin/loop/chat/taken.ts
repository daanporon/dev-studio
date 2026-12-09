// chat/taken.ts — did a Claude member read a line the loop typed into its running turn (Add to turn,
// message-delivery-status-mismatch U1)? Claude takes text typed mid-turn between two of its steps and records it
// as an `attachment` line of type `queued_command` (its `prompt` a string, or text and image blocks); text that
// lands as the turn ends starts a new turn as a plain `user` message. Either one carrying the line, stamped at or
// after the send, is the take. A `queue-operation` enqueue is not: it only says the text waits.
// chat/claude.ts skips both shapes' bookkeeping, so this reads the newest transcript (never an `sdk-cli` one)
// itself, its last TAIL_BYTES. The match ignores whitespace (a multi-line chat is pasted whole, maybe wrapped as a
// paste, maybe after the prompt's `❯`) and the loop's file and image suffixes (the TUI turns an image path into
// `[Image #N]`), and compares at most KEY_CHARS of the line, so a long paste the harness shortens still counts.
import type { Store } from "../core/store.ts";
import { tailOf } from "../observers/state.ts";
import { FILES_MARK, IMAGES_MARK } from "./files.ts";
import { pathFor } from "./claude.ts";
import { epoch, jsonLines } from "./turns.ts";

const TAIL_BYTES = 1024 * 1024;
const KEY_CHARS = 300;
const SKEW_S = 5;   // the transcript's clock against the loop's

const squash = (t: string) => t.replace(/\s+/g, " ").trim();

// The part of a typed line the agent's record must carry: the text before the loop's suffixes.
export function takenKey(line: string): string {
  const cut = [IMAGES_MARK, FILES_MARK].map((m) => line.indexOf(m)).filter((i) => i >= 0);
  return squash(cut.length ? line.slice(0, Math.min(...cut)) : line).slice(0, KEY_CHARS);
}

function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) return "";
  return v.map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("\n");
}

// The user text of one transcript record, "" when it carries none.
function userText(j: Record<string, unknown>): string {
  if (j.isSidechain === true) return "";
  const a = j.attachment as Record<string, unknown> | undefined;
  if (j.type === "attachment" && a?.type === "queued_command") return textOf(a.prompt);
  if (j.type === "user" && j.isMeta !== true) return textOf((j.message as { content?: unknown } | undefined)?.content);
  return "";
}

// Lines of the transcript text that carry `line`, stamped at or after `at`.
export function takenIn(text: string, line: string, at: number): boolean {
  const key = takenKey(line);
  if (!key) return false;
  for (const j of jsonLines(text)) {
    const t = epoch(j.timestamp);
    if (t != null && t < at - SKEW_S) continue;
    const u = userText(j);
    if (u && squash(u).includes(key)) return true;
  }
  return false;
}

// The member's newest transcript shows `line` taken since `at`. false when no transcript is known or readable.
export function takenSince(store: Store, project: string, wt: string, line: string, at: number): boolean {
  const p = pathFor(store, project, wt);
  if (!p) return false;
  const text = tailOf(p, TAIL_BYTES);
  // Cheap first: neither record shape is in the tail.
  if (!text.includes("queued_command") && !text.includes("\"user\"")) return false;
  return takenIn(text, line, at);
}
