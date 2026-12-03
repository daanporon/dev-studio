// self-review.ts — the one start path of a self-review round (self-review plan U3), shared by
// `ds review start`, the board's button (through a `review-start` request, fulfil/review-start.ts) and
// the weekly card. A round is a `self-review-*` squad; review-window.ts says its kind and window.
// A round is undecided while its squad lives and its direction question is not answered. Every
// dev-studio round on the host counts as one series, a project round only in its own project.
import type { Row, Store } from "../core/store.ts";
import { localDate } from "../reconcilers/briefing.ts";
import { limit } from "../settings/limits.ts";
import { openRemoval } from "./project-removal.ts";
import { framingKind, RECIPE, roundKind, windowStart, type RoundKind } from "./review-window.ts";
import { freeName, takenNames } from "./squad-name.ts";

export type Ref = { project: string; topic: string };

export const reviewOn = (store: Store, project: string): boolean => String(limit(store, project, "self_review") ?? "").trim().split(/\s+/)[0] === "on";

const sameSeries = (kind: RoundKind, project: string, r: { project: string; kind: RoundKind }) =>
  r.kind === kind && (kind === "dev-studio" || r.project === project);

// The kind a row's framing names; a hand-made `self-review-*` squad without one counts as its project's kind.
const kindOf = (store: Store, project: string, framing: unknown): RoundKind => framingKind(framing) ?? roundKind(store, project);

/** The undecided round of the same kind and scope, if any. */
export function openRound(store: Store, project: string): Ref | null {
  const kind = roundKind(store, project);
  const rows = store.db.query(`SELECT project, topic, framing FROM squads WHERE topic LIKE 'self-review-%'
    AND COALESCE(want, '') != 'gone' AND COALESCE(status, '') NOT IN ('closed', 'gone') ORDER BY id`).all() as Row[];
  for (const r of rows) {
    const p = String(r.project), topic = String(r.topic);
    if (!sameSeries(kind, project, { project: p, kind: kindOf(store, p, r.framing) })) continue;
    // Decided: its direction question (or a re-ask, `direction-review-2`) was answered and none is open.
    const q = store.db.query(`SELECT COUNT(*) AS n, COALESCE(SUM(status = 'open'), 0) AS open FROM questions
      WHERE project = ? AND squad = ? AND (id = 'direction-review' OR id LIKE 'direction-review-%')`).get(p, topic) as Row;
    if (!Number(q.n) || Number(q.open)) return { project: p, topic };
  }
  return null;
}

/** A `squad-start` of a round of the same kind and scope that the loop has not done yet. */
export function startingRound(store: Store, project: string): Ref | null {
  const kind = roundKind(store, project);
  const rows = store.db.query(`SELECT project, json_extract(payload, '$.slug') AS slug, json_extract(payload, '$.framing') AS framing
    FROM requests WHERE kind = 'squad-start' AND done_at IS NULL AND json_extract(payload, '$.slug') LIKE 'self-review-%' ORDER BY id`).all() as Row[];
  const r = rows.find((r) => sameSeries(kind, project, { project: String(r.project), kind: kindOf(store, String(r.project), r.framing) }));
  return r ? { project: String(r.project), topic: String(r.slug) } : null;
}

/** A `review-start` of the same kind and scope that the loop has not done yet: its request id. */
export function queuedStart(store: Store, project: string): number | null {
  const kind = roundKind(store, project);
  const rows = store.db.query("SELECT id, project FROM requests WHERE kind = 'review-start' AND done_at IS NULL ORDER BY id").all() as Row[];
  const r = rows.find((r) => sameSeries(kind, project, { project: String(r.project), kind: roundKind(store, String(r.project)) }));
  return r ? Number(r.id) : null;
}

/** Why a round may not start in `project` now, or null. */
export function reviewBlock(store: Store, project: string): string | null {
  if (!store.get("projects", { label: project })) return `no project ${project}`;
  const removing = openRemoval(store, project);
  if (removing !== null) return `'${project}' is being removed (request ${removing})`;
  if (!reviewOn(store, project)) return `Self-review is off for ${project}: turn it on in Settings → General`;
  const open = openRound(store, project);
  if (open) return `a self-review is still open: ${open.project}/${open.topic} (its direction question is not answered)`;
  const starting = startingRound(store, project);
  if (starting) return `a self-review is already starting: ${starting.project}/${starting.topic}`;
  return null;
}

export function reviewFraming(store: Store, project: string, now: number): string {
  const kind = roundKind(store, project), since = windowStart(store, project, kind, now);
  const window = `${localDate(since)} to ${localDate(now)}`;
  // The squad reads this from its own worktree: name the host copy of the recipe and of `ds`.
  const recipe = `~/.dev-studio/${RECIPE}`;
  const head = kind === "dev-studio"
    ? `Weekly self-review of dev-studio, ${window}. Follow ${recipe}, dev-studio round.`
    : `Weekly self-review of ${project}, ${window}. Follow ${recipe}, project round. Dev-studio findings go to ds-feedback.`;
  return `${head} Facts: ~/.dev-studio/bin/ds review-input ${project} --scope ${kind} --since ${since} --until ${now}`;
}

export type Started = { ok: true; topic: string; request: number } | { ok: false; why: string };

/** Start a round: the block check, then the loop's own `squad-start` request. Call it inside a transaction. */
export function reviewStart(store: Store, project: string, by: string, now: number): Started {
  const why = reviewBlock(store, project);
  if (why) return { ok: false, why };
  const topic = freeName(`self-review-${localDate(now)}`, takenNames(store, project));
  const { row } = store.requestAny("squad-start", { framing: reviewFraming(store, project, now), slug: topic, type: "feature", start: "investigate", by }, { project, by });
  return { ok: true, topic, request: Number(row.id) };
}

/** A hand start (CLI, board): refused at once, else a `review-start` request the loop fulfils with `reviewStart`. */
export function reviewAsk(store: Store, project: string, by: string): { ok: true; row: Row } | { ok: false; why: string } {
  const why = reviewBlock(store, project);
  if (why) return { ok: false, why };
  const queued = queuedStart(store, project);
  if (queued !== null) return { ok: false, why: `a self-review start is already filed (request ${queued})` };
  return { ok: true, row: store.requestAny("review-start", { by }, { project, by }).row };
}

/** What Settings → General shows beside the switch. */
export function reviewState(store: Store, project: string): { kind: RoundKind; on: boolean; open: Ref | null; starting: boolean } {
  return { kind: roundKind(store, project), on: reviewOn(store, project), open: openRound(store, project),
    starting: startingRound(store, project) !== null || queuedStart(store, project) !== null };
}
