// ds restart-squads-ts — restart the roles of one or all squads in a project, in place (U191): what
// bin/commands/restart-squads.sh and `ds restart` run. One restart wish per member, through restart-role;
// the Studio's is the board's Restart Studio wish (boardRestart): the loop's compare leaves the Studio member
// out, so a `ds want member … --restart` on it restarts nothing.
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { stateRoot, dsLabel, globJson, writeOut, writeErr } from "../lib/shared";
import { squadMembers, squadStatus } from "../lib/upkeep";
import { canRestartRole } from "../loop/pause/restart-roles";
import { open, now } from "../loop/core/store.ts";
import { boardRestart, studioLive } from "../loop/squad/studio.ts";
import { run as restartRole } from "./restart-role-ts";

export const help = `<project> [--topic <t>] [--role <r>] — restart the roles of one or all squads in place, and the Studio (restart-squads.sh)`;

/** Ask for the project's Studio to restart now. A Studio that is not running is said only when the project
 *  has one, or when it was asked for by name. */
function restartStudio(label: string, named: boolean): "asked" | "none" | "refused" {
  const none = (say: boolean) => { if (say) writeErr("restart-squads: the Studio is not running — skipped\n"); return "none" as const; };
  if (!existsSync(join(stateRoot(), "loop.db"))) return none(named);
  const s = open();
  try {
    const got = boardRestart(s, label, now(), "now", "command");
    const live = got === "not running" ? studioLive(s, label, now()).state : null;
    const why = got === "removing" ? "the project is being removed"
      : got === "busy" || live === "starting" ? "it is starting or moving — try again once it is up"
      : live === "unclear" ? "several terminals could be it" : null;
    if (why) { writeErr(`restart-squads: the Studio is not restarted: ${why}\n`); return "refused"; }
    if (live) return none(named || !!s.get("projects", { label })?.studio_wt);
    writeOut("restart-squads: the Studio restarts too — a session you run this from ends\n");
    return "asked";
  } finally { s.close(); }
}

export async function run(argv: string[]): Promise<number> {
  let project = "", oneTopic = "", onlyRole = "";
  for (let i = 0; i < argv.length;) {
    const a = argv[i];
    if (a === "--topic") { if (i + 1 >= argv.length) { writeErr("restart-squads.sh: $2: unbound variable\n"); return 1; } oneTopic = argv[i + 1]; i += 2; }
    else if (a === "--role") { if (i + 1 >= argv.length) { writeErr("restart-squads.sh: $2: unbound variable\n"); return 1; } onlyRole = argv[i + 1]; i += 2; }
    else if (a === "--resume") i++;
    else { if (project === "") project = a; else { writeErr(`restart-squads: unexpected arg '${a}'\n`); return 2; } i++; }
  }
  if (project === "") { writeErr("usage: restart-squads.sh <project> [--topic <topic>] [--role <role>] [--resume]\n"); return 2; }
  if (onlyRole !== "" && onlyRole !== "studio" && !canRestartRole(onlyRole)) { writeErr(`restart-squads: unknown role '${onlyRole}' (lead|thinker|builder|reviewer|tester|researcher|studio)\n`); return 1; }
  if (onlyRole === "studio" && oneTopic !== "") { writeErr("restart-squads: the Studio is in no squad — leave out --topic\n"); return 2; }
  const label = dsLabel(project);
  if (!existsSync(join(stateRoot(), label))) { writeErr(`restart-squads: no project '${label}'\n`); return 1; }
  const dir = join(stateRoot(), label, "squads");
  if (oneTopic !== "" && !existsSync(join(dir, `${oneTopic}.json`))) { writeErr(`restart-squads: no squad '${oneTopic}' for '${label}'\n`); return 1; }
  const withStudio = oneTopic === "" && (onlyRole === "" || onlyRole === "studio");
  const squads = onlyRole !== "studio" && existsSync(dir);
  if (!squads && onlyRole !== "studio") writeErr(`restart-squads: no squads for '${label}'\n`);
  let n = 0;
  const failed: string[] = [];
  for (const f of squads ? globJson(dir) : []) {
    const topic = basename(f, ".json");
    if (oneTopic !== "" && topic !== oneTopic) continue;
    if (squadStatus(f) === "suspended") { writeErr(`restart-squads: ${topic} is suspended — skipped\n`); continue; }
    for (const [role, suffix] of squadMembers(f)) {
      if (role === "") continue;
      if (onlyRole !== "" && role !== onlyRole) continue;
      const rc = await restartRole(suffix ? [project, topic, role, suffix] : [project, topic, role], true);
      const name = `${topic}/${role}${suffix ? "/" + suffix : ""}`;
      if (rc === 0) n++; else { failed.push(name); writeErr(`restart-squads: restart wish FAILED for ${name}\n`); }
    }
  }
  // Last: the caller may be the Studio itself, and every other wish is written before it can be stopped.
  const studio = withStudio ? restartStudio(label, onlyRole === "studio") : "none";
  if (studio === "asked") n++;
  writeOut(`restart-squads: wrote ${n} restart wish(es) in '${label}' — the loop restarts them\n`);
  if (failed.length) { writeErr(`restart-squads: ${failed.length} restart wish(es) failed: ${failed.join(", ")}\n`); return 1; }
  return studio === "refused" ? 1 : 0;
}
