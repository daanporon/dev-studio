// ds notify-squads-ts — write a reload wish on every live member of a project's open squads (U263): what bin/commands/notify-squads.sh runs.
import { dsLabel, dsLoopArgs, stateRoot, writeErr, writeOut } from "../lib/shared";
import { open } from "../loop/core/store.ts";
import { reloadTargets } from "../loop/squad/reload-targets.ts";

export const help = `<project> — write a reload wish on every live member of every open squad (notify-squads.sh)`;

export async function run(raw: string[]): Promise<number> {
  const la = dsLoopArgs("notify-squads.sh", raw);
  if (la.error) { writeErr(la.error + "\n"); return 2; }
  if (la.argv.length !== 1) { writeErr("usage: notify-squads.sh <project>\n"); return 2; }
  const label = dsLabel(la.argv[0]);
  const s = open(stateRoot());
  try {
    const squads = reloadTargets(s, label);
    if (!squads.length) { writeOut(`notify-squads: no squads for '${label}'\n`); return 0; }
    let n = 0;
    for (const q of squads) {
      if (q.skipped) { writeOut(`skipped ${q.topic} (${q.skipped})\n`); continue; }
      for (const m of q.members) {
        s.wishOnce(String(m.id), "reload", { by: "notify-squads", why: "dev-studio update: re-read instructions" });
        writeOut(`reload ${q.topic}/${m.role}${m.suffix ? "-" + m.suffix : ""}\n`); n++;
      }
    }
    writeOut(`notify-squads: wrote reload wishes for ${n} member(s) in '${label}'\n`);
    return 0;
  } finally { s.close(); }
}
