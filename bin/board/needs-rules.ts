// needs-rules.ts — what the board counts as Needs-you, in one pure module (morning-brief-stale-items U1).
// board-data.ts builds its `needs_you` list through these rules and `ds briefing-input` reads the same
// ones, so the brief lists only what the board lists and the two cannot drift apart. No db, no clock:
// callers pass the rows, the time and the limits.
import { cardPlace, firstSince, movesAt, waitsOnLead, type CardLike, type Place, type Seat } from "./card-place.ts";
import { dropLeadMergeCopies } from "./github-view.ts";

const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

// A PR number out of a `pr` value: "owner/repo#12", "#12", a url or a number.
export const prNumber = (v: unknown): string => String(v).match(/(\d+)\/?$/)?.[1] ?? String(v).replace(/^#/, "");

// Whether a question entry asks for a plan approval: ask-operator records `plan_approval`. An entry asked before
// that record is one only when its id is plan-* and its doc_path is a plan file.
export const isPlanApproval = (x: any): boolean =>
  x?.plan_approval === true || (String(x?.id ?? "").startsWith("plan-") && String(x?.doc_path ?? "").endsWith("-plan.md"));

// An untitled question's one-line row.
export function shortTitle(q: string, entry?: any): string {
  if (isPlanApproval(entry)) return `Approve plan: ${String(entry.id).slice(5)}?`;
  const t = q.replace(/\s+/g, " ").trim().replace(/(^|\s)~?\/\S*\/([^\s/]+)/g, "$1$2").split(/(?<=[.?!])\s/)[0];
  return t.length > 80 ? t.slice(0, 80).replace(/\s\S*$/, "") + "…" : t;
}

// Whose questions the board lists: every squad that is not closed (the board never reads a closed
// squad) and not suspended or on hold.
export const squadListed = (status: unknown): boolean => String(status ?? "") !== "closed";
export const questionsCount = (status: unknown): boolean => squadListed(status) && status !== "suspended" && status !== "on-hold";
// Whose proposed squads the board lists: every listed squad. A suspended or on-hold squad's proposal can still be started.
export const proposalsListed = squadListed;

// The status the board shows for a stored one: `waiting-on-you` with nothing queued is `running`.
export function shownStatus(status: string, queued: number): string {
  return status === "waiting-on-you" && queued === 0 ? "running" : status;
}

// A squad the Lead marked done that waits only for the operator to Close it (the board's done row).
export const doneWaits = (status: unknown, shown: unknown, error: boolean): boolean => status === "done" && shown === "done" && !error;

// One queued question of a squad doc, as the board lists it.
export type QuestionItem = { id: string | null; asker: string | null; blocking: boolean; question: string | null; title: string; titled: boolean; since: string | null; pr: { num: string } | null };
export function questionItems(doc: any): QuestionItem[] {
  return arr(doc?.waiting_on_you).map((x) => ({
    id: x.id ?? null, asker: x.asker ?? null, blocking: x.blocking === true, question: x.question ?? null,
    title: x.title ?? shortTitle(String(x.question ?? ""), x), titled: !!x.title, since: x.since ?? null,
    pr: x?.pr == null || x.pr === false || String(x.pr) === "" ? null : { num: prNumber(x.pr) },
  }));
}

// A proposal still waiting on the operator: not spawned, dismissed or withdrawn (only a project proposal of the Linear
// watch is ever withdrawn, linear-watch U2: a stale card's Start or Dismiss gets a 409).
export const openProposal = (p: any): boolean => p?.status !== "spawned" && p?.status !== "dismissed" && p?.status !== "withdrawn";

// squad-proposal-handoff U2: a proposal starts from this board only in this project's repo: the projects row's
// home_repo, the project label, or the proposing squad's own repo. A leading `path:` and a trailing `/` do not count;
// `-` is the proposing squad's repo; an empty repo matches nothing.
export const repoKey = (v: unknown): string => (typeof v === "string" ? v.trim().replace(/^path:/, "").replace(/\/+$/, "") : "");
export function sameRepo(repo: unknown, o: { home?: unknown; label: string; squadRepo?: unknown }): boolean {
  const r = repoKey(repo === "-" ? o.squadRepo : repo);
  return r !== "" && [o.home, o.label, o.squadRepo].some((x) => repoKey(x) === r);
}

// Fix squads a Thinker proposed that are still open.
export const proposalsOf = (doc: any): { id: string | null; topic: string | null }[] =>
  arr(doc?.proposed_squads).filter(openProposal).map((p) => ({ id: p.id ?? null, topic: p.topic ?? null }));

// The row a squad's card can sit on. `statuses` holds the squads the board lists: topic → stored status.
export function squadSeat(squad: unknown, statuses: Map<string, unknown>): Seat {
  const topic = typeof squad === "string" ? squad : "";
  if (!statuses.has(topic)) return "none";
  return questionsCount(statuses.get(topic)) ? "open" : "held";
}

// A Studio card's place, with the project's limits. `had_min`: how long its Lead had a card that moved to
// Needs-you. `left_min`: how long until a card on the row moves (null while its squad is suspended or on hold).
export type CardLimits = { graceMin: number | null; refusalMin: number | null; leadH: number | null };
export function placeAlert(card: CardLike, now: number, limits: CardLimits, statuses: Map<string, unknown>): { place: Place; had_min: number | null; left_min: number | null } {
  const graceMin = limits.graceMin ?? 10, refusalMin = limits.refusalMin ?? 240, leadH = limits.leadH ?? 12;
  const seat = squadSeat(card.squad, statuses), waits = waitsOnLead(card);
  const place = cardPlace(card, now, graceMin, refusalMin, leadH, seat);
  const from = firstSince(card), at = movesAt(card, refusalMin, leadH);
  const had = place === "needs" && waits && seat !== "none" && from !== null ? Math.floor((now - from) / 60) : 0;
  const left = place === "squad" && at !== null && !(seat === "held" && waits === "squad") ? Math.ceil((at - now) / 60) : null;
  return { place, had_min: had > 0 ? had : null, left_min: left };
}

// One Studio card's PR number (its `ref`), for the one-card-per-PR rule.
export const mergePrOf = (ref: unknown): string | null => (ref == null || String(ref) === "" ? null : /^\d+$/.test(prNumber(ref)) ? prNumber(ref) : null);

// A Lead's copy of a merge card goes when the Studio's card names the same PR.
export function dropMergeCopies<Q extends { title?: unknown; question?: unknown; pr?: { num?: unknown } | null }>(questions: Q[], studioMergePrs: Set<string>): Q[] {
  return dropLeadMergeCopies(questions, (q) => q.pr?.num != null && studioMergePrs.has(String(q.pr.num)));
}
