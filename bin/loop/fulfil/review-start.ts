// fulfil/review-start.ts — kind `review-start` (self-review plan U3): a hand start from `ds review start`
// or the board's button. squad/self-review.ts decides and files the `squad-start`; a round that appeared
// since the request was filed fails it with the reason and records one `review_start_refused`.
import { failRequest, finishRequest, requestActions, type Exec, type Fulfiller } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { payloadOf } from "../core/kinds.ts";
import { reviewStart } from "../squad/self-review.ts";

const reviewStartFulfiller: Fulfiller = {
  name: "review-start",
  scope: "host",
  kinds: ["review-start"],
  run: (ctx) => requestActions(ctx, ["review-start"]),
  async exec(a: Action, x: Exec) {
    const p = payloadOf<"review-start">(a), id = Number(p.request);
    const row = x.store.get("requests", { id });
    if (!row) return { dropped: "no such request" };
    if (row.done_at != null) return { done: true, result: "already done" };
    // One transaction: the squad-start and this request's end, so a replay never files two.
    return x.store.tx(() => {
      const by = p.by || "cli";
      const out = reviewStart(x.store, a.project, by, x.now);
      if (!out.ok) {
        x.store.event("review_start_refused", { project: a.project, payload: { id, reason: out.why, by } });
        failRequest(a, x, out.why);
        return { done: true as const, result: `failed: ${out.why}` };
      }
      finishRequest(x.store, a, { ok: true, topic: out.topic, squad_start: out.request }, x.now);
      return { done: true as const, result: out.topic };
    });
  },
  giveUp: failRequest,
};
export default reviewStartFulfiller;
