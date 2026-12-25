// running-hold.ts — a Lead's hold on a started unit (ds-feedback-triage-plan U9).
//
// `squad-state set-unit-hold <slug> on --why <text> [--pr <owner/repo#n>]` on a dispatched unit records
// `running_hold: { why, pr? }` on it: the unit waits on something outside the squad (an outside ticket,
// an outside PR, an operator hold) and its Builder sits idle by order. While it is there, the loop sends
// the unit no pokes: no idle-Builder nudge or report (liveness.ts), no PR stale, news, merge-ready or PR
// question step (lifecycle.ts), and it does not merge the PR. `set-unit-hold <slug> off` releases it by
// hand; with `pr`, the outside PR merging releases it too, and with `until`, that time passing does (reconcilers/unit-holds.ts, which tells the Lead).
//
// It is not the planned unit's `hold` (column and flag): a planned held unit that the Lead dispatched by
// hand keeps that flag and its usual pokes (U160), so this hold has a field of its own. The one exception is
// a parked follow-up's hold: starting the unit is how it is released, so it goes then (`unpark`).
//
// A hold without `pr` also gives up the Builder's seat once a ready unit waits for one (`seatHold`,
// reconcilers/dependency-waits.ts); a `pr` hold keeps it, because that wait is short and the Builder goes on after it.
import type { Row } from "../core/store.ts";

export type RunningHold = { why: string; pr?: string; until?: number };

// What a held unit's hold is: a plan's HELD line, a parked follow-up, or a freeze with a reason. A hold_by marker
// wins over a reason; without either, a plan unit's bare hold is the plan's.
export function holdKind(u: Row): "plan" | "parked" | "reason" {
  if (u.hold_by === "plan" || u.hold_by === "parked") return u.hold_by;
  if (u.hold_reason) return "reason";
  return u.plan_unit ? "plan" : "parked";
}

// The unit without its parked follow-up hold; any other unit comes back as it is.
export function unpark(u: Row): Row {
  if (!u.hold || holdKind(u) !== "parked") return u;
  const { hold_reason, hold_by, revalidated, ...rest } = u;
  return { ...rest, hold: false };
}

// `--until <time>` as epoch seconds: an ISO time, `HH:MM` (today, tomorrow once it has passed, host time zone)
// or `+<n>h` / `+<n>m`. Null when it is none of these.
export function untilOf(v: string, now: number): number | null {
  const s = v.trim();
  let m = /^\+(\d+)([hm])$/.exec(s);
  if (m) return now + Number(m[1]) * (m[2] === "h" ? 3600 : 60);
  m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    if (Number(m[1]) > 23 || Number(m[2]) > 59) return null;
    const d = new Date(now * 1000); d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    if (d.getTime() / 1000 <= now) d.setDate(d.getDate() + 1);
    return Math.floor(d.getTime() / 1000);
  }
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
}

// A local `YYYY-MM-DD HH:MM` for an epoch in seconds (the host's time zone).
export function localTime(epoch: number): string {
  const d = new Date(epoch * 1000), z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}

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
  return { why: h.why, ...(typeof h.pr === "string" && h.pr ? { pr: h.pr } : {}), ...(typeof h.until === "number" && h.until > 0 ? { until: h.until } : {}) };
}

// The hold on a units row (status column, JSON doc), or null. A torn doc reads as no hold.
export function runningHold(row: { status?: unknown; doc?: unknown } | null | undefined): RunningHold | null {
  if (!row || row.status !== "dispatched") return null;
  let doc: Row | null = null;
  try { doc = JSON.parse(String(row.doc ?? "{}")) as Row; } catch { return null; }
  return holdOf(doc && { ...doc, status: "dispatched" });
}

// The hold on a units row that may free its Builder's seat (no `pr`), or null.
export function seatHold(row: { status?: unknown; doc?: unknown } | null | undefined): RunningHold | null {
  const h = runningHold(row);
  return h && !h.pr ? h : null;
}
