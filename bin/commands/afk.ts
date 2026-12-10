// ds afk — the operator's AFK switch for a project (bin/loop/squad/afk.ts):
//   ds afk <project>                  on or off, until when, and the note
//   ds afk <project> on [--for 8h|3d | --until 08:00|2026-12-14|back] [--note "<text>"]
//   ds afk <project> off
// Switching is the operator's or the Studio's, never a squad role's: a role that could switch AFK on would
// be giving itself the authority. A refused switch exits 2.
import { dsLabel } from "../lib/shared";
import { parse } from "../loop/core/cli.ts";
import { now, open, type Store } from "../loop/core/store.ts";
import { parseMember, whoAmI } from "../loop/core/whoami.ts";
import { senderAt } from "../loop/messages/messages.ts";
import { toplevel } from "../loop/squad/exposed.ts";
import { AfkError, afkLine, afkOff, afkOn, afkUntil } from "../loop/squad/afk.ts";

export const help = "<project> [on [--for 8h|3d | --until HH:MM|YYYY-MM-DD|back] [--note <text>] | off] — the operator's AFK switch; no `on`/`off` shows it";

const USAGE = `usage: ds afk ${help}\n`;

/** The squad role this process runs as, "" for the operator and the Studio. */
export function squadRoleHere(s: Store): string {
  const id = parseMember(whoAmI().member);
  if (id) return id.squad === "_studio" || id.role === "studio" ? "" : whoAmI().member!;
  const who = senderAt(s, toplevel());
  return who.squad && who.role !== "studio" ? `${who.project}/${who.squad}/${who.role}` : "";
}

export async function run(args: string[]): Promise<number> {
  const { pos, opt } = parse(args, ["for", "until", "note"]);
  const [label, verb] = pos;
  const switching = opt.for !== undefined || opt.until !== undefined || opt.note !== undefined;
  if (!label || pos.length > 2 || (verb && verb !== "on" && verb !== "off") || (verb !== "on" && switching)) { process.stderr.write(USAGE); return 2; }
  const project = dsLabel(label);
  const s = open();
  try {
    const at = now();
    if (verb) {
      const role = squadRoleHere(s);
      if (role) {
        process.stderr.write(`ds afk: refused — ${role} is a squad role; only the operator or the Studio switches AFK\n`);
        return 2;
      }
      if (verb === "off") afkOff(s, project, "ds", at);
      else afkOn(s, project, { until: afkUntil(s, project, { for: opt.for, until: opt.until }, at), note: opt.note, by: "ds" }, at);
    } else if (!s.db.query("SELECT 1 FROM projects WHERE label = ?").get(project)) throw new AfkError(`no project '${project}'`);
    process.stdout.write(`${afkLine(s, project, at) || "AFK: off"}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof AfkError)) throw e;
    process.stderr.write(`ds afk: ${e.message}\n`);
    return 2;
  } finally { s.close(); }
}
