// read-note.ts — how an agent reads its instruction files. "Read the file" is not enough: a `cat` of a large
// file arrives cut and a whole-file Read is refused, so agents worked on a part of their rules. Added to every
// start and restart text (drivers), the worktree's role brief and the after-compaction line.

export const PARALLEL_NOTE = "Ask for reads that don't depend on each other in one step, not one at a time.";

const WHICH = "AGENTS.md, your role file and your project's rules files (if it has any)";

const HOW: Record<string, string> = {
  claude: `Read ${WHICH} with the Read tool, \`offset\` 1 and \`limit\` 1000, not \`cat\`: a large file read any other way arrives cut.`,
  codex: `Read ${WHICH} to the last line, in ranges from your shell (\`sed -n '1,100p' <file>\`, then the next range), not one \`cat\` of a whole file: it arrives cut.`,
  muse: `Read ${WHICH} to the last line with your file-reading tool, in line ranges, not one \`cat\` of a whole file: it can arrive cut.`,
};

/** The read instruction for an agent; an agent without its own line gets Muse's, which names no tool. */
export const readNote = (agent: string | null | undefined): string => `${HOW[agent || "claude"] ?? HOW.muse} ${PARALLEL_NOTE}`;

/** `text` with the read instruction, once; a start with no text stays without one. */
export const withReadNote = (agent: string | null | undefined, text: string): string =>
  !text || text.includes(readNote(agent)) ? text : `${text} ${readNote(agent)}`;
