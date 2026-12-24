// ds dismiss-fix-ts — dismiss a fix squad a testing squad's Thinker proposed: what bin/commands/dismiss-fix.sh runs.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dsLabel, run as runCmd, stateRoot, writeErr, writeOut } from "../lib/shared";
import { dismissedTell, tellLeadFromTerminal } from "../loop/squad/proposals.ts";

export const help = `<project> <topic> <proposal-id> [--why "<text>"] [--no-tell] — dismiss a proposed fix squad (dismiss-fix.sh)`;

const USAGE = 'usage: dismiss-fix.sh <project> <topic> <proposal-id> [--why "<text>"] [--no-tell]\n';

export async function run(argv: string[]): Promise<number> {
  let why = "not now", project = "", topic = "", pid = "", tell = true;
  for (let i = 0; i < argv.length;) {
    const a = argv[i];
    if (a === "--why") { if (i + 1 >= argv.length) { writeErr(USAGE); return 2; } why = argv[i + 1] || "not now"; i += 2; continue; }
    if (a === "--no-tell") { tell = false; i++; continue; }
    if (project === "") project = a; else if (topic === "") topic = a; else if (pid === "") pid = a;
    else { writeErr(`dismiss-fix: unexpected arg '${a}'\n`); return 2; }
    i++;
  }
  if (project === "" || topic === "" || pid === "") { writeErr(USAGE); return 2; }

  const label = dsLabel(project);
  const state = join(stateRoot(), label, "squads", `${topic}.json`);
  if (!existsSync(state)) { writeErr(`dismiss-fix: no squad '${topic}' for '${label}' (${state})\n`); return 1; }

  const ss = join(ROOT, "bin", "role", "squad-state.sh");
  const got = await runCmd([ss, state, "get"]);
  let d: any = null;
  try { d = JSON.parse(got.out); } catch { /* refused just below */ }
  if (got.rc !== 0 || d === null) { writeErr(`dismiss-fix: could not read squad '${topic}': ${got.err.trim() || "no state"}\n`); return 1; }
  const p = (Array.isArray(d?.proposed_squads) ? d.proposed_squads : []).find((x: any) => x !== null && typeof x === "object" && x.id === pid);
  if (!p) { writeErr(`dismiss-fix: no proposal '${pid}' in squad '${topic}' (see /ds-board)\n`); return 1; }
  // Its question is closed on its own write: when that one failed, running this again closes it.
  const close = async (reason: string): Promise<boolean> => {
    const r = await runCmd([ss, state, "resolve-question", pid, "--answer", `dismissed: ${reason}`]);
    if (r.rc !== 0) writeErr(`dismiss-fix: proposal '${pid}' is dismissed, but its question could not be closed (run this again): ${r.err.trim().split("\n").pop()}\n`);
    return r.rc === 0;
  };
  if (p.status === "dismissed") {
    const open = (Array.isArray(d.waiting_on_you) ? d.waiting_on_you : []).some((q: any) => q?.id === pid);
    if (open && !(await close(String(p.why || why)))) return 1;
    writeOut(`dismiss-fix: proposal '${pid}' already dismissed — ${open ? "closed its question" : "nothing to do"}\n`); return 0;
  }
  if (p.status === "spawned") { writeErr(`dismiss-fix: proposal '${pid}' already spawned — dismiss the squad itself\n`); return 1; }

  const set = await runCmd([ss, state, "set-proposal-status", pid, "dismissed", "--why", why]);
  if (set.rc !== 0) { writeErr(`dismiss-fix: could not dismiss proposal '${pid}' in '${topic}': ${set.err.trim().split("\n").pop()}\n`); return 1; }
  const closed = await close(why);

  // The proposing squad's Lead hears it once, suspended or not; a row that cannot be written leaves the dismissal
  // standing. --no-tell: the board's fulfiller writes that message itself.
  if (tell) {
    const told = tellLeadFromTerminal(label, topic, "dismissed", pid, dismissedTell(pid, String(p.topic ?? ""), why));
    if (!told.told) writeErr(`dismiss-fix: could not tell the Lead of '${topic}' (dismissal recorded): ${told.told_why}\n`);
  }
  if (!closed) return 1;
  writeOut(`dismiss-fix: proposal '${pid}' dismissed in '${topic}'.\n`);
  return 0;
}
