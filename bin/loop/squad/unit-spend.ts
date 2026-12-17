// unit-spend.ts — what a unit's Builder has spent and where its work stands: the figures the spend rule
// (reconcilers/alerts.ts), the Thinker's question (spend-rulings.ts), the board's spend cards
// (bin/board/spend-facts.ts) and `ds review-input` read.
import { readFileSync } from "node:fs";
import { envInt } from "../core/tick.ts";
import type { Row, Store } from "../core/store.ts";
import { mangle, wtPath } from "../observers/orca.ts";
import { journalPath } from "../pause/pause.ts";
import { spentOf, type TokenRow } from "../reconcilers/tokens.ts";

export const mega = (n: number) => `${Math.floor(n / 1_000_000)}.${Math.floor(n / 100_000) % 10}M`;
export const span = (s: number) => s < 3600 ? `${Math.max(1, Math.round(s / 60))}min` : s < 172800 ? `${(s / 3600).toFixed(1)}h` : `${Math.round(s / 86400)}d`;

// Each worker's weighted spend over its observed_tokens rows (one per model, weighed by `spentOf`, the
// board's squad spend); a Builder worktree is its mangled path. The Builder's `<path>:review` row (its
// headless review session and sub-agents, U102) counts with it.
export function weightedSpend(store: Store): (wt: string) => number {
  const by = new Map<string, number>();
  for (const r of store.db.query("SELECT worker, model, input, cache_write, cache_read, output, cw_1h, cw_5m FROM observed_tokens WHERE model != '<synthetic>'").all() as ({ worker: string } & TokenRow)[])
    by.set(r.worker, (by.get(r.worker) ?? 0) + spentOf(r));
  return (wt) => { const k = mangle(wtPath(wt) ?? wt); return Math.trunc((by.get(k) ?? 0) + (by.get(`${k}:review`) ?? 0)); };
}

/** When the unit's Builder first started (epoch seconds), or null when no member row says. */
export function builderStart(store: Store, project: string, wt: string): number | null {
  const first = (store.db.query("SELECT MIN(since) AS s FROM members WHERE project = ? AND wt = ? AND since IS NOT NULL").get(project, wt) as { s: string | null } | null)?.s;
  const at = first ? Math.floor(Date.parse(first) / 1000) : NaN;
  return Number.isFinite(at) ? at : null;
}

// U232: a unit's whole spend, or null when no full figure exists. observed_tokens only holds the
// DS_TOKEN_DAYS window of session logs, so a figure counts as full only for a unit whose Builder started
// inside that window. A dispatched unit's figure is written to an `episodes` row (kind unit-spent, the
// highest seen, count 1 while full) so it outlives the session rows and the removed worktree; a done unit
// reads that row, or the live rows when it never had one.
export function unitSpend(store: Store, project: string, u: Row, now: number, record: boolean, spends = weightedSpend(store)): number | null {
  const wt = String(u.builder_wt ?? "");
  if (!wt) return null;
  const live = spends(wt);
  const key = { project, subject: `unit-spent:${u.squad}/${u.slug}`, kind: "unit-spent" };
  const row = store.get("episodes", key);
  const started = builderStart(store, project, wt);
  const fullNow = started !== null && started >= now - envInt("DS_TOKEN_DAYS", 7) * 86400;
  const full = row ? Number(row.count ?? 0) === 1 && (u.status !== "dispatched" || fullNow) : fullNow;
  const figure = Math.max(live, Number(row?.state ?? 0) || 0);
  if (record && u.status === "dispatched" && (live > 0 || row))
    store.upsert("episodes", key, { squad: String(u.squad), episode_key: "unit-spent", count: full ? 1 : 0, state: String(figure), source: "loop", started_at: Number(row?.started_at ?? now), observed_at: now });
  return full && figure > 0 ? figure : null;
}

/** The newest entry of a Builder's journal: `- <ISO time> [decision|keep] <text>`, a checkpoint without its id. The
 *  loop's own `checkpoint failed` line is no step of the Builder's. Null when there is none. */
export function lastStep(store: Store, project: string, squad: string, suffix: string): { text: string; at: number } | null {
  let body = "";
  try { body = readFileSync(journalPath(store, { project, squad, role: "builder", suffix }), "utf8"); } catch { return null; }
  const lines = body.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^- (\S+) \[\w+\] (.+)$/);
    if (!m || m[2].startsWith("checkpoint failed ")) continue;
    const text = m[2].replace(/^checkpoint \S+: /, "").trim();
    if (text) return { text, at: Math.floor(Date.parse(m[1]) / 1000) };
  }
  return null;
}

const STEP_MAX = 200;
/** A journal step as one line with its age, and whether it was cut. */
export function stepLine(step: { text: string; at: number } | null, now: number): { text: string; cut: boolean } {
  if (!step) return { text: "no step noted yet", cut: false };
  const cut = step.text.length > STEP_MAX;
  return { text: `${cut ? `${step.text.slice(0, STEP_MAX).trimEnd()}…` : step.text}${Number.isFinite(step.at) ? ` (${span(now - step.at)} ago)` : ""}`, cut };
}
