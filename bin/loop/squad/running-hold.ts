// running-hold.ts — a Lead's hold on a started unit (ds-feedback-triage-plan U9).
//
// `squad-state set-unit-hold <slug> on --why <text> [--pr <owner/repo#n>]` on a dispatched unit records
// `running_hold: { why, pr? }` on it: the unit waits on something outside the squad (an outside ticket,
// an outside PR, an operator hold) and its Builder sits idle by order. While it is there, the loop sends
// the unit no pokes: no idle-Builder nudge or report (liveness.ts), no PR stale, news, merge-ready or PR
// question step (lifecycle.ts), and it does not merge the PR. `set-unit-hold <slug> off` releases it by
// hand; with `pr`, the outside PR merging releases it too (reconcilers/unit-holds.ts, which tells the Lead).
//
// It is not the planned unit's `hold` (column and flag): a planned held unit that the Lead dispatched by
// hand keeps that flag and its usual pokes (U160), so this hold has a field of its own.
import type { Row } from "../core/store.ts";

export type RunningHold = { why: string; pr?: string };

// `owner/name#n` or a GitHub PR URL, as `owner/name#n`; null when it is neither.
export function prRef(v: string): string | null {
  const s = v.trim();
  const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/.exec(s)
    ?? /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)\/?(?:[#?].*)?$/.exec(s);
  return m ? `${m[1]}#${Number(m[2])}` : null;
}

// The hold on a unit object (its JSON, as squad-state and the board read it), or null.
export function holdOf(u: Row | null | undefined): RunningHold | null {
  const h = u?.running_hold as Row | null | undefined;
  if (!u || u.status !== "dispatched" || !h || typeof h !== "object" || typeof h.why !== "string" || !h.why.trim()) return null;
  return { why: h.why, ...(typeof h.pr === "string" && h.pr ? { pr: h.pr } : {}) };
}

// The hold on a units row (status column, JSON doc), or null. A torn doc reads as no hold.
export function runningHold(row: { status?: unknown; doc?: unknown } | null | undefined): RunningHold | null {
  if (!row || row.status !== "dispatched") return null;
  let doc: Row | null = null;
  try { doc = JSON.parse(String(row.doc ?? "{}")) as Row; } catch { return null; }
  return holdOf(doc && { ...doc, status: "dispatched" });
}
