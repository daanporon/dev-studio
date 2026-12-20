// blocker-kinds.ts — the kinds of trouble on a PR row a person acts on, and how to say each one.
// A held unit's Lead hears of a new one (squad/hold-news.ts, squads-stuck-after-account-reset U1), and a new one
// starts one more round of a spent stale-PR ladder (squad/stale-rounds.ts, U4). `draft`, `checks-running`,
// `required:*` and `behind` are left out: they are waits, not something new to fix.
import type { Row, Store } from "../core/store.ts";
import { expectedChecks, failedChecks } from "../observers/github.ts";

const KINDS = ["threads", "conflicting", "checks-failing", "changes-requested"] as const;
const reasonsOf = (pr: Row): string[] => { try { return String(JSON.parse(String(pr.reasons ?? '""'))).split(",").filter(Boolean); } catch { return []; } };
const docOf = (pr: Row): Row => { try { return JSON.parse(String(pr.doc ?? "{}")) as Row; } catch { return {}; } };

export function blockerKinds(pr: Row): string[] {
  const list = reasonsOf(pr);
  return KINDS.filter((k) => k === "threads" ? list.some((r) => r.startsWith("threads:")) : list.includes(k));
}

// One kind in words, as it reads on the PR now: "6 unanswered review thread(s)", "it conflicts with the base", ….
export function blockerText(store: Store, project: string, pr: Row, kind: string): string {
  const list = reasonsOf(pr);
  if (kind === "threads") return `${(list.find((r) => r.startsWith("threads:")) ?? "threads:").slice(8) || "new"} unanswered review thread(s)`;
  if (kind === "conflicting") return "it conflicts with the base";
  if (kind === "changes-requested") return "changes were requested on it";
  const names = failedChecks(docOf(pr), expectedChecks(store, project)).map((c) => c.name);
  return names.length ? `a failing check: ${names.join(", ")}` : "a failing check";
}
