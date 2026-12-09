// fulfil/account-reset-cancel.ts — kind `account-reset-cancel` (board says why a free reset press waits, and
// Cancel stops it): the Cancel button on an account's open `account-reset` press (POST /api/account-reset-cancel).
// A press that waits (its action episode is not running: a transient refusal keeps it pending) is finished as
// `{ok: false, outcome: "cancelled"}`, `account_reset_used` is logged with outcome `cancelled` and `by`, its
// episode ends and its refusal rows go, so fulfil/account-reset.ts never makes another try for it.
// A press whose try is running is left alone: this action waits for the try to settle, and if the press is then
// finished (used, failed for good) that outcome stands and the cancel has nothing to stop. The press ends
// `cancelled`, not `skipped`, so reset-expiry.ts holds a loop press for the hour it holds any finished one.
import { finishRequest, requestActions, type Fulfiller } from "../core/actuator.ts";
import { payloadOf } from "../core/kinds.ts";
import { clear } from "../io/refusals.ts";

const PRESS = "account-reset";

const accountResetCancel: Fulfiller = {
  name: "account-reset-cancel",
  scope: "host",
  kinds: ["account-reset-cancel"],
  run: (ctx) => requestActions(ctx, ["account-reset-cancel"]),
  exec(a, x) {
    const p = payloadOf<"account-reset-cancel">(a);
    const { store, now } = x;
    return store.tx(() => {
      const press = store.db.query("SELECT id, project, squad, member, payload FROM requests WHERE kind = ? AND done_at IS NULL AND json_extract(payload, '$.agent') = ? AND json_extract(payload, '$.account') = ? ORDER BY id LIMIT 1")
        .get(PRESS, p.agent, p.account) as { id: number; project: string | null; squad: string | null; member: string | null; payload: string } | null;
      if (!press) {
        finishRequest(store, a, { ok: true, outcome: "nothing_open", detail: "no open press" }, now);
        return { done: true as const, result: "nothing_open" };
      }
      const project = String(press.project ?? "");
      const ep = store.get("episodes", { project, subject: `req:${press.id}`, kind: `action:${PRESS}` });
      if (ep && (ep.state === "running" || ep.state === "acted")) return { wait: "a try of the press is running" };
      const grant = (JSON.parse(press.payload) as { grant?: string }).grant;
      const by = (store.db.query("SELECT requested_by FROM requests WHERE id = ?").get((a.payload as { request?: number }).request ?? -1) as { requested_by: string | null } | null)?.requested_by ?? null;
      const detail = "cancelled from the board";
      store.event("account_reset_used", { project: project || null, payload: { agent: p.agent, account: p.account, grant, outcome: "cancelled", detail, by } });
      finishRequest(store, { project, squad: press.squad, member: press.member, subject: `req:${press.id}`, kind: PRESS, episode: `req:${press.id}`, payload: { request: press.id } },
        { ok: false, outcome: "cancelled", detail, error: detail }, now);
      if (ep) store.db.run("UPDATE episodes SET state = 'dropped', ended_at = ?, next_at = NULL, action = NULL, observed_at = ? WHERE id = ?", [now, now, ep.id as number]);
      clear(store, project, `req:${press.id}`, PRESS);
      finishRequest(store, a, { ok: true, outcome: "cancelled" }, now);
      return { done: true as const, result: "cancelled" };
    });
  },
};

export default accountResetCancel;
