// spend-card.ts — the two spend cards of a unit and what their answers do. reconcilers/alerts.ts raises them
// ("Unit spending a lot", kind runaway_unit; "Builder paused for spend", kind runaway_pause) and fulfil/studio.ts's
// dismiss acts on the answer (`answerSpend`):
//   Resume    resumes the paused Builder, as the board's Resume on it does
//   Pause it  pauses the Builder as the loop's own stop does, and tells the same roles
// Keep going, Dismiss and any other text on the first card close the question until the spend doubles; on the second
// they clear it and leave the Builder paused. Pause it and that answer on the second are the operator's decision: the
// mark keeps it for that pause, and `ds spend resume` (spend-rulings.ts) refuses while it stands.
//
// The `runaway-w` mark of a unit says where its spend question stands. Only the loop raises and clears cards; the
// squad's Thinker (`ds spend rule`, spend-rulings.ts) and the operator's answers write the mark:
//   asked   the Thinker was asked (`raised`: the spend then); no card is up
//   card    the operator's card is up (`raised`: the spend when it went up)
//   held    answered: the Builder goes on (`raised`: the spend at the answer, `from` too after a spend pause)
//   paused  the Builder is paused for spend (`raised` as it was; `operator`: the pause the operator decided)
import { sendMessage } from "../messages/messages.ts";
import { intents, pause, paused, resume, type PauseTarget } from "../pause/pause.ts";
import type { Row, Store } from "../core/store.ts";

export const RUNAWAY_KIND = "runaway_unit";
export const RUNAWAY_PAUSE_KIND = "runaway_pause";
export const RESUME = "Resume";
export const KEEP_PAUSED = "Keep paused";
export const KEEP_GOING = "Keep going";
export const PAUSE_IT = "Pause it";

export type SpendState = "asked" | "card" | "held" | "paused";
/** What the squad's Thinker ruled on the question, `spent` at the ruling. */
export type SpendRuling = { what: "keep" | "pause" | "operator"; why: string; recommend?: "keep" | "pause"; who: string; spent: number };
/** `now`: the spend last seen while the question was open; `from`: the spend the Builder ran again from after a spend
 *  pause. A mark from before the states has `paused` and no `state`: read it through `stateOf`. */
export type RunawayMark = { state?: SpendState; raised: number; now: number; asked_at?: number; ruling?: SpendRuling; paused?: boolean; from?: number; operator?: string };
export const markKey = (project: string, squad: string, slug: string) => ({ project, subject: `unit-tokens.${squad}.${slug}`, kind: "runaway-w" });
export function runawayMark(r: Row | null): RunawayMark | null {
  if (!r) return null;
  try { return JSON.parse(String(r.state)) as RunawayMark; } catch { return null; }
}
/** Where the question stands. `open`: the operator's card is up, which tells an old mark's card from its answer. */
export const stateOf = (m: RunawayMark, open: boolean): SpendState => m.state ?? (m.paused ? "paused" : open ? "card" : "held");
/** The episodes row that stores a mark; `more` sets the row's other columns. */
export function markRow(store: Store, project: string, squad: string, slug: string, m: RunawayMark & { state: SpendState }, now: number, more: Row = {}) {
  const key = markKey(project, squad, slug), old = store.get("episodes", key);
  return { table: "episodes", key, set: { squad, episode_key: String(old?.episode_key ?? "unit-spent"), count: Number(old?.count ?? 1), source: "loop", observed_at: now, ...more, state: JSON.stringify(m) } };
}
export function saveMark(...a: Parameters<typeof markRow>): void {
  const r = markRow(...a);
  a[0].upsert(r.table, r.key, r.set);
}
/** "ruled pause — why", "recommends keep — why". */
export const rulingText = (r: SpendRuling) => `${r.what === "operator" ? `recommends ${r.recommend}` : `ruled ${r.what}`} — ${r.why}`;

// A spend card from before the Builder's last spend pause: it counted from a figure the mark has left behind.
export const beforePause = (spend: unknown, mark: RunawayMark | null) => mark?.from != null && (Number(spend) || 0) < mark.from;

/** Is a unit's spend card on the board now? (the card keeps squad and unit as fields.) */
export function runawayCard(store: Store, project: string, squad: string, slug: string, mark: RunawayMark | null): boolean {
  const rows = store.db.query("SELECT doc FROM observed_alerts WHERE project = ?").all(project) as { doc: string | null }[];
  return rows.some((r) => { try { const a = JSON.parse(String(r.doc)) as Row; return a.kind === RUNAWAY_KIND && a.squad === squad && a.unit === slug && !beforePause(a.spend, mark); } catch { return false; } });
}

