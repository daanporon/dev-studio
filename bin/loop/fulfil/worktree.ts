// fulfil/worktree.ts — kind `worktree.remove`: the removed sweep step 1d, a leftover worktree is removed, never
// by force without a rule that allows it. Ported from the removed sweep and the old shell lib at origin/main
// 898381d; archive-leftovers U1 replaced its rule, fix-recurring-loop-notes U2 the rule below.
//
// The gate, run before anything is touched and again right before the removal (it re-reads the rows and never
// trusts the payload):
//   a member of any squad of the project, not gone, is on the folder              dropped (the next episode looks again)
//   the squad is archived (its row `closed` and its wish `gone`; an import prune's
//   `closed` alone keeps the live rule)                                           removed, whatever it holds, nothing saved
//   a live squad's tree whose every change is on the default branch (tidy.ts
//   leftoverCheck, the default branch fetched once per repo per DS_LOOP_LIFECYCLE_RETRY_S;
//   an ignored file outside the sweep's allowed top-level dirs, as .env, keeps it) removed
//   a live squad's tree with no uncommitted or untracked file (wt-probe.ts, dev-studio's
//   own files and the copied-out agent folders aside) whose PR merged                removed; its branch stays
//   else                                                                           left, with no note and no card
// Then: the worktree's exposed entries end and their stop commands run (squad/exposed.ts removalHold: waits),
// terminal-close-worktree, the close-time tidy (tidy.ts closeTidy.before: cleanup_on_close and leftover
// processes), the gate again, the close's rescue of its pages and notes (io/rescue.ts; a failed or capped copy
// leaves a live squad's tree, never an archived one's), `refs/ds-leftovers/<folder>` set to HEAD (so a detached
// HEAD's commits survive), worktree-rm, forced (the branch is kept), and on success the Claude temp dir
// (closeTidy.after) and drop-leftover.
//   (U11c: a squad on a contract backend: the contract's terminal.close and its provider's removal, by path)
//
// Leaving a tree is a done action, not a failure: the reconciler's next episode tries again. A note (event
// `leftover_note`) is once per cause: the episodes row (kind `leftover-note`) holds the last cause noted and goes
// with the worktree. Only an archived squad's removal that itself fails counts: after TRIES of them the loop raises
// one card (kind `leftover_stuck`) and keeps trying; the episodes row (kind `leftover-refused`) holds the count, and
// alerts.ts alertGone clears the card once the folder goes. A live squad's leftover raises none.
// It runs in the background: a removal deletes a whole tree and must not hold up the tick.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Action } from "../core/plugins.ts";
import { alert, type Exec, type Fulfiller, type Result } from "../core/actuator.ts";
import { spawn } from "../io/orca.ts";
import { ROOT, type Row, type Store } from "../core/store.ts";
import { actionBlock } from "../pause/pause.ts";
import { mergedUnit } from "../pause/pause-conditions.ts";
import { wtProbe } from "../io/wt-probe.ts";
import { closeTidy, fetchTarget, leftoverCheck, leftoverFingerprint, rescuedNote, type LeftoverCheck } from "../io/tidy.ts";
import { NOTE_DIRS, rescuePages } from "../io/rescue.ts";
import { removalHold } from "../squad/exposed.ts";
import { closedLeftoverAdvice } from "../squad/project-removal.ts";
import { payloadOf, type ActionPayload } from "../core/kinds.ts";
import { byContract, contractCloseTerminals, contractRemoveTree } from "../squad/removal.ts";

export type P = ActionPayload<"worktree.remove">;

// Rebuildable top-level dirs, and dev-studio's own per-worktree files (OURS in bin/loop/io/wt-probe.ts).
export const ALLOWED = new Set(["node_modules/", ".devenv/", ".direnv/", "dist/", "build/", "target/", ".turbo/", ".next/", "CLAUDE.local.md", ".claude/"]);
const noteKey = (a: Action, wt: string) => ({ project: a.project, subject: wt, kind: "leftover-note" });

export const TRIES = 3;
export const STUCK_KIND = "leftover_stuck";
export const REFUSED = "leftover-refused";
// The episode rows a leftover has; they go with its tree.
const ROWS = ["leftover-note", "leftover-check", REFUSED];
const forget = (x: Exec, project: string, wt: string) => {
  for (const kind of ROWS) x.store.db.run("DELETE FROM episodes WHERE project = ? AND subject = ? AND kind = ?", [project, wt, kind]);
};

