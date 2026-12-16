// repo-refresh.ts — keep a long-running role's own worktree on the repo's current code. A Lead, Thinker or Studio
// lives for days in one worktree, so its tick (commands/watch-ts.ts repoRefreshed) fetches origin's default branch
// and fast-forwards that worktree when nothing in it can be lost: never a reset, checkout, stash or forced update.
// It answers one `REPO:` line when the repo's rules files changed, else nothing.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freshBase, git } from "../loop/io/worktrees.ts";

/** Fetch a repo at most once in this long; its worktrees share refs, so the stamp is in the common git dir. */
const FETCH_EVERY_S = 600;
export const FETCH_STAMP = "ds-refresh-fetch";
// Per worktree: the last set of newer rules a tree that stays was told about.
const TOLD = "ds-repo-told";
const RULES = ["AGENTS.md", "CLAUDE.md", ".claude/skills/**", ".claude/rules/**", ".agents/skills/**"].map((p) => `:(top,glob)**/${p}`);
const SHOWN = 20;

const read = (f: string): string => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const write = (f: string, text: string): void => { try { writeFileSync(f, text); } catch { /* best effort */ } };

/** Origin's default branch as this host last fetched it; null with none. */
async function defaultRef(dir: string, common: string): Promise<string | null> {
  const stamp = join(common, FETCH_STAMP), now = Math.floor(Date.now() / 1000);
  let base: string | null = null;
  try {
    const was = JSON.parse(read(stamp)) as { at?: number; base?: string };
    if (now - Number(was.at) < FETCH_EVERY_S && typeof was.base === "string") base = was.base;
  } catch { /* no stamp yet */ }
  if (base === null) {
    base = (await freshBase(dir, { ls: 5_000, fetch: 20_000 })).base;   // short: the tick waits for it
    write(stamp, JSON.stringify({ at: now, base }));
  }
  return base.startsWith("refs/remotes/origin/") ? base : null;
}

/** Fast-forward the worktree at `dir` to origin's default branch when its branch is its own (one of `names`, less a
 *  `<user>/` prefix), it has no commit origin lacks and git accepts. The repo's main checkout is never touched. */
export async function refreshRepo(dir: string, names: string[]): Promise<string | null> {
  const g = (...args: string[]) => git(["-C", dir, ...args], 30_000);
  const dirs = await g("rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir");
  const [gitDir, common] = dirs.out.trim().split("\n");
  if (dirs.code !== 0 || !gitDir || !common || gitDir === common) return null;
  const ref = await defaultRef(dir, common);
  if (!ref || (await g("merge-base", "--is-ancestor", ref, "HEAD")).code === 0) return null;   // it has all of it
  const diff = await g("diff", "--raw", "--no-abbrev", "--no-renames", `HEAD...${ref}`, "--", ...RULES);
  const files = diff.code !== 0 ? [] : diff.out.split("\n").filter(Boolean).map((l) => {
    const [meta = "", path = ""] = l.split("\t");
    return meta.endsWith(" D") ? `${path} (removed)` : path;
  });
  const before = (await g("rev-parse", "--short", "HEAD")).out.trim();
  const target = ref.slice("refs/remotes/".length);
  const stays = await fastForward(dir, ref, target, names);
  if (!files.length) return null;
  const list = (more: string) => files.slice(0, SHOWN).join(", ") + (files.length > SHOWN ? ` and ${files.length - SHOWN} more (\`${more}\`)` : "");
  if (stays === null) {
    const after = (await g("rev-parse", "--short", "HEAD")).out.trim();
    return `REPO: this worktree moved to ${target} (${after}); the repo's rules changed: ${list(`git diff --name-only ${before} ${after}`)} — re-read them now`;
  }
  const key = String(Bun.hash(diff.out)), told = join(gitDir, TOLD);
  if (read(told) === key) return null;
  write(told, key);
  return `REPO: this worktree stays at ${before} (${stays}); ${target} has newer rules: ${list(`git diff --name-only HEAD...${target}`)} — read each with \`git show ${target}:<file>\``;
}

/** Move the worktree: null when it did, else why it stays. */
async function fastForward(dir: string, ref: string, target: string, names: string[]): Promise<string | null> {
  const g = (...args: string[]) => git(["-C", dir, ...args], 30_000);
  const branch = (await g("symbolic-ref", "-q", "--short", "HEAD")).out.trim();
  if (!branch) return "a detached HEAD";
  if (!names.includes(branch) && !names.includes(branch.replace(/^[^/]+\//, ""))) return `on branch ${branch}, not this role's own`;
  const own = await g("rev-list", "--count", `${ref}..HEAD`);
  if (own.code !== 0 || own.out.trim() !== "0") return `it has commits that ${target} lacks`;
  // No hooks (a post-merge hook often installs packages), no autostash, and an ignored file is not overwritten either.
  const m = await git(["-C", dir, "-c", "core.hooksPath=/dev/null", "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "-q", ref], 120_000);
  if (m.code === 0) return null;
  const why = m.err.split("\n").find((l) => /^(error|fatal):/.test(l))?.replace(/^(error|fatal):\s*/, "").replace(/:$/, "");
  return `git refused the fast-forward: ${(why || `exit ${m.code}`).slice(0, 200)}`;
}
