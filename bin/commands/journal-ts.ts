// ds journal-ts — a standing agent's journal (U222): what bin/role/journal.sh runs.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ROOT, dsLabel, writeErr, writeOut } from "../lib/shared";
import { dbPath, openReadOnly } from "../loop/core/store.ts";
import { bytes, headBytes, partText, PRINT_MAX, splitParts, takePart } from "../lib/parts.ts";

export const help = `<project> <topic|studio> <role[-suffix]> add <decision|keep> "<text>" "<why>" | briefing | rest [--part <n>] | path — a standing agent's journal (journal.sh)`;

const USAGE = `usage: journal.sh <project> <topic|studio> <role[-suffix]> add <decision|keep> "<text>" "<why>" | briefing | rest [--part <n>] | path`;

export const journalFile = (stateRoot: string, label: string, topic: string, role: string): string =>
  join(stateRoot, label, "journals", topic === "studio" ? "studio.md" : `${topic}-${role}.md`);

/** The project's squad topics: its state files and its loop.db rows (closed ones too). */
function squadsOf(stateRoot: string, label: string): string[] {
  const topics = new Set<string>();
  try {
    for (const f of readdirSync(join(stateRoot, label, "squads"))) if (f.endsWith(".json") && !f.startsWith(".")) topics.add(f.slice(0, -5));
  } catch { /* no state files */ }
  if (existsSync(dbPath(stateRoot))) {
    try {
      const s = openReadOnly(stateRoot);
      try {
        for (const r of s.db.query("SELECT topic FROM squads WHERE project = ?").all(label) as { topic: string }[]) topics.add(r.topic);
      } finally { s.close(); }
    } catch (e: any) { writeErr(`journal: could not read the squads in loop.db (${e?.message ?? e})\n`); }
  }
  topics.delete("_studio");
  return [...topics].sort();
}

/** What is wrong with `topic` as a journal's squad, or null: a journal under any other name is read by no one. */
function unknownTopic(stateRoot: string, label: string, topic: string): string | null {
  if (topic === "studio") return null;
  const squads = squadsOf(stateRoot, label);
  if (squads.includes(topic)) return null;
  return `'${topic}' is no squad of ${label} (the topic is your squad's, a unit goes in the role: builder-<unit-slug>). ${squads.length ? `Squads: ${squads.join(", ")}` : "It has no squads"}; the Studio uses studio.`;
}

const ANSWERED_SHOWN = 5, ANSWER_MAX = 200;

/** The role's own operator questions that are answered: the latest few, and every one answered after `since`
 *  (its newest checkpoint, epoch seconds), so a journaled "raise this ask" step is seen to be stale. */
export function answeredLines(stateRoot: string, label: string, topic: string, role: string, since: number | null): string[] {
  if (!existsSync(dbPath(stateRoot))) return [];
  try {
    const s = openReadOnly(stateRoot);
    try {
      // Newest row per id: a re-asked id that is open again is not answered. Picker mirrors are no asks.
      const rows = s.db.query(`SELECT id, title, answer, answered_via, answered_at, status, MAX(seq) FROM questions
        WHERE project = ? AND squad = ? AND asker = ? AND id NOT LIKE 'picker-%' GROUP BY id ORDER BY answered_at DESC, seq DESC`)
        .all(label, topic === "studio" ? "_studio" : topic, role) as Record<string, any>[];
      // Closed with no words, or by the machine (withdrawn, replaced, swept): the operator answered nothing.
      const answeredRows = rows.filter((r) => r.status === "answered" && r.answer && !["reality", "sweep", "archive"].includes(r.answered_via));
      const shown = answeredRows.filter((r, i) => i < ANSWERED_SHOWN || (since != null && r.answered_at > since));
      if (!shown.length) return [];
      const fold = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
      return ["your operator questions that are already answered (a step that says to raise or await one is stale):",
        ...shown.map((r) => {
          const day = r.answered_at ? ` ${new Date(r.answered_at * 1000).toISOString().slice(0, 10)}` : "";
          const fresh = since != null && r.answered_at > since ? " (since your last checkpoint)" : "";
          const answer = fold(r.answer);
          return `  ${r.id} answered${day}${r.answered_via ? ` via ${r.answered_via}` : ""}${fresh}: ${fold(r.title)} → ${answer.length > ANSWER_MAX ? `${answer.slice(0, ANSWER_MAX)}…` : answer}`;
        })];
    } finally { s.close(); }
  } catch (e: any) {
    writeErr(`journal: could not read your answered questions (${e?.message ?? e})\n`);
    return [];
  }
}

