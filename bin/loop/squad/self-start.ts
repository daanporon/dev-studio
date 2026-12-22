// self-start.ts — a small plan that starts by itself (small-plans-start-themselves): with the setting
// `plan_self_start` on, a Thinker's plan of one to three standard units is approved without an approval question
// when it does what the operator already picked. The store decides (squad-state.sh self-start-plan), whoever calls:
// `selfStartProblem` is the whole list of conditions, and any one that fails or is unclear asks the operator instead.
//   the row      `afk_decisions` with kind `self-start` (afk.ts): the plan, the Thinker's line in `why`, the answer it
//                started on in `direction_seq` (used once), and the operator's word on it in `verdict`: `keep` (OK) or
//                `change` (Stop it), whose `settled_at` is when the plan was approved again
//   the cards    the started card and, after Stop it, the Stopped card (reconcilers/self-start.ts emits them,
//                fulfil/studio.ts answers them, reconcilers/alerts.ts takes them down)
//   the stop     holds the plan's merges through afk.ts mergeHolds until approve-plan passes `reapproveProblem`
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { approvedCopyPath, hasRevisions, plainSection, REVISIONS_HEADING } from "../../lib/plan-plain.ts";
import type { Row, Store } from "../core/store.ts";
import { OPERATOR, sendMessage, splitRole } from "../messages/messages.ts";
import { latest, operatorVia } from "../messages/questions.ts";
import { intents } from "../pause/pause.ts";
import { limit, SELF_START_SETTING } from "../settings/limits.ts";
import { afkSpell, isSelfStart, planName, samePlan, SELF_START, type Decision } from "./afk.ts";
import { prNumber } from "./cancel.ts";
import { approvedPlans, canonPath, planQuestions } from "./plan-approved.ts";
import { PlanLineError, planUnits } from "./plan-lines.ts";
import { prRow } from "../reconcilers/phases.ts";

export const MAX_UNITS = 3;
const RISK_LABEL = "Risky or can't be undone";

/** What the operator's pick was and what the plan gives, kept on the plan's question entry (`self_start`): the cards
 *  and the handoff read this, so a later edit of the plan file changes neither. */
export type Started = { line: string; direction: string; title: string; answer: string; gets: string; steps: string[] };
export type Ask = { project: string; squad: string; /** canonical path */ plan: string; text: string; line: string; direction: string };

const parse = (v: unknown): Row => { try { return (JSON.parse(String(v ?? "")) ?? {}) as Row; } catch { return {}; } };
const sentence = (t: string): string => (/[.?!]$/.test(t) ? t : `${t}.`);
/** `<squad>-<short>-plan.md` in a few words, for a title. */
const shortPlan = (d: Decision): string => String(d.question).replace(/^plan-/, "");

const rows = (s: Store, project: string): Decision[] =>
  s.db.query("SELECT * FROM afk_decisions WHERE project = ? AND kind = ? ORDER BY id").all(project, SELF_START) as Decision[];
/** The newest self-start of a plan in a squad, or null. */
export const selfStartOf = (s: Store, project: string, squad: string, plan: string): Decision | null =>
  rows(s, project).filter((d) => d.squad === squad && samePlan(String(d.plan), plan)).at(-1) ?? null;
export const isStopped = (d: Decision): boolean => d.verdict === "change" && d.settled_at == null;

/** Why this plan does not start by itself, or the operator's answer it starts on. `sq` is the squad's state (its
 *  autonomy, approved_plans and revoked_plans); `thinker` says the caller is this squad's own Thinker. */
