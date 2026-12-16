// chat-view.ts — marks a member's chat turns for the board: a start brief, a machine line's name, a cut (board-chat U8).
// The loop's turns (bin/loop/chat/turns.ts) stay as they are (KTD5); GET /api/chat passes them through chatView:
//   start  a user turn that opens with a role's start brief (Orca's dispatch, or a brief dev-studio types): the
//          chat folds it to one line, "Started with a brief", and never shows it as something the operator said
//   label  a machine line (a loop poke, a reminder, a background task): the short name of its one-line row
//   cut    the characters the loop kept of a folded text it cut (turns.ts MAX_TEXT, or PASTE_CUT for a paste)
// An opening this list does not know stays as it is, so a line the operator typed is never folded away, and a
// line the operator sent from the board (from "operator", no via) is never marked at all.
import { MAX_TEXT, PASTE_CUT, harnessText, type Turn } from "../loop/chat/turns.ts";

export type ChatTurn = Turn & { start?: true; label?: string; cut?: number };

// The openings of a start brief, one per launch path. Orca's own line is not in this repo: Orca wraps the brief it
// dispatches in it. The others are dev-studio's: roleSpec (reconcilers/requests.ts), the fresh-session brief and its
// restarts (squad/handoff.ts, also a resume after a pause), the Lead's (fulfil/squad.ts), the Studio's
// (squad/studio.ts), the babysitter's (reconcilers/phases.ts) and a restart with the conversation kept
// (drivers/claude.ts). A new start brief adds its opening here.
export const START_OPENINGS: RegExp[] = [
  /^Please carry out this task from my Orca coordinator\b/,
  /^You are working inside Orca\b/,
  /^Work the assigned unit of squad \S/,
  /^You are the [\w-]+(?: \([^)]*\))? of squad "/,
  /^You are the LEAD \(coordinator\) of the "/,
  /^You are the Studio for project '/,
  /^You are the babysitter Builder of unit \S/,
  /^You were restarted with your conversation kept\./,
];

// A brief pasted into a terminal may be stored inside its paste wrapper.
const PASTE_OPEN = /^\s*<pasted_content\b[^>]*>\s*/;
export const isStartBrief = (text: string): boolean => {
  const t = text.replace(PASTE_OPEN, "").trimStart();
  return START_OPENINGS.some((re) => re.test(t));
};

// The short name of a machine line's row, by its opening; "Message" when none fits.
const LABELS: [RegExp, string][] = [
  [/^dev-studio loop\b/i, "Loop message"],
  [/^dev-studio reload\b/i, "Reload"],
  [/^dev-studio pause\b/i, "Pause"],
  [/^dev-studio\b/i, "dev-studio message"],
  [/^<system-reminder\b/, "Reminder"],
  [/^Stop hook feedback/, "Stop hook"],
  [/^<user-prompt-submit-hook\b/, "Hook"],
  [/^<command-(?:name|message|args)\b/, "Command"],
  [/^<(?:local-command-\w+|bash-(?:input|stdout|stderr))\b/, "Command output"],
  [/^Base directory for this skill/, "Skill"],
];
export function machineLabel(t: Turn): string {
  if (t.notice) return "Background task";
  const s = t.text.trimStart();
  for (const [re, name] of LABELS) if (re.test(s)) return name;
  return harnessText(s) ? "Instructions" : "Message";
}

// The characters the loop kept when it cut this text, or null: turns.ts ends a cut text with "…" at MAX_TEXT, and a
// paste typed in the terminal at PASTE_CUT.
export function cutAt(t: Turn): number | null {
  if (!t.text.endsWith("…")) return null;
  if (t.text.length >= MAX_TEXT) return MAX_TEXT;
  return t.via === "terminal" && t.text.length === PASTE_CUT ? PASTE_CUT : null;
}

// One turn as the chat shows it. Only user turns that are not the operator's board line, a tool run or an interrupt change.
export function chatTurnView(t: Turn): ChatTurn {
  if (t.role !== "user" || t.tool || t.from === "interrupted" || (t.from === "operator" && t.via !== "terminal")) return t;
  const cut = cutAt(t);
  if (isStartBrief(t.text)) {
    const { from: _f, via: _v, ...rest } = t;
    return { ...rest, start: true, ...(cut ? { cut } : {}) };
  }
  if (t.from === "operator") return t;   // a line the operator typed in the terminal
  return { ...t, label: machineLabel(t), ...(cut ? { cut } : {}) };
}

export const chatView = (turns: unknown): ChatTurn[] => (Array.isArray(turns) ? turns : [])
  .map((t) => (t && typeof t === "object" && typeof (t as Turn).text === "string" ? chatTurnView(t as Turn) : t));
