// approvals-wait.ts — does GitHub hold a merge-ready PR for approving reviews? One rule for the loop (the merge-ready
// reconciler, the merge itself, the merge cards) and the board, read from the full PR node the observer keeps in
// `observed_prs.doc` (observers/github.ts full()). The verdict stays ready: nothing on the PR is left for its Builder.
// No imports, so the board and the observer side can both read it.

// `have` counts the approvals GitHub counts (people with write access, the latest review of each); `asked` names who
// a review was asked from and is still owed.
export type ApprovalsWait = { need: number; have: number; asked: string[] };

const nodesOf = (v: any): any[] => (Array.isArray(v?.nodes) ? v.nodes.filter((x: any) => x && typeof x === "object") : []);
// A team is not named: its fields need a token scope (read:org) that not every host has, and GitHub gives null for a
// team the token cannot see.
const reviewer = (r: any): string => String(r?.login ?? "") || "a team";

// null when the PR waits for no review, or when the number it needs is unknown (no rule read, a row without the data).
// `doc` is a row's doc, as text or parsed. With several rules the highest number counts, as GitHub applies them all.
// A text without the word is not parsed: the loop asks this of every open PR on every tick.
export function approvalsWait(doc: unknown): ApprovalsWait | null {
  let pr: any = doc;
  if (typeof doc === "string") { if (!doc.includes("REVIEW_REQUIRED")) return null; try { pr = JSON.parse(doc); } catch { return null; } }
  if (pr?.reviewDecision !== "REVIEW_REQUIRED") return null;
  const needs = [...nodesOf(pr.baseRef?.rules).filter((r) => r.type === "PULL_REQUEST").map((r) => r.parameters?.requiredApprovingReviewCount),
    pr.baseRef?.refUpdateRule?.requiredApprovingReviewCount].filter((n): n is number => typeof n === "number");
  if (!needs.length || !Array.isArray(pr.latestOpinionatedReviews?.nodes)) return null;
  return { need: Math.max(...needs), have: nodesOf(pr.latestOpinionatedReviews).filter((r) => r.state === "APPROVED").length,
    asked: [...new Set(nodesOf(pr.reviewRequests).map((r) => reviewer(r.requestedReviewer)))] };
}

// What it waits for: "approvals (0 of 3)"; once enough are in, GitHub still wants one the count does not say (a code
// owner's, or one of the last push), so no count.
export const approvalsFor = (w: ApprovalsWait): string => (w.have < w.need ? `approvals (${w.have} of ${w.need})` : "a required review");
export const askedText = (w: ApprovalsWait): string => (w.asked.length
  ? `asked: ${w.asked.slice(0, 3).join(", ")}${w.asked.length > 3 ? `, +${w.asked.length - 3}` : ""}` : "no reviewer asked");
// The same as a sentence at the end of a merge card's text; "" when nothing is missing.
export const approvalsLacking = (w: ApprovalsWait | null): string => (w ? ` GitHub also waits for ${approvalsFor(w)}, ${askedText(w)}.` : "");
export const approvalsNote = (w: ApprovalsWait): string => `waits for ${approvalsFor(w)} · ${askedText(w)}`;
