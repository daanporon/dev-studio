// reset-expiry.ts — uses a free limit reset before it expires (expiring-reset-auto-use). Each tick, every
// reported grant inside its window (capacity/reset-expiry.ts) that the Use button's rules allow and that is
// not skipped gets one `account-reset` request, `requested_by: loop` and no project, so no pause holds it,
// nor does a Use press that a paused project is holding (the loop's request has its own key).
// fulfil/account-reset.ts stays the only caller of the backend's redeem verb. A grant whose last use
// finished under an hour ago waits: a `nothing_to_reset` or `failed` try is repeated hourly, and a grant read
// before the accounts refresh caught up is not claimed twice. A request that ended `skipped` made no try, so
// **Auto-use again** is not held by it.
import { autoUseH, canUse, due, reportedGrants, skipped } from "../capacity/reset-expiry.ts";
import type { Reconciler, TickCtx } from "../core/plugins.ts";

const RETRY_S = 3600;

export function resetExpiry(ctx: TickCtx): void {
  const { store, now } = ctx;
  const hours = autoUseH(store);
  if (hours <= 0) return;
  for (const { agent, account, grant } of reportedGrants(store)) {
    if (!due(grant, hours, now) || skipped(store, agent, account, grant.id, now)) continue;
    // One transaction: a board press cannot file its own use between the check and the request.
    store.tx(() => {
      if (canUse(store, agent, account, grant.id, { pastHeld: true }) != null) return;
      const recent = store.db.query("SELECT 1 FROM requests WHERE kind = 'account-reset' AND done_at > ? AND json_extract(payload, '$.agent') = ? AND json_extract(payload, '$.account') = ? AND json_extract(payload, '$.grant') = ? AND json_extract(result, '$.outcome') IS NOT 'skipped'")
        .get(now - RETRY_S, agent, account, grant.id);
      if (recent) return;
      const key = crypto.randomUUID();
      store.requestAny("account-reset", { agent, account, grant: grant.id, key }, { by: "loop", key });
      store.event("reset_auto_use", { payload: { agent, account, grant: grant.id, use_by: grant.use_by } });
    });
  }
}

export default { name: "reset-expiry", scope: "host", run: resetExpiry } satisfies Reconciler;
