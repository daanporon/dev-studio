// spend-facts.ts — what the board adds to a unit's two spend cards (loop/squad/spend-card.ts) and to a squad with a
// Builder paused for spend. Read when the board is drawn, never stored on the card: the pause card is raised before
// the Builder writes its checkpoint. Read only, and only for units that have a spend card up.
import { builderOf, markKey, rulingText, runawayMark, spendCard, type SpendCard } from "../loop/squad/spend-card.ts";
import { builderStart, lastStep, mega, span, stepLine, unitSpend, weightedSpend } from "../loop/squad/unit-spend.ts";
import type { Store } from "../loop/core/store.ts";

export { spendCard, type SpendCard };

/** The facts under a spend card: `lines` as they read, and `step` whole when its line had to cut it. */
export type SpendFacts = { lines: string[]; pr_url: string | null; step: string | null };
type FlowCard = { project: string; squad: string; slug: string; stage: string; pr: { num: string; url: string | null; status: string | null } | null };

const STAGES: Record<string, string> = { queued: "queued", building: "building", pr_open: "PR open", needs_you: "waits on your answer", merging: "merging" };
const CHECKS: Record<string, string> = { failing: "checks failing", running: "checks running", ready: "checks passed, approved", draft: "draft", merged: "merged", closed: "closed" };

export function spendFacts(store: Store, project: string, c: SpendCard, card: FlowCard | null, now: number): SpendFacts | null {
  const u = store.get("units", { project, squad: c.squad, slug: c.unit });
  if (!u) return null;
  const wt = String(u.builder_wt ?? "");
  // The pause card names its Builder; the spend card names its unit, whose Builder's suffix is the slug once it is gone.
  const suffix = c.suffix || (wt && builderOf(store, project, c.squad, wt)) || c.unit;
  const mark = runawayMark(store.get("episodes", markKey(project, c.squad, c.unit)));
  const far = card ? [STAGES[card.stage] ?? card.stage] : [];
  if (wt) {
    const at = builderStart(store, project, wt);
    if (at !== null) far.push(`Builder has run ${span(now - at)}`);
    // The pause card stores the spend it paused at: the spend its first card was raised at is on the unit's mark.
    const raised = c.kind === "runaway_pause" ? mark?.raised ?? c.spend : c.spend;
    const spent = Math.max(unitSpend(store, project, u, now, false) ?? 0, weightedSpend(store)(wt), c.spend);
    if (spent > 0) far.push(`spent ${mega(spent)}${raised > 0 ? ` (card raised at ${mega(raised)})` : ""}`);
  }
  const pr = card?.pr ?? null, num = pr?.num ?? String(u.pr ?? "").match(/(\d+)\/?$/)?.[1] ?? null;
  const checks = pr?.status ? CHECKS[pr.status] : null;
  const step = lastStep(store, project, c.squad, String(suffix)), line = stepLine(step, now);
  return {
    lines: [
      `How far: ${far.join(" · ") || "not known"}`,
      num ? `PR: #${num}${checks ? ` · ${checks}` : ""}` : "PR: no PR yet",
      `Last step: ${line.text}`,
      ...(mark?.ruling ? [`Thinker: ${rulingText(mark.ruling)}`] : []),
    ],
    pr_url: num ? pr?.url ?? (/^https:\/\//.test(String(u.pr ?? "")) ? String(u.pr) : null) : null,
    step: line.cut ? step!.text : null,
  };
}

/** The suffixes of a squad's Builders whose own open pause the spend rule made. */
export function spendPaused(db: Store["db"], project: string, squad: string): Set<string> {
  try {
    return new Set((db.query(`SELECT COALESCE(suffix, '') AS suffix FROM pause_intents WHERE project = ? AND squad = ? AND scope = 'member' AND role = 'builder'
      AND source = 'manual' AND requested_by = 'runaway' AND cleared_at IS NULL`).all(project, squad) as { suffix: string }[]).map((r) => r.suffix));
  } catch { return new Set(); }
}

/** A squad's line while Builders of these units are paused for spend. `card`: a pause card with its Resume is up. */
export function spendLine(units: string[], card: boolean): { means: string; set_by: string; you_can: string } {
  const resume = `press Resume on ${units.length > 1 ? "their Builders" : "its Builder"}`;
  return { means: `${units.join(", ")} paused for spend`, set_by: "dev-studio", you_can: card ? `answer ${units.length > 1 ? "their cards" : "its card"} in Needs you, or ${resume}` : resume };
}
