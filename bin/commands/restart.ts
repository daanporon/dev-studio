// ds restart — restart every running agent of a project and its Studio (restart-squads-ts.ts does the work).
import { writeErr } from "../lib/shared";
import { run as restartSquads } from "./restart-squads-ts";

export const help = `<project> [--topic <t>] [--role <r>] — restart the project's agents and its Studio; --topic: one squad, --role: one role (studio: only the Studio)`;

export async function run(argv: string[]): Promise<number> {
  if (argv.every((a) => a.startsWith("--"))) { writeErr(`usage: ds restart ${help}\n`); return 2; }
  return restartSquads(argv);
}