export function note(a: Action, x: Exec, p: P, cause: string, text: string): Result {
  const key = noteKey(a, p.wt!);
  if (x.store.get("episodes", key)?.state !== cause) {
    x.store.upsert("episodes", key, { squad: a.squad ?? null, state: cause, result: text, source: "loop", observed_at: x.now });
    x.store.event("leftover_note", { project: a.project, squad: a.squad, unit: p.unit ?? null, payload: { wt: p.wt, path: p.path, cause, text } });
  }
  return { done: true, result: `left: ${cause}` };
}

// The `git status --porcelain --ignored=matching` lines for ignored files the removal would lose: outside
// the allowed dirs, and not a note the rescue copies out first (a folder of notes is listed file by file).
export async function stray(path: string, status: string): Promise<boolean | null> {
  const lines = status.split("\n").filter((l) => l.startsWith("!! ") && !ALLOWED.has(l.slice(3).replace(/\/.*$/, "/")));
  for (const l of lines) {
    const p = l.slice(3);
    if (!NOTE_DIRS.some((d) => p === `${d}/` || p.startsWith(`${d}/`))) return true;
    if (!p.endsWith("/")) { if (!rescuedNote(p)) return true; continue; }
    const r = await spawn(["git", "-C", path, "ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", p], {}, 60_000);
    if (r.code !== 0) return null;
    if (r.out.split("\0").filter(Boolean).some((f) => !rescuedNote(f))) return true;
  }
  return false;
}

export const leftText = (c: LeftoverCheck) => `left: ${c.commits.length} commit${c.commits.length === 1 ? "" : "s"}, ${c.n_differ} file${c.n_differ === 1 ? "" : "s"} not on main`;

// archive-leftovers U3: the check's result, one episode per leftover (kind `leftover-check`, subject the worktree).
// `result` holds it and `episode_key` its fingerprint; both are written only when the fingerprint changes, so
// `observed_at` (bumped on every probe) says when the tree was last looked at. It goes with the tree.
export async function record(a: Action, x: Exec, p: P, path: string, check: LeftoverCheck): Promise<void> {
  const fingerprint = await leftoverFingerprint(path, check);
  if (!fingerprint) return;
  const key = { project: a.project, subject: p.wt!, kind: "leftover-check" };
  const old = x.store.get("episodes", key);
  if (old && old.episode_key === fingerprint) { x.store.upsert("episodes", key, { observed_at: x.now }); return; }
  const head = await spawn(["git", "-C", path, "rev-parse", "-q", "--verify", "HEAD"], {}, 30_000);
  const result = { at: x.now, safe: check.safe, commits: check.commits, differ: check.differ, n_differ: check.n_differ,
    target: check.target, target_sha: check.target_sha, head: head.code === 0 ? head.out.trim() : null, fingerprint };
  x.store.upsert("episodes", key, { squad: a.squad ?? null, state: check.safe ? "safe" : "look-first", source: "loop",
    episode_key: fingerprint, result: JSON.stringify(result), observed_at: x.now });
}
// The check: a reason to leave the tree, or the check itself when it is safe to remove.
async function safe(a: Action, x: Exec, p: P, path: string): Promise<Result | { check: LeftoverCheck }> {
  const check = await leftoverCheck(path);
  if (!check) return note(a, x, p, "probe-failed", `leftover ${path} (${p.unit ?? ""}): worktree probe failed — left as is`);
  await record(a, x, p, path, check);
  if (!check.safe) return { done: true, result: leftText(check) };
  const ignored = await spawn(["git", "-C", path, "status", "--porcelain", "--ignored=matching"], {}, 60_000);
  if (ignored.code !== 0) return { done: true, result: "left: ignored files unknown" };
  const lost = await stray(path, ignored.out);
  if (lost == null) return { done: true, result: "left: ignored files unknown" };
  if (lost) return { done: true, result: "left: ignored files" };
  return { check };
}

/** Archived: the squad's row reads `closed` and its wish is `gone` (an import prune's `closed` alone is not). */
export function archivedSquad(store: Store, project: string, topic: string): boolean {
  const s = store.get("squads", { project, topic });
  return s?.status === "closed" && s?.want === "gone";
}

/** A member of any squad of the project, not gone, on this folder (by its worktree id or its path): who, or null. */
export function memberOn(store: Store, project: string, wt: string, path: string): string | null {
  const m = store.db.query(`SELECT squad, role, suffix FROM members WHERE project = ? AND COALESCE(status, '') != 'gone'
    AND (wt = ? OR (instr(wt, '::') > 0 AND substr(wt, instr(wt, '::') + 2) = ?)) ORDER BY id DESC LIMIT 1`).get(project, wt, path) as Row | null;
  return m ? `${m.role}${m.suffix ? `-${m.suffix}` : ""} of squad ${m.squad}` : null;
}