/** The suffix of the unit's Builder that is not gone, or null when there is none. */
export function builderOf(store: Store, project: string, squad: string, wt: string): string | null {
  const m = store.db.query("SELECT suffix FROM members WHERE project = ? AND squad = ? AND wt = ? AND role = 'builder' AND COALESCE(want, '') != 'gone' ORDER BY id DESC LIMIT 1")
    .get(project, squad, wt) as { suffix: string | null } | null;
  return m ? String(m.suffix ?? "") : null;
}

export const builderTarget = (project: string, squad: string, suffix: string) => ({ scope: "member", project, squad, role: "builder", suffix }) satisfies PauseTarget;

/** The open spend pause of a Builder (its own pause intent, asked for by `runaway`), or null. */
export function spendPause(store: Store, project: string, squad: string, suffix: string): Row | null {
  return intents(store, builderTarget(project, squad, suffix)).find((r) => r.scope === "member" && r.source === "manual" && r.requested_by === "runaway") ?? null;
}

// How a paused Builder starts again, as each role is told.
function resumedBy(role: string, slug: string, operator: boolean): string {
  if (operator) return "the operator resumes it from the board";
  if (role === "lead") return "its Thinker or the operator resumes it";
  return `once it should go on, resume it with ~/.dev-studio/bin/ds spend resume ${slug} "<why>" (at or over unit_spend_max only the operator does)`;
}

/** Pauses the Builder for spend and tells the squad's Lead and each of its Thinkers (`operator`: the operator asked
 *  for it, so only they resume it). Throws when it cannot be paused. */
export function pauseForSpend(store: Store, a: { project: string; squad: string; slug: string; suffix: string; raised: number; reason: string; operator?: boolean }, now: number): void {
  const { project, squad, slug, suffix } = a, who = suffix ? `builder-${suffix}` : "builder";
  store.tx(() => {
    pause(store, builderTarget(project, squad, suffix), { source: "manual", by: "runaway" }, now);
    const thinkers = store.db.query(`SELECT DISTINCT COALESCE(m.suffix, '') AS suffix FROM members m WHERE m.project = ? AND m.squad = ? AND m.role = 'thinker'
      AND COALESCE(m.want, '') != 'gone' AND COALESCE(m.status, '') != 'gone'
      AND m.id = (SELECT MAX(id) FROM members l WHERE l.project = m.project AND l.squad = m.squad AND l.role = m.role AND COALESCE(l.suffix, '') = COALESCE(m.suffix, ''))`)
      .all(project, squad) as { suffix: string }[];
    const to = [{ role: "lead", suffix: "" }, ...thinkers.map((t) => ({ role: "thinker", suffix: t.suffix }))];
    for (const t of to) sendMessage(store, { to: { project, squad, ...t }, from: { project, squad, role: "loop", suffix: "", member: null },
      subject: `Builder paused for spend: ${slug}`,
      body: `The loop paused ${who} (unit ${slug}): ${a.reason}. Do not restart or replace it; ${resumedBy(t.role, slug, a.operator === true)}.`,
      key: `unit-stop:${squad}/${slug}:${a.raised}${t.role === "lead" ? "" : `:thinker:${t.suffix}`}` }, now);
  });
}

export type SpendCard = { kind: typeof RUNAWAY_KIND | typeof RUNAWAY_PAUSE_KIND; squad: string; unit: string; suffix: string; spend: number };

/** The spend card a card's doc is, or null. */
export function spendCard(doc: unknown): SpendCard | null {
  const d = doc as Row | null;
  if (!d || (d.kind !== RUNAWAY_KIND && d.kind !== RUNAWAY_PAUSE_KIND) || typeof d.squad !== "string" || typeof d.unit !== "string") return null;
  return { kind: d.kind, squad: d.squad, unit: d.unit, suffix: String(d.suffix ?? ""), spend: Number(d.spend) || 0 };
}

const acting = (c: SpendCard, said: string): "resume" | "pause" | null =>
  c.kind === RUNAWAY_PAUSE_KIND && said === RESUME.toLowerCase() ? "resume" : c.kind === RUNAWAY_KIND && said === PAUSE_IT.toLowerCase() ? "pause" : null;

