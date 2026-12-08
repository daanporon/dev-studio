// fulfil/account-reset-skip.ts — kind `account-reset-skip` (expiring-reset-auto-use): the board's Skip /
// Auto-use again toggle on one free reset grant (POST /api/account-reset-skip). It sets or clears the skip the
// loop's auto-use reads (capacity/reset-expiry.ts). A skip of a grant the account no longer reports fails: with
// no use-by to end it, it would also skip a later grant under the same id.
import { failRequest, finishRequest, requestActions, type Fulfiller } from "../core/actuator.ts";
import { payloadOf } from "../core/kinds.ts";
import { reportedGrants, setSkip } from "../capacity/reset-expiry.ts";

const accountResetSkip: Fulfiller = {
  name: "account-reset-skip",
  scope: "host",
  kinds: ["account-reset-skip"],
  run: (ctx) => requestActions(ctx, ["account-reset-skip"]),
  exec(a, x) {
    const p = payloadOf<"account-reset-skip">(a);
    return x.store.tx(() => {
      if (p.skip && !reportedGrants(x.store).some((g) => g.agent === p.agent && g.account === p.account && g.grant.id === p.grant)) {
        const why = `${p.agent}:${p.account} has no grant ${p.grant}`;
        failRequest(a, x, why);
        return { done: true as const, result: `failed: ${why}` };
      }
      setSkip(x.store, p.agent, p.account, p.grant, p.skip, x.now);
      finishRequest(x.store, a, { ok: true, skip: p.skip }, x.now);
      return { done: true as const, result: p.skip ? "skipped" : "auto-use again" };
    });
  },
};

export default accountResetSkip;
