// squad/approval.ts — feedback-fixes-plan U1: a unit whose PR the loop merges only after a person approved
// the PR's head.
//
// The mark is `merge_approval: { why, by?, at? }` on the unit (the units row's doc), set by the plan line's
// `Merge: person` (register-plan) or by `squad-state.sh set-unit-approval <slug> --why <text>`. No role command
// removes it, and a register-plan re-run never clears it. The release, for one head of the PR:
//   github  a reviewer's latest review is APPROVED, its author is a person (`__typename` User), not the PR's author,
//           with write access (authorAssociation OWNER, MEMBER or COLLABORATOR), given on the PR's current head
//   board   the operator's Approve on the loop's PR question (fulfil/answer.ts; a board or MCP answer only)
// It is kept in episode `lifecycle:approval` (subject `<topic>/<slug>`, key the head, result `{by, how, at}`), and
// carries to a new head only across the loop's own base update (`pr_branch_updated`, the way finish-gate.ts carries
// a finish). Any other push asks again: the person never saw that code.
import type { Row, Store } from "../core/store.ts";
import { baseUpdated } from "./finish-gate.ts";
import { APPROVAL_GATE, headOf } from "./pr-ready.ts";

export { APPROVAL_GATE };                             // the gate's name on the loop's PR question (pr-ready.ts)
export const APPROVE = "Approve";                     // the question's choice that releases it
export const APPROVAL_HOLD = "approval hold";         // fulfil/merge.ts stale(): the merge waits on the release
export const APPROVAL_EP = "lifecycle:approval";
export type Mark = { why: string; by?: string; at?: string };
export type Release = { head: string; by: string; how: string; at: number };

/** The mark on a unit (state-file unit or parsed doc), or null. */
export function approvalOf(u: Row | null | undefined): Mark | null {
  const m = u?.merge_approval as Row | undefined;
  return m && typeof m === "object" && typeof m.why === "string" ? (m as Mark) : null;
}

/** The mark on a units row (its JSON doc). A torn doc reads as no mark, as a running hold does (running-hold.ts). */
export function rowMark(row: Row | null | undefined): Mark | null {
  if (!row) return null;
  try { return approvalOf(JSON.parse(String(row.doc ?? "{}")) as Row); } catch { return null; }
}
export const unitMark = (store: Store, project: string, topic: string, slug: string): Mark | null =>
  rowMark(store.get("units", { project, squad: topic, slug }));

const WRITE = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
// Only these states say what a reviewer thinks now; a later COMMENTED review leaves an approval standing.
const VERDICTS = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

/** The login of a person whose latest review approves the PR's current head (KTD2 a), or null. */
export function githubApprover(pr: Row): string | null {
  let doc: Row;
  try { doc = JSON.parse(String(pr.doc ?? "{}")) as Row; } catch { return null; }
  const head = String(doc.headRefOid ?? ""), author = String((doc.author as Row | undefined)?.login ?? "");
  // Without the head or the PR's author the reviews cannot be judged: no release.
  if (!head || !author) return null;
  const latest = new Map<string, Row>();
  for (const r of ((doc.reviews as Row | undefined)?.nodes ?? []) as Row[]) {
    const login = String((r?.author as Row | undefined)?.login ?? "");
    if (login && VERDICTS.has(String(r.state))) latest.set(login, r);
  }
  for (const [login, r] of latest) {
    const a = r.author as Row;
    if (r.state === "APPROVED" && a.__typename === "User" && login !== author && WRITE.has(String(r.authorAssociation ?? ""))
      && String((r.commit as Row | undefined)?.oid ?? "") === head) return login;
  }
  return null;
}

/** Record a release of `head`. */
export function recordRelease(store: Store, project: string, topic: string, slug: string, head: string, by: string, how: string, at: number): void {
  store.upsert("episodes", { project, subject: `${topic}/${slug}`, kind: APPROVAL_EP },
    { squad: topic, episode_key: head, state: "released", result: JSON.stringify({ by, how, at }), source: "loop", started_at: at, observed_at: at, ended_at: null });
  store.event("merge_approved", { project, squad: topic, unit: slug, payload: { head, by, how } });
}

/** The release that covers the PR's current head, or null. A GitHub approval seen on the head is recorded. */
export function releaseOf(store: Store, project: string, topic: string, slug: string, pr: Row, at: number): Release | null {
  const head = headOf(pr);
  if (!head) return null;
  const k = { project, subject: `${topic}/${slug}`, kind: APPROVAL_EP }, ep = store.get("episodes", k);
  const was = String(ep?.episode_key ?? "");
  let rec: { by?: unknown; how?: unknown; at?: unknown } = {};
  try { rec = JSON.parse(String(ep?.result ?? "{}")) ?? {}; } catch { /* a torn result is no release */ }
  const of = (): Release | null => (rec.by && rec.how ? { head, by: String(rec.by), how: String(rec.how), at: Number(rec.at ?? 0) } : null);
  if (ep && was === head) return of();
  const gh = githubApprover(pr);
  if (gh) { recordRelease(store, project, topic, slug, head, gh, "github", at); return { head, by: gh, how: "github", at }; }
  if (ep && was && pr.pr != null && of() && baseUpdated(store, project, Number(pr.pr), was)) {
    store.upsert("episodes", k, { episode_key: head, observed_at: at });
    return of();
  }
  return null;
}
