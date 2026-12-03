// review-window.ts — what kind of self-review round a project gets, and where its window starts
// (self-review plan, "How a round runs"). Shared by `ds review-input` and the round's start path.
// A round is a `self-review-*` squad. Its framing names its scope and window (`--scope <kind>
// --since <a> --until <b>`), and squads.framing outlives event pruning, so the window is read there.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Row, Store } from "../core/store.ts";

export const KINDS = ["dev-studio", "project"] as const;
export type RoundKind = (typeof KINDS)[number];
export const RECIPE = "conventions/self-review.md";
// What a framing names: the host copy, because a round's worktree has no dev-studio (a project round)
// or an empty state/ (a dev-studio round).
export const HOST = "~/.dev-studio";
export const RECIPE_HOST = `${HOST}/${RECIPE}`;
export const FIRST_WINDOW_S = 7 * 86_400;

// A dev-studio round when the project's repo holds the recipe, else a project round.
export function roundKind(store: Store, project: string): RoundKind {
  const repo = String(store.get("projects", { label: project })?.home_repo ?? "").replace(/^path:/, "");
  return repo && existsSync(join(repo, RECIPE)) ? "dev-studio" : "project";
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
