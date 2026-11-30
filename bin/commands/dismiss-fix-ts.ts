// ds dismiss-fix-ts — dismiss a fix squad a testing squad's Thinker proposed: what bin/commands/dismiss-fix.sh runs.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, dsLabel, run as runCmd, stateRoot, writeErr, writeOut } from "../lib/shared";

export const help = `<project> <topic> <proposal-id> [--why "<text>"] — dismiss a proposed fix squad (dismiss-fix.sh)`;

const USAGE = 'usage: dismiss-fix.sh <project> <topic> <proposal-id> [--why "<text>"]\n';

export async function run(argv: string[]): Promise<number> {
  let why = "not now", project = "", topic = "", pid = "";
  for (let i = 0; i < argv.length;) {
    const a = argv[i];
    if (a === "--why") { if (i + 1 >= argv.length) { writeErr(USAGE); return 2; } why = argv[i + 1] || "not now"; i += 2; continue; }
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
  try { d = JSON.parse(got.out); } catch { /* falls to the unknown-id refusal */ }
  const p = (Array.isArray(d?.proposed_squads) ? d.proposed_squads : []).find((x: any) => x !== null && typeof x === "object" && x.id === pid);
  if (!p) { writeErr(`dismiss-fix: no proposal '${pid}' in squad '${topic}' (see /ds-board)\n`); return 1; }
  if (p.status === "dismissed") { writeOut(`dismiss-fix: proposal '${pid}' already dismissed — nothing to do\n`); return 0; }
  if (p.status === "spawned") { writeErr(`dismiss-fix: proposal '${pid}' already spawned — dismiss the squad itself\n`); return 1; }

  const set = await runCmd([ss, state, "set-proposal-status", pid, "dismissed", "--why", why]);
  if (set.rc !== 0) { writeErr(set.err); return 1; }
  await runCmd([ss, state, "resolve-question", pid, "--answer", `dismissed: ${why}`]);

  // The proposing squad's Lead hears it once; no live Lead means no message (the dismissal still stands).
  const send = process.env.DS_SEND_ROLE || join(ROOT, "bin", "role", "send-role.sh");
  const msg = `operator dismissed proposal ${pid} (${p.topic ?? ""}): ${why}. Don't propose it again unless asked; journal it.`;
  const sent = await runCmd([send, topic, "lead", `proposal ${pid} dismissed`, msg, "--project", label]);
  if (sent.rc !== 0) writeErr(`dismiss-fix: no live Lead for '${topic}' to tell (dismissal recorded)\n`);
  writeOut(`dismiss-fix: proposal '${pid}' dismissed in '${topic}'.\n`);
  return 0;
}