// Paused by a pause of its own: a squad or project pause, a wait and a resume under way end without the operator.
const ownPause = (store: Store, project: string, squad: string, suffix: string) => !!store.db.query(
  "SELECT 1 FROM pause_intents WHERE project = ? AND scope = 'member' AND squad = ? AND role = 'builder' AND suffix = ? AND source = 'manual' AND cleared_at IS NULL").get(project, squad, suffix);

// The Builder an answer acts on: the pause card names it, the spend card names its unit.
function targetSuffix(store: Store, project: string, c: SpendCard): string | null {
  if (c.kind === RUNAWAY_KIND) {
    const wt = store.get("units", { project, squad: c.squad, slug: c.unit })?.builder_wt;
    return wt ? builderOf(store, project, c.squad, String(wt)) : null;
  }
  const m = store.db.query("SELECT want FROM members WHERE project = ? AND squad = ? AND role = 'builder' AND COALESCE(suffix, '') = ? ORDER BY id DESC LIMIT 1")
    .get(project, c.squad, c.suffix) as { want: string | null } | null;
  return m && m.want !== "gone" ? c.suffix : null;
}

/** Why this answer cannot be carried out now, or null. The MCP `answer` asks before it files the answer. */
export function spendRefused(store: Store, project: string, c: SpendCard, answer: string): string | null {
  const act = acting(c, answer.trim().toLowerCase());
  if (!act) return null;
  const suffix = targetSuffix(store, project, c);
  if (suffix === null) return "the Builder is gone";
  const t = builderTarget(project, c.squad, suffix);
  if (act === "pause") {
    if (ownPause(store, project, c.squad, suffix)) return null;
    const sq = store.get("squads", { project, topic: c.squad });
    return !sq || ["suspended", "closed", "gone", "archived"].includes(String(sq.status)) || sq.want === "suspended" || sq.want === "gone" ? "the squad is not running" : null;
  }
  if (!paused(store, t)) return null;
  if (paused(store, { project })) return "resume the paused project first";
  return paused(store, { project, squad: c.squad }) ? "resume the paused squad first" : null;
}

// Writes on the mark that the operator decided the Builder's open spend pause.
function operatorDecided(store: Store, project: string, c: SpendCard, suffix: string, now: number): void {
  const p = spendPause(store, project, c.squad, suffix);
  if (!p) return;
  const seen = runawayMark(store.get("episodes", markKey(project, c.squad, c.unit)));
  saveMark(store, project, c.squad, c.unit, { raised: c.spend, now: c.spend, ...seen, state: "paused", operator: String(p.generation) }, now);
}

/** Carries out a spend card's answer. `refused` = nothing was done and the card stays up. */
export function answerSpend(store: Store, project: string, c: SpendCard, answer: string, now: number): { refused: string } | Record<string, unknown> {
  const act = acting(c, answer.trim().toLowerCase()), seen = runawayMark(store.get("episodes", markKey(project, c.squad, c.unit)));
  if (!act) {
    if (c.kind === RUNAWAY_KIND && seen && stateOf(seen, true) === "card" && !beforePause(c.spend, seen))
      saveMark(store, project, c.squad, c.unit, { ...seen, state: "held", raised: seen.now, ruling: undefined }, now);
    // Keep paused, Dismiss or other text on the pause card; a card from before the last spend pause says nothing about this one.
    if (c.kind === RUNAWAY_PAUSE_KIND && !beforePause(c.spend, seen)) operatorDecided(store, project, c, c.suffix, now);
    return {};
  }
  const why = spendRefused(store, project, c, answer);
  if (why) return { refused: why };
  const suffix = targetSuffix(store, project, c)!, t = builderTarget(project, c.squad, suffix);
  // Answered too late: the Builder is already where the answer would put it.
  if (act === "pause" ? ownPause(store, project, c.squad, suffix) : !paused(store, t)) {
    if (act === "pause" && !beforePause(c.spend, seen)) operatorDecided(store, project, c, suffix, now);
    return {};
  }
  try {
    return store.tx(() => {
      if (act === "resume") { resume(store, t, now); return { spend_resumed: c.unit }; }
      const raised = seen && stateOf(seen, true) !== "paused" ? seen.raised : c.spend;
      pauseForSpend(store, { project, squad: c.squad, slug: c.unit, suffix, raised, reason: "the operator paused it", operator: true }, now);
      saveMark(store, project, c.squad, c.unit, { now: c.spend, ...seen, state: "paused", raised, ruling: undefined }, now);
      operatorDecided(store, project, c, suffix, now);
      return { spend_paused: c.unit };
    });
  } catch (e) {
    return { refused: e instanceof Error ? e.message.replace(/^pause: /, "") : String(e) };
  }
}
