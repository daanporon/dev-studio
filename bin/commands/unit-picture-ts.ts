// ds unit-picture-ts — a Builder's pictures of a visible change: what bin/role/unit-picture.sh runs.
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { toplevel } from "../loop/squad/exposed.ts";
import { savePictures } from "../lib/unit-pictures.ts";

export const help = "<state> <unit> <file>... — replace a unit's pictures (png, jpg, webp) with these files (unit-picture.sh)";

const USAGE = "usage: unit-picture.sh <state/<project>/squads/<topic>.json> <unit> <file>...";

export async function run(args: string[]): Promise<number> {
  if (!args.length || args[0] === "--help" || args[0] === "-h") { console.log(USAGE); return args.length ? 0 : 2; }
  const refuse = (why: string) => { console.error(`unit-picture: ${why} — nothing changed`); return 1; };
  // A side host's state folder is not the one the board reads.
  if (process.env.DS_MAIN_URL) return refuse("pictures are not saved from a side host; skip them");
  const [stateArg, unit, ...files] = args;
  if (!unit || !files.length) { console.error(USAGE); return 2; }
  const state = resolve(stateArg), squads = dirname(state), home = dirname(squads);
  if (basename(squads) !== "squads" || !state.endsWith(".json")) { console.error(USAGE); return 2; }
  let units: any[] = [];
  try { units = JSON.parse(readFileSync(state, "utf8")).units ?? []; } catch (e: any) { return refuse(`cannot read ${state}: ${e?.message ?? e}`); }
  if (!units.some((u) => u?.slug === unit)) return refuse(`no unit ${unit} in ${state}`);
  const tree = toplevel();
  if (!tree) return refuse("run it inside your worktree");
  try {
    const names = savePictures(dirname(home), basename(home), basename(state, ".json"), unit, tree, process.cwd(), files);
    console.log(`unit-picture: ${unit} now has ${names.length} picture(s): ${names.join(", ")}`);
    return 0;
  } catch (e: any) { return refuse(e?.message ?? String(e)); }
}