/** The leftover's PR merged: its unit's PR, or a PR from its branch. */
function prMerged(store: Store, project: string, topic: string, p: P): boolean {
  const u = p.unit ? store.get("units", { project, squad: topic, slug: p.unit }) : null;
  if (u?.pr && mergedUnit(store, u)) return true;
  const branch = String(p.branch ?? ""), sq = store.get("squads", { project, topic });
  const nwo = store.get("config", { project, file: "github", key: `repo:${sq?.repo}` })?.value;
  return !!branch && branch !== "HEAD" && !!nwo
    && !!store.db.query("SELECT 1 FROM observed_prs WHERE project = ? AND repo = ? AND head = ? AND state = 'MERGED' AND gone_at IS NULL").get(project, String(nwo), branch);
}

// fix-recurring-loop-notes U2: the rule (see the top of this file). `archived` marks the archived squad's pass.
export async function gate(a: Action, x: Exec, p: P, path: string): Promise<Checked> {
  const on = memberOn(x.store, a.project!, p.wt!, path);
  if (on) return { dropped: `${on} is on the folder` };
  if (archivedSquad(x.store, a.project!, p.topic!)) return { check: null, how: "squad archived", archived: true };
  const got = await safe(a, x, p, path);
  if ("check" in got) return { ...got, how: "all on main" };
  if (!prMerged(x.store, a.project!, p.topic!, p)) return got;
  const probe = await wtProbe(path, 120_000, { skipAgentDirs: true });
  if (probe.code !== 0 || probe.out.split("\t")[0] !== "0") return got;
  return { check: null, how: "PR merged" };
}

/** `refs/ds-leftovers/<folder>` set to HEAD before a removal, so its commits outlive the branch (a detached HEAD's
 *  too; a worktree id holds `::` and is no ref name). Why it failed, or null (a tree with no commit has none). */
export async function keepRef(path: string): Promise<string | null> {
  const head = await spawn(["git", "-C", path, "rev-parse", "-q", "--verify", "HEAD"], {}, 30_000);
  if (head.code !== 0) return null;
  const ref = await spawn(["git", "-C", path, "update-ref", `refs/ds-leftovers/${basename(path)}`, head.out.trim()], {}, 30_000);
  return ref.code === 0 ? null : `update-ref: ${ref.err.trim() || `exit ${ref.code}`}`;
}

// The state file a squad's leftover record lives in: the live `squads/<topic>.json`, else (a closed squad) the newest
// `archive/<topic>-<stamp>.json` that still names the tree.
function recordFile(root: string, project: string, topic: string, wt: string): string | null {
  const live = join(root, project, "squads", `${topic}.json`);
  if (existsSync(live)) return live;
  const dir = join(root, project, "archive"), re = new RegExp(`^${topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d{8}-\\d{6}\\.json$`);
  let names: string[] = [];
  try { names = readdirSync(dir).filter((f) => re.test(f)).sort().reverse(); } catch { /* no archive folder */ }
  for (const f of names) {
    try { if ((JSON.parse(readFileSync(join(dir, f), "utf8")).leftovers ?? []).some((l: { wt?: string }) => l?.wt === wt)) return join(dir, f); } catch { /* unreadable */ }
  }
  return null;
}

async function dropRecord(x: Exec, project: string, topic: string, wt: string): Promise<boolean> {
  const state = recordFile(x.store.root, project, topic, wt);
  if (!state) return true;
  return (await spawn([join(ROOT, "bin", "role", "squad-state.sh"), state, "drop-leftover", wt], { DS_STATE_ROOT: x.store.root }, 30_000)).code === 0;
}

// The squad's row keeps a gone folder's record until the state file lost it (lifecycle.ts leftoverStep); then it goes too.
function dropRowRecord(store: Store, project: string, topic: string, wt: string): void {
  const row = store.get("squads", { project, topic });
  if (!row?.doc) return;
  try {
    const doc = JSON.parse(String(row.doc)) as Row;
    if (!Array.isArray(doc.leftovers) || !doc.leftovers.some((l: Row) => l?.wt === wt)) return;
    store.db.run("UPDATE squads SET doc = ? WHERE id = ?", [JSON.stringify({ ...doc, leftovers: doc.leftovers.filter((l: Row) => l?.wt !== wt) }), Number(row.id)]);
  } catch { /* an unreadable doc is the reconciler's */ }
}

