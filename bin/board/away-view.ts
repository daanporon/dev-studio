// away-view.ts — board.json `away`: the "While you were away" list of each project, read when the board is built.
// The decisions are `afk_decisions` joined to their question rows (the newest per question, as the merge hold
// counts them), without the plans that started by themselves (they have their own cards); what merged and what went wrong come from what the loop recorded during the same spells. It
// keeps no list of its own. A project is listed while AFK is on, while a decision is not marked Seen, or while a
// merge is held.
import type { Row, Store } from "../loop/core/store.ts";
import { afkSpell, isSelfStart, mergeHolds, type Decision } from "../loop/squad/afk.ts";

/** A spell this long groups the list by squad. */
const LONG_S = 24 * 3600;

export type AwayDecision = {
  row: number; squad: string; id: string; title: string; picked: string; risk: string; why: string;
  verdict: string | null; verdict_text: string | null; settled: boolean; unit: string | null; held: string[];
  /** The operator's request a plan decided during the spell was written for. */
  asked: string | null;
};
export type Away = {
  project: string; on: boolean; since: number; long: boolean;
  /** Decisions not yet marked Seen, and the newest row Seen would cover. */
  unseen: number; last_row: number;
  /** Units whose merge waits on a decision the operator changed that its Thinker has not settled. */
  held: number;
  decisions: AwayDecision[];
  merged: { squad: string; unit: string; pr: string | null }[];
  wrong: { squad: string; what: string; recovered: boolean }[];
  /** While AFK is on: the done-squad and morning-brief rows kept out of Needs you (board-data.ts adds them). */
  cards?: unknown[];
  /** Set when the list could not be read: the entry then holds nothing else. */
  error?: string;
};

type Spell = { id: number; started_at: number; ended_at: number | null };

const line = (v: unknown): string => String(v ?? "").trim().split("\n")[0].slice(0, 200);
const json = (v: unknown): any => { try { return JSON.parse(String(v ?? "")) ?? {}; } catch { return {}; } };

/** What failed during the spells, from what the loop records: a worker's `failed` finish, a member that did not
 *  start, a merge or branch update that failed, a failed request. `recovered` when it was done after all, later
 *  in the same spells. A unit held on a decision or a question is not a failure: it waits for the operator. */
function wrongOf(s: Store, project: string, from: number, during: (t: number) => boolean, events: (kind: string) => Row[]): Away["wrong"] {
  const rows = (sql: string) => (s.db.query(sql).all(project, from) as Row[]).filter((r) => during(Number(r.at)));
  const done = events("unit_done"), started = events("member_started"), updated = events("pr_branch_updated");
  const later = (list: Row[], at: number, same: (r: Row) => boolean): boolean => list.some((r) => Number(r.at) >= at && same(r));
  const finishes = rows("SELECT at, squad, unit, member, outcome, body FROM finishes WHERE project = ? AND at >= ? ORDER BY at, id");
  const requests = rows("SELECT done_at AS at, squad, kind, result FROM requests WHERE project = ? AND done_at >= ? ORDER BY done_at, id");
  const unitDone = (at: number, squad: unknown, unit: unknown) => !!unit && later(done, at, (r) => r.squad === squad && r.unit === unit);
  const found: { at: number; squad: string; what: string; recovered: boolean }[] = [];
  const add = (r: Row, what: string, recovered: boolean) => found.push({ at: Number(r.at), squad: String(r.squad ?? ""), what, recovered });
  for (const f of finishes.filter((r) => r.outcome === "failed")) {
    add(f, `${f.unit || String(f.member).split("/")[2]} failed: ${line(f.body)}`,
      unitDone(Number(f.at), f.squad, f.unit) || later(finishes, Number(f.at), (r) => (r.outcome === "ok" || r.outcome === "no-pr") && r.squad === f.squad && (f.unit ? r.unit === f.unit : r.member === f.member)));
  }
  for (const e of events("member_start_failed"))
    add(e, `${String(e.member ?? "a member").split("/").pop()} did not start`, later(started, Number(e.at), (r) => r.squad === e.squad && r.member === e.member));
  for (const e of events("auto_merge_failed"))
    add(e, `PR #${json(e.payload).pr} could not be merged: ${line(json(e.payload).error)}`, unitDone(Number(e.at), e.squad, e.unit));
  for (const e of events("auto_merge_poke_failed"))
    add(e, `the Lead was not told that PR #${json(e.payload).pr} was merging`, unitDone(Number(e.at), e.squad, e.unit));
  for (const e of events("pr_branch_update_failed"))
    add(e, `PR #${json(e.payload).pr} could not be updated: ${line(json(e.payload).error)}`,
      unitDone(Number(e.at), e.squad, e.unit) || later(updated, Number(e.at), (r) => r.squad === e.squad && json(r.payload).pr === json(e.payload).pr));
  for (const q of requests) {
    const r = json(q.result);
    if (r.ok === false) add(q, `${q.kind} request failed: ${line(r.error)}`,
      later(requests, Number(q.at), (x) => x.kind === q.kind && x.squad === q.squad && json(x.result).ok === true));
  }
  return found.sort((a, b) => a.at - b.at).map(({ squad, what, recovered }) => ({ squad, what, recovered }));
}

