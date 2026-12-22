// review-window.ts — what kind of self-review round a project gets, and where its window starts
// (self-review plan, "How a round runs"). Shared by `ds review-input` and the round's start path.
// A round is a `self-review-*` squad. Its framing names its scope and window (`--scope <kind>
// --since <a> --until <b>`), and squads.framing outlives event pruning, so the window is read there.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Row, Store } from "../core/store.ts";
import { checkoutOrigin, testRootReason } from "../feedback/post.ts";
import { hostWord } from "../../lib/host-settings.ts";
import { limit } from "../settings/limits.ts";
import { repoOf } from "../settings/projects.ts";

export const KINDS = ["dev-studio", "project"] as const;
export type RoundKind = (typeof KINDS)[number];
export const RECIPE = "conventions/self-review.md";
// What a framing names: the host copy, because a round's worktree has no dev-studio (a project round)
// or an empty state/ (a dev-studio round).
export const HOST = "~/.dev-studio";
export const RECIPE_HOST = `${HOST}/${RECIPE}`;
export const FIRST_WINDOW_S = 7 * 86_400;

const recipeIn = (row: Row | null): boolean => {
  const repo = String(row?.home_repo ?? "").replace(/^path:/, "");
  return !!repo && existsSync(join(repo, RECIPE));
};

// Whether the project's GitHub repo is the origin of this host's dev-studio checkout.
function isOrigin(store: Store, row: Row | null): boolean {
  const origin = row && !testRootReason(store) ? checkoutOrigin() : null;
  if (!row || !origin) return false;
  const repo = row.owner && row.name ? { owner: row.owner, name: row.name } : repoOf(String(row.home_repo ?? ""));
  return !!repo && `${repo.owner}/${repo.name}`.toLowerCase() === origin.toLowerCase();
}

const isDevStudio = (store: Store, row: Row | null): boolean => isOrigin(store, row) || recipeIn(row);

// A dev-studio round when the project is dev-studio by its repo, or holds the recipe (a fork); else a project round.
export const roundKind = (store: Store, project: string): RoundKind =>
  isDevStudio(store, store.get("projects", { label: project })) ? "dev-studio" : "project";

export const reviewOn = (store: Store, project: string): boolean => String(limit(store, project, "self_review") ?? "").trim().split(/\s+/)[0] === "on";

export type Reviewer = { project: string | null; line: string };

/** The project that checks how dev-studio worked on this machine (the host key `dev_studio_review`), and a line saying so. */
export function devStudioReviewer(store: Store): Reviewer {
  const set = hostWord(store.db, "dev_studio_review") ?? "auto";
  const nobody = (why: string): Reviewer => ({ project: null, line: `Nobody checks dev-studio${why}` });
  if (set === "off") return nobody(" on this machine");
  let label = set;
  if (set === "auto") {
    const rows = store.db.query("SELECT * FROM projects ORDER BY label").all() as Row[];
    const own = rows.filter((r) => isOrigin(store, r));
    // The repo itself comes before a fork that only holds the recipe.
    const found = [...own, ...rows.filter((r) => !own.includes(r) && recipeIn(r))].map((r) => String(r.label));
    if (!found.length) return nobody(": no project here is dev-studio");
    label = found.find((l) => reviewOn(store, l)) ?? found[0];
  } else if (!store.get("projects", { label })) return nobody(`: there is no project ${label}`);
  if (!reviewOn(store, label)) return nobody(`: Self-review is off for ${label}`);
  return { project: label, line: roundKind(store, label) === "dev-studio" ? `${label} checks dev-studio on this machine and proposes fixes`
    : `${label} checks dev-studio on this machine and writes to feedback` };
}

// The kind a round's framing names (`--scope <kind>`), else null.
export const framingKind = (framing: unknown): RoundKind | null =>
  (String(framing ?? "").match(/--scope (dev-studio|project)\b/)?.[1] as RoundKind | undefined) ?? null;

export type Round = { project: string; topic: string; until: number; row: Row };

// The rounds of one kind and scope, newest window first: every dev-studio round on the host counts
// as one series, a project round only in its own project.
function rounds(store: Store, project: string, kind: RoundKind): Round[] {
  const rows = store.db.query("SELECT * FROM squads WHERE topic LIKE 'self-review-%'" + (kind === "project" ? " AND project = ?" : ""))
    .all(...(kind === "project" ? [project] : [])) as Row[];
  const out: Round[] = [];
  for (const row of rows) {
    const framing = String(row.framing ?? "");
    const until = framing.match(/--until (\d+)/)?.[1];
    if (framingKind(framing) !== kind || !until) continue;
    out.push({ project: String(row.project), topic: String(row.topic), until: Number(until), row });
  }
  return out.sort((a, b) => b.until - a.until || b.topic.localeCompare(a.topic));
}

// The newest round whose window ended before `until`: a round reading its own window is not earlier
// than itself.
export const previousRound = (store: Store, project: string, kind: RoundKind, until: number): Round | null =>
  rounds(store, project, kind).find((r) => r.until < until) ?? null;

export const windowStart = (store: Store, project: string, kind: RoundKind, until: number): number =>
  previousRound(store, project, kind, until)?.until ?? until - FIRST_WINDOW_S;