/** One entry line, newlines folded, on the end of the journal. */
export function appendJournal(file: string, kind: "decision" | "keep", text: string, why: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const fold = (s: string) => s.replace(/[\n\r]/g, " ");
  const ts = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  appendFileSync(file, `- ${ts} [${kind}] ${fold(text)} — ${fold(why)}\n`);
}

const size = (ls: string[]): number => ls.reduce((n, l) => n + bytes(l) + 1, 0);
const clip = (l: string, max: number): string => (bytes(l) <= max ? l : `${headBytes(l, max - 3)}…`);
/** The newest lines that fit in `room` bytes, in their own order. A line too long to ever fit is passed
 *  over, so it does not hide the others; `cut` says an older line was dropped for lack of room. */
const newest = (ls: string[], room: number, ever = room): { shown: string[]; cut: boolean } => {
  const shown: string[] = [];
  let free = room;
  for (let i = ls.length - 1; i >= 0; i--) {
    const n = bytes(ls[i]) + 1;
    if (n > ever) continue;
    if (n > free) return { shown, cut: true };
    free -= n;
    shown.unshift(ls[i]);
  }
  return { shown, cut: false };
};
const NOTICE_ROOM = 500, ANSWERED_ROOM = 1800, CHECKPOINT_ROOM = 1200;

/** The journal as a command an agent can run: by the fixed path when it is this tree (a side host has that one). */
function journalCmd(args: string[]): string {
  const fixed = join(homedir(), ".dev-studio");
  let here = ROOT;
  try { if (realpathSync(fixed) === realpathSync(ROOT)) here = "~/.dev-studio"; } catch { /* no such link */ }
  return `${here}/bin/role/journal.sh ${args.join(" ")}`;
}

/** What the briefing prints and what it left out to stay under 4,000 bytes (context-mode cuts past that).
 *  Oldest decisions go first; keeps only once they alone are too long. The checkpoint and the answered
 *  questions always show, shortened when they are very long. */
