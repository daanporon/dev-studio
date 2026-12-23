// replaced-runs.ts — the checks of a PR head that a newer workflow run is about to replace. The observer's judge
// (observers/github.ts prHealth) and the ask's (squad/pr-ready.ts checksOf) both read a head's checks through it.
//
// Right after a new run of a workflow starts on a head, the older run's checks are still listed and the new run has
// not created all its jobs, so a check's name alone cannot say it is replaced. A check of an older run therefore
// reads as not finished while a newer run of the same workflow is unfinished: the PR waits, and is neither failing
// nor ready on a result that is being replaced. When the newer run ends without that check (skipped, or never
// created), the old result is the truth again.
type Ctx = any;

const runOf = (c: Ctx): { id: number; workflow: number } | null => {
  const r = c?.checkSuite?.workflowRun;
  return c?.__typename === "CheckRun" && r?.databaseId != null && r.workflow?.databaseId != null ? { id: Number(r.databaseId), workflow: Number(r.workflow.databaseId) } : null;
};
// Unfinished by its check suite (every listed check of a run can be done between two of its jobs), or by the check itself.
const unfinished = (c: Ctx): boolean => (c.checkSuite.status ?? "COMPLETED") !== "COMPLETED" || c.status !== "COMPLETED";

// `checks` with each one a newer unfinished run in `all` (the head's whole list) replaces read as pending.
export function replacedAsPending<T>(checks: T[], all: Ctx[]): T[] {
  const newest = new Map<number, number>();   // workflow → its newest unfinished run
  for (const c of all) {
    const r = runOf(c);
    if (r && unfinished(c)) newest.set(r.workflow, Math.max(r.id, newest.get(r.workflow) ?? 0));
  }
  return checks.map((c) => {
    const r = runOf(c);
    return r && r.id < (newest.get(r.workflow) ?? 0) ? { ...c, status: "PENDING", conclusion: null } : c;
  });
}
