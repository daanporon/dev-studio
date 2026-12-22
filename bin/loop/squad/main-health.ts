// main-health.ts — how a repo's default branch stands, per workflow: what observers/main-health.ts keeps and
// reconcilers/main-red.ts, reconcilers/alerts.ts and fulfil/studio.ts read.
//
// Two kinds of host-wide `episodes` rows (project ''):
//   main-read    subject `<owner/name>`: the newest good read of the repo's runs (`observed_at`, 0 before the
//                first), when it is due again (`next_at`), the failed reads in a row (`count`).
//   main-health  subject `<owner/name>|<workflow id>`: `state` green | red | never-green, `observed_at` the read it
//                is from, `episode_key` the red spell's key, `result` the Health below.
// A red spell starts at the first failed run after a green one and ends with the next green one; its key is that
// first failed run's id. What the operator answered (`stage`) lives in the spell, so it ends with it.
import type { Row, Store } from "../core/store.ts";
import { RUN_FAILED, type BranchRun } from "../observers/github.ts";
import { isTestProject } from "../settings/projects.ts";
import { HEALTH_KIND, READ_KIND } from "./main-wait.ts";
import { freeName, NAME_MAX, takenNames } from "./squad-name.ts";

export const MAIN_CARD = "main_red";
export const START_FIX = "Start a fix", SOMEONE = "Someone else has it", IGNORE = "Ignore until green";
export const RED_AFTER_S = 45 * 60, REMIND_AFTER_S = 24 * 3600;
export { HEALTH_KIND, READ_KIND };

/** wait: someone else has it, one reminder to come; done: that reminder is answered; the other two end the asking. */
export type Stage = "wait" | "done" | "fix" | "ignore";
export type Spell = { run: number; sha: string; at: number; twice: boolean; project: string; stage?: Stage; answered_at?: number; fix?: { project: string; topic: string } };
export type Health = { name: string; branch: string; seen: boolean; last: { id: number; sha: string; at: number; ok: boolean }; spell: Spell | null };
export type Main = { subject: string; repo: string; read: number; health: Health };

/** One workflow's health after a read of its runs, or what it was when they say nothing new. */
export function judge(was: Health | null, runs: BranchRun[], branch: string, project: string, at: number): Health | null {
  const ok = (r: BranchRun) => r.conclusion === "success";
  const done = runs.filter((r) => r.status === "completed" && (ok(r) || RUN_FAILED.has(r.conclusion ?? ""))).sort((a, b) => b.id - a.id);
  if (!done.length) return was;
  const newest = done[0], green = done.find(ok), seen = !!was?.seen || !!green;
  // The run read last is going again: how it ends decides, not the older run now on top.
  if (was && newest.id < was.last.id) return { ...was, seen };
  const again = was?.last.id === newest.id && was.last.ok === ok(newest);
  const last = { id: newest.id, sha: newest.head, at: again ? was!.last.at : newest.at ?? at, ok: ok(newest) };
  const next = { name: newest.name, branch, seen, last };
  if (last.ok) return { ...next, spell: null };
  // A run read green that fails when it is run again keeps its id, and is itself the first red one.
  const flipped = done.some((r) => r.id === was?.last.id && !ok(r));
  const wasGreen = !was?.last.ok ? 0 : flipped ? was.last.id - 1 : was.last.id;
  const since = Math.max(green?.id ?? 0, wasGreen), reds = done.filter((r) => r.id > since);
  // A green run at or after the one read last ended that spell between two reads.
  const old = was?.spell && !(green && green.id >= was.last.id) ? was.spell : null;
  const twice = reds.length > 1;
  if (old) return { ...next, spell: { ...old, twice: old.twice || twice || newest.id > was!.last.id } };
  const first = reds[reds.length - 1];
  return { ...next, spell: { run: first.id, sha: first.head, at: first.at ?? at, twice, project } };
}

/** Is main red by this workflow: seen green once, and failed twice in a row or for 45 minutes. */
export const isRed = (m: Main): boolean => {
  const { seen, spell, last } = m.health;
  return seen && !!spell && (spell.twice || m.read - last.at >= RED_AFTER_S);
};

/** The card the spell is due by the newest read: the first one, or the one reminder a day after "Someone else has it". */
export function cardDue(m: Main): "first" | "reminder" | null {
  const s = m.health.spell;
  if (!s || !isRed(m)) return null;
  if (!s.stage) return "first";
  return s.stage === "wait" && m.read - (s.answered_at ?? m.read) >= REMIND_AFTER_S ? "reminder" : null;
}

const healthOf = (row: Row | null): Health | null => { try { return JSON.parse(String(row?.result)) as Health | null; } catch { return null; } };

const mainRow = (row: Row | null): Main | null => {
  const health = healthOf(row), subject = String(row?.subject);
  return row && health ? { subject, repo: subject.split("|")[0], read: Number(row.observed_at), health } : null;
};

export const mainOf = (store: Store, subject: string): Main | null => mainRow(store.get("episodes", { project: "", subject, kind: HEALTH_KIND }));

export const mains = (store: Store): Main[] =>
  (store.db.query("SELECT subject, observed_at, result FROM episodes WHERE project = '' AND kind = ? ORDER BY subject").all(HEALTH_KIND) as Row[]).map(mainRow).filter((m) => m !== null);

