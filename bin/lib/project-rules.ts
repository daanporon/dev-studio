// The project rules files (conventions/project-rules.md): the operator's own rules for one project,
// optional, at state/<project>/rules/AGENTS.md (every role) and rules/<role>.md. Start specs name them (on a
// side host: the command that prints them), the instruction fingerprint covers them and a reload names them;
// without them nothing changes.
import { statSync } from "node:fs";
import { join } from "node:path";
import { stateRoot } from "./shared";

const isFile = (f: string): boolean => { try { return statSync(f).isFile(); } catch { return false; } };

/** The rules files that exist for a role of a project, the shared one first; with no role, the shared one only. */
export function projectRulesFiles(project: string | null | undefined, role: string | null | undefined, state: string = stateRoot()): string[] {
  if (!project) return [];
  return ["AGENTS.md", ...(role ? [`${role}.md`] : [])].map((f) => join(state, project, "rules", f)).filter(isFile);
}

/** `\`a\`, \`b\`` */
export const rulesList = (files: string[]): string => files.map((f) => `\`${f}\``).join(", ");

/** The line a start spec carries; empty when the project has no rules file for the role. `sideRoot` is a side
 *  host's own dev-studio tree: that worker cannot read main's files, so the line names the command that prints them. */
export function projectRulesNote(project: string | null | undefined, role: string, state?: string, sideRoot?: string): string {
  const files = projectRulesFiles(project, role, state);
  if (!files.length) return "";
  const read = sideRoot ? `Read them before you start, as this command prints them: \`${sideRoot}/bin/role/rules.sh ${project} ${role} print\`` : `Read them before you start: ${rulesList(files)}`;
  return `Your project's rules: they win over the repo's and dev-studio's defaults. ${read}.`;
}
