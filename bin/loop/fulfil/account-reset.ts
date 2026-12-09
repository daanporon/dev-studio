// fulfil/account-reset.ts — kind `account-reset` (account-free-resets U4): use one free reset grant, for
// an operator's press of the board's Use button (POST /api/account-reset) or the loop's own request before a
// grant expires (reconcilers/reset-expiry.ts); each files the request with its idempotency key. The accounts provider's `account-reset-use` (bin/lib/accounts-provider.ts, called in process, never through
// a backend, so a host without Orca uses a reset too) runs in the background; this module is its only
// caller. An answer finishes the request with the outcome, logs `account_reset_used` and starts one
// accounts refresh, so the board's figures and grants are read again. No answer (network, timeout:
// exit 1, no outcome line) is a retry, and every retry passes the same key, so the provider sees one
// claim however often it is tried. Given up, the request fails and a `failed` event is logged. The
// loop's own request for a grant the operator skipped since ends `skipped` with no call, on any attempt;
// a board press is not checked (Use wins over Skip).
import { join } from "node:path";
import { skipped } from "../capacity/reset-expiry.ts";
import { failRequest, finishRequest, requestActions, type Exec, type Fulfiller } from "../core/actuator.ts";
import { payloadOf } from "../core/kinds.ts";
import type { Action } from "../core/plugins.ts";
import { errOf } from "../io/orca.ts";
import { runAccount } from "../../lib/accounts-provider.ts";
import { ROOT } from "../core/store.ts";

const OUTCOMES = new Set(["used", "nothing_to_reset", "no_grant", "already_used", "failed"]);

/** The forced accounts refresh (accounts-refresh.sh without --max-age), detached like the state observer's. */
export function refreshAccounts(root: string): void {
  Bun.spawn([join(ROOT, "bin", "lib", "accounts-refresh.sh")],
    { env: { ...process.env, DS_STATE_ROOT: root }, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
}

function requestedBy(x: Exec, a: Action): string | null {
  const p = payloadOf<"account-reset">(a);
  return p.request == null ? null
    : (x.store.db.query("SELECT requested_by FROM requests WHERE id = ?").get(p.request) as { requested_by: string | null } | null)?.requested_by ?? null;
}

function logUse(x: Exec, a: Action, outcome: string, detail: string): void {
  const p = payloadOf<"account-reset">(a);
  x.store.event("account_reset_used", { project: a.project || null, payload: { agent: p.agent, account: p.account, grant: p.grant, outcome, detail, by: requestedBy(x, a) } });
}

type Used = { code: number; out: string; err: string };
/** The seam: `use([agent, account, grant, key])` is the provider's account-reset-use (tests fake it). */
const useGrant = (args: string[]): Promise<Used> => runAccount("account-reset-use", args);

export function accountReset(opts: { refresh?: (root: string) => void; use?: (args: string[]) => Promise<Used> } = {}): Fulfiller {
  const refresh = opts.refresh ?? refreshAccounts;
  const use = opts.use ?? useGrant;
  return {
    name: "account-reset",
    scope: "host",
    kinds: ["account-reset"],
    run: (ctx) => requestActions(ctx, ["account-reset"]),
    exec(a, x) {
      const p = payloadOf<"account-reset">(a);
      return {
        background: (async () => {
          if (requestedBy(x, a) === "loop" && skipped(x.store, p.agent, p.account, p.grant, x.now)) {
            const detail = "skipped by the operator";
            logUse(x, a, "skipped", detail);
            finishRequest(x.store, a, { ok: true, outcome: "skipped", detail }, x.now);
            refresh(x.store.root);   // an earlier unanswered try may have used it
            return { done: true as const, result: "skipped" };
          }
          const o = await use([p.agent, p.account, p.grant, p.key]).catch((e: unknown): Used => ({ code: 1, out: "", err: String(e) }));
          const [outcome, ...rest] = o.out.split("\n")[0].split("\t");
          if (o.code !== 0 || !OUTCOMES.has(outcome)) return { retry: `account-reset-use: ${errOf(o, "account-reset-use")}` };
          const detail = rest.join(" ").trim();
          logUse(x, a, outcome, detail);
          finishRequest(x.store, a, { ok: outcome !== "failed", outcome, detail, ...(outcome === "failed" ? { error: detail || "failed" } : {}) }, x.now);
          refresh(x.store.root);
          return { done: true as const, result: outcome };
        })(),
      };
    },
    giveUp(a, x, why) {
      logUse(x, a, "failed", why);
      return failRequest(a, x, why);
    },
  };
}

export default accountReset();
