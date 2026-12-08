// ds journal-ts — a standing agent's journal (U222): what bin/role/journal.sh runs.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT, dsLabel, writeErr, writeOut } from "../lib/shared";
import { dbPath, openReadOnly } from "../loop/core/store.ts";

export const help = `<project> <topic|studio> <role[-suffix]> add <decision|keep> "<text>" "<why>" | briefing | path — a standing agent's journal (journal.sh)`;

const USAGE = `usage: journal.sh <project> <topic|studio> <role[-suffix]> add <decision|keep> "<text>" "<why>" | briefing | path`;

export const journalFile = (stateRoot: string, label: string, topic: string, role: string): string =>
  join(stateRoot, label, "journals", topic === "studio" ? "studio.md" : `${topic}-${role}.md`);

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

export async function run(argv: string[]): Promise<number> {
  const usage = (): number => { console.error(USAGE); return 2; };
  if (argv.length < 4) return usage();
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
      appendJournal(F, kind, text, why);
      writeOut(`journal: ${kind} added to ${F}\n`);
      return 0;
    }
    case "briefing": {
      if (!existsSync(F)) {
        writeOut([`(journal empty: ${F})`, ...answeredLines(stateRoot, label, topic, role, null)].map((l) => l + "\n").join(""));
        return 0;
      }
      const lines = readFileSync(F, "utf8").split("\n");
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
      const answered = answeredLines(stateRoot, label, topic, role, Number.isFinite(since) ? since : null);
      writeOut([...keeps, ...decisions, ...answered, ...trailer].map((l) => l + "\n").join(""));
      return 0;
    }
    default: return usage();
  }
}
