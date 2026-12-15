// squad/finish-gate.ts — ds-feedback-triage-plan U5: the loop merges a unit PR (or tells the Lead to) only once
// the unit's Builder finished the PR's current head, and nobody sent it work since.
//
// A finish is a `finishes` row finish-unit.sh wrote with outcome ok; its key ends `@<head>:ok`, and `:m<id>` when the
// Builder had messages then: <id> is the newest message to it at the finish (`workMark`). The gate reads:
//   finished   a finish of this unit for the PR's head whose mark covers every message to the Builder since
//              (a message from the loop, or one the Builder sent itself, is no work)
//   carried    no finish for this head, but the head before it was finished and the loop merged the base into
//              that head on GitHub (`pr_branch_updated`, fulfil/update-branch.ts): the loop's own base update does
//              not undo a finish. The finished head is kept in episode `lifecycle:finish-head` (subject `<topic>/<slug>`,
//              key the head, result the mark), so one update carries one finish once
//   new-work   a finish for this head, but a message reached the Builder after it: it finishes again (a re-run of
//              finish-unit.sh writes a new row, as the mark moved)
//   no-finish  nothing above
// A PR with no head on its observed doc reads the newest finish of the unit instead.
import type { Row, Store } from "../core/store.ts";
import { headOf } from "./pr-ready.ts";

export type Gate = { ok: boolean; why: "finished" | "carried" | "new-work" | "no-finish"; head: string; msg: number };
export const FINISH_HEAD = "lifecycle:finish-head";

/** The loop merged the base into PR `n` at head `was` on GitHub (fulfil/update-branch.ts): its own update, not a push. */
export const baseUpdated = (store: Store, project: string, n: number, was: string): boolean =>
  !!store.db.query(`SELECT 1 FROM events WHERE kind = 'pr_branch_updated' AND project = ?
      AND json_extract(payload, '$.pr') = ? AND json_extract(payload, '$.head') = ?`).get(project, n, was);

/** The newest message to this Builder that is work: not the loop's own, not its own. 0 when none. */
export function workMark(store: Store, project: string, squad: string, suffix: string): number {
  const r = store.db.query(`SELECT MAX(id) AS id FROM messages WHERE project = ? AND squad = ? AND to_role = 'builder' AND to_suffix = ?
    AND COALESCE(from_role, '') != 'loop' AND NOT (COALESCE(from_role, '') = 'builder' AND COALESCE(from_suffix, '') = ?)`).get(project, squad, suffix, suffix) as { id: number | null } | null;
  return Number(r?.id ?? 0);
}

/** A finish key's head and mark (`…@<head>:ok[:m<id>]`); null when it is not finish-unit's ok key. */
export function finishKeyParts(key: string): { head: string; mark: number } | null {
  const m = key.match(/@([^@:]+):ok(?::m(\d+))?$/);
  return m ? { head: m[1], mark: Number(m[2] ?? 0) } : null;
}

/** The gate for a unit's PR. `suffix` is the Builder's (its unit slug when its member row is gone). */
export function finishGate(store: Store, project: string, topic: string, slug: string, suffix: string, pr: Row, at: number): Gate {
  const head = headOf(pr), mark = workMark(store, project, topic, suffix);
  const rows = store.db.query("SELECT key FROM finishes WHERE project = ? AND squad = ? AND unit = ? AND outcome = 'ok' ORDER BY id DESC")
    .all(project, topic, slug) as { key: string }[];
  const parts = rows.map((r) => finishKeyParts(String(r.key))).filter((p): p is { head: string; mark: number } => !!p);
  const ek = { project, subject: `${topic}/${slug}`, kind: FINISH_HEAD }, ep = store.get("episodes", ek);
  const was = String(ep?.episode_key ?? ""), wasMark = Number(ep?.result ?? 0);
  const keep = (h: string, m: number) => store.upsert("episodes", ek, { squad: topic, episode_key: h, state: "finished", result: String(m), source: "loop", started_at: at, observed_at: at });
  const judge = (m: number, why: "finished" | "carried"): Gate => m >= mark ? { ok: true, why, head, msg: mark } : { ok: false, why: "new-work", head, msg: mark };
  if (!head) { const p = parts[0]; return p ? judge(p.mark, "finished") : { ok: false, why: "no-finish", head, msg: mark }; }
  // The newest finish of this head counts: an earlier one with a lower mark is the one it replaced.
  const mine = parts.find((p) => p.head === head);
  if (mine) {
    if (was !== head || !ep || wasMark !== mine.mark) keep(head, mine.mark);
    return judge(mine.mark, "finished");
  }
  if (was === head) return judge(wasMark, "carried");
  if (was && pr.pr != null && baseUpdated(store, project, Number(pr.pr), was)) {
    keep(head, wasMark);
    return judge(wasMark, "carried");
  }
  return { ok: false, why: "no-finish", head, msg: mark };
}
