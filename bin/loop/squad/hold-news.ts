// hold-news.ts — a held unit's PR tells the Lead about a new blocker (squads-stuck-after-account-reset U1).
//
// A running hold (squad/running-hold.ts) keeps every PR step for the unit quiet, the Lead's messages included.
// So a PR that gains threads, a conflict, a red check or a change request while the hold is on went unseen for
// days. Here the loop still sends nothing to the Builder and merges nothing, but the Lead gets one message per
// new kind of blocker. The first tick under a hold records the kinds already there without a message (the Lead
// held the unit knowing them); a kind that clears and comes back under the same hold is not sent twice, and a
// new hold (another why) starts fresh. The state is the `lifecycle:hold-news` episode's `result` (JSON).
import { createHash } from "node:crypto";
import type { Row, Store } from "../core/store.ts";
import { sendMessage } from "../messages/messages.ts";
import { expectedChecks, failedChecks } from "../observers/github.ts";
import type { RunningHold } from "./running-hold.ts";

export const HOLD_NEWS = "lifecycle:hold-news";
type Seen = { hold: string; seen: string[] };

const KINDS = ["threads", "conflicting", "checks-failing", "changes-requested"] as const;
const reasonsOf = (pr: Row): string[] => { try { return String(JSON.parse(String(pr.reasons ?? '""'))).split(",").filter(Boolean); } catch { return []; } };
const docOf = (pr: Row): Row => { try { return JSON.parse(String(pr.doc ?? "{}")) as Row; } catch { return {}; } };
const holdHash = (h: RunningHold): string => createHash("sha1").update(`${h.why}|${h.pr ?? ""}`).digest("hex").slice(0, 8);

// The blocker kinds on a PR row that a hold's Lead should hear about.
export function holdKinds(pr: Row): string[] {
  const list = reasonsOf(pr);
  return KINDS.filter((k) => k === "threads" ? list.some((r) => r.startsWith("threads:")) : list.includes(k));
}

function text(store: Store, project: string, pr: Row, kind: string): string {
  const list = reasonsOf(pr);
  if (kind === "threads") return `${list.find((r) => r.startsWith("threads:"))!.slice(8)} unanswered review thread(s)`;
  if (kind === "conflicting") return "it conflicts with the base";
  if (kind === "changes-requested") return "changes were requested on it";
  const names = failedChecks(docOf(pr), expectedChecks(store, project)).map((c) => c.name);
  return names.length ? `a failing check: ${names.join(", ")}` : "a failing check";
}

// Called each tick for a unit under a running hold whose PR is open. Returns nothing: it only writes the episode and messages.
export function holdNews(store: Store, project: string, topic: string, slug: string, hold: RunningHold, pr: Row, now: number): void {
  const k = { project, subject: `${topic}/${slug}`, kind: HOLD_NEWS };
  const hash = holdHash(hold), kinds = holdKinds(pr);
  let had: Seen | null = null;
  try { const r = store.get("episodes", k)?.result; had = r ? JSON.parse(String(r)) as Seen : null; } catch { had = null; }
  const fresh = !had || had.hold !== hash;
  const seen = new Set(fresh ? [] : had!.seen);
  const news = fresh ? [] : kinds.filter((x) => !seen.has(x));
  for (const kind of kinds) seen.add(kind);
  for (const kind of news) {
    const sf = `~/.dev-studio/state/${project}/squads/${topic}.json`;
    sendMessage(store, { to: { project, squad: topic, role: "lead", suffix: "" }, from: { project, squad: topic, role: "loop", suffix: "", member: null },
      subject: `Held unit ${slug}: new blocker on its PR`,
      body: `Unit ${slug} is on hold (${hold.why}) and its PR #${pr.pr} has a new blocker: ${text(store, project, pr, kind)}. The hold keeps the loop quiet on this unit. Release it with \`squad-state.sh ${sf} set-unit-hold ${slug} off\`, or tell its Builder yourself.`,
      key: `hold-news:${topic}/${slug}:${hash}:${kind}` }, now);
  }
  store.upsert("episodes", k, { squad: topic, state: "held", source: "loop", started_at: now, observed_at: now, result: JSON.stringify({ hold: hash, seen: [...seen] } satisfies Seen) });
}
