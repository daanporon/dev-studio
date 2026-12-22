// card-place.ts — sorts a Studio card into Needs-you, a loop note or held back (U1; pure).
// `needs` = an ask only the operator can answer (Needs-you); `note` = loop status (the collapsed Loop notes
// under Needs-you, and on its squad's row); `later` = a card that often heals itself, held back until it has
// lasted `needs_grace_min`. board-data.ts feeds it the card and the clock.
// The rule (U7): Needs-you holds every card that only leaves when the operator acts. CARD_KINDS says it per kind.
// Two cards of a squad's unit wait on that squad's Lead first, as a note, until `refusal_needs_min`: a refusal of
// the squad's request (U9) and a stopped review (U2: the Builder tells its Lead, who asks the operator before any
// retry). A stopped review with no squad (no unit found) is needs at once.
export type Place = "needs" | "note" | "later";
export type CardLike = { subject?: unknown; squad?: unknown; id?: unknown; kind?: unknown; title?: unknown; since?: unknown; reason?: unknown; text?: unknown; question?: unknown };

// Every card kind and its place (card places U2; tests/loop/card-place.test.ts holds each source to it).
// needs = only the operator can fix it. squad = its Lead can, so the card carries `squad`. quiet = nobody has to act
// (`reason` says why). note = a loop note, not yet placed. `squad`, `quiet` and `note` all show as loop notes for now.
// grace = it often heals itself: held back for `needs_grace_min` first.
// leadFirst = a squad's card waits on its Lead until `refusal_needs_min`.
// stays = the problem lasts until someone fixes it and its source raises it once: age does not end it (alerts.ts).
export type TablePlace = "needs" | "squad" | "quiet" | "note";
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
  disk_low: needs, ticks_slow: needs, feedback_words: needs,
  pr_stale: squad, msg_unanswered: squad, merge_waits_lead: squad, work_left: squad, plan_unapproved: squad, old_pr_open: squad,
  stop_ignored: squad, rebind_failed: squad, rebind_settle_failed: squad, run_mail_stuck: squad, stray_terminal: squad,
  duplicate_agent: squad, poke_not_taken: squad, poke_unanswered: squad, nest_drift: squad, tracker: squad,
  credits_moved: quiet("the members already run elsewhere"),
  login_moved: quiet("the members already run elsewhere"),
  gh_cache_cleared: quiet("the loop already retried"),
  stop_failed: { place: "note" },
};

// A card stored before it had a kind keeps its place by the id prefix or the title it had then.
const NEEDS_ID = /^(loop|sweep)-studio\.(ctx|limit)-|^sweep-(account-skills|disk-pressure|tick-alarm|feedback)\.|^sweep-studio\.adopt-/;
const NEEDS_TITLE = /(^|[ :·])(studio\.ctx|studio\.limit|Studio out of credits|Studio's account removed|Agent broken|Agent broke again|Agent presence unknown|Restart failed|Reviews? stopped|Loop action refused|Cancellation failed|Lifecycle failed)$/;
// Cards that heal by themselves: they need the operator only if they last.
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

export function cardPlace(a: CardLike, now: number, graceMin = 10, refusalMin = 240): Place {
  const kind = s(a.kind), id = s(a.id), title = s(a.title);
  // U7: the morning brief and a finished squad wait on the operator, so they are needs, with no grace.
  if (/^(brief|sweep-debrief)-/.test(id) || debriefTopic(a) !== null || (kind === "poke_unanswered" && s(a.reason) === "all-done")) return "needs";
  // U287: a merge card from a rate-limited merge is a note (the budget card covers it); any other one ("merge it
  // by hand", "could not be armed") only a person clears, so it is Needs-you once it has lasted the grace.
  if (kind === "merge_card") {
    if (/rate limit|HTTP 429/i.test(s(a.text) || s(a.question))) return "note";
    const since = epoch(a.since);
    return since != null && now - since < graceMin * 60 ? "later" : "needs";
  }
  // A kind the table does not know goes to Needs-you, never out of sight.
  const row = cardKind(kind);
  if (!kind && !NEEDS_ID.test(id) && !NEEDS_TITLE.test(title)) return "note";
  if (row && row.place !== "needs") return "note";
  // U9, U2: a squad's refused one-off request, or stopped review, went to its Lead; it reaches the operator only if it lasts.
  if (row?.leadFirst && s(a.squad) && (kind !== "loop_refusal" || /^req:/.test(s(a.subject)))) {
    const since = epoch(a.since);
    return since != null && now - since < refusalMin * 60 ? "note" : "needs";
  }
  if (row?.grace || GRACE_TITLE.test(title) || GRACE_ID.test(id)) {
    const since = epoch(a.since);
    if (since != null && now - since < graceMin * 60) return "later";
  }
  return "needs";
}
