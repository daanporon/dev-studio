// ds rules-ts — print a role's project rules files (conventions/project-rules.md): what bin/role/rules.sh runs.
// A side host's start line names it, because that worker cannot read main's state.
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { projectRulesFiles } from "../lib/project-rules.ts";
import { ROOT, dsLabel, stateRoot, writeErr, writeOut } from "../lib/shared";

export const help = `<project> <role> [print] — the project's rules files for a role, as main has them (rules.sh)`;

const USAGE = `usage: rules.sh <project> <role> [print]`;

export async function run(argv: string[]): Promise<number> {
  const [project, role, op = "print"] = argv;
  if (!project || !role || op !== "print" || argv.length > 3) { writeErr(USAGE + "\n"); return 2; }
  if (role.includes("/") || role.includes("..") || (role !== "studio" && !existsSync(join(ROOT, "roles", `${role}.md`)))) {
    writeErr(`rules: unknown role '${role}'\n`);
    return 2;
  }
  const label = dsLabel(project), state = stateRoot();
  const files = projectRulesFiles(label, role, state);
  if (!files.length) { writeOut(`(no project rules for ${role} on ${label})\n`); return 0; }
  writeOut(`# Project rules for ${role} on ${label}: they win over the repo's and dev-studio's defaults.\n`);
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    writeOut(`\n===== ${relative(join(state, label), f)} =====\n${text}${text.endsWith("\n") ? "" : "\n"}`);
  }
  return 0;
}
