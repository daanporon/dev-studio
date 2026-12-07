// U12b: one terminal of a squad off Orca as its backend shows it now: the stray and duplicate
// fulfillers' fresh read before a close (fulfil/stray.ts, fulfil/duplicate.ts). Listed in the member's
// folder, with its last output and, on a backend with `state: native`, its agent state (herdr's idle checked).
import type { ContractSeat } from "../drivers/types.ts";
import type { Answer } from "../../backend/contract.ts";
import { workingOnScreen } from "../../backend/screen.ts";

export type TerminalNow = { id: string; label: string; gen: string | null; out: number | null; state: string | null };

const trim = (p: string) => p.replace(/\/+$/, "");

/** herdr says idle for a screen it does not know: the screen and the last output are asked too. An unreadable
 *  screen counts as working (a close hangs on this answer); a terminal gone since has nothing running. */
export function herdrIdle(screen: Answer<"terminal.read">, out: number | null, now: number, quiet: number): "idle" | "working" {
  if (!screen.ok) return screen.error.code === "not_found" ? "idle" : "working";
  return workingOnScreen(screen.text) || (out != null && now - out < quiet) ? "working" : "idle";
}

/** The terminals in `path` now (newest first), or the backend's error. */
export async function folderNow(c: ContractSeat, path: string, now: number, quiet: number): Promise<TerminalNow[] | { error: string }> {
  const l = await c.ask("terminal.list", {});
  if (!l.ok) return { error: `terminal.list: ${l.error.message}` };
  const here = l.terminals.filter((t) => trim(t.cwd) === trim(path)).sort((a, b) => b.created_at - a.created_at);
  return Promise.all(here.map(async (t) => {
    const [out, st] = await Promise.all([c.ask("terminal.last_output", { id: t.id }),
      c.caps.state === "native" ? c.ask("agent.state", { id: t.id }) : Promise.resolve(null)]);
    const at = out.ok ? out.at : null;
    let state: string | null = st?.ok ? st.state : null;
    if (c.backend === "herdr" && state === "idle") state = herdrIdle(await c.ask("terminal.read", { id: t.id, screen: true }), at, now, quiet);
    return { id: t.id, label: t.label, gen: t.gen, out: at, state };
  }));
}
