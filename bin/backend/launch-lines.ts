// launch-lines.ts — which agents a backend can start (U31, U29). Orca starts every agent; a contract backend
// (tmux, herdr, orca-lite) starts each agent that has a launch line: Claude (bin/loop/drivers/claude-launch.ts)
// and every account kind with a `command` (bin/loop/drivers/agent-launch.ts). One answer for spawn-squad's
// roster check and the capacity picker's rungs, read from the kinds, so a new agent needs no entry here.
import { KINDS } from "../lib/account-kinds/index.ts";

export const LAUNCH_LINES: ReadonlySet<string> = new Set(["claude", ...KINDS.filter((k) => k.command).map((k) => k.agent)]);

/** True when `backend` has a launch line for `agent`; a missing backend is orca. */
export function canLaunch(backend: string | null | undefined, agent: string): boolean {
  return !backend || backend === "orca" || LAUNCH_LINES.has(agent);
}

/** What a contract backend can start, for a refusal: `claude, muse, codex`. */
export const launchable = (): string => [...LAUNCH_LINES].join(", ");

// The roster's terminal roles (not `elevate`, a one-shot call) whose agent or a fallback's has no launch
// line on a contract backend, as `<role>: <agent>`. Columns: agent model spawn [effort] [fallbacks] …
export function noLaunchLine(roster: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [role, v] of roster) {
    const f = v.trim().split(/\s+/);
    if (f[2] === "elevate") continue;
    const agents = [f[0], ...(f[4] ?? "").split(",").filter((x) => x.includes(":")).map((x) => x.split(":")[0])];
    for (const a of new Set(agents)) if (a && !LAUNCH_LINES.has(a)) out.push(`${role}: ${a}`);
  }
  return out;
}
