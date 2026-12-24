// card-place.ts — sorts a Studio card into Needs-you, its squad's row, hidden or held back (pure).
// `needs` = an ask only the operator can answer (Needs-you); `squad` = it waits on that squad's Lead, on the
// squad's row; `quiet` = nobody has to act, so it is not shown; `later` = a card that often heals itself, held
// back until it has lasted `needs_grace_min`. board-data.ts feeds it the card and the clock.
// Two kinds of card wait on a Lead first: a `squad` kind until `lead_card_needs_h` after its first raise, and a
// refusal of the squad's request or a stopped review until `refusal_needs_min` (the Builder tells its Lead, who
// asks the operator before any retry). Such a card with no squad row to sit on is needs at once; a `squad` card
// of a suspended or on-hold squad stays on the row.
export type Place = "needs" | "squad" | "quiet" | "later";
export type CardLike = { subject?: unknown; squad?: unknown; id?: unknown; kind?: unknown; title?: unknown; since?: unknown; first_since?: unknown; reason?: unknown; text?: unknown; question?: unknown };
// The squad row a card can sit on: open, held (its squad is suspended or on hold) or none.
export type Seat = "open" | "held" | "none";

// Every card kind and its place (card places U2; tests/loop/card-place.test.ts holds each source to it).
// needs = only the operator can fix it. squad = its Lead can, so the card carries `squad`. quiet = nobody has to act
// (`reason` says why).
// grace = it often heals itself: held back for `needs_grace_min` first.
// leadFirst = a squad's card waits on its Lead until `refusal_needs_min`.
// stays = the problem lasts until someone fixes it and its source raises it once: age does not end it (alerts.ts).
// A `squad` card's day starts when it moves to Needs-you (alerts.ts).
export type TablePlace = "needs" | "squad" | "quiet";
export type CardKind = { place: TablePlace; grace?: true; leadFirst?: true; stays?: true; reason?: string };
const needs: CardKind = { place: "needs" }, heals: CardKind = { place: "needs", grace: true }, lasts: CardKind = { place: "needs", stays: true };
const lead: CardKind = { place: "needs", leadFirst: true }, squad: CardKind = { place: "squad" };
const quiet = (reason: string): CardKind => ({ place: "quiet", reason });

export const CARD_KINDS: Record<string, CardKind> = {
  out_of_credits: heals, agent_broken: heals, pr_read_failing: heals, ticket_watch_failed: heals, start_failed: heals, send_failed: heals,
  review_stopped: lead, loop_refusal: lead,
  board_tls: lasts, board_stopped: lasts, link_stopped: lasts, remove_stopped: lasts, settings_file: lasts, restart_by_hand: lasts, leftover_stuck: lasts,
  login_ended: needs, studio_limited: heals, studio_context: needs, studio_adopt: heals, studio_start: needs, studio_move_up: needs,
  studio_move_backend: needs, restart_failed: needs, lifecycle_failed: heals, cancel_failed: needs, account_skills: needs,
  agent_unknown: heals, agent_rebroke: heals, agent_busy: needs, start_stuck: needs, start_blocked: needs, host_tidy: needs,
  message_undelivered: needs, action_unhandled: needs, pr_answer_empty: needs, pr_human_gates: needs, merge_card: { place: "needs", grace: true },
  questions_dropped: needs, debrief: needs, archive_slow: needs, permission_prompt: needs, dialog_held: needs, "self-review": needs,
  reset_expiring: needs, runaway_unit: needs, runaway_pause: needs, ext_dep_missing: needs, main_red: needs, plan_self_started: needs, plan_stopped: needs,
  disk_low: needs, ticks_slow: needs, step_failing: needs, pause_stuck: needs, account_wait: needs, feedback_words: needs,
  pr_stale: squad, msg_unanswered: squad, merge_waits_lead: squad, work_left: squad, plan_unapproved: squad, old_pr_open: squad,
  stop_ignored: squad, rebind_failed: squad, rebind_settle_failed: squad, run_mail_stuck: squad, stray_terminal: squad,
  duplicate_agent: squad, poke_not_taken: squad, poke_unanswered: squad, nest_drift: squad, tracker: squad,
  credits_moved: quiet("the members already run elsewhere"),
  login_moved: quiet("the members already run elsewhere"),
  gh_cache_cleared: quiet("the loop already retried"),
  stop_failed: needs,
};

