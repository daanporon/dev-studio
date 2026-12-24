// checks-judge.ts — which checks of a PR's head count, and whether each failed or is still going. The one copy: the
// observer's verdict (observers/github.ts prHealth, which finish-unit.sh reads too) and the operator question's
// (squad/pr-ready.ts checksOf) both judge through it. No imports: observers/github.ts reaches pr-ready.ts, so
// pr-ready.ts cannot import from there.
type Ctx = any;

// The checks a full PR node lists on its head.
export const nodeCtx = (node: any): any[] => (node?.commits?.nodes ?? [])[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];

// --- a check a newer run is replacing
// Right after a new run of a workflow starts on a head, the older run's checks are still listed and the new run has
// not created all its jobs, so a check's name alone cannot say it is replaced. A check of an older run therefore
// reads as not finished while a newer run of the same workflow is unfinished: the PR waits, and is neither failing
// nor ready on a result that is being replaced. When the newer run ends without that check (skipped, or never
// created), the old result is the truth again.
const runOf = (c: Ctx): { id: number; workflow: number } | null => {
  const r = c?.checkSuite?.workflowRun;
  return c?.__typename === "CheckRun" && r?.databaseId != null && r.workflow?.databaseId != null ? { id: Number(r.databaseId), workflow: Number(r.workflow.databaseId) } : null;
};
// Unfinished by its check suite (every listed check of a run can be done between two of its jobs), or by the check itself.
const unfinished = (c: Ctx): boolean => (c.checkSuite.status ?? "COMPLETED") !== "COMPLETED" || c.status !== "COMPLETED";

// `checks` with each one a newer unfinished run in `all` (the head's whole list) replaces read as pending.
function replacedAsPending<T>(checks: T[], all: Ctx[]): T[] {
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

// --- the checks that count
export const notSkipped = (c: any) => !["SKIPPED", "NEUTRAL"].includes(c?.conclusion ?? "");
// A head keeps every run of a check (a rerun or a retarget adds one, and a workflow's concurrency group
// cancels the older), so per check name only the newest run that did not skip is judged, and a CANCELLED
// run with any newer run of its name (a skipped one too) is superseded and not judged at all (U3).
// GitHub matches a required check by its name alone, so the name is the key here too. What is left of an older
// run while a newer run of its workflow is unfinished reads as pending (replacedAsPending).
export function latestRuns(ctx: any[]): any[] {
  const runs = ctx.filter((c) => c?.__typename === "CheckRun" && c.databaseId != null);
  const newer = (c: any, which: (r: any) => boolean) => runs.some((r) => r.name === c?.name && r.databaseId > (c?.databaseId ?? 0) && which(r));
  return replacedAsPending(ctx.filter((c) => !newer(c, notSkipped) && !(isCancelled(c) && newer(c, () => true))), ctx);
}
const isCancelled = (c: any) => c?.__typename === "CheckRun" && c.status === "COMPLETED" && c.conclusion === "CANCELLED";
// The contexts the base branch requires: rulesets plus classic protection's refUpdateRule.
export function baseRequired(pr: any): string[] {
  const rules = (pr.baseRef?.rules?.nodes ?? []).filter((r: any) => r?.type === "REQUIRED_STATUS_CHECKS")
    .flatMap((r: any) => (r.parameters?.requiredStatusChecks ?? []).map((c: any) => c?.context));
  return [...rules, ...(pr.baseRef?.refUpdateRule?.requiredStatusCheckContexts ?? [])].filter((c): c is string => typeof c === "string" && c !== "");
}

// While no posted check reads isRequired, every check is judged; when the base requires contexts (or
// the project expects some) that have not posted yet, a check outside them whose newest run was
// CANCELLED reads as not finished, not failed (U3): GitHub cancels a run whose replacement waits in the
// workflow's concurrency group, and that replacement is not in the rollup until it starts.
export const judgedChecks = (ctx: any[], expected: string[], base: string[]): any[] => {
  const live = latestRuns(ctx);
  if (live.some((c) => c?.isRequired === true)) return live.filter((c) => c?.isRequired === true || expected.includes(c?.name ?? c?.context ?? ""));
  const required = [...base, ...expected], landed = new Set(ctx.filter(notSkipped).map((c) => c?.name ?? c?.context));
  if (required.every((n) => landed.has(n))) return live;
  return live.map((c) => (isCancelled(c) && !required.includes(c.name ?? "") ? { ...c, status: "PENDING", conclusion: null } : c));
};
const FAILED_RUN = ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];
export const isFailed = (c: any): boolean => c?.__typename === "CheckRun"
  ? c.status === "COMPLETED" && FAILED_RUN.includes(c.conclusion ?? "")
  : ["FAILURE", "ERROR"].includes(c?.state ?? "");
// Ended in success: a skipped, neutral or stale run is neither failed nor passed.
export const isPassed = (c: any): boolean => c?.__typename === "CheckRun"
  ? c.status === "COMPLETED" && c.conclusion === "SUCCESS"
  : c?.state === "SUCCESS";
// Not finished yet.
export const isPending = (c: any): boolean => c?.__typename === "CheckRun" ? (c.status ?? "") !== "COMPLETED" : ["EXPECTED", "PENDING"].includes(c?.state ?? "");

// A check or run name as a reason carries it: reasons are joined with commas.
export const reasonName = (s: string): string => s.replace(/,/g, ";").replace(/[\t\n\r]/g, " ");
