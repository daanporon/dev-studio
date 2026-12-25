// approvals-fixture.ts — the review part of a full PR node (observers/github.ts full()) for a PR whose base asks for
// `need` approving reviews: `have` are in, and `asked` were asked for one. Without `decision` GitHub still waits for reviews.
import type { Row } from "../../bin/loop/core/store.ts";

export function reviewsDoc(have: number, need = 3, { asked = [] as (string | null)[], decision = "REVIEW_REQUIRED" } = {}): Row {
  return {
    reviewDecision: decision,
    baseRef: { rules: { nodes: [{ type: "PULL_REQUEST", parameters: { requiredApprovingReviewCount: need } }] }, refUpdateRule: null },
    latestOpinionatedReviews: { nodes: Array.from({ length: have }, (_, i) => ({ state: "APPROVED", author: { login: `reviewer-${i}` } })) },
    reviewRequests: { nodes: asked.map((login) => ({ requestedReviewer: login ? { __typename: "User", login } : null })) },
  };
}
