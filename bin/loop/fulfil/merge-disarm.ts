// fulfil/merge-disarm.ts — kind `merge-disarm`: turn off GitHub auto-merge on a unit PR whose unit waits on a
// person's approval (feedback-fixes-plan U1, squad/approval.ts), or whose branch has a run going the PR's checks do not
// list (U2, observers/github.ts), or whose plan started by itself and was stopped by the operator (squad/self-start.ts). The lifecycle reconciler emits one per PR head
// while the observer still reads the PR armed (an auto-merge armed before the mark, or by hand), and another round
// when GitHub still shows it armed after this one settled (after the third, one each merge_ready_nudge_min). `gh pr merge <n> -R <repo> --disable-auto` turns it off;
// a refusal for GitHub's rate limit waits for the reset, any other refusal is recorded and left to the next round.
import { errOf, spawn } from "../io/orca.ts";
import type { Exec, Fulfiller } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { payloadOf } from "../core/kinds.ts";
import { headOf } from "../squad/pr-ready.ts";
import { approvalHolds } from "../squad/approval.ts";
import { stopHolds } from "../squad/afk.ts";
import { runHeld } from "../observers/github.ts";
import { isRateLimit, resetWaitAt } from "../io/github-budget.ts";

const retryS = () => { const v = Number(process.env.DS_LOOP_MERGE_RETRY_S); return Number.isFinite(v) && v > 0 ? v : 180; };

const mergeDisarm: Fulfiller = {
  name: "merge-disarm",
  kinds: ["merge-disarm"],
  run: () => [],

  // The PR left the open state or moved past the head it was asked for, or a person approved that head meanwhile
  // and neither a run on its branch (feedback-fixes-plan U2) nor a stopped plan holds it.
  stale(a: Action, x: Exec) {
    const p = payloadOf<"merge-disarm">(a);
    const row = x.store.get("observed_prs", { project: a.project, ref: p.ref });
    const now = row ? headOf(row) : "";
    if (row?.state !== "OPEN" || (!!p.head && !!now && now !== p.head)) return true;
    let reasons: string[] = [];
    try { reasons = String(JSON.parse(String(row.reasons ?? '""'))).split(","); } catch { /* none */ }
    return !approvalHolds(x.store, a.project, row, x.now, { topic: p.topic, slug: p.unit }).length && !runHeld(reasons).length && !stopHolds(x.store, a.project, p.topic, p.unit);
  },

  async exec(a: Action, x: Exec) {
    const p = payloadOf<"merge-disarm">(a);
    if (!Number.isInteger(p.n) || p.n <= 0 || !p.repo.includes("/")) return { failed: "a merge-disarm needs a PR number and an owner/repo" };
    const gh = (process.env.DS_GH ?? "gh").split(/\s+/).filter(Boolean);
    const r = await spawn([...gh, "pr", "merge", String(p.n), "-R", p.repo, "--disable-auto"], {}, 60_000);
    const ctx = { project: a.project, squad: a.squad ?? null, unit: p.unit, member: a.member ?? null };
    if (r.code !== 0) {
      const why = errOf(r, "gh pr merge --disable-auto");
      if (isRateLimit(`${r.err}\n${r.out}`)) return { wait: `rate limited, waiting for GitHub's reset: ${why}`, at: await resetWaitAt(x.store, x.now, retryS()) };
      x.store.event("auto_merge_disarm_failed", { ...ctx, payload: { pr: p.n, repo: p.repo, head: p.head ?? null, error: why } });
      return { done: true, result: `failed: ${why}` };
    }
    x.store.event("auto_merge_disarmed", { ...ctx, payload: { pr: p.n, repo: p.repo, head: p.head ?? null } });
    return { done: true, result: "disarmed" };
  },
};
export default mergeDisarm;
