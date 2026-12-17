// reality.ts — a member's reality as the decider reads it (moved out of decide.ts, researcher-retire U1):
// reconcilers/members.ts reads it too, and the side loop loads that file but must never load the decider
// (tests/loop/side-role.test.ts). decide.ts re-exports all of it.
import { graceS } from "../capacity/slot.ts";
import { lastStart, lastStopSent, walkedGone } from "../squad/member-state.ts";
import { knob } from "../reconcilers/liveness.ts";
import { onContract } from "../squad/backend.ts";
import { hostUnreachable } from "../squad/host-reach.ts";
import { finishOf } from "../squad/finish-read.ts";
import type { Row, Store } from "./store.ts";

/** The card kind of "Agent presence unknown" (core/decide.ts raises it, reconcilers/alerts.ts clears it). */
export const UNKNOWN_KIND = "agent_unknown";
export type Reality = "none" | "starting" | "running" | "unknown";
// Reality as the decider reads it: running, none or unknown from presence (U149). A member the loop
// placed that no walk has read since (no worker row yet, or one older than the start) is "starting"
// for the spawn grace (DS_SWEEP_SPAWN_GRACE_MIN), then unknown: never a second start beside it.
// U12: a squad off Orca has no dispatch, so its reality is the process walk alone (walkReality).
// side-loop-host U13: a member on a side host whose link is down is unknown, whatever its last uploaded rows say.
export function reality(store: Store, m: Row, now: number): Reality {
  if (hostUnreachable(store, m.host)) return "unknown";
  if (onContract(store, String(m.project), String(m.squad), m.host)) return walkReality(store, m, now);
  const w = m.wt ? store.get("observed_workers", { project: m.project, wt: m.wt }) : null, placed = lastStart(m);
  const unread = !w || w.gone_at != null || Number(w.account_at ?? 0) <= placed;
  // account-move-slow U2: the loop stopped it and a walk read since found no agent, while Orca's
  // dispatch for the old agent still holds presence at running: it is gone, so its start goes now.
  // Only a stop since the last start counts; a start placed after it takes the paths below.
  if (w && w.gone_at == null && w.walk === "none" && w.presence === "running") {
    const sent = lastStopSent(store, m);
    if (sent > placed && walkedGone(w, sent)) return "none";
    if (sent <= placed && deadUnderOrca(store, m, w, placed, now)) return "none";
  }
  if (w && w.gone_at == null && w.presence === "running") return "running";
  // U231: the worker went away after the last start: that is a fact, not "started, not seen yet".
  if (w && w.gone_at != null && Number(w.gone_at) > placed) return "none";
  if (placed && unread) return now - placed < graceS() ? "starting" : "unknown";
  if (!w || w.gone_at != null || w.presence === "none") return "none";
  return "unknown";
}

// U21a: after a KILL Orca can keep a member `working` (presence running) while no agent runs in its
// worktree. noAgentSince() is, for a member with a generation, when every successful walk since a time after its last start began finding
// no agent (walk_none_at, kept by the Orca observer: a failed or split walk keeps it, a walk that finds the
// agent clears it), while its transcript has not grown since and it has no finish row of its generation;
// null otherwise. It is gone once that held for GONE_MIN. The caller checks the loop did not stop it (a
// loop stop is walkedGone's).
export function noAgentSince(store: Store, m: Row, w: Row, placed: number): number | null {
  const since = Number(w.walk_none_at ?? 0);
  // Only a start that carries a generation: a Codex, Muse or `--on` start has none, and an `--on` one runs
  // on another host, where this host's walk never sees its agent (the shadow leaves them out too).
  if (!m.gen || w.walk !== "none" || !(since > placed)) return null;
  const t = store.db.query("SELECT MAX(mtime) AS t FROM observed_transcripts WHERE wt = ?").get(String(m.wt)) as { t: number | null } | null;
  if (Number(t?.t ?? 0) > since) return null;
  return finishOf(store, m) ? null : since;
}
export const goneMinS = (store: Store, project: string) => knob(store, project, "GONE_MIN", 3) * 60;
function deadUnderOrca(store: Store, m: Row, w: Row, placed: number, now: number): boolean {
  const since = noAgentSince(store, m, w, placed);
  return since != null && now - since >= goneMinS(store, String(m.project));
}
// U21c: when reality() reads (or will read) an Orca member's `running` presence as none by U21a's rule
// (no loop stop since its last start, noAgentSince held for GONE_MIN): that time, else null.
export function staleWorkingAt(store: Store, m: Row): number | null {
  if (!m.wt || onContract(store, String(m.project), String(m.squad), m.host)) return null;
  const w = store.get("observed_workers", { project: m.project, wt: m.wt }), placed = lastStart(m);
  if (!w || w.gone_at != null || w.walk !== "none" || w.presence !== "running" || lastStopSent(store, m) > placed) return null;
  const since = noAgentSince(store, m, w, placed);
  return since == null ? null : since + goneMinS(store, String(m.project));
}

// Reality from the process walk alone (U10's new input, U12's for a squad off Orca): an agent process
// in the member's worktree is running, none is none, a failed or split walk unknown; a start no walk
// has read since is starting for the spawn grace, then none once goneSinceGrace proves it, else unknown.
// A shell left open is no agent.
export function walkReality(store: Store, m: Row, now: number): Reality {
  const w = m.wt ? store.get("observed_workers", { project: m.project, wt: m.wt }) : null, placed = lastStart(m);
  const unread = !w || w.gone_at != null || Number(w.account_at ?? 0) <= placed;
  if (w && w.gone_at == null && w.walk === "running") return "running";
  if (w && w.gone_at != null && Number(w.gone_at) > placed) return "none";
  if (placed && unread) return now - placed < graceS() ? "starting" : goneSinceGrace(w, placed) ? "none" : "unknown";
  if (!w || w.gone_at != null || w.walk === "none") return "none";
  return "unknown";
}
// An agent that stopped within seconds of a restart, before any walk read it: gone_at still holds the death before
// that start. It is gone once, past the start's spawn grace, one tick listed no terminal of its own and its process
// walk found no agent in the folder (doc.no_agent_at, observers/contract.ts). A list or a walk that failed since then
// proves nothing. Orca's rows carry no no_agent_at, so a squad on Orca never reads it.
function goneSinceGrace(w: Row | null, placed: number): boolean {
  if (w?.gone_at == null) return false;
  try { return Number(JSON.parse(String(w.doc ?? "{}"))?.no_agent_at ?? 0) >= placed + graceS(); } catch { return false; }
}
