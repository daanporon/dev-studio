// thread-rulings.ts — review-thread-gate-routing U2: the rulings a squad's Thinker gives on the review threads
// its Builder answered, kept as rounds in `thread_rulings` (migration 0073). One round is one routing of one
// thread for one answer; the loop opens it as `routed`, and `rule` records the Thinker's ruling on it. Nothing
// here talks to GitHub: the thread is judged from the observed PR row.
import { now, type Row, type Store } from "../core/store.ts";
import { redact } from "../core/redact.ts";
import { whoAmI, memberLabel } from "../core/whoami.ts";
import { identitySources, roleName, senderAt, type Sender } from "../messages/messages.ts";
import { appendJournal, journalFile } from "../../commands/journal-ts.ts";
import { caller } from "./exposed.ts";
import { prNumber } from "./cancel.ts";
import { headOf } from "./pr-ready.ts";

export const RULINGS = ["agree", "reject", "operator"] as const;
export type Ruling = (typeof RULINGS)[number];
export const RECOMMENDS = ["agree", "reject"] as const;
export type Ruled = { ok: true; round: Row; journaled: boolean } | { ok: false; why: string };
export type RuleInput = { pr: number; thread: string; ruling: Ruling; why: string; recommend?: string | null; project?: string | null };

/** The rounds, oldest first; narrowed to a project and a PR number when given. */
export function rounds(s: Store, f: { project?: string | null; pr?: number | null } = {}): Row[] {
  const where: string[] = [], args: (string | number)[] = [];
  if (f.project) { where.push("project = ?"); args.push(f.project); }
  if (f.pr != null) { where.push("pr = ?"); args.push(f.pr); }
  return s.db.query(`SELECT * FROM thread_rulings${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY project, repo, pr, thread, round`).all(...args) as Row[];
}

/** The caller as the squad's live Thinker, or why not. Every identity source that is set must name that one member. */
export function thinkerAt(s: Store, top: string | null, env: Record<string, string | undefined> = process.env): (Sender & { project: string; squad: string; member: string }) | { error: string } {
  const who = senderAt(s, top, env);
  const { project, squad, member } = who;
  if (who.role !== "thinker" || !project || !squad || !member) return { error: `only a squad's Thinker gives this ruling; this is ${who.role === "unknown" ? "no squad member" : `the ${roleName(who.role, who.suffix)}`}` };
  for (const src of identitySources(s, top, env)) {
    const hit = src.tries.map((t) => caller(s, t, {})).find((c) => !("error" in c));
    if (!hit || "error" in hit || hit.owner_wt !== member) return { error: `${src.name} does not name the Thinker of ${project}/${squad}` };
  }
  const m = s.db.query("SELECT status, want FROM members WHERE project = ? AND squad = ? AND wt = ? AND role = 'thinker'").get(project, squad, member) as Row | null;
  const sq = s.get("squads", { project, topic: squad });
  const ended = ["gone", "closed", "archived", "suspended"];
  if (!m || ["gone", "closed", "suspended"].includes(String(m.status ?? "")) || ["gone", "stopped"].includes(String(m.want ?? ""))
    || !sq || ended.includes(String(sq.status ?? "")) || ["gone", "suspended"].includes(String(sq.want ?? "")))
    return { error: `${project}/${squad} has no live Thinker here (the member or its squad is closed or suspended)` };
  return { ...who, project, squad, member };
}

/** A unit PR's observed row, as the lifecycle finds it: by the squad's repo (`nwo`, "" when unknown), else the unit's own ref. */
export function prRow(s: Store, project: string, squad: string, slug: string, pr: number): { row: Row | null; nwo: string } {
  const sq = s.get("squads", { project, topic: squad });
  const nwo = sq?.repo ? String(s.get("config", { project, file: "github", key: `repo:${sq.repo}` })?.value ?? "") : "";
  const row = (nwo ? s.get("observed_prs", { project, ref: `${nwo}#${pr}` }) : null)
    ?? (s.db.query("SELECT * FROM observed_prs WHERE project = ? AND ref = ? AND pr = ?").get(project, `${squad}/${slug}`, pr) as Row | null);
  return { row, nwo };
}

// The squad's unit PR row for a number.
function unitPr(s: Store, project: string, squad: string, pr: number): { unit: string; repo: string; row: Row } | { error: string } {
  const unit = (s.db.query("SELECT slug, pr FROM units WHERE project = ? AND squad = ? AND pr IS NOT NULL ORDER BY id DESC").all(project, squad) as Row[])
    .find((u) => prNumber(u.pr) === pr);
  if (!unit) return { error: `#${pr} is no unit PR of squad ${squad}` };
  const { row, nwo } = prRow(s, project, squad, String(unit.slug), pr);
  const repo = String(row?.repo || nwo);
  if (!row || !repo) return { error: `the loop has not read PR #${pr} yet` };
  if (row.gone_at != null || ["MERGED", "CLOSED"].includes(String(row.state ?? ""))) return { error: `PR #${pr} is not open` };
  return { unit: String(unit.slug), repo, row };
}