// Cards that heal by themselves: they need the operator only if they last. A card stored before it had a kind
// is told by the title or id prefix it had then.
const GRACE_TITLE = /(^|[ :·])(Agent broken|Agent broke again|Agent presence unknown|Studio out of credits|Lifecycle failed)$/;
const GRACE_ID = /^(loop|sweep)-studio\.(limit|adopt)-/;

/** A card age alone does not end. */
export const cardStays = (kind: unknown): boolean => cardKind(s(kind))?.stays === true;
const cardKind = (kind: string): CardKind | undefined => Object.hasOwn(CARD_KINDS, kind) ? CARD_KINDS[kind] : undefined;

const s = (v: unknown) => (typeof v === "string" ? v : "");
const epoch = (v: unknown): number | null => { const t = Date.parse(s(v)); return Number.isFinite(t) ? Math.floor(t / 1000) : null; };

// The topic of a squad's archive debrief card: from `reason` `debrief-<topic>`, else from an id
// `sweep-debrief-<topic>-<n>`. An id `loop-debrief-…` alone is not parsed (its subject was cut to 60 characters).
export function debriefTopic(a: CardLike): string | null {
  const reason = s(a.reason).match(/^debrief-(.+)$/);
  if (reason) return reason[1];
  return s(a.id).match(/^sweep-debrief-(.+)-[0-9]+$/)?.[1] ?? null;
}

/** When the card was first raised (raising it again moves `since`, not this). */
export const firstSince = (a: CardLike): number | null => epoch(a.first_since) ?? epoch(a.since);

/** How a card waits on its squad's Lead: a `squad` kind, a refusal or stopped review (`first`), or not at all. */
export function waitsOnLead(a: CardLike): "squad" | "first" | null {
  if (debriefTopic(a) !== null || s(a.reason) === "all-done") return null;
  const kind = s(a.kind), row = cardKind(kind);
  if (row?.place === "squad") return "squad";
  return row?.leadFirst && (kind !== "loop_refusal" || /^req:/.test(s(a.subject))) ? "first" : null;
}

/** When a card that waits on its Lead moves to Needs-you (epoch s); null when that cannot be told. */
export function movesAt(a: CardLike, refusalMin = 240, leadH = 12): number | null {
  const waits = waitsOnLead(a);
  if (!waits) return null;
  const from = waits === "squad" ? firstSince(a) : epoch(a.since);
  return from === null ? null : from + (waits === "squad" ? leadH * 3600 : refusalMin * 60);
}

export function cardPlace(a: CardLike, now: number, graceMin = 10, refusalMin = 240, leadH = 12, seat: Seat = "open"): Place {
  const kind = s(a.kind), id = s(a.id), title = s(a.title);
  // U7: the morning brief and a finished squad wait on the operator, so they are needs, with no grace.
  if (/^(brief|sweep-debrief)-/.test(id) || debriefTopic(a) !== null || (kind === "poke_unanswered" && s(a.reason) === "all-done")) return "needs";
  // U287: a merge card from a rate-limited merge is not shown (the budget card covers it); any other one ("merge it
  // by hand", "could not be armed") only a person clears, so it is Needs-you once it has lasted the grace.
  if (kind === "merge_card") {
    if (/rate limit|HTTP 429/i.test(s(a.text) || s(a.question))) return "quiet";
    const since = epoch(a.since);
    return since != null && now - since < graceMin * 60 ? "later" : "needs";
  }
  // A kind the table does not know goes to Needs-you, never out of sight.
  const row = cardKind(kind);
  if (row?.place === "quiet") return "quiet";
  const waits = waitsOnLead(a);
  if (waits) {
    if (!s(a.squad) || seat === "none") return "needs";
    if (seat === "held" && waits === "squad") return "squad";
    const at = movesAt(a, refusalMin, leadH);
    return at != null && now < at ? "squad" : "needs";
  }
  if (row?.grace || GRACE_TITLE.test(title) || GRACE_ID.test(id)) {
    const since = epoch(a.since);
    if (since != null && now - since < graceMin * 60) return "later";
  }
  return "needs";
}