export function selfStartProblem(s: Store, ask: Ask, sq: Row, thinker: boolean, at: number): { why: string } | { seq: number; started: Started } {
  const { project, squad, plan, text, direction } = ask, line = ask.line.replace(/\s+/g, " ").trim();
  const no = (why: string) => ({ why });
  if (limit(s, project, SELF_START_SETTING) !== "on") return no(`${SELF_START_SETTING} is off for ${project}`);
  if (!thinker) return no(`only the ${squad} Thinker starts its own plan`);
  if (sq.autonomy === "lfg") return no("the squad runs in lfg, which has its own rules");
  if (afkSpell(s, project, at)) return no("AFK is on, which has its own rules");
  if (!line) return no("the Thinker's line is empty");

  let units;
  try { units = planUnits(text); } catch (e) { if (e instanceof PlanLineError) return no(`the plan does not parse: ${e.message}`); throw e; }
  if (!units.length) return no("the plan has no unit lines");
  if (units.length > MAX_UNITS) return no(`the plan has ${units.length} units, more than ${MAX_UNITS}`);
  const hard = units.find((u) => u.tier === "hard"), person = units.find((u) => u.person);
  if (hard) return no(`${hard.id} is a hard unit`);
  if (person) return no(`${person.id} needs a person's approval to merge`);
  const plain = plainSection(text)?.lines ?? [], said = (label: string) => plain.find((l) => l.label === label)?.text ?? "";
  if (!/^[*_"'\s]*nothing\b/i.test(said(RISK_LABEL))) return no(`the plan's "${RISK_LABEL}" line does not begin with "nothing"`);

  // The first approval only: neither approved, taken back nor asked before.
  if (dirname(plan) !== canonPath(s.root, join(s.root, project, "squads"))) return no("the plan is not in this project's squads folder");
  if (hasRevisions(text)) return no(`the plan has a "## ${REVISIONS_HEADING}" section: it is not its first approval`);
  const revoked = (Array.isArray(sq.revoked_plans) ? sq.revoked_plans : []).map((r) => (r as Row)?.plan);
  if (existsSync(approvedCopyPath(plan)) || approvedPlans(s.root, sq.approved_plans, plan) || approvedPlans(s.root, revoked, plan) || selfStartOf(s, project, squad, plan))
    return no("the plan was approved before");
  const asked = s.db.query("SELECT id, json_extract(doc, '$.doc_path') AS doc_path FROM questions WHERE project = ? AND squad = ? AND id LIKE 'plan-%'").all(project, squad) as Row[];
  if (planQuestions(asked, squad, plan).length) return no("the operator was already asked to approve this plan");

  const q = direction ? latest(s, project, squad, direction) : null;
  if (!q) return no(`there is no answered question '${direction}' in this squad`);
  const doc = parse(q.doc);
  if (q.status !== "answered") return no(`the direction question '${direction}' is not answered`);
  if (!operatorVia(q.answered_via)) return no(`the operator did not answer '${direction}' on the board (it was closed via ${String(q.answered_via ?? "nothing")})`);
  if (doc.plan_approval === true || direction.startsWith("plan-") && String(doc.doc_path ?? "").endsWith("-plan.md")) return no(`'${direction}' is itself a plan approval`);
  if (doc.asker === "loop" || doc.asker === "sweep" || doc.source === "picker") return no(`'${direction}' is not a question about what to build`);
  if (rows(s, project).some((d) => d.direction_seq === Number(q.seq))) return no(`'${direction}' already started another plan`);
  return { seq: Number(q.seq), started: { line, direction, title: String(q.title || q.question || direction), answer: String(q.answer ?? ""),
    gets: said("What you get"), steps: units.map((u) => u.title) } };
}

/** The decision row of a plan that just started, in the transaction that answers its question via `self`. */
export function recordSelfStart(s: Store, d: { project: string; squad: string; question: string; seq: number; asker: string; plan: string; line: string; direction: string; direction_seq: number }, at: number): void {
  // `risk` is no AFK level, so nothing that counts AFK decisions by level takes it for one.
  const id = Number(s.db.run(`INSERT INTO afk_decisions (project, squad, question, seq, asker, risk, why, plan, decided_at, kind, direction_seq)
    VALUES (?, ?, ?, ?, ?, 'none', ?, ?, ?, ?, ?)`, [d.project, d.squad, d.question, d.seq, d.asker, d.line, d.plan, at, SELF_START, d.direction_seq]).lastInsertRowid);
  s.event("plan_self_started", { project: d.project, squad: d.squad, payload: { id, question: d.question, plan: d.plan, direction: d.direction } });
}

// ---------------------------------------------------------------- approving it again
/** The operator's own approval of a plan given at or after `since`, on the board or through an MCP client. */
function approvedSince(s: Store, d: Decision, since: number): boolean {
  const qs = s.db.query(`SELECT id, json_extract(doc, '$.doc_path') AS doc_path, answer, answered_via FROM questions
    WHERE project = ? AND squad = ? AND status = 'answered' AND id LIKE 'plan-%' AND seq > ? AND answered_at >= ?`).all(d.project, d.squad, d.seq ?? 0, since) as Row[];
  return planQuestions(qs, d.squad, planName(String(d.plan))).some((q) => operatorVia(q.answered_via) && String(q.answer ?? "").trim().toLowerCase() === "approved");
}

/** When the approval of a plan was last taken back (revoked_plans in the squad's state), 0 when it never was. */
function takenBackAt(s: Store, project: string, squad: string, plan: string): number {
  const sq = parse((s.db.query("SELECT doc FROM squads WHERE project = ? AND topic = ?").get(project, squad) as Row | null)?.doc);
  const at = (Array.isArray(sq.revoked_plans) ? sq.revoked_plans as Row[] : []).filter((r) => samePlan(String(r?.plan ?? ""), plan)).map((r) => Date.parse(String(r.at ?? "")) / 1000);
  return Math.max(0, ...at.filter(Number.isFinite));
}

/** Why a squad role may not record this plan as approved (approve-plan) or register it, or null. A stopped plan, one whose
 *  approval was taken back and one whose file is not the copy that started all need the operator's own approval on the board. */
export function reapproveProblem(s: Store, project: string, squad: string, plan: string): string | null {
  const d = selfStartOf(s, project, squad, plan);
  if (!d) return null;
  const ask = `ask the operator to approve it (ask-operator.sh ${d.question} … --doc ${plan}); only their answer on the board counts`;
  if (isStopped(d)) return approvedSince(s, d, Number(d.verdict_at)) ? null : `the operator stopped this plan, which had started by itself: ${ask}`;
  const back = takenBackAt(s, project, squad, plan);
  if (back >= d.decided_at) return approvedSince(s, d, back) ? null : `the plan started by itself and its approval was taken back: ${ask}`;
  const copy = approvedCopyPath(plan);
  if (existsSync(copy) && existsSync(plan) && readFileSync(copy, "utf8") === readFileSync(plan, "utf8")) return null;
  return approvedSince(s, d, d.decided_at) ? null : `the plan started by itself and its file changed since: ${ask}`;
}

/** The plan is approved again: the stop ends, in the write that approves it. */
export function endStop(s: Store, project: string, squad: string, plan: string, at: number): void {
  const d = selfStartOf(s, project, squad, plan);
  if (!d || !isStopped(d)) return;
  s.db.run("UPDATE afk_decisions SET settled_at = ? WHERE id = ?", [at, d.id]);
  s.event("plan_self_start_verdict", { project, squad, payload: { id: d.id, question: d.question, verdict: "approved again", by: OPERATOR } });
}

/** The stopped plans that still count as approved: their take-back failed or never ran. An approval by the operator ends
 *  the stop in the same write (endStop), so it is never among them. */
export const stoppedButApproved = (s: Store, project: string): { squad: string; plan: string }[] =>
  rows(s, project).filter(isStopped).flatMap((d) => {
    const sq = s.db.query("SELECT doc FROM squads WHERE project = ? AND topic = ? AND want IS NOT 'gone'").get(project, d.squad) as Row | null;
    const approved = parse(sq?.doc).approved_plans;
    return Array.isArray(approved) && approved.some((p) => samePlan(String(p), String(d.plan))) ? [{ squad: d.squad, plan: planName(String(d.plan)) }] : [];
  });

// ---------------------------------------------------------------- the cards
export const STARTED_CARD = "plan_self_started";
export const STOPPED_CARD = "plan_stopped";
export const OK = "OK";
export const STOP = "Stop it";
/** What the Lead reads when Stop it took the approval back. */
export const STOP_WHY = "the operator stopped this plan, which had started by itself. Its open PRs are held until they approve it again on the board or its units are cancelled";

// A row GitHub no longer lists as open (gone_at) holds nothing, as in phases.ts and lifecycle.ts.
const prState = (pr: Row | null | undefined): string => (pr?.state === "OPEN" && pr.gone_at != null ? "" : String(pr?.state ?? ""));

type PlanUnit = { slug: string; status: string; pr: number; prState: string; paused: boolean };
function unitsOf(s: Store, d: Decision): PlanUnit[] {
  const squad = s.db.query("SELECT topic, repo FROM squads WHERE project = ? AND topic = ?").get(d.project, d.squad) as Row | null;
  if (!squad) return [];
  return (s.db.query("SELECT slug, status, pr, plan FROM units WHERE project = ? AND squad = ? ORDER BY id").all(d.project, d.squad) as Row[])
    .filter((u) => u.plan && samePlan(String(u.plan), String(d.plan))).map((u) => {
      const slug = String(u.slug), pr = prNumber(u.pr);
      const waits = intents(s, { project: d.project, squad: d.squad, role: "builder", suffix: slug })
        .some((i) => i.source === "dependency" && (JSON.parse(String(i.prerequisites ?? "[]")) as Row[]).some((p) => p.kind === "plan" && samePlan(String(p.plan), String(d.plan))));
      return { slug, status: String(u.status ?? ""), pr, prState: pr ? prState(prRow(s, d.project, squad, slug, pr)) : "", paused: waits };
    });
}
const live = (u: PlanUnit): boolean => u.status !== "cancelled";
const merged = (u: PlanUnit): boolean => u.pr > 0 && u.prState === "MERGED";
/** The units whose open PR the stop holds. */
const held = (us: PlanUnit[]): PlanUnit[] => us.filter((u) => live(u) && u.pr > 0 && u.prState === "OPEN");

type Card = { card: string; stage: string; title: string; text: string; why: string; options: string[] };

/** The card a self-start shows now, or null when it asks and tells nothing. The stage is what the card says that can
 *  change: another stage is another card, and the old one is taken down (selfStartCardOver). */
export function cardOf(s: Store, d: Decision): Card | null {
  const us = unitsOf(s, d), name = shortPlan(d);
  if (d.verdict == null) {
    const st = startedOf(s, d), all = us.filter(live), done = all.length > 0 && all.every(merged);
    return {
      card: STARTED_CARD, stage: done ? "merged" : "working", title: `Started by itself: ${name}`,
      text: [done ? "Its work has merged." : `The squad ${d.squad} builds it now.`, `What you get: ${sentence(st.gets)}`,
        `Steps: ${st.steps.map((t, i) => `${i + 1}) ${t}`).join("; ")}.`, `Your pick: ${sentence(`"${st.title}": ${st.answer}`)}`, `The Thinker says: ${sentence(st.line)}`].join(" "),
      why: done ? `Nothing waits for you. "${STOP}" changes nothing that merged; it tells the Thinker, who can plan it back.`
        : `Nothing waits for you. "${STOP}" drops what has not started, pauses its Builders and holds its open PRs.`,
      options: [OK, STOP],
    };
  }
  if (!isStopped(d)) return null;
  const mine = us.filter(live), hold = held(us);
  // Its units were all cancelled: released, nothing is left to tell. With nothing held, OK takes the card away.
  if ((us.length > 0 && !mine.length) || (d.seen_at != null && !hold.length)) return null;
  const list = (xs: PlanUnit[], f: (u: PlanUnit) => string) => (xs.length ? xs.map(f).join(", ") : "none");
  const pr = (u: PlanUnit) => `#${u.pr} (${u.slug})`;
  const paused = mine.filter((u) => u.paused && !merged(u) && !hold.includes(u));
  // Every other live unit, so that each one is in exactly one list (a PR closed unmerged lands here).
  const rest = mine.filter((u) => !merged(u) && !hold.includes(u) && !paused.includes(u));
  const done = list(mine.filter(merged), pr), open = list(hold, pr), waits = list(paused, (u) => u.slug), idle = list(rest, (u) => u.slug);
  return {
    card: STOPPED_CARD, stage: `merged ${done}; held ${open}; paused ${waits}; not started ${idle}`, title: `Stopped: ${name}`,
    text: `You stopped this plan of ${d.squad}. Already merged: ${done}. Held open PRs: ${open}. Paused units: ${waits}. Not started: ${idle}. `
      + "To release them, approve the plan again when the Thinker asks, or have its units cancelled.",
    why: hold.length ? "It stays while a PR is held." : `No PR is held. "${OK}" takes this card away; the plan stays stopped.`,
    options: hold.length ? [] : [OK],
  };
}

function startedOf(s: Store, d: Decision): Started {
  const q = d.seq == null ? null : (s.db.query("SELECT doc FROM questions WHERE seq = ?").get(d.seq) as Row | null);
  const x = (parse(q?.doc).self_start ?? {}) as Partial<Started>;
  return { line: x.line ?? d.why, direction: x.direction ?? "", title: x.title ?? "", answer: x.answer ?? "", gets: x.gets ?? "", steps: x.steps ?? [] };
}

/** The project's cards that should be up now. */
export const selfStartCards = (s: Store, project: string): { d: Decision; card: Card }[] =>
  rows(s, project).flatMap((d) => { const card = cardOf(s, d); return card ? [{ d, card }] : []; });

export type SelfStartCard = { id: number; card: string; stage: string };
/** The card's plan from its stored fields, or null when it is another kind of card. */
export const selfStartCardOf = (doc: Row): SelfStartCard | null =>
  (doc?.kind === STARTED_CARD || doc?.kind === STOPPED_CARD) && typeof doc.self_start === "number" ? { id: doc.self_start, card: doc.kind, stage: String(doc.stage) } : null;

/** An open card of the project by its id, or null when it is no self-start card. */
export const openSelfStartCard = (s: Store, project: string, id: string): SelfStartCard | null =>
  selfStartCardOf(parse((s.db.query("SELECT doc FROM observed_alerts WHERE project = ? AND id = ?").get(project, id) as Row | null)?.doc));

const byId = (s: Store, project: string, id: number): Decision | null =>
  s.db.query("SELECT * FROM afk_decisions WHERE project = ? AND id = ?").get(project, id) as Decision | null;

/** Why the card no longer stands, or null while it does. */
export function selfStartCardOver(s: Store, project: string, c: SelfStartCard): string | null {
  const d = byId(s, project, c.id), now = d && isSelfStart(d) ? cardOf(s, d) : null;
  return !now ? "it was answered or released" : now.card === c.card && now.stage === c.stage ? null : "a newer card says how it stands";
}

/** Why this answer leaves the card up, or null. Only the card's own words count, so no other text is ever taken for OK. */
export function answerRefused(s: Store, project: string, c: SelfStartCard, said: string): string | null {
  const d = byId(s, project, c.id), word = said.trim().toLowerCase();
  if (!d || !isSelfStart(d)) return null;
  if (c.card === STOPPED_CARD) {
    if (isStopped(d) && held(unitsOf(s, d)).length) return "a PR of the stopped plan is still held";
    return ["", "dismiss", OK.toLowerCase()].includes(word) ? null : `answer ${OK}`;
  }
  return ["", "dismiss", OK.toLowerCase(), STOP.toLowerCase()].includes(word) ? null : `answer ${OK} or ${STOP}`;
}

/** Records the operator's answer to a card. `stop` names the plan whose approval the caller takes back; `refused` leaves the card up. Call it in a transaction. */
export function answerSelfStart(s: Store, project: string, c: SelfStartCard, said: string, at: number, by: string): { stop?: { squad: string; plan: string }; refused?: string } {
  const d = byId(s, project, c.id);
  if (!d || !isSelfStart(d)) return {};
  const refused = answerRefused(s, project, c, said);
  if (refused) return { refused };
  if (c.card === STOPPED_CARD) {
    s.db.run("UPDATE afk_decisions SET seen_at = COALESCE(seen_at, ?) WHERE id = ?", [at, d.id]);
    return {};
  }
  const stop = said.trim().toLowerCase() === STOP.toLowerCase();
  if (d.verdict == null || (stop && d.verdict === "keep")) {
    const verdict = stop ? "change" : "keep";
    s.db.run("UPDATE afk_decisions SET verdict = ?, verdict_text = ?, verdict_at = ?, verdict_by = ? WHERE id = ?", [verdict, stop ? STOP : null, at, by, d.id]);
    s.event("plan_self_start_verdict", { project, squad: d.squad, payload: { id: d.id, question: d.question, verdict: stop ? "stop" : "ok", by } });
    if (stop) tellThinker(s, d, by, at);
  }
  return stop && isStopped(byId(s, project, c.id)!) ? { stop: { squad: d.squad, plan: planName(String(d.plan)) } } : {};
}

function tellThinker(s: Store, d: Decision, by: string, at: number): void {
  const to = splitRole(d.asker || "thinker") ?? { role: "thinker", suffix: "" }, done = unitsOf(s, d).filter(merged).map((u) => `#${u.pr}`);
  sendMessage(s, {
    to: { project: d.project, squad: d.squad, ...to }, from: { project: d.project, squad: null, role: OPERATOR, suffix: "", member: null },
    subject: `Stopped: ${planName(String(d.plan))}`,
    body: `The operator stopped ${planName(String(d.plan))}, which started by itself. Its approval is taken back: queued Builders are dropped, `
      + "running ones are paused with their work kept, and its open PRs are held.\n"
      + (done.length ? `Already merged, and it stays merged: ${done.join(", ")}. If the operator wants it back out, plan that change.\n` : "")
      + "Only two things release it: the operator approves the plan again on the board (revise it with a new revision note if they want something else, then ask), "
      + "or its units are cancelled. Do not start it by itself again.",
    kind: "message", key: `self-start-stop:${d.id}`, via: by,
  }, at);
}