export function briefing(journal: string, stateRoot: string, label: string, topic: string, role: string, cmd: string):
  { text: string; left: string[] } {
  const lines = existsSync(journal) ? readFileSync(journal, "utf8").split("\n") : [];
  const keeps = lines.filter((l) => /^- [^ ]+ \[keep\] /.test(l));
  const decisions = lines.filter((l) => /^- [^ ]+ \[decision\] /.test(l)).slice(-30);
  // U266: the newest checkpoint (a pause's or a planned restart's) closes the briefing, however many
  // decisions came after it. A failed one has no next step; entries after a real one are newer.
  const at = lines.findLastIndex((l) => /^- [^ ]+ \[keep\] checkpoint (failed )?\S+: /.test(l));
  const trailer: string[] = [];
  if (at >= 0) {
    const line = lines[at], after = lines.slice(at + 1).filter((l) => /^- [^ ]+ \[(keep|decision)\] /.test(l)).length;
    trailer.push(/^- [^ ]+ \[keep\] checkpoint failed /.test(line)
      ? `newest checkpoint failed (read the work tree and the PR before you go on): ${line.slice(2)}`
      : `newest checkpoint (continue from its next step${after ? `; the ${after} newer entries above came after it` : ""}): ${line.slice(2)}`);
  }
  const done = lines.findLast((l) => /^- [^ ]+ \[keep\] checkpoint (?!failed )\S+: /.test(l));
  const since = done ? Date.parse(done.split(" ")[1]) / 1000 : NaN;
  let answered = answeredLines(stateRoot, label, topic, role, Number.isFinite(since) ? since : null);
  if (!lines.length) answered = [`(journal empty: ${journal})`, ...answered];
  const render = (ls: string[]) => ls.map((l) => l + "\n").join("");
  const full = [...keeps, ...decisions, ...answered, ...trailer];
  if (size(full) <= PRINT_MAX) return { text: render(full), left: [] };

  if (size(answered) > ANSWERED_ROOM) {
    const each = Math.max(80, Math.floor(ANSWERED_ROOM / answered.length) - 1);
    answered = answered.map((l) => clip(l, each));
  }
  const end = trailer.map((l) => clip(l, CHECKPOINT_ROOM));
  // The checkpoint closes the briefing, so its keep line does not show twice; a shortened one prints
  // whole with the rest.
  const pool = at >= 0 ? keeps.filter((l) => l !== lines[at]) : keeps;
  const room = PRINT_MAX - NOTICE_ROOM - size(answered) - size(end);
  const k = newest(pool, room);
  const d = k.cut ? [] : newest(decisions, room - size(k.shown), room).shown;
  const shortened = at >= 0 && end[0] !== trailer[0] ? [lines[at]] : [];
  const leftKeeps = [...pool.filter((l) => !k.shown.includes(l)), ...shortened];
  const leftDecisions = decisions.filter((l) => !d.includes(l));
  const left = [...leftKeeps, ...leftDecisions];
  const notice: string[] = [];
  if (left.length) {
    const n = splitParts(render(left)).length;
    const counts = [leftKeeps.length ? `${leftKeeps.length} keep(s)` : "", leftDecisions.length ? `${leftDecisions.length} decision(s)` : ""].filter(Boolean).join(" and ");
    notice.push(`(left out to keep this under 4,000 bytes, oldest first: ${counts}. Print them with \`${cmd}${n > 1 ? " --part 1" : ""}\`${n > 1 ? ` and so on up to --part ${n}, ${n} parts` : ""}${leftKeeps.length ? "; read the keeps before you go on" : ""}.)`);
  }
  return { text: render([...notice, ...k.shown, ...d, ...answered, ...end]), left };
}

export async function run(argv: string[]): Promise<number> {
  const usage = (): number => { console.error(USAGE); return 2; };
  const taken = takePart(argv);
  argv = taken.argv;
  const part = taken.part;
  if (argv.length < 4 || part === null || (part > 0 && argv[3] !== "rest")) return usage();
  const [project, topic, role, op] = argv;
  const label = dsLabel(project);
  const tr = topic + role;
  if (tr === "" || tr.includes("/") || tr.includes("..")) return usage();
  const stateRoot = process.env.DS_STATE_ROOT || join(ROOT, "state");
  const F = journalFile(stateRoot, label, topic, role);
  switch (op) {
    case "path": writeOut(F + "\n"); return 0;
    case "add": {
      if (argv.length !== 7) return usage();
      const kind = argv[4], text = argv[5], why = argv[6];
      if (kind !== "decision" && kind !== "keep") { console.error(`journal: kind must be decision or keep (got '${kind}')`); return 2; }
      if (text === "") { console.error("journal: empty text"); return 2; }
      const wrong = unknownTopic(stateRoot, label, topic);
      if (wrong) { console.error(`journal: nothing written: ${wrong}`); return 2; }
      appendJournal(F, kind, text, why);
      writeOut(`journal: ${kind} added to ${F}\n`);
      return 0;
    }
    case "briefing":
    case "rest": {
      const wrong = unknownTopic(stateRoot, label, topic);
      if (wrong) writeErr(`journal: warning: ${wrong}\n`);
      const b = briefing(F, stateRoot, label, topic, role, journalCmd([project, topic, role, "rest"]));
      if (op === "briefing") writeOut(b.text);
      else writeOut(b.left.length ? partText(splitParts(b.left.map((l) => l + "\n").join("")), part || 1, part > 0) : "(nothing left out of the briefing)\n");
      return 0;
    }
    default: return usage();
  }
}
