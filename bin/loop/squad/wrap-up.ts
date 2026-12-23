// wrap-up.ts — when the all-done poke to a Lead (reconcilers/lifecycle.ts step 10) must not go (Bun):
//   testOrResearchOpen  a Tester or Researcher of the squad is requested, or is live without a verdict of its
//                       current generation. A kept one that finished does not count, nor one whose request was
//                       refused or whose start was given up (nothing starts it again without a new wish).
//   wrapUpAnswered      the Lead took a turn after the poke of this same set of units.
import type { Row, Store } from "../core/store.ts";
import { wakeSubject } from "../pause/wake.ts";
import { answered } from "./at-rest.ts";
import { finishOf } from "./finish-read.ts";
import { view } from "./member-state.ts";

export function testOrResearchOpen(store: Store, project: string, topic: string): boolean {
  const ms = store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND role IN ('tester', 'researcher') AND COALESCE(status, '') != 'gone' AND COALESCE(want, '') != 'gone'")
    .all(project, topic) as Row[];
  return ms.some((m) => !/^(rejected|failed)/.test(String(m.want_result ?? ""))
    && (m.wt ? view(store, m) === "running" && !finishOf(store, m) : m.want === "running"));
}

// The answer is kept on the poke's own episode, so a later unreadable or restarted Lead does not lose it. A squad
// that got more work after the answer and is all done again (all_done_at is newer) has not been answered.
export function wrapUpAnswered(store: Store, project: string, topic: string, lead: string, episode: string, now: number): boolean {
  const key = { project, subject: lead, kind: "wake:all-done" }, row = store.get("episodes", key);
  if (!row || row.episode_key !== episode) return false;
  const doneAt = Number(store.get("squads", { project, topic })?.all_done_at ?? 0);
  if (row.state === "answered") return doneAt <= Number(row.observed_at);
  if (row.state !== "poking") return false;
  // A poke that waits for the Lead's prompt, or never went out, has no answer yet; one that did counts from when it was typed.
  const sent = store.get("episodes", { project, subject: wakeSubject(lead, "all-done"), kind: "action:poke" });
  if (sent && ["pending", "running", "dropped", "failed"].includes(String(sent.state))) return false;
  const at = Number(sent?.ended_at ?? row.observed_at);
  if (doneAt > at || !answered(store, project, topic, lead, at)) return false;
  store.upsert("episodes", key, { state: "answered", next_at: null, observed_at: now });
  return true;
}