// The gate's pass: the check it removed on (null when the rule needs none), how it passed, and whether the squad is
// archived (then a failed or capped rescue does not keep the tree).
export type Pass = { check: LeftoverCheck | null; how?: string; archived?: boolean };
export type Checked = Result | Pass;
// archive-leftovers U4: the removal's steps after the fetch, shared with the board's Remove (fulfil/leftover-remove.ts).
// `gate` is the check run before anything is touched and again after the tidy (it returns why to leave the tree, or
// the check); `save` runs after the rescue, right before the removal, and returns why it failed (nothing is removed).
// Returns the gate's pass the tree was removed on, or the Result that left it.
export async function removeLeftover(a: Action, x: Exec, p: P, gate: (path: string) => Promise<Checked>,
  save?: (path: string, check: LeftoverCheck | null) => Promise<string | null>): Promise<Result | { removed: Pass }> {
  const { wt, path } = p as { wt: string; path: string };
  const first = await gate(path);
  if (!("check" in first)) return first;

  const block = actionBlock(x.store, a);
  if (block) return block === "paused" ? { wait: block } : { dropped: block };
  // exposed-cleanup U2: end what this worktree exposed and run its stop commands before the tree goes.
  const stops = removalHold(x.store, a.project, wt, "worktree-removed", x.now);
  if (stops) return { wait: stops };
  // U11c: a squad on a contract backend closes and removes through its contract and its provider, by path.
  const w = { project: a.project, squad: p.topic, wt, path }, contract = byContract(x.store, w);
  if (contract) {
    // No backend drops a contract terminal with its tree (Orca's worktree-rm does): one left open keeps it.
    if ((await contractCloseTerminals(a, x, w)).code !== 0) return { done: true, result: "left: terminals not closed" };
  } else await x.act.orca.run("terminal-close-worktree", [`id:${wt}`], { env: x.act.childActivity(x.store, a) });
  if (actionBlock(x.store, a)) return { wait: "activity changed before removal" };
  // U1 (KTD10): the project's cleanup_on_close, then stop what is still running in the tree, then probe again.
  const tidy = await closeTidy.before(a, x, path);
  const again = await gate(path);
  if (!("check" in again)) return again;
  // As a close does (lavish-docs-not-stored U3): its pages and notes are copied out before the tree goes.
  const m = x.store.db.query("SELECT role, suffix FROM members WHERE project = ? AND wt = ? ORDER BY id DESC").get(a.project, wt) as { role: string; suffix: string | null } | null;
  const label = m ? (m.suffix ? `${m.role}-${m.suffix}` : m.role) : `builder-${p.unit ?? "leftover"}`;
  const saved = await rescuePages(x.store, a.project, p.topic!, label, path);
  if (saved.count > 0) x.store.event("pages_rescued", { project: a.project, squad: p.topic!, member: wt,
    payload: { wt, path, dest: saved.dest, count: saved.count, bytes: saved.bytes, same: saved.same, capped: saved.capped, listed: saved.listed, files: saved.files.slice(0, 20) } });
  // An archived squad's tree goes whatever the rescue managed (the operator archived it: nothing is saved).
  if (!again.archived) {
    if (!saved.ok) return note(a, x, p, "rescue-failed", `leftover ${path}: its pages could not be copied out (${saved.why}) — left as is`);
    if (!saved.listed || saved.capped > 0) return note(a, x, p, "rescue-incomplete", `leftover ${path}: not every page could be copied out — left as is`);
  }
  if (save) {
    const failed = await save(path, again.check);
    if (failed) return { done: true, result: `left: save failed: ${failed}` };
  }
  if (actionBlock(x.store, a)) return { wait: "activity changed before removal" };
  const kept = await keepRef(path);
  if (kept) return note(a, x, p, "ref-failed", `leftover ${path}: its commits could not be kept under refs/ds-leftovers (${kept}) — left as is`);
  // Forced: the gate just allowed it (everything on main, a merged PR with nothing uncommitted, an archived
  // squad, or the board's Remove of the very tree the operator looked at); a non-forced removal refuses any dirty tree.
  const rm = contract ? await contractRemoveTree(a, x, w, true) : await x.act.orca.run("worktree-rm", [`id:${wt}`, "force"], { env: x.act.childActivity(x.store, a) });
  if (rm.code !== 0) return note(a, x, p, "rm-refused", `leftover ${path} still refused by worktree-rm — left as is`);
  await closeTidy.after(a, x, path, tidy);
  forget(x, a.project!, wt);
  // The tree is gone either way: a record this could not drop, the reconciler drops as gone.
  await dropRecord(x, a.project, p.topic!, wt);
  return { removed: again };
}

