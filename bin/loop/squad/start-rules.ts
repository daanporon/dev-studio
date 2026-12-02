// start-rules.ts — what a new squad's fields may be, shared by the Start dialog (bin/board/operator-writes.ts
// `startFields`) and `squad-state.sh propose-squad` (squad-proposal-handoff U1), so a filed proposal is one the
// dialog accepts.
export const SQUAD_TYPES = ["feature", "testing"] as const;
export const AUTONOMIES = ["checkpoints", "lfg"] as const;
export const STARTS = ["plan", "brainstorm", "ask", "investigate", "fix"] as const;   // the dialog adds `auto`: no start

export const TOPIC_RULE = "topic slug may only use letters, digits, . _ - and must not start with .";
export const topicOk = (v: unknown): boolean =>
  typeof v === "string" && v !== "" && v.length <= 64 && !v.startsWith(".") && !/[^A-Za-z0-9._-]/.test(v);
