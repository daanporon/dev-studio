// ds rename <project>/<topic> "<name>" — give a squad a display name (rename-squads-option U1). The topic slug stays the
// squad's key everywhere; the board and the text board show the name beside it. "" takes the name back. It files one
// `squad-rename` request the loop carries out (fulfil/squad-rename.ts runs `squad-state.sh set-name`) and prints its id.
// The checks are the board's `api/squad-name`: a live squad, not `_studio`, no close in flight, one open rename per squad,
// the shared name rule (squad/display-name.ts). Exit 0: filed. 1: refused. 2: usage.
import { parse } from "../loop/core/cli.ts";
import { open } from "../loop/core/store.ts";
import { openRename, renameRefusal, squadName } from "../loop/squad/display-name.ts";

export const help = `<project>/<topic> "<name>" [--by <who>] — give a squad a display name of at most 60 characters (the topic slug stays its key); "" takes it back`;

export async function run(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) { console.log(`usage: ds rename ${help}`); return 0; }
  const usage = (why: string) => { console.error(`ds rename: ${why}\nusage: ds rename ${help}`); return 2; };
  let parsed: ReturnType<typeof parse>;
  try { parsed = parse(args, ["by"]); } catch (e) { return usage((e as Error).message); }
  const { pos, opt } = parsed;
  if (pos.length !== 2) return usage('name a squad and the new name (use "" to clear it)');
  const [project, topic, ...rest] = pos[0].split("/");
  if (!project || !topic || rest.length) return usage(`the squad is <project>/<topic>, not '${pos[0]}'`);
  const n = squadName(pos[1]);
  if (!n.ok) { console.error(`ds rename: ${n.error}`); return 1; }
  const s = open();
  try {
    const why = renameRefusal(s, project, topic);
    if (why) { console.error(`ds rename: ${why}`); return 1; }
    const waiting = openRename(s, project, topic);
    if (waiting) { console.error(`ds rename: already requested — request ${waiting} is waiting for the loop`); return 1; }
    const by = opt.by ?? process.env.DS_WHO ?? "ds";
    const { row } = s.requestAny("squad-rename", { name: n.name }, { project, squad: topic, by });
    console.log(`request ${row.id}: ${n.name ? `rename ${project}/${topic} to "${n.name}"` : `${project}/${topic} goes by its slug again`} — the loop applies it`);
    return 0;
  } finally { s.close(); }
}
