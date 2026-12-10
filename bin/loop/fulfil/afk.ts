// fulfil/afk.ts — kind `afk`: the board's AFK switch, the same writes as `ds afk` (bin/loop/squad/afk.ts).
// A refused switch (a past date, an unknown project) fails the request with the reason.
import { failRequest, finishRequest, requestActions, type Exec, type Fulfiller } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { payloadOf } from "../core/kinds.ts";
import { AfkError, afkOff, afkOn, afkUntil } from "../squad/afk.ts";

const afkFulfiller: Fulfiller = {
  name: "afk",
  scope: "host",
  kinds: ["afk"],
  run: (ctx) => requestActions(ctx, ["afk"]),
  async exec(a: Action, x: Exec) {
    const p = payloadOf<"afk">(a);
    const row = x.store.get("requests", { id: Number(p.request) });
    if (!row) return { dropped: "no such request" };
    if (row.done_at != null) return { done: true, result: "already done" };
    return x.store.tx(() => {
      const by = p.by || "board", at = x.now;
      try {
        if (p.on) afkOn(x.store, a.project, { until: afkUntil(x.store, a.project, { for: p.for, until: p.until }, at), note: p.note, by }, at);
        else afkOff(x.store, a.project, by, at);
      } catch (e) {
        if (!(e instanceof AfkError)) throw e;
        failRequest(a, x, e.message);
        return { done: true as const, result: `failed: ${e.message}` };
      }
      finishRequest(x.store, a, { ok: true }, at);
      return { done: true as const, result: p.on ? "on" : "off" };
    });
  },
  giveUp: failRequest,
};
export default afkFulfiller;