function awayOf(s: Store, project: string, at: number): Away | null {
  const all = (s.db.query(`SELECT * FROM afk_decisions WHERE project = ?
    AND id IN (SELECT MAX(id) FROM afk_decisions WHERE project = ? GROUP BY squad, question)`).all(project, project) as Decision[]).filter((d) => !isSelfStart(d));
  const now = afkSpell(s, project, at);
  const unseen = all.filter((d) => d.seen_at == null);

  const holds = new Map<number, string[]>(), heldUnits = new Set<string>();
  for (const squad of new Set(all.map((d) => d.squad))) {
    const units = s.db.query("SELECT slug FROM units WHERE project = ? AND squad = ? AND COALESCE(status, '') NOT IN ('done', 'cancelled') ORDER BY slug")
      .all(project, squad) as Row[];
    for (const { slug } of units) for (const d of mergeHolds(s, project, squad, String(slug)).filter((x) => !isSelfStart(x))) {
      holds.set(d.id, [...(holds.get(d.id) ?? []), String(slug)]);
      heldUnits.add(squad + "/" + slug);
    }
  }
  if (!now && !unseen.length && !holds.size) return null;
  const shown = all.filter((d) => d.seen_at == null || holds.has(d.id));
  const ids = new Set<number>([...shown.map((d) => d.spell ?? 0), now?.id ?? 0].filter(Boolean));
  const spells = (s.db.query("SELECT id, started_at, ended_at FROM afk_spells WHERE project = ?").all(project) as Spell[])
    .filter((sp) => ids.has(sp.id));
  const during = (t: number): boolean => spells.some((sp) => t >= sp.started_at && t <= (sp.ended_at ?? at));
  const from = Math.min(...spells.map((sp) => sp.started_at), ...shown.map((d) => d.decided_at));

  const decisions = all.filter((d) => d.seen_at == null || holds.has(d.id) || (d.spell != null && ids.has(d.spell)))
    .sort((a, b) => Number(b.risk === "medium") - Number(a.risk === "medium") || a.decided_at - b.decided_at || a.id - b.id)
    .map((d): AwayDecision => {
      const q = (d.seq == null ? null : s.db.query("SELECT title, question, answer FROM questions WHERE seq = ?").get(d.seq)) as Row | null;
      return {
        row: d.id, squad: d.squad, id: d.question, title: line(q?.title || q?.question) || d.question, picked: String(q?.answer ?? ""),
        risk: d.risk, why: d.why, verdict: d.verdict, verdict_text: d.verdict_text, settled: d.settled_at != null,
        unit: d.unit, held: holds.get(d.id) ?? [], asked: d.asked ?? null,
      };
    });

  const events = (kind: string) => (s.db.query("SELECT at, squad, unit, member, payload FROM events WHERE project = ? AND kind = ? AND at >= ? ORDER BY at, id")
    .all(project, kind, from) as Row[]).filter((e) => during(Number(e.at)));
  const merged = events("unit_done").map((e) => {
    const squad = String(e.squad ?? ""), unit = String(e.unit ?? "");
    const pr = json(e.payload).pr;
    return { squad, unit, pr: pr == null ? null : String(pr) };
  });
  const wrong = wrongOf(s, project, from, during, events);

  return {
    project, on: !!now, since: now?.started_at ?? from, long: spells.some((sp) => (sp.ended_at ?? at) - sp.started_at >= LONG_S),
    unseen: unseen.length, last_row: Math.max(0, ...all.map((d) => d.id)), held: heldUnits.size, decisions, merged, wrong,
  };
}

const migrated = (s: Store): boolean =>
  (s.db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('afk_spells', 'afk_decisions')").get() as Row).n === 2;

/** One entry per project that has something to show; none on a loop.db an older loop has not migrated. A project
 *  whose list cannot be read says so: an empty board would read as "nothing was decided". */
export function awayViews(s: Store, projects: string[], at: number): Away[] {
  return projects.flatMap((p) => {
    try { return migrated(s) ? awayOf(s, p, at) ?? [] : []; }
    catch (e) {
      return { project: p, on: false, since: 0, long: false, unseen: 0, last_row: 0, held: 0, decisions: [], merged: [], wrong: [], error: line((e as Error).message) };
    }
  });
}
