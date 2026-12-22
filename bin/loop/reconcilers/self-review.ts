// self-review — the weekly Self-review card (self-review plan U4). For a project whose `self_review`
// is on, at the `review_time` slot of a `review_days` day (the brief's schedule rules, on its own
// review_schedule events) it drops an older review card and raises one Studio card per date,
// `review-<date>`: "Self-review due" with Start review and Skip this week, or, while reviewBlock
// refuses, the reason with Skip this week alone. A project round whose window holds no squad activity
// raises no card (a dev-studio round always gets one). Each slot without a start offer leaves one
// review_skipped event. The card's answers are fulfil/studio.ts's.
import type { Action, Reconciler } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { limit } from "../settings/limits.ts";
import { devStudioReviewer, previousRound, roundKind, windowStart } from "../squad/review-window.ts";
import { reviewBlock, reviewOn } from "../squad/self-review.ts";
import { alertAction } from "./alerts.ts";
import { badSetting, localDate, nextSlot, parseDays, parseTime, scheduleFrom } from "./briefing.ts";

export const DEFAULTS = { review_time: "off", review_days: "mon" } as const;
export const CARD_KIND = "self-review";
export const START = "Start review";
export const SKIP = "Skip";
export const SCHEDULE_EVENT = "review_schedule";
/** A review card's id: `sweep-review-<date>-…`, the date in the first group. */
export const CARD_ID = /^sweep-review-(\d{4}-\d{2}-\d{2})-/;
export const CARD_TITLE = "Self-review due";
export const CARD_WHY = "the weekly self-review slot";

export const settings = (store: Store, label: string) => ({
  time: limit(store, label, "review_time") ?? DEFAULTS.review_time,
  days: limit(store, label, "review_days") ?? DEFAULTS.review_days,
});

/** The card's text and answer fields; `refused` is reviewBlock's reason, or null for the start offer. */
export function reviewCard(store: Store, project: string, date: string, now: number, refused: string | null): { text: string; fields: Record<string, unknown> } {
  const fields = { review_date: date, options: refused ? [SKIP] : [START, SKIP], acts_on_answer: true };
  if (refused) {
    const hint = refused.startsWith("a self-review is still open") ? "; answer its direction question to start this week's review" : "";
    return { text: `Self-review due, but ${refused}${hint}`, fields };
  }
  const kind = roundKind(store, project), since = windowStart(store, project, kind, now);
  const host = kind === "dev-studio", mine = host ? [] : [project];
  const count = (where: string, ...args: string[]) => Number((store.db.query(`SELECT COUNT(*) AS n FROM feedback_notes WHERE ${where}${host ? "" : " AND project = ?"}`)
    .get(...args, ...mine) as Row).n);
  const last = previousRound(store, project, kind, now);
  const planned = last ? count("state = 'planned' AND planned_in = ?", last.topic) : 0;
  return {
    text: `Self-review due: window ${localDate(since)} to ${localDate(now)}. New feedback notes: ${count("state = 'new'")}. `
      + (last ? `Last round's notes still planned: ${planned}.` : "No earlier round."),
    fields,
  };
}

// A unit dispatched or a squad started in the project since `since`; a self-review round's own do not count.
const active = (store: Store, project: string, since: number): boolean => !!store.db.query(`SELECT 1 FROM events
  WHERE kind IN ('unit_dispatched', 'squad_start') AND project = ? AND at >= ? AND squad IS NOT NULL AND squad NOT LIKE 'self-review-%' LIMIT 1`).get(project, since);

const skipped = (store: Store, project: string, date: string): string | null => {
  const r = store.db.query("SELECT json_extract(payload, '$.reason') AS reason FROM events WHERE kind = 'review_skipped' AND project = ? AND json_extract(payload, '$.date') = ?")
    .get(project, date) as Row | null;
  return r ? String(r.reason) : null;
};

export function reviewDue(store: Store, project: string, now: number): Action[] {
  const { time, days } = settings(store, project), on = reviewOn(store, project);
  // Switched off counts as an `off` schedule, so switching on after today's slot waits for the next one.
  const from = scheduleFrom(store, project, now, { time: on ? time : "off", days }, SCHEDULE_EVENT);
  if (!on) return [];
  const date = localDate(now);
  if (parseTime(time) === undefined) { badSetting(store, project, date, "review_time", time, "review_bad_setting"); return []; }
  if (time !== "off" && !parseDays(days)) { badSetting(store, project, date, "review_days", days, "review_bad_setting"); return []; }
  const slot = nextSlot(now, time, days, false, from);
  if (slot === null || slot > now) return [];

  const key = `review-${date}`;
  const older = (store.db.query("SELECT id FROM observed_alerts WHERE project = ? AND id GLOB 'sweep-review-*'").all(project) as Row[])
    .map((r) => String(r.id)).filter((id) => (CARD_ID.exec(id)?.[1] ?? date) < date);
  const drops: Action[] = older.map((id) => ({ project, squad: null, subject: `drop:${id}`, kind: "alert-clear", episode: `drop@${id}`, payload: { id } }));

  // One decision a date: a card already claimed, or a quiet week already recorded, stays.
  const before = skipped(store, project, date);
  if (before === "quiet" || store.get("episodes", { project, subject: key, kind: "action:alert" })) return drops;
  const kind = roundKind(store, project);
  // The project that checks dev-studio has the whole machine to read, so a week without its own work is not quiet.
  if (kind === "project" && !active(store, project, windowStart(store, project, kind, now)) && devStudioReviewer(store).project !== project) {
    store.event("review_skipped", { project, payload: { date, reason: "quiet" } });
    return drops;
  }
  const refused = reviewBlock(store, project);
  if (refused && before === null) store.event("review_skipped", { project, payload: { date, reason: refused } });
  const card = reviewCard(store, project, date, now, refused);
  return [...drops, ...alertAction(store, { project, squad: null, key, episode: key, title: CARD_TITLE, text: card.text, option: "", why: CARD_WHY,
    card: CARD_KIND, fields: card.fields })];
}

const selfReview: Reconciler = {
  name: "self-review",
  run: (ctx) => (ctx.project ? reviewDue(ctx.store, ctx.project, ctx.now) : []),
};
export default selfReview;
