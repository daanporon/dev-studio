// ds afk — the operator's AFK switch for a project (bin/loop/squad/afk.ts):
//   ds afk <project>                  on or off, until when, and the note; with working hours set (afk_working_hours,
//                                     bin/loop/squad/afk-hours.ts) also the hours and when AFK next comes on
//   ds afk <project> on [--for 8h|3d | --until 08:00|2026-12-14|2026-12-14T09:00|tomorrow|back] [--note "<text>"]   (tomorrow: 09:00)
//   ds afk <project> off
//   ds afk all [on …|off]               the same on every project (one line each); a project added later is not covered
//   ds afk keep <project> <squad> <id>             the operator keeps what a Thinker decided while they were away
//   ds afk change <project> <squad> <id> "<text>"  … or changes it: the text reaches that Thinker as their message
//   ds afk settled <project> <squad> <id>          the Thinker reworked a changed decision
// Switching, keeping and changing are the operator's or the Studio's, never a squad role's: a role that could
// switch AFK on would be giving itself the authority. Settling is the deciding Thinker's (or the operator's).
// A refused call exits 2.
import { dsLabel } from "../lib/shared";
import { parse } from "../loop/core/cli.ts";
import { now, open, type Store } from "../loop/core/store.ts";
import { parseMember, whoAmI } from "../loop/core/whoami.ts";
import { senderAt } from "../loop/messages/messages.ts";
import { toplevel } from "../loop/squad/exposed.ts";
import { hoursLine } from "../loop/squad/afk-hours.ts";
import { ALL, AfkError, afkChange, afkKeep, afkLine, afkOff, afkOffAll, afkOn, afkOnAll, afkProjects, afkSettled, afkUntil, decisionOf, heldUnits, knownProject } from "../loop/squad/afk.ts";

export const help = "<project>|all [on [--for 8h|3d | --until HH:MM|YYYY-MM-DD[THH:MM]|tomorrow|back] [--note <text>] | off] — the operator's AFK switch (`all`: every project, one line each); no `on`/`off` shows it, and the units whose merge waits on a decision. "
  + "`keep|change <project> <squad> <id> [\"<text>\"]` — the operator's verdict on what a Thinker decided while they were away; `settled <project> <squad> <id>` — that Thinker reworked a change";
const VERDICTS = ["keep", "change", "settled"];

const USAGE = `usage: ds afk ${help}\n`;

/** The squad role this process runs as, "" for the operator and the Studio. */
export function squadRoleHere(s: Store): string {
  const id = parseMember(whoAmI().member);
  if (id) return id.squad === "_studio" || id.role === "studio" ? "" : whoAmI().member!;
  const who = senderAt(s, toplevel());
  return who.squad && who.role !== "studio" ? `${who.project}/${who.squad}/${who.role}` : "";
}

export async function run(args: string[]): Promise<number> {
  if (VERDICTS.includes(args[0])) return verdict(args);
  const { pos, opt } = parse(args, ["for", "until", "note"]);
  const [label, verb] = pos;
  const switching = opt.for !== undefined || opt.until !== undefined || opt.note !== undefined;
  if (!label || pos.length > 2 || (verb && verb !== "on" && verb !== "off") || (verb !== "on" && switching)) { process.stderr.write(USAGE); return 2; }
  const all = label === ALL, project = all ? ALL : dsLabel(label);
  const s = open();
  try {
    const at = now();
    if (verb) {
      const role = squadRoleHere(s);
      if (role) {
        process.stderr.write(`ds afk: refused — ${role} is a squad role; only the operator or the Studio switches AFK\n`);
        return 2;
      }
      const o = verb === "on" ? { until: afkUntil(s, project, { for: opt.for, until: opt.until }, at), note: opt.note, by: "ds" } : null;
      if (all) { if (o) afkOnAll(s, o, at); else afkOffAll(s, "ds", at); }
      else if (o) afkOn(s, project, o, at);
      else afkOff(s, project, "ds", at);
    } else if (!all) knownProject(s, project);
    // afk-merge-hold: the units whose merge waits on a decision, also after AFK ended (a Lead checks before a hand merge).
    const held = (p: string, prefix: string) => {
      for (const h of heldUnits(s, p)) process.stdout.write(`merge held: ${prefix}${h.squad}/${h.slug} — waits on ${h.why}\n`);
    };
    if (all) {
      const ps = afkProjects(s);
      for (const p of ps) process.stdout.write(`${p}: ${afkLine(s, p, at) || "AFK: off"}\n`);
      const hours = hoursLine(s, "", at);
      if (hours) process.stdout.write(`${hours}\n`);
      for (const p of ps) held(p, `${p}/`);
      if (!ps.length) process.stdout.write("no projects\n");
      return 0;
    }
    process.stdout.write(`${afkLine(s, project, at) || "AFK: off"}\n`);
    const hours = hoursLine(s, project, at);
    if (hours) process.stdout.write(`${hours}\n`);
    held(project, "");
    return 0;
  } catch (e) {
    if (!(e instanceof AfkError)) throw e;
    process.stderr.write(`ds afk: ${e.message}\n`);
    return 2;
  } finally { s.close(); }
}

// ds afk keep|change|settled: one AFK decision (afk_decisions), by its question id in a squad.
async function verdict(args: string[]): Promise<number> {
  const [verb, label, squad, id, text] = args;
  if (!label || !squad || !id || args.length > (verb === "change" ? 5 : 4) || (verb === "change" && !text?.trim())) { process.stderr.write(USAGE); return 2; }
  const project = dsLabel(label);
  const s = open();
  try {
    const at = now(), role = squadRoleHere(s);
    if (role && verb !== "settled") {
      process.stderr.write(`ds afk: refused — ${role} is a squad role; only the operator or the Studio keeps or changes a decision\n`);
      return 2;
    }
    if (role) {
      const me = parseMember(role), d = decisionOf(s, project, squad, id);
      const mine = me && me.project === project && me.squad === squad && me.role === "thinker" && d && (d.asker ?? "thinker") === (me.suffix ? `thinker-${me.suffix}` : "thinker");
      if (!mine) {
        process.stderr.write(`ds afk: refused — ${role} did not decide '${id}' in ${project}/${squad}; only the Thinker that decided it says it is settled\n`);
        return 2;
      }
    }
    const by = role || "ds";
    const d = verb === "keep" ? afkKeep(s, project, squad, id, by, at)
      : verb === "change" ? afkChange(s, project, squad, id, text, by, at)
      : afkSettled(s, project, squad, id, by, at);
    process.stdout.write(verb === "keep" ? `AFK decision ${id}: kept (${d.risk})\n`
      : verb === "change" ? `AFK decision ${id}: changed — sent to ${project}/${squad}/${d.asker ?? "thinker"}\n`
      : `AFK decision ${id}: settled\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof AfkError)) throw e;
    process.stderr.write(`ds afk: ${e.message}\n`);
    return 2;
  } finally { s.close(); }
}
