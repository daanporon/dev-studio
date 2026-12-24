// compact-reread-hook-ts.ts — bin/hooks/compact-reread-hook.sh: the SessionStart hook (matcher `compact`) of a squad
// role's Claude. After a compaction the role rules exist only as a summary, so it prints one line naming the files to
// read again (Claude adds a SessionStart hook's stdout to the context) and clears this worktree's `_instr-seen`
// record, so the next watch.sh tick prints `INSTRUCTIONS: changed (context compacted)`. Any error: print nothing, exit 0.
import { readFileSync } from "node:fs";
import { readNote } from "../lib/read-note";
import { writeOut } from "../lib/shared";
import { clearInstructionsSeen } from "./watch-ts.ts";

export const help = "compact-reread-hook-ts <role> — re-read instructions after a compaction (bin/hooks/compact-reread-hook.sh)";

/** The line the agent sees: the files its own role reads, and the journal for the roles that keep one. */
export function rereadLine(role: string, agent = "claude"): string {
  const base = role.split("-")[0];
  const file = base === "studio" ? "studio/studio.md" : `roles/${base}.md`;
  const journal = ["lead", "thinker", "builder", "studio"].includes(base) ? ", then read your journal briefing again (journal.sh … briefing)" : "";
  return `Your context was just compacted: re-read ~/.dev-studio/AGENTS.md, ~/.dev-studio/${file} and your project's rules files (your start spec names them) now${journal}. ${readNote(agent)}`;
}

export async function run(argv: string[]): Promise<number> {
  try {
    let cwd: string | undefined;
    try { const j = JSON.parse(readFileSync(0, "utf8")); if (j && typeof j.cwd === "string" && j.cwd) cwd = j.cwd; } catch { /* no payload */ }
    clearInstructionsSeen(undefined, cwd);
    writeOut(`${rereadLine(argv[0] ?? "")}\n`);
  } catch { /* a hook never blocks the session */ }
  return 0;
}