// The thread as the observer's stored doc keeps it (id, last, human, answer; observers/github.ts storedDoc).
function threadOf(row: Row, id: string): Row | null {
  try {
    const nodes = (JSON.parse(String(row.doc ?? "{}")) as { reviewThreads?: { nodes?: unknown } }).reviewThreads?.nodes;
    return (Array.isArray(nodes) ? (nodes as Row[]).find((n) => n?.id === id) : null) ?? null;
  } catch { return null; }
}

/** Record the caller's ruling on a routed thread. A refusal writes nothing. A second ruling replaces the first
 *  while the round is still `ruled`; from `resolving` on the loop owns it. */
export function rule(s: Store, top: string | null, input: RuleInput, env: Record<string, string | undefined> = process.env, at = now()): Ruled {
  const no = (why: string): Ruled => ({ ok: false, why });
  const why = redact(input.why.trim());
  if (!why) return no("the why is empty");
  const recommend = input.recommend || null;
  if (input.ruling === "operator" && !recommend) return no("an operator ruling needs --recommend agree|reject");
  if (input.ruling !== "operator" && recommend) return no("--recommend goes with an operator ruling only");
  if (recommend && !(RECOMMENDS as readonly string[]).includes(recommend)) return no(`--recommend is agree or reject, not '${recommend}'`);
  const who = thinkerAt(s, top, env);
  if ("error" in who) return no(who.error);
  const { project, squad, member } = who;
  if (input.project && input.project !== project) return no(`this Thinker is in project ${project}, not ${input.project}`);
  // One immediate transaction, so the loop cannot move the round between the checks and the write.
  const done = s.tx((): Ruled => {
    const pr = unitPr(s, project, squad, input.pr);
    if ("error" in pr) return no(pr.error);
    const t = threadOf(pr.row, input.thread);
    if (!t) return no(`PR #${input.pr} has no review thread '${input.thread}'`);
    if (t.isResolved === true) return no("the thread is already resolved");
    const answer = t.answer as Row | undefined;
    if (!answer) return no("the thread is not answered: the Builder has not replied to its newest comment");
    const all = s.db.query("SELECT * FROM thread_rulings WHERE project = ? AND repo = ? AND pr = ? AND thread = ? ORDER BY round DESC")
      .all(project, pr.repo, input.pr, input.thread) as Row[];
    if (t.human !== false || all.some((r) => r.state === "void" && r.error === "human")) return no("a person opened or wrote in the thread: only the operator settles it");
    if (t.ours === "hold" && input.ruling === "reject")
      return no("the thread is a hold until a review passed, so it takes no reject: rule agree once that review passed on the PR's head, or leave it unruled");
    const r = all[0];
    if (!r || r.squad !== squad) return no("the thread is not routed to this squad's Thinker");
    if (r.state !== "routed" && r.state !== "ruled") return no(`round ${r.round} of the thread is ${r.state}: it takes no ruling`);
    if ((r.answer_url ?? null) !== (answer.url ?? null) || (r.last_url ?? null) !== (t.last ?? null))
      return no("the thread changed since it was routed: wait for the loop to route it again");
    const head = headOf(pr.row);
    if (!head) return no(`the loop has no head commit for PR #${input.pr} yet`);
    const label = memberLabel({ project, squad, role: who.role, suffix: who.suffix });
    s.fact("thread_ruled", [{ table: "thread_rulings", key: { id: r.id }, set: {
      state: "ruled", ruling: input.ruling, recommend, why, head, member: label, handle: whoAmI(env).handle, ruled_at: at,
    } }], { project, squad, unit: pr.unit, member, payload: { id: Number(r.id), repo: pr.repo, pr: input.pr, thread: input.thread, round: Number(r.round),
      ruling: input.ruling, ...(recommend ? { recommend } : {}), why, head, ...(r.ruling ? { replaced: String(r.ruling) } : {}) } });
    return { ok: true, round: s.get("thread_rulings", { id: r.id })!, journaled: false };
  });
  if (!done.ok) return done;
  // KTD10: the ruling stands even when its journal line cannot be written; the caller is told.
  const file = journalFile(s.root, project, squad, roleName(who.role, who.suffix));
  try {
    appendJournal(file, "decision", `thread ${done.round.repo}#${input.pr} ${input.thread.slice(-8)}: ${input.ruling}${recommend ? ` (recommends ${recommend})` : ""}`, why);
    return { ...done, journaled: true };
  } catch { return done; }
}
