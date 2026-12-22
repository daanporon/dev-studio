// afk.ts — the operator's AFK switch per project, the `afk_spells` table, and what Thinkers decided while it
// was on, the `afk_decisions` table. The one place that reads and writes them: `ds afk`, the `afk` and
// `afk-review` requests (fulfil/afk.ts, fulfil/afk-review.ts), the expiry reconciler, the watch tick,
// ask-operator.sh and the merge hold (reconcilers/lifecycle.ts, fulfil/merge.ts) all come here. A spell is on while it is open and its end time (if it has one) is still
// ahead, checked on read.
import { basename } from "node:path";
import type { Row, Store } from "../core/store.ts";
import { limitInt } from "../settings/limits.ts";
import { OPERATOR, sendMessage, splitRole } from "../messages/messages.ts";

export type Spell = { id: number; project: string; started_at: number; until_at: number | null; note: string | null; started_by: string };
export type Until = number | null;   // epoch seconds; null = until the operator is back
export class AfkError extends Error {}

const SPELL = "SELECT id, project, started_at, until_at, note, started_by FROM afk_spells";
/** `started_by` of a spell the working hours opened (afk-hours.ts): it has no note, and a person's switch makes it theirs. */
export const SCHEDULE = "schedule";
const openSpell = (s: Store, project: string): Spell | null =>
  s.db.query(`${SPELL} WHERE project = ? AND ended_at IS NULL`).get(project) as Spell | null;
const over = (sp: Spell, at: number): boolean => sp.until_at != null && sp.until_at <= at;

/** The word `ds afk` and the board's `scope` use for every project (afk-all-projects); never a project's label. */
export const ALL = "all";

/** Refuses a label no project has: a mistyped `off` must not read as done. */
export function knownProject(s: Store, project: string): void {
  if (project === ALL) throw new AfkError(`'${ALL}' means every project, not a project label`);
  if (!s.db.query("SELECT 1 FROM projects WHERE label = ?").get(project)) throw new AfkError(`no project '${project}'`);
}

/** The spell the project is in now; null when AFK is off. */
export function afkSpell(s: Store, project: string, at: number): Spell | null {
  const sp = openSpell(s, project);
  return sp && !over(sp, at) ? sp : null;
}

/** The end time `--for` / `--until` mean at `at`, in the host's local time; neither given means
 *  `afk_hours` from now. A clock time is its next occurrence, a date is the start of that day, a date with a time is
 *  that moment: in the zone it names (`Z`, `+01:00`; the board sends one), else the host's. */
export function afkUntil(s: Store, project: string, o: { for?: string; until?: string }, at: number): Until {
  if (o.for != null && o.until != null) throw new AfkError("give --for or --until, not both");
  if (o.until != null) {
    if (o.until === "back") return null;
    if (o.until === "keep") {   // the board's note-only save: the end the open spell already has
      if (project === ALL) throw new AfkError("the current end is one project's: give all projects a new end");
      const sp = afkSpell(s, project, at);
      if (!sp) throw new AfkError("AFK is off: there is no end to keep");
      return sp.until_at;
    }
    if (o.until === "tomorrow") {
      const d = new Date(at * 1000);
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return Math.floor(d.getTime() / 1000);
    }
    const clock = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/.exec(o.until);
    if (clock) {
      const d = new Date(at * 1000);
      d.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
      if (d.getTime() / 1000 <= at) d.setDate(d.getDate() + 1);
      return Math.floor(d.getTime() / 1000);
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d)(?:(?::[0-5]\d(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?)?$/.exec(o.until);
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)) : null;
    if (!m || !d || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3]))
      throw new AfkError(`--until takes HH:MM, YYYY-MM-DD, YYYY-MM-DDTHH:MM, tomorrow or back (got '${o.until}')`);
    const end = Math.floor((m[6] ? Date.parse(o.until) : d.getTime()) / 1000);
    if (end <= at) throw new AfkError(`--until ${o.until} is in the past${m[4] ? "" : " (a date means the start of that day)"}`);
    return end;
  }
  if (o.for != null) {
    const m = /^([1-9][0-9]{0,5})([hd])$/.exec(o.for);
    if (!m) throw new AfkError(`--for takes whole hours or days, like 8h or 3d (got '${o.for}')`);
    return at + Number(m[1]) * (m[2] === "h" ? 3600 : 86400);
  }
  return at + limitInt(s, project === ALL ? "" : project, "afk_hours", 12) * 3600;   // all: the host's afk_hours
}