export function saveMain(store: Store, subject: string, health: Health, at: number): void {
  store.upsert("episodes", { project: "", subject, kind: HEALTH_KIND }, { state: health.last.ok ? "green" : health.seen ? "red" : "never-green",
    episode_key: health.spell ? String(health.spell.run) : null, started_at: health.spell?.at ?? health.last.at, result: JSON.stringify(health), source: "loop", observed_at: at });
}

/** The projects whose squads work in each repo: one with an open squad first, then by label. The first owns its cards. */
export function repoOwners(store: Store): Map<string, string[]> {
  const rows = store.db.query(`SELECT c.value AS repo, s.project, MAX(COALESCE(s.status, '') NOT IN ('closed', 'gone', 'done')) AS open
    FROM squads s JOIN config c ON c.project = s.project AND c.file = 'github' AND c.key = 'repo:' || s.repo
    WHERE c.value != '' GROUP BY c.value, s.project ORDER BY c.value, open DESC, s.project`).all() as { repo: string; project: string }[];
  const out = new Map<string, string[]>();
  for (const r of rows) if (!isTestProject(r.project)) out.set(r.repo, [...(out.get(r.repo) ?? []), r.project]);
  return out;
}

export const runUrl = (repo: string, run: number) => `https://github.com/${repo}/actions/runs/${run}`;

export function mainCard(m: Main, reminder: boolean) {
  const { name, branch, spell } = m.health, s = spell!;
  const how = reminder ? "is still failing, 24 hours after your answer" : s.twice ? "failed twice in a row" : "failed, and no run has passed for 45 minutes";
  return {
    title: reminder ? `Main is still red: ${name}` : `Main is red: ${name}`,
    text: `The workflow ${name} on ${branch} of ${m.repo} ${how}. First bad commit: ${s.sha.slice(0, 8)}. Run: ${runUrl(m.repo, m.health.last.id)}`,
    why: reminder ? `"${SOMEONE}" now means no more cards until it passes. "${IGNORE}" also stops counting this workflow until then.`
      : `"${START_FIX}" starts one squad on it. "${SOMEONE}" asks again once if it is still red in 24 hours. "${IGNORE}" stops counting this workflow until it passes.`,
    fields: { main: m.subject, spell: String(s.run), reminder, options: [START_FIX, SOMEONE, IGNORE], acts_on_answer: true },
  };
}

export type MainCard = { main: string; spell: string; reminder: boolean };
/** The card's spell from its stored fields, or null when it is another kind of card. */
export const mainCardOf = (doc: Row): MainCard | null =>
  doc?.kind === MAIN_CARD && typeof doc.main === "string" ? { main: doc.main, spell: String(doc.spell), reminder: doc.reminder === true } : null;

/** Why the card no longer asks anything, or null while its question stands. */
export function mainCardOver(store: Store, c: MainCard): string | null {
  const s = mainOf(store, c.main)?.health.spell;
  if (!s || String(s.run) !== c.spell) return "main is green again";
  return s.stage === (c.reminder ? "wait" : undefined) ? null : "it was answered";
}

/** Records what the operator answered; Start a fix files its one squad here. Call it in a transaction. */
export function answerMain(store: Store, project: string, c: MainCard, said: string, at: number, by: string): Record<string, unknown> {
  const over = mainCardOver(store, c);
  if (over) return { main: over };
  const m = mainOf(store, c.main)!, s = m.health.spell!;
  const stage: Stage = said === START_FIX.toLowerCase() ? "fix" : said === IGNORE.toLowerCase() ? "ignore" : c.reminder ? "done" : "wait";
  const out: Record<string, unknown> = { main: stage };
  if (stage === "fix") {
    const topic = freeName(fixName(m.health.name), takenNames(store, project));
    const { row } = store.requestAny("squad-start", { framing: fixBrief(m), slug: topic, type: "feature", start: "fix", by }, { project, by });
    s.fix = { project, topic };
    Object.assign(out, { squad: topic, squad_start: row.id });
  }
  saveMain(store, m.subject, { ...m.health, spell: { ...s, stage, answered_at: at } }, m.read);
  return out;
}

// `fix-main-<workflow>`, cut at a word so a `-2` still fits the longest squad name.
function fixName(workflow: string): string {
  let name = "fix-main";
  for (const w of (workflow.toLowerCase().match(/[a-z0-9]+/g) ?? []).slice(0, 2)) if (`${name}-${w}`.length <= NAME_MAX - 3) name += `-${w}`;
  return name;
}

function fixBrief(m: Main): string {
  const { name, branch, last, spell } = m.health, s = spell!;
  return `Main is red: the workflow "${name}" fails on ${branch} of ${m.repo}. Find out why and make it green again.

- First bad commit: ${s.sha}
- First failed run: ${runUrl(m.repo, s.run)}
- Newest failed run: ${runUrl(m.repo, last.id)}

Read the failed run's log first. Fix the cause in one small PR and nothing else. If undoing a commit on ${branch} is
the better fix, propose that to the operator instead of doing it. If the cause is outside the repo (the runner, a
service, an expired secret), say so and stop.
`;
}
