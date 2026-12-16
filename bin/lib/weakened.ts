// weakened.ts — what finish-unit.sh reads a unit's diff for: a test, lint or type check made weaker to get green.
// One list, shared by the scan, the tests and the docs (docs/scripts.md, "finish-unit.sh"; roles/builder.md, "Before you ship").
import { run as runCmd } from "./shared";

/** A deleted file on one of these paths is a deleted test. */
export const TEST_PATH_PATTERNS: RegExp[] = [
  /(^|\/)(tests?|__tests__)\//,
  /\.test\.[^/]*$/,
  /_test\.[^/]*$/,
  /\.spec\.[^/]*$/,
];

/** An added line matching one of these skips a test or silences a lint or type check. */
export const ADDED_LINE_PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: "skipped test", re: /\.skip\(|\.only\(|\bxit\(|\bxdescribe\(|\btest\.todo\(|@pytest\.mark\.skip|#\[ignore\]|\bt\.Skip\(/ },
  { kind: "silenced check", re: /eslint-disable|@ts-ignore|@ts-nocheck|# noqa|# type: ignore|biome-ignore|shellcheck disable=/ },
];

/** The PR body or a commit message answers a hit with a line or heading naming this. */
export const SECTION_RE = /weakened checks/i;

export const MAX_HITS = 40;

export const isTestPath = (p: string): boolean => TEST_PATH_PATTERNS.some((re) => re.test(p));

/** Hits as `file:line: what`, from `git diff -M --name-status` and `git diff -M -U0` of the same range. */
export function scanDiff(nameStatus: string, unified: string): string[] {
  const hits: string[] = [];
  for (const l of nameStatus.split("\n")) {
    const [st, path] = l.split("\t");
    if (st === "D" && path && isTestPath(path)) hits.push(`${path}: deleted test file`);
  }
  let file = "", line = 0;
  for (const l of unified.split("\n")) {
    if (l.startsWith("+++ ")) { file = l.startsWith("+++ b/") ? l.slice(6) : ""; continue; }
    if (l.startsWith("--- ")) continue;
    const h = /^@@ -\S+ \+(\d+)/.exec(l);
    if (h) { line = Number(h[1]); continue; }
    if (!file || !l.startsWith("+")) continue;
    const text = l.slice(1);
    const pat = ADDED_LINE_PATTERNS.find((p) => p.re.test(text));
    if (pat) hits.push(`${file}:${line}: ${pat.kind}: ${text.trim().slice(0, 100)}`);
    line++;
  }
  return hits.slice(0, MAX_HITS);
}

/** What finish-unit reads from the worktree: the hits against `base` and whether a commit message names the section. */
export async function weakenedFacts(base: string | null, cwd?: string): Promise<{ hits: string[] | null; in_commits: boolean }> {
  if (!base) return { hits: null, in_commits: false };
  const o = cwd ? { cwd } : undefined;
  const range = `${base}...HEAD`;
  // A loop replay runs this in the folder its request names (approval-gate U2): that repo's config
  // names no external diff, textconv driver or signature program for these calls to run, nor for a
  // submodule diff they would start.
  const [ns, un, log] = await Promise.all([
    runCmd(["git", "diff", "--no-ext-diff", "--no-textconv", "--submodule=short", "-M", "--name-status", range], o),
    runCmd(["git", "diff", "--no-ext-diff", "--no-textconv", "--submodule=short", "-M", "-U0", "--no-color", range], o),
    runCmd(["git", "log", "--no-show-signature", "--format=%B", `${base}..HEAD`], o),
  ]);
  if (ns.rc !== 0 || un.rc !== 0) return { hits: null, in_commits: false };
  return { hits: scanDiff(ns.out, un.out), in_commits: log.rc === 0 && SECTION_RE.test(log.out) };
}