async function remove(a: Action, x: Exec, p: P): Promise<Result> {
  const { wt, path } = p as { wt: string; path: string };
  // The reconciler saw the folder gone: only the state file still names it.
  if (p.gone && !existsSync(path)) {
    forget(x, a.project!, wt);
    if (await dropRecord(x, a.project, p.topic!, wt)) dropRowRecord(x.store, a.project!, p.topic!, wt);
    return { done: true, result: "dropped: folder gone" };
  }
  // The live rule compares with the default branch; an archived squad's tree needs no fetch.
  if (!archivedSquad(x.store, a.project!, p.topic!)) {
    const fetched = await fetchTarget(path, x.now);
    if (fetched.error) x.store.event("leftover_fetch_failed", { project: a.project, squad: a.squad, unit: p.unit ?? null, payload: { wt, path, error: fetched.error } });
  }
  let archived = false;
  const r = await removeLeftover(a, x, p, async (path) => {
    const g = await gate(a, x, p, path);
    archived = "check" in g && !!g.archived;
    return g;
  });
  if ("removed" in r) return { done: true, result: `removed: ${r.removed.how}` };
  const key = { project: a.project, subject: wt, kind: REFUSED };
  // A live squad's leftover is kept with no count and no card (a card raised before clears: alerts.ts alertGone).
  if (!archived) {
    x.store.db.run("DELETE FROM episodes WHERE project = ? AND subject = ? AND kind = ?", [a.project, wt, REFUSED]);
    return r;
  }
  // A wait or a drop is no refusal; anything else after an archived squad's gate is the removal itself failing.
  if (!("done" in r)) return r;
  const old = x.store.get("episodes", key), before = old?.state === ARCHIVED ? JSON.parse(String(old.result)) as Refused : null;
  const now: Refused = { tries: (before?.tries ?? 0) + 1, carded: !!before?.carded, why: String(r.result) };
  const write = () => x.store.upsert("episodes", key, { squad: a.squad ?? null, state: ARCHIVED, result: JSON.stringify(now), source: "loop", observed_at: x.now });
  write();
  if (now.tries >= TRIES && !now.carded && await stuckCard(a, x, p, now.why)) { now.carded = true; write(); }
  return r;
}

// The `leftover-refused` row's state for an archived squad's tree: one signature, so a moved main or another
// cause of failure raises no second card.
const ARCHIVED = "archived";

type Refused = { tries: number; carded: boolean; why: string };

// The one card of an archived squad's leftover whose removal failed TRIES times; the loop keeps trying. false: not
// raised now (its `work_left` card is still open, or alerts.sh failed), so a later episode asks again. alerts.ts
// alertGone clears it once the folder goes.
async function stuckCard(a: Action, x: Exec, p: P, why: string): Promise<boolean> {
  const { wt, path } = p as { wt: string; path: string }, project = a.project!, topic = p.topic!;
  let cards: { kind?: string; wt?: string }[] = [];
  try { cards = JSON.parse(readFileSync(join(x.store.root, project, "alerts.json"), "utf8")).alerts ?? []; } catch { /* no cards yet */ }
  if (cards.some((c) => c.kind === "work_left" && c.wt === wt)) return false;
  const noted = x.store.get("episodes", noteKey(a, wt));
  const reason = noted?.result && why === `left: ${noted.state}` ? String(noted.result) : why;
  const unit = p.unit ?? null;
  const o = await alert(x.store, project, `leftover-stuck.${topic}.${unit ?? "leftover"}`, `leftover-stuck:${wt}@${ARCHIVED}`,
    `The loop could not remove the leftover worktree ${path} of archived squad ${topic} in ${TRIES} tries: ${reason}. It keeps trying. To remove it by hand: ${closedLeftoverAdvice(x.store, project, path)}.`,
    { title: "Leftover worktree cannot be removed", option: "Seen", why: "the worktree stays on disk until the removal works",
      fields: { kind: STUCK_KIND, squad: topic, wt, sig: ARCHIVED, ...(unit ? { unit } : {}) }, who: { squad: topic, member: wt, unit } });
  return o.code === 0;
}

const worktree: Fulfiller = {
  name: "worktree",
  kinds: ["worktree.remove"],
  run: () => [],
  // The directory went meanwhile: the reconciler drops that record itself.
  stale: (a) => !(a.payload as P | null)?.gone && !existsSync(String((a.payload as P | null)?.path ?? "")),
  exec(a, x) {
    const p = payloadOf<"worktree.remove">(a);
    if (!a.project || !p.topic || !p.wt || !p.path) return { failed: "a leftover removal needs a project, a topic, a worktree and a path" };
    return { background: remove(a, x, p) };
  },
};
export default worktree;
