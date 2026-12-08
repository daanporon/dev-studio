// reset-card.ts — the heads-up card for a free reset the loop is about to use (expiring-reset-auto-use U2).
// From `reset_heads_up_h` hours before a grant's auto-use time (reset-expiry.ts) each project that is up gets
// one Needs-you card (reconcilers/reset-card.ts), kind `reset_expiring`, whose doc carries
// `reset: {agent, account, grant, use_by}`. fulfil/studio.ts's dismiss acts on its answer (`answerReset`):
//   Use now  files the Use button's `account-reset` request when `canUse` allows it
//   Skip     skips that grant (`setSkip`), so the loop does not use it
// Either one clears the other projects' cards on their next tick; Dismiss or any other text clears only
// the answered one. reconcilers/alerts.ts clears a card whose grant `cardGone` no longer wants asked about.
import { paused } from "../pause/pause.ts";
import type { Store } from "../core/store.ts";
import { limitInt } from "../settings/limits.ts";
import { autoUseAt, autoUseH, canUse, grantOf, pressed, setPressed, setSkip, skipped, type Grant } from "./reset-expiry.ts";

export const RESET_KIND = "reset_expiring";
export const USE_NOW = "Use now";
export const SKIP = "Skip";

export type CardGrant = { agent: string; account: string; grant: string; use_by: number };

/** `reset_heads_up_h`, a [host] key: hours before the auto-use that the card goes up; 0 = no card. */
export const headsUpH = (store: Store): number => limitInt(store, "", "reset_heads_up_h", 24);

// Is the account's grant list readable? A failed read says nothing about its grants.
function reported(resets: unknown): boolean {
  try { return JSON.parse(String(resets))?.state === "reported"; } catch { return false; }
}

// Why grant `c` is not the one it was: past its use-by, gone, or another grant now carries its id.
function over(g: Grant | undefined, c: CardGrant, now: number): string | null {
  if (now >= c.use_by) return "the reset expired";
  if (!g) return "the reset is gone";
  return g.use_by === c.use_by ? null : "the reset it asked about was replaced";
}

/** Why the grant cannot be checked now (the last read of the account failed), or null. Its card stays up. */
export function unreadable(store: Store, c: CardGrant, now: number): string | null {
  const row = store.get("observed_accounts", { agent: c.agent, account: c.account });
  return row && now < c.use_by && !reported(row.resets) ? "the account's resets cannot be read now" : null;
}

/** Why no card should ask about this grant now, or null while one should. */
export function cardGone(store: Store, c: CardGrant, now: number): string | null {
  const auto = autoUseH(store), heads = headsUpH(store);
  if (auto <= 0) return "auto-use is off";
  if (heads <= 0) return "the heads-up is off";
  const row = store.get("observed_accounts", { agent: c.agent, account: c.account });
  if (!row) return "the account is no longer listed";
  if (unreadable(store, c, now)) return null;
  const g = grantOf(store, c.agent, c.account, c.grant);
  const gone = over(g, c, now);
  if (gone) return gone;
  if (g!.left <= 0) return "the reset was used";
  if (!g!.usable_now) return "the reset is not usable now";
  if (skipped(store, c.agent, c.account, c.grant, now)) return "the reset is skipped";
  if (pressed(store, c.agent, c.account, c.grant, now)) return "Use now was pressed";
  return now < autoUseAt(g!, auto)! - heads * 3600 ? "the reset is not due yet" : null;
}

/** The `reset` field of a card's doc, or null when it is not a reset card. */
export function cardGrant(doc: unknown): CardGrant | null {
  const r = (doc as { reset?: Partial<CardGrant> } | null)?.reset;
  return r && typeof r.agent === "string" && typeof r.account === "string" && typeof r.grant === "string" && typeof r.use_by === "number"
    ? { agent: r.agent, account: r.account, grant: r.grant, use_by: r.use_by } : null;
}

/** Why a Use now on this card would be refused now, or null. The MCP `answer` asks before it files the answer. */
export function useRefused(store: Store, c: CardGrant, now: number): string | null {
  return unreadable(store, c, now) ?? over(grantOf(store, c.agent, c.account, c.grant), c, now) ?? canUse(store, c.agent, c.account, c.grant);
}

/** Acts on a card's answer for the board of `project`; `by` is who answered (`board`, `mcp:<client>`). The result goes into the dismiss request's (the board toasts it). */
export function answerReset(store: Store, project: string, c: CardGrant, said: string, by: string, now: number): Record<string, unknown> {
  const use = said === USE_NOW.toLowerCase();
  if (!use && said !== SKIP.toLowerCase()) return {};
  return store.tx(() => {
    // A Skip must hold through a failed read: it is kept until the use-by the card named.
    const blind = unreadable(store, c, now);
    const gone = blind ?? over(grantOf(store, c.agent, c.account, c.grant), c, now);
    if (!use) {
      if (gone && !blind) return {};
      setSkip(store, c.agent, c.account, c.grant, true, now, c.use_by);
      return { reset_skipped: c.grant };
    }
    const why = useRefused(store, c, now);
    if (why) return { reset_refused: why };
    const key = crypto.randomUUID();
    const { row } = store.requestAny("account-reset", { agent: c.agent, account: c.account, grant: c.grant, key }, { project, by, key });
    setPressed(store, c.agent, c.account, c.grant, now);
    return { reset_request: Number(row.id), ...(paused(store, { project }) ? { reset_queued: true } : {}) };
  });
}
