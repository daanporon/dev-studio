// start-rules.ts — what a new squad's fields may be, shared by the Start dialog (bin/board/operator-writes.ts
// `startFields`) and `squad-state.sh propose-squad` (squad-proposal-handoff U1), so a filed proposal is one the
// dialog accepts.
export const SQUAD_TYPES = ["feature", "testing"] as const;
export const AUTONOMIES = ["checkpoints", "lfg"] as const;
export const STARTS = ["plan", "brainstorm", "ask", "investigate", "fix"] as const;   // the dialog adds `auto`: no start

export const TOPIC_RULE = "topic slug may only use letters, digits, . _ - and must not start with .";
export const topicOk = (v: unknown): boolean =>
  typeof v === "string" && v !== "" && v.length <= 64 && !v.startsWith(".") && !/[^A-Za-z0-9._-]/.test(v);

// A squad's briefing, with its line ends already LF, checked one way for the Start dialog and a project-level proposal:
// the first refusal, or null.
export const BRIEF_MAX = 32 * 1024;
export function briefError(framing: string): string | null {
  if (!framing.trim()) return "say what the squad should do: the text is empty";
  const bytes = Buffer.byteLength(framing, "utf8");
  if (bytes > BRIEF_MAX) return `the text is ${bytes} bytes; the limit is 32 KiB (${BRIEF_MAX} bytes)`;
  const bad = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.exec(framing);
  if (bad) return `the text has a control character on line ${framing.slice(0, bad.index).split("\n").length}`;
  return null;
}

// A proposal's fields, checked one way for `squad-state.sh propose-squad` and a project-level proposal
// (squad/project-proposals.ts, squad-proposal-handoff U10): the first refusal, or null. `flag` prefixes each field's
// name in the message (`--` for the command line); `autonomies` narrows what a proposal may ask for (an MCP client's
// is `checkpoints` only). A slug is checked only when given.
export type ProposalFields = { slug?: string; type?: string; start?: string; autonomy?: string };
export function proposalFieldError(f: ProposalFields, o: { flag?: string; autonomies?: readonly string[] } = {}): string | null {
  const flag = o.flag ?? "";
  if (f.slug !== undefined && !topicOk(f.slug)) return `${TOPIC_RULE} (got '${f.slug}')`;
  for (const [name, ok] of [["type", SQUAD_TYPES], ["start", STARTS], ["autonomy", o.autonomies ?? AUTONOMIES]] as const) {
    const v = f[name];
    if (v !== undefined && !(ok as readonly string[]).includes(v)) return `${flag}${name} must be one of ${ok.join(", ")} (got '${v}')`;
  }
  if (f.start !== undefined && f.type === "testing") return `${flag}start: a testing squad has no start`;
  return null;
}