const end = (s: Store, sp: Spell, how: "off" | "time", by: string, at: number): void => {
  s.db.run("UPDATE afk_spells SET ended_at = ?, ended_by = ? WHERE id = ?", [at, how, sp.id]);
  s.event("afk_off", { project: sp.project, payload: { id: sp.id, how, by } });
};

/** Close the open spell when its time has passed (the reconciler, and a switch that finds it so). */
export function afkExpire(s: Store, project: string, at: number): void {
  s.tx(() => {
    const sp = openSpell(s, project);
    if (sp && over(sp, at)) end(s, sp, "time", "loop", sp.until_at!);
  });
}

/** AFK on until `until`. Already on: the same spell gets the new end time, and the new note when one is
 *  given (an empty one clears it); a spell the working hours opened becomes the spell of whoever switched it. */
export function afkOn(s: Store, project: string, o: { until: Until; note?: string; by: string }, at: number): void {
  s.tx(() => {
    knownProject(s, project);
    afkExpire(s, project, at);
    const note = o.note == null ? undefined : o.note.trim() || null;
    const sp = openSpell(s, project);
    let id = sp?.id;
    if (sp) s.db.run("UPDATE afk_spells SET until_at = ?, note = ?, started_by = ? WHERE id = ?",
      [o.until, note === undefined ? sp.note : note, sp.started_by === SCHEDULE ? o.by : sp.started_by, sp.id]);
    else id = Number(s.db.run("INSERT INTO afk_spells (project, started_at, until_at, note, started_by) VALUES (?, ?, ?, ?, ?)",
      [project, at, o.until, note ?? null, o.by]).lastInsertRowid);
    s.event("afk_on", { project, payload: { id: id!, by: o.by, ...(o.until == null ? {} : { until: o.until }) } });
  });
}

/** AFK off; false when it was not on. */
export function afkOff(s: Store, project: string, by: string, at: number): boolean {
  return s.tx(() => {
    knownProject(s, project);
    afkExpire(s, project, at);
    const sp = openSpell(s, project);
    if (sp) end(s, sp, "off", by, at);
    return !!sp;
  });
}

// ---------------------------------------------------------------- all projects (afk-all-projects)
// The same switch on every project in one transaction: one spell per project, no spell of its own, so everything
// that reads a project's spell stays per project. A project added later is not covered.

/** Every project's label, in order. */
export const afkProjects = (s: Store): string[] =>
  (s.db.query("SELECT label FROM projects WHERE label != ? ORDER BY label").all(ALL) as { label: string }[]).map((r) => r.label);

/** AFK on for every project, the same end and note on each; a project already on keeps its spell with the new end.
 *  A refused end is refused before this (afkUntil), so no project changes. The projects it switched. */
export function afkOnAll(s: Store, o: { until: Until; note?: string; by: string }, at: number): string[] {
  return s.tx(() => {
    const ps = afkProjects(s);
    for (const p of ps) afkOn(s, p, o, at);
    return ps;
  });
}

/** AFK off for every project; the projects that were on. */
export function afkOffAll(s: Store, by: string, at: number): string[] {
  return s.tx(() => afkProjects(s).filter((p) => afkOff(s, p, by, at)));
}

/** How many projects other than `project` are AFK now: the board's I'm back asks This project / All projects only then. */
export function afkOthers(s: Store, project: string, at: number): number {
  return (s.db.query(`${SPELL} WHERE project != ? AND ended_at IS NULL`).all(project) as Spell[])
    .filter((sp) => !over(sp, at)).length;
}

