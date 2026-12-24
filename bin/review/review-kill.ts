// End a review engine and everything it started. The engine runs in a process group of its own, but
// its shells and jobs may take a group of theirs, so the tree is walked too; on Linux a marker in the
// environment also finds what was reparented away from the tree.
import { isDarwin, readText, scanProc } from "../loop/io/proc.ts";

export const MARK = "DS_REVIEW_RUN";

/** The reviewer's processes: the engine, its descendants, and (Linux) whatever carries its marker. */
function members(pid: number, mark: string): Set<number> {
  const procs = scanProc().procs;
  const found = new Set([pid]);
  if (!isDarwin()) {
    for (const p of procs) if (readText(`/proc/${p.pid}/environ`)?.split("\0").includes(`${MARK}=${mark}`)) found.add(p.pid);
  }
  for (let size = 0; size !== found.size;) {
    size = found.size;
    for (const p of procs) if (found.has(p.ppid)) found.add(p.pid);
  }
  found.delete(process.pid);
  return found;
}

const signal = (pid: number, sig: NodeJS.Signals): void => { try { process.kill(pid, sig); } catch { /* gone */ } };

export function endReviewer(pid: number, mark: string): void {
  // Stop them all before killing any, so none starts another or loses its parent while we look.
  const all = new Set<number>();
  signal(-pid, "SIGSTOP");
  for (let round = 0; round < 5; round++) {
    const before = all.size;
    for (const p of members(pid, mark)) { all.add(p); signal(p, "SIGSTOP"); }
    if (all.size === before) break;
  }
  signal(-pid, "SIGKILL");
  for (const p of all) signal(p, "SIGKILL");
}
