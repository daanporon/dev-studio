// drivers/agent-launch.ts — the launch line of every agent but Claude (orca-backend-alternatives U29), built from
// its account kind (bin/lib/account-kinds/: the login-folder variable and `command(model, effort)`), for the Orca
// adapter (bin/backend/orca.ts agentTab) and the contract driver (drivers/contract.ts) alike. Claude's line is
// claude-launch.ts. No store, no spawn: callers pass what they read, so the adapter stays a light import.
//   agentLine(o)          `[exec ]env [<VAR>=<folder> ][DS_MEMBER=… ][PATH=<gates>:"$PATH" ]<command> … [<brief>]`
//   trustFolder(a, d, p)  the step agent `a` needs in login folder `d` before it starts in `p` without a question
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { bashQ, gatesWord, identityEnv, markTrusted, type LaunchLine } from "./claude-launch.ts";
import type { AccountKind } from "../../lib/account-kinds/index.ts";

export type AgentLine = {
  kind: Pick<AccountKind, "agent" | "envVar" | "command">;
  folder: string | null;      // the login folder, set in the kind's variable; null: the agent's own login, no variable
  model: string;              // "" or `-` (a pick that names none) leaves the flag out
  effort: string;
  gates?: string;             // bin/hooks/path-gates; "" or absent: no PATH entry (Orca's line for these agents has none)
  identity?: LaunchLine["identity"];
  args?: string[];            // quoted after the command: the brief, as the agent's one positional argument
  utf8: boolean;
  exec?: boolean;             // `exec env …`, as claudeLine's: a contract backend's terminal ends with the agent
};

/** The command line that starts a Codex or Muse (any kind with a `command`). Orca's agentTab passes only the
 *  folder, model and effort, which gives the line it has always typed: `env <VAR>=<folder> <command…>`. */
export function agentLine(o: AgentLine): string {
  const k = o.kind;
  if (!k.command) throw new Error(`agent ${k.agent} has no launch command (bin/lib/account-kinds/)`);
  if (o.folder !== null && !k.envVar) throw new Error(`agent ${k.agent} has no folder variable, so only its own login can be launched`);
  const q = (v: string) => bashQ(v, o.utf8), val = (v: string) => (v === "-" ? "" : v);
  const id = identityEnv(o.identity, o.utf8).trimEnd();
  return [
    ...(o.exec ? ["exec"] : []), "env",
    ...(o.folder !== null ? [`${k.envVar}=${q(o.folder)}`] : []),
    ...(id ? [id] : []),
    ...(o.gates ? [`PATH=${gatesWord(o.gates, q)}:"$PATH"`] : []),
    ...k.command(val(o.model), val(o.effort)).map(q),
    ...(o.args ?? []).map(q),
  ].join(" ");
}

/** Codex: mark `path` trusted in that CODEX_HOME's config.toml (`[projects."<path>"]`, trust_level "trusted"), so
 *  the TUI comes up without the question. Best effort, never rewriting a line; false when the file cannot be written. */
function codexTrust(dir: string, path: string): boolean {
  const f = `${dir}/config.toml`, head = `[projects.${JSON.stringify(path)}]`;
  try {
    const had = existsSync(f) ? readFileSync(f, "utf8") : "";
    if (!had.split("\n").includes(head)) appendFileSync(f, `${had && !had.endsWith("\n") ? "\n" : ""}\n${head}\ntrust_level = "trusted"\n`);
    return true;
  } catch { return false; }
}

// The agents whose line needs a folder-trust step before it starts; Muse trusts the folder on its line
// (`--trust-workspace`, its account kind), so it has none.
const TRUST: Record<string, (dir: string, path: string) => boolean> = {
  claude: (dir, path) => markTrusted(dir, path) !== "skipped",
  codex: codexTrust,
};

/** Whether `agent` needs a trust step written in its login folder before it starts (Claude, Codex). */
export const needsTrust = (agent: string): boolean => agent in TRUST;

/** Run `agent`'s trust step for `path` in login folder `dir`: true when done or none is needed, false when the
 *  folder could not be written (the agent then shows its question). */
export function trustFolder(agent: string, dir: string, path: string): boolean {
  return TRUST[agent]?.(dir, path) ?? true;
}