export const when = (sec: number): string => {
  const d = new Date(sec * 1000), p = (n: number) => String(n).padStart(2, "0");
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** The one `AFK:` line of a Lead's and Thinker's tick; "" when off. The note keeps its words on one line; a spell the
 *  working hours opened says so. */
export function afkLine(s: Store, project: string, at: number): string {
  const sp = afkSpell(s, project, at);
  if (!sp) return "";
  const till = sp.until_at == null ? `with no end time (since ${when(sp.started_at)})` : `until ${when(sp.until_at)}`;
  const why = sp.started_by === SCHEDULE ? " (outside working hours)" : "";
  return `AFK: the operator is away ${till}${why}${sp.note ? ` — note: ${sp.note.replace(/\s*[\r\n]+\s*/g, " ")}` : ""}`;
}

// ---------------------------------------------------------------- decisions (afk-decide)
// A Thinker's low or medium question while AFK is on is answered at once with its own recommendation via `afk`
// (ask-operator.sh `--afk-risk`); `afk_decisions` links it to its unit or plan and holds the operator's verdict:
// `keep`, or `change` with their text, which the Thinker reworks and then settles.
export const RISKS = ["low", "medium", "high"] as const;
export type Risk = (typeof RISKS)[number];
export type Decision = {
  id: number; project: string; squad: string; question: string; seq: number | null; spell: number | null; asker: string | null;
  risk: string; why: string; unit: string | null; plan: string | null; decided_at: number;
  verdict: string | null; verdict_text: string | null; verdict_at: number | null; verdict_by: string | null; settled_at: number | null; seen_at?: number | null; asked?: string | null;
  /** `self-start`: a small plan that started by itself (squad/self-start.ts), on the answer `direction_seq`. Null: decided while away. */
  kind?: string | null; direction_seq?: number | null;
};
export const SELF_START = "self-start";
export const isSelfStart = (d: Decision): boolean => d.kind === SELF_START;

/** One decision row, in the caller's transaction (squad-state.sh decide-question). */
export function recordDecision(s: Store, d: { project: string; squad: string; question: string; seq: number | null; asker: string; risk: Risk;
  why: string; unit?: string; plan?: string; asked?: string }, at: number): number {
  const spell = afkSpell(s, d.project, at)?.id ?? null;
  const id = Number(s.db.run(`INSERT INTO afk_decisions (project, squad, question, seq, spell, asker, risk, why, unit, plan, decided_at, asked)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [d.project, d.squad, d.question, d.seq, spell, d.asker, d.risk, d.why, d.unit || null, d.plan || null, at, d.asked || null]).lastInsertRowid);
  s.event("afk_decided", { project: d.project, squad: d.squad, payload: { id, question: d.question, risk: d.risk, ...(d.unit ? { unit: d.unit } : {}), ...(d.plan ? { plan: d.plan } : {}) } });
  return id;
}

/** The newest decision on question `question` in a squad, or null. */
export function decisionOf(s: Store, project: string, squad: string, question: string): Decision | null {
  return s.db.query("SELECT * FROM afk_decisions WHERE project = ? AND squad = ? AND question = ? ORDER BY id DESC LIMIT 1")
    .get(project, squad, question) as Decision | null;
}

const mustFind = (s: Store, project: string, squad: string, question: string): Decision => {
  const d = decisionOf(s, project, squad, question);
  if (!d) throw new AfkError(`no AFK decision '${question}' in ${project}/${squad}`);
  // Its verdicts are the board card's (OK, Stop it), and only an approval of the plan ends a stop.
  if (isSelfStart(d)) throw new AfkError(`'${question}' is a plan that started by itself, not an AFK decision: answer its card on the board`);
  return d;
};
const questionOf = (s: Store, d: Decision): { title: string; answer: string } => {
  const q = (d.seq == null ? null : s.db.query("SELECT title, question, answer FROM questions WHERE seq = ?").get(d.seq)) as Row | null;
  return { title: String(q?.title || q?.question || ""), answer: String(q?.answer ?? "") };
};

/** The decision the operator's verdict is for: the newest one on the question. `row` is the one they saw (the
 *  board's); a question decided again since then is refused, so a verdict never lands on a pick they did not read. */
function verdictOn(s: Store, project: string, squad: string, question: string, row?: number): Decision {
  const d = mustFind(s, project, squad, question);
  if (row != null && d.id !== row) throw new AfkError(`'${question}' was decided again, look again: nothing was recorded`);
  return d;
}

/** The operator read the away list (its Seen button): every decision up to the newest one it showed, `row`. A
 *  self-started plan is never on that list. */
export function afkSeen(s: Store, project: string, row: number, at: number): void {
  s.db.run("UPDATE afk_decisions SET seen_at = ? WHERE project = ? AND id <= ? AND seen_at IS NULL AND kind IS NOT ?", [at, project, row, SELF_START]);
}

/** The operator keeps a decision, which also marks it read. Kept twice is the same; a changed one is refused. */
export function afkKeep(s: Store, project: string, squad: string, question: string, by: string, at: number, row?: number): Decision {
  return s.tx(() => {
    const d = verdictOn(s, project, squad, question, row);
    if (d.verdict === "change") throw new AfkError(`'${question}' was already changed — its Thinker reworks it`);
    if (d.verdict !== "keep") {
      s.db.run("UPDATE afk_decisions SET verdict = 'keep', verdict_text = NULL, verdict_at = ?, verdict_by = ?, seen_at = COALESCE(seen_at, ?) WHERE id = ?", [at, by, at, d.id]);
      s.event("afk_verdict", { project, squad, payload: { id: d.id, question, verdict: "keep", by } });
    }
    return mustFind(s, project, squad, question);
  });
}

/** The operator changes a decision: the verdict and their text are recorded, and the text reaches the Thinker
 *  that decided it as the operator's message. A newer change replaces the text and is unsettled again. */
export function afkChange(s: Store, project: string, squad: string, question: string, text: string, by: string, at: number, row?: number): Decision {
  const t = text.trim();
  if (!t) throw new AfkError("a change needs the operator's text: what to do instead");
  return s.tx(() => {
    const d = verdictOn(s, project, squad, question, row);
    s.db.run("UPDATE afk_decisions SET verdict = 'change', verdict_text = ?, verdict_at = ?, verdict_by = ?, settled_at = NULL WHERE id = ?", [t, at, by, d.id]);
    s.event("afk_verdict", { project, squad, payload: { id: d.id, question, verdict: "change", by } });
    const to = splitRole(d.asker || "thinker") ?? { role: "thinker", suffix: "" };
    const q = questionOf(s, d);
    sendMessage(s, {
      to: { project, squad, ...to }, from: { project, squad: null, role: OPERATOR, suffix: "", member: null },
      subject: `Change your AFK decision ${question}`,
      body: `The operator changed what you decided while they were away on ${question}${q.title ? ` ("${q.title}")` : ""}`
        + `${q.answer ? `, where you took "${q.answer}"` : ""}:\n\n${t}\n\nRework it as they say (a change on work that already merged is a new change on top), `
        + `then say it is done: ~/.dev-studio/bin/ds afk settled ${project} ${squad} ${question}`,
      kind: "message", key: `afk-change:${d.id}:${at}`, via: by,
    }, at);
    return mustFind(s, project, squad, question);
  });
}

/** The Thinker reworked a changed decision. Only a change is settled; settled twice is the same. */
export function afkSettled(s: Store, project: string, squad: string, question: string, by: string, at: number): Decision {
  return s.tx(() => {
    const d = mustFind(s, project, squad, question);
    if (d.verdict !== "change") throw new AfkError(`'${question}' has no change to settle (${d.verdict ? `it was kept` : "the operator has not answered it yet"})`);
    if (d.settled_at == null) {
      s.db.run("UPDATE afk_decisions SET settled_at = ?, seen_at = COALESCE(seen_at, ?) WHERE id = ?", [at, at, d.id]);
      s.event("afk_verdict", { project, squad, payload: { id: d.id, question, verdict: "settled", by } });
    }
    return mustFind(s, project, squad, question);
  });
}

// ---------------------------------------------------------------- merge hold (afk-merge-hold)
// A unit's merge waits on a decision the operator changed that its Thinker has not settled; a medium one holds nothing.
// The lifecycle reconciler holds the merge (no merge action, no Lead poke, no Builder poke) and fulfil/merge.ts drops
// one that was emitted before the hold landed. The hold reads the decision rows only, so it outlives the spell. A re-asked question counts by its newest row (the one Change acts on).
/** The reason fulfil/merge.ts drops a merge for (`stale: afk hold: …`); the lifecycle re-sends it by this prefix. */
export const AFK_HOLD = "afk hold";
const holding = (d: Decision): boolean => d.verdict === "change" && d.settled_at == null;
// ask-operator.sh stores `--doc` relative to the state root and a unit its plan's absolute path: the file name decides,
// and a plan's approved copy (`<plan>.approved.md`) is that plan.
export const planName = (p: string): string => basename(p).replace(/\.approved\.md$/, ".md");
export const samePlan = (a: string, b: string): boolean => a === b || planName(a) === planName(b);

/** The decisions unit `slug`'s merge waits on, oldest first; [] when it may merge. A decision holds the unit it names
 *  (`--unit`), every unit of the plan it names (`--doc`), and with neither (or a `--doc` that is no unit's plan) every
 *  unit of the squad. An lfg squad
 *  decides for itself: none of these holds its merges. A self-started plan the operator stopped holds that plan's units
 *  (never another's) in every autonomy, until the plan is approved again (squad/self-start.ts). */
export function mergeHolds(s: Store, project: string, squad: string, slug: string): Decision[] {
  const all = s.db.query("SELECT * FROM afk_decisions WHERE project = ? AND squad = ? ORDER BY id").all(project, squad) as Decision[];
  if (!all.some(holding)) return [];
  const units = s.db.query("SELECT slug, plan FROM units WHERE project = ? AND squad = ?").all(project, squad) as Row[];
  const plans = units.map((u) => String(u.plan ?? "")).filter(Boolean);
  const plan = String(units.find((u) => u.slug === slug)?.plan ?? "");
  const ofPlan = (d: Decision): boolean => !!d.plan && !!plan && samePlan(d.plan, plan);
  const stops = all.filter((d) => isSelfStart(d) && holding(d) && ofPlan(d));
  const sq = s.db.query("SELECT autonomy FROM squads WHERE project = ? AND topic = ?").get(project, squad) as Row | null;
  if (sq?.autonomy === "lfg") return stops;
  const newest = new Map(all.filter((d) => !isSelfStart(d)).map((d) => [d.question, d]));
  // A `--doc` that is no unit's plan (a brainstorm, a note) names no units: it holds the squad, as naming nothing does.
  const squadWide = (d: Decision): boolean => !d.unit && (!d.plan || !plans.some((p) => samePlan(d.plan!, p)));
  return [...stops, ...[...newest.values()].filter((d) => holding(d) && (squadWide(d) || d.unit === slug || ofPlan(d)))].sort((x, y) => x.id - y.id);
}

/** Whether the operator's stop of a self-started plan holds unit `slug`'s merge. */
export const stopHolds = (s: Store, project: string, squad: string, slug: string): boolean => mergeHolds(s, project, squad, slug).some(isSelfStart);

/** One line for a held merge: what it waits on. */
export const holdWhy = (ds: Decision[]): string => ds.map((d) => (isSelfStart(d)
  ? `${d.question} (the operator stopped this plan: until they approve it again or its units are cancelled)` : `${d.question} (changed, not settled)`)).join(", ");

/** The project's units that are not done and whose merge waits on a decision, for `ds afk <project>`. `away`: on one
 *  decided while the operator was away, not only on a self-started plan they stopped (that has its own card). */
export function heldUnits(s: Store, project: string): { squad: string; slug: string; why: string; away: boolean }[] {
  const squads = s.db.query("SELECT DISTINCT squad FROM afk_decisions WHERE project = ?").all(project) as Row[];
  const out: { squad: string; slug: string; why: string; away: boolean }[] = [];
  for (const { squad } of squads) {
    const units = s.db.query("SELECT slug FROM units WHERE project = ? AND squad = ? AND COALESCE(status, '') NOT IN ('done', 'cancelled') ORDER BY slug")
      .all(project, String(squad)) as Row[];
    for (const { slug } of units) {
      const ds = mergeHolds(s, project, String(squad), String(slug));
      if (ds.length) out.push({ squad: String(squad), slug: String(slug), why: holdWhy(ds), away: !ds.every(isSelfStart) });
    }
  }
  return out;
}

/** The rules a refused ask prints (conventions/afk.md, "The rules while AFK is on", in short). */
export const AFK_RULES = [
  "First: what the approved plan or the operator's earlier answers in this squad settle (same kind, same limits) is not a question: act and report it (conventions/escalation.md).",
  "Rate the question before you ask it (conventions/afk.md); the first level that fits decides:",
  "  high — waits for the operator: it cannot be undone (a real effect: a deploy, a sent post, a live chain transaction; not merging code a revert undoes) or is on \"Never decide alone\"; it touches other people (their ticket, their work, a post, who does it, which release; new work on or widening a colleague's ticket does, a pick that keeps the plan and leaves their ticket alone does not); it changes who may do what (roles and signing rules included); it starts a new squad; the operator said they want to choose it or already declined it; it adds something nobody asked for outside the plan's goal or reverses a deliberate choice; a stop the operator asked for, something they parked, releasing or cancelling held work, cost, secrets or a post in their name; it is a plan change larger than about one unit, or one that takes this squad's additions in this spell past about one unit; it is the third round on the same problem; redoing it would cost more than about one unit.",
  "  medium — the Thinker decides, the PR merges after the usual review and the operator can change it later: a plan, after you reviewed it once more; an approach, or how something looks or works, redone in about one unit; a fix in code for security, roles, stored data or contracts; a follow-up (fix it, file it or drop it); a plan change of about one unit that serves the approved plan's goal (all additions in this squad during this spell together stay about one unit).",
  "  low — the Thinker decides, the PR merges as usual: a fix that restores what was meant to work or finishes the approved plan (bug confirmed, built in this squad, undone by a revert); a swap or drop of a step not started, the goal unchanged; a technical or test question.",
  "  Rate what happens if your recommended option is taken, not the options you reject.",
  "  A high question stops the work that rests on it. If you would carry on with your pick before the answer, it is not a question: when the rules allow medium, decide it as medium with --unit (or --doc), so the operator can still change it (a Lead sends it to its Thinker); when they do not, it stays high and that work waits. Never high plus going ahead.",
  "  Between two levels take the higher; one level up when the operator's last answer in this squad went against the recommendation. The note may raise a level, never lower a high.",
];
