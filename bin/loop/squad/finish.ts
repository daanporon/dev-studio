// finish.ts — the finish record (orca-backend-alternatives U3, migration 0052): one `finishes` row each
// time a worker ends its work. `ds finish` (a Tester's or Researcher's verdict) and finish-unit.sh (a
// Builder's PR, --no-pr or --failed end) write it before worker_done; it is the backend-neutral signal
// that will replace worker_done. The loop reads nothing here yet. A row is keyed by its writer's
// idempotency key, so a replayed or re-run finish writes no second row.
import { createHash } from "node:crypto";
import { now, type Row, type Store } from "../core/store.ts";
import { redact } from "../core/redact.ts";
import { onSide } from "./backend.ts";
import { leadAndThinkers, roleName, sendMessage, splitRole } from "../messages/messages.ts";

export const OUTCOMES = ["ok", "failed", "no-pr", "verdict"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const isOutcome = (v: string): v is Outcome => (OUTCOMES as readonly string[]).includes(v);

export type Member = { project: string; squad: string; role: string; suffix: string };
// genChecked (review-and-clean-feedback U5, KTD6): `gen` was the member's current generation when the finish's
// request was written (finish-unit.sh checks it there), so a replay after the loop restarted the member records it.
export type Finish = { member: Member; unit: string | null; outcome: Outcome; body: string; gen?: string | null; wt?: string | null; key?: string; genChecked?: boolean };

/** `<project>/<squad>/<role[-suffix]>` (the DS_MEMBER shape) → its parts; null when it is not one. */
export function parseMember(m: string): Member | null {
  const parts = m.split("/");
  if (parts.length !== 3 || !parts[0] || !parts[1]) return null;
  const r = splitRole(parts[2]);
  return r ? { project: parts[0], squad: parts[1], ...r } : null;
}
export const memberName = (m: Member): string => `${m.project}/${m.squad}/${roleName(m.role, m.suffix)}`;

/** The default key: the same member, unit, generation, outcome and text is the same finish. */
export function finishKey(f: Finish): string {
  const h = createHash("sha1");
  for (const p of [f.unit ?? "-", f.gen ?? "", f.outcome, f.body]) h.update(p + "\0");
  return `finish:${memberName(f.member)}:${h.digest("hex").slice(0, 12)}`;
}

/** side-loop-host U7 (KTD12): the member's current generation when a finish carrying `gen` is not it, else null.
 *  A member with no generation on its row (a start Orca typed itself) and a finish with none are not checked. */
export function staleGen(s: Store, f: Pick<Finish, "member" | "gen">): string | null {
  if (!f.gen) return null;
  const m = s.db.query("SELECT gen FROM members WHERE project = ? AND squad = ? AND role = ? AND COALESCE(suffix, '') = ? AND COALESCE(status, '') != 'gone' ORDER BY id DESC")
    .get(f.member.project, f.member.squad, f.member.role, f.member.suffix) as Row | null;
  return m?.gen && String(m.gen) !== f.gen ? String(m.gen) : null;
}

/** The refusal for a finish whose generation is not its member's current one. */
export const replacedError = (f: Pick<Finish, "member" | "gen">): string =>
  `you were replaced (generation ${f.gen} is not ${memberName(f.member)}'s current one)`;

/** Whether the member's newest row puts it on a side host, where it is on no Orca Run whatever its squad is. */
export function onSideHost(s: Store, m: Member): boolean {
  const row = s.db.query("SELECT host FROM members WHERE project = ? AND squad = ? AND role = ? AND COALESCE(suffix, '') = ? ORDER BY id DESC")
    .get(m.project, m.squad, m.role, m.suffix) as Row | null;
  return onSide(row?.host);
}

/** A verdict from a worker with no Orca Run reaches no one by itself (one on a Run sends it as `worker_done` mail):
 *  a message row each to the Lead and every Thinker the squad still has. */
function tellVerdict(s: Store, f: Finish, key: string, at: number): void {
  const { project, squad, role, suffix } = f.member;
  if (s.get("squads", { project, topic: squad })?.run_id && !onSideHost(s, f.member)) return;
  const from = { project, squad, role, suffix, member: f.wt ?? null };
  const subject = `verdict from ${roleName(role, suffix)}${f.unit ? ` on ${f.unit}` : ""}`;
  for (const to of leadAndThinkers(s, project, squad))
    sendMessage(s, { to: { project, squad, ...to }, from, subject, body: f.body, key: `verdict:${key}:${roleName(to.role, to.suffix)}` }, at);
}

/** Write one finish row (and a `finish_recorded` event; a verdict also tells the Lead and Thinker); the same key again returns the row it wrote, created false.
 *  A finish from a replaced generation throws ("you were replaced") and writes nothing, unless its generation
 *  was checked when its request was written (genChecked). */
export function recordFinish(s: Store, f: Finish, at = now()): { created: boolean; row: Row } {
  if (!isOutcome(f.outcome)) throw new Error(`finish: outcome is one of ${OUTCOMES.join(", ")}, not '${f.outcome}'`);
  if (!f.body.trim()) throw new Error("finish: the body is empty");
  if (!f.genChecked && staleGen(s, f)) throw new Error(`finish: ${replacedError(f)}; no finish recorded`);
  const key = f.key ?? finishKey(f);
  const had = s.get("finishes", { key });
  if (had) return { created: false, row: had };
  const member = memberName(f.member), unit = f.unit || null, gen = f.gen || null;
  // One transaction: the loop closes a Tester once its row is there, so the message must be there with it.
  s.tx(() => {
    s.fact("finish_recorded", [{ table: "finishes", key: { key }, set: {
      project: f.member.project, squad: f.member.squad, member, wt: f.wt ?? null, unit, gen, outcome: f.outcome, body: redact(f.body), at,
    } }], { project: f.member.project, squad: f.member.squad, unit: unit ?? undefined, member: f.wt ?? undefined,
      payload: { key, member, outcome: f.outcome, ...(unit ? { unit } : {}), ...(gen ? { gen } : {}) } });
    if (f.outcome === "verdict") tellVerdict(s, f, key, at);
  });
  return { created: true, row: s.get("finishes", { key }) as Row };
}

/** The finish rows, newest first, narrowed by project, squad or member. */
export function listFinishes(s: Store, o: { project?: string; squad?: string; member?: string; limit?: number } = {}): Row[] {
  const where: string[] = [], args: (string | number)[] = [];
  if (o.project) { where.push("project = ?"); args.push(o.project); }
  if (o.squad) { where.push("squad = ?"); args.push(o.squad); }
  if (o.member) { where.push("member = ?"); args.push(o.member); }
  args.push(o.limit ?? 50);
  return s.db.query(`SELECT * FROM finishes${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`).all(...args) as Row[];
}

/** One line per row for `ds finish list`. */
export function finishLine(r: Row): string {
  const when = new Date(Number(r.at) * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  const body = String(r.body).split("\n")[0].slice(0, 100);
  return `#${r.id}  ${when}  ${r.member}  ${r.unit ?? "-"}  ${r.outcome}  gen=${r.gen ?? "-"}  ${body}`;
}
