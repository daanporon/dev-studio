// reset-expiry.ts — free limit resets that are about to expire (expiring-reset-auto-use): the grants the
// accounts report (observed_accounts.resets, the shape in conventions/backend.md `account-resets`), when the
// loop uses one (`use_by − reset_auto_use_h`), the operator's per-grant skip, and the Use button's rules
// (`canUse`). The loop's side is reconcilers/reset-expiry.ts.
import type { Store } from "../core/store.ts";
import { paused } from "../pause/pause.ts";
import { limitInt } from "../settings/limits.ts";

export type Grant = { id: string; label: string; left: number; use_by: number | null; usable_now: boolean };
export type AccountGrant = { agent: string; account: string; grant: Grant };

const SKIP = "reset-skip";
const skipKey = (agent: string, account: string, grant: string) => ({ project: "", subject: `reset.${agent}/${account}/${grant}`, kind: SKIP });

function grantsIn(resets: unknown): Grant[] {
  let j: any;
  try { j = JSON.parse(String(resets)); } catch { return []; }
  if (j?.state !== "reported" || !Array.isArray(j.grants)) return [];
  return j.grants.filter((g: any) => g && typeof g.id === "string" && g.id).map((g: any): Grant => ({
    id: g.id, label: String(g.label ?? ""), left: Number.isFinite(g.left) ? g.left : 0,
    use_by: Number.isFinite(g.use_by) ? g.use_by : null, usable_now: g.usable_now === true }));
}

/** Every grant every account reports, switched-off accounts included. */
export function reportedGrants(store: Store): AccountGrant[] {
  const rows = store.db.query("SELECT agent, account, resets FROM observed_accounts WHERE resets IS NOT NULL ORDER BY rowid")
    .all() as { agent: string; account: string; resets: string }[];
  return rows.flatMap((r) => grantsIn(r.resets).map((grant) => ({ agent: r.agent, account: r.account, grant })));
}

const grantOf = (store: Store, agent: string, account: string, id: string) =>
  grantsIn(store.get("observed_accounts", { agent, account })?.resets).find((g) => g.id === id);

/** `reset_auto_use_h`, a [host] key (accounts are the host's, not a project's): hours before its use-by a grant is used; 0 = never. */
export const autoUseH = (store: Store): number => limitInt(store, "", "reset_auto_use_h", 3);

/** When the loop uses the grant (epoch s); null when it never does (no use-by, or the setting at 0). */
export const autoUseAt = (g: Grant, hours: number): number | null => (g.use_by == null || hours <= 0 ? null : g.use_by - hours * 3600);

/** Inside the window: from the auto-use time up to, not past, the use-by. */
export function due(g: Grant, hours: number, now: number): boolean {
  const at = autoUseAt(g, hours);
  return at != null && now >= at && now < g.use_by!;
}

// A skip holds until the skipped grant's use-by (episode_key), so a later grant under the same id is not skipped.
export function skipped(store: Store, agent: string, account: string, grant: string, now: number): boolean {
  const ep = store.get("episodes", skipKey(agent, account, grant));
  if (!ep || ep.ended_at != null) return false;
  return ep.episode_key == null || now < Number(ep.episode_key);
}

export function setSkip(store: Store, agent: string, account: string, grant: string, on: boolean, now: number): void {
  const useBy = grantOf(store, agent, account, grant)?.use_by;
  store.upsert("episodes", skipKey(agent, account, grant), on
    ? { state: "open", started_at: now, ended_at: null, episode_key: useBy == null ? null : String(useBy), source: "loop", observed_at: now }
    : { state: "closed", ended_at: now, source: "loop", observed_at: now });
}

/** The Use button's rules (board-server.ts accountResetPost): why this grant cannot be used now, or null.
 *  `pastHeld` (the auto-use): a press a paused project holds does not count, as it may outlast the grant. */
export function canUse(store: Store, agent: string, account: string, grant: string, opts: { pastHeld?: boolean } = {}): string | null {
  const g = grantOf(store, agent, account, grant);
  if (!g) return `${agent}:${account} has no grant ${grant}`;
  if (g.left <= 0) return `grant ${grant} of ${agent}:${account} has none left`;
  if (!g.usable_now) return `grant ${grant} of ${agent}:${account} is not usable now`;
  const rows = store.db.query("SELECT id, project FROM requests WHERE kind = 'account-reset' AND done_at IS NULL AND json_extract(payload, '$.agent') = ? AND json_extract(payload, '$.account') = ?")
    .all(agent, account) as { id: number; project: string | null }[];
  const open = rows.find((r) => !(opts.pastHeld && r.project && paused(store, { project: r.project })));
  return open ? `a reset of ${agent}:${account} is already in progress (request #${open.id})` : null;
}
