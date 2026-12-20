// stale-rounds.ts — a spent stale-PR ladder runs once more on a new kind of blocker (squads-stuck-after-account-reset U4).
//
// The stale ladder in reconcilers/lifecycle.ts (two Builder pokes, the Lead after stale_lead_min, a Studio card
// after stale_alert_min) runs once per blocked stretch (U70, U178). A PR that stayed blocked after it and then
// gained a new kind of trouble (a conflict, a red check, new review threads, a change request) went unheard for
// days. So a stretch now has rounds: round 0 is the ladder as before, keyed `<pr>|<since>`; once a round is spent
// (its Lead request went out, or the Builder's two pokes did) a blocker kind not seen on the PR in the last
// stale_rearm_h hours starts round k+1, keyed `<pr>|<since>|r<k>`, and the whole ladder runs once more.
//
// The loop keeps, per unit, the PR's last-seen time of each kind (squad/blocker-kinds.ts), stamped every tick the
// kind is there, so a kind that flaps on and off never starts a second round while it keeps coming back; the first
// record of a PR starts nothing. State is
// the `lifecycle:stale-kinds` episode's `result` (JSON); a new stretch (another `since`) starts at round 0 again.
import type { Row, Store } from "../core/store.ts";
import { blockerKinds } from "./blocker-kinds.ts";

export const STALE_KINDS = "lifecycle:stale-kinds";
type State = { pr: number; since: string; round: number; news: string[]; seen: Record<string, number> };

// The ladder key of a round: round 0 keeps the key the ladder always had, so live episodes carry over.
export const roundKey = (pr: Row, round: number): string => `${pr.pr}|${pr.since ?? ""}${round > 0 ? `|r${round}` : ""}`;

export function staleState(store: Store, project: string, subject: string): State | null {
  try { const r = store.get("episodes", { project, subject, kind: STALE_KINDS })?.result; return r ? JSON.parse(String(r)) as State : null; } catch { return null; }
}

// Called each tick for a unit's open PR outside a hold. `spent(key)` says whether the ladder under that key is
// spent; `rearmH` is stale_rearm_h (0 = never a new round). Returns the stretch's current round, and the kinds
// that started it (empty for round 0).
export function staleRound(store: Store, project: string, topic: string, slug: string, pr: Row, blocked: boolean,
  rearmH: number, spent: (key: string) => boolean, now: number): { round: number; news: string[] } {
  const subject = `${topic}/${slug}`, since = String(pr.since ?? "");
  const had = staleState(store, project, subject);
  const st: State = had && had.pr === Number(pr.pr)
    ? (had.since === since ? { ...had, seen: { ...had.seen } } : { pr: had.pr, since, round: 0, news: [], seen: { ...had.seen } })
    : { pr: Number(pr.pr), since, round: 0, news: [], seen: {} };
  const kinds = blockerKinds(pr);
  const fresh = kinds.filter((k) => st.seen[k] == null || now - st.seen[k] >= rearmH * 3600);
  // No record yet (a PR first seen, or the first tick after this code shipped): the kinds there now are seen, not
  // new, so a deploy does not start a round on every PR whose ladder is already spent.
  if (had && blocked && rearmH > 0 && fresh.length && spent(roundKey(pr, st.round))) { st.round += 1; st.news = fresh; }
  for (const k of kinds) st.seen[k] = now;
  if (kinds.length || JSON.stringify(st) !== JSON.stringify(had)) {
    store.upsert("episodes", { project, subject, kind: STALE_KINDS }, { squad: topic, episode_key: roundKey(pr, st.round), state: `round ${st.round}`,
      source: "loop", ...(had ? {} : { started_at: now }), observed_at: now, result: JSON.stringify(st) });
  }
  return { round: st.round, news: st.news };
}
