// fulfil/afk-review.ts — kind `afk-review`: the board's Change (or Seen) on a question a Thinker decided while the
// operator was away, the same writes as `ds afk keep|change` (bin/loop/squad/afk.ts). A refused verdict (no such
// decision, a question decided again since the
// operator read it, a Keep after a Change, a Change with no text) fails the request with the reason.
import { failRequest, finishRequest, requestActions, type Exec, type Fulfiller } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { payloadOf } from "../core/kinds.ts";
import { AfkError, afkChange, afkKeep, afkSeen } from "../squad/afk.ts";

const afkReviewFulfiller: Fulfiller = {
  name: "afk-review",
  scope: "host",
  kinds: ["afk-review"],
  run: (ctx) => requestActions(ctx, ["afk-review"]),
  async exec(a: Action, x: Exec) {
    const p = payloadOf<"afk-review">(a);
    const row = x.store.get("requests", { id: Number(p.request) });
    if (!row) return { dropped: "no such request" };
    if (row.done_at != null) return { done: true, result: "already done" };
    return x.store.tx(() => {
      const by = p.by || "board", at = x.now;
      try {
        if (p.verdict === "seen") afkSeen(x.store, a.project, p.row, at);
        else if (p.verdict === "keep") afkKeep(x.store, a.project, p.squad, p.id, by, at, p.row);
        else afkChange(x.store, a.project, p.squad, p.id, p.text ?? "", by, at, p.row);
      } catch (e) {
        if (!(e instanceof AfkError)) throw e;
        failRequest(a, x, e.message);
        return { done: true as const, result: `failed: ${e.message}` };
      }
      finishRequest(x.store, a, { ok: true }, at);
      return { done: true as const, result: p.verdict };
    });
  },
  giveUp: failRequest,
};
export default afkReviewFulfiller;
