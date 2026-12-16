// weakened.test.ts — finish-unit's weakened-check scan (bin/lib/weakened.ts) reads the diff of the
// worktree it runs in, and a loop replay runs it in the folder its request names (approval-gate U2).
// That folder's git config must not get a program run: no diff.external, no textconv driver, not through a submodule diff.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { weakenedFacts } from "../../bin/lib/weakened.ts";

let dir = "";
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
function gitIn(repo: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, env: ENV });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
}
const git = (...args: string[]) => gitIn(join(dir, "repo"), ...args);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "zzweakened-"));
  const repo = join(dir, "repo");
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo], { env: ENV });
  writeFileSync(join(repo, "a.test.ts"), `it("a", () => {});\n`);
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "unit");
  writeFileSync(join(repo, "a.test.ts"), `it("a", () => {});\nit.skip("b", () => {});\n`);
  git("commit", "-qam", "skip b");
  for (const name of ["external", "textconv"]) {
    const script = join(dir, `${name}.sh`);
    writeFileSync(script, `#!/bin/sh\ntouch "${join(dir, `${name}.marker`)}"\n${name === "textconv" ? 'cat "$1"\n' : ""}`);
    chmodSync(script, 0o755);
  }
  git("config", "diff.external", join(dir, "external.sh"));
  git("config", "diff.planted.textconv", join(dir, "textconv.sh"));
  writeFileSync(join(repo, ".git", "info", "attributes"), "*.ts diff=planted\n");
});

afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

test("the scan runs no diff.external or textconv program from the folder's git config, and still reports the skip", async () => {
  const f = await weakenedFacts("main", join(dir, "repo"));
  expect(existsSync(join(dir, "external.marker"))).toBe(false);
  expect(existsSync(join(dir, "textconv.marker"))).toBe(false);
  expect(f.hits).toEqual([`a.test.ts:2: skipped test: it.skip("b", () => {});`]);
});

test("a submodule diff starts no diff.external program from the folder's git config", async () => {
  // diff.submodule=diff makes git diff run a child diff in the submodule; sub/.git points back at the
  // repo itself, so that child would read the same diff.external.
  const repo = join(dir, "super");
  Bun.spawnSync(["git", "init", "-q", "-b", "main", repo], { env: ENV });
  writeFileSync(join(repo, "x.txt"), "one\n");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-qm", "one");
  const one = gitIn(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "x.txt"), "two\n");
  gitIn(repo, "commit", "-qam", "two");
  const two = gitIn(repo, "rev-parse", "HEAD");
  gitIn(repo, "update-index", "--add", "--cacheinfo", `160000,${one},sub`);
  gitIn(repo, "commit", "-qm", "sub at one");
  gitIn(repo, "branch", "base");
  gitIn(repo, "update-index", "--cacheinfo", `160000,${two},sub`);
  gitIn(repo, "commit", "-qm", "sub at two");
  mkdirSync(join(repo, "sub"));
  writeFileSync(join(repo, "sub", ".git"), "gitdir: ../.git\n");
  const script = join(dir, "sub-external.sh");
  writeFileSync(script, `#!/bin/sh\ntouch "${join(dir, "sub-external.marker")}"\n`);
  chmodSync(script, 0o755);
  gitIn(repo, "config", "diff.external", script);
  gitIn(repo, "config", "diff.submodule", "diff");
  const f = await weakenedFacts("base", repo);
  expect(existsSync(join(dir, "sub-external.marker"))).toBe(false);
  expect(f.hits).toEqual([]);
});
