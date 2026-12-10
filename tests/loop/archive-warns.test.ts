// archive-warns.test.ts — what the Archive confirm and close-squad.sh warn about: uncommitted edits in a
// Builder's folder (a live member or a retired one's kept leftover), over real git repos.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { archiveWarnings } from "../../bin/loop/squad/archive-warns.ts";

const roots: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function fixture(): { s: Store; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "archive-warns-")); roots.push(dir);
  const s = open(join(dir, "state")); stores.push(s);
  s.upsert("projects", { label: "p" }, { observed_at: 1 });
  s.upsert("squads", { project: "p", topic: "one" }, { repo: "path:/fake", status: "running", observed_at: 1, updated_at: 1 });
  return { s, dir };
}
function repo(dir: string, name: string, files: string[] = []): string {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  const git = (...a: string[]) => expect(spawnSync("git", ["-C", path, "-c", "user.email=t@example.com", "-c", "user.name=t", ...a]).status).toBe(0);
  git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "start");
  for (const f of files) { mkdirSync(dirname(join(path, f)), { recursive: true }); writeFileSync(join(path, f), "x\n"); }
  return path;
}
const member = (s: Store, role: string, suffix: string, path: string, set: Row = {}) =>
  s.upsert("members", { project: "p", squad: "one", role, suffix }, { wt: `r::${path}`, status: "running", want: "running", observed_at: 1, updated_at: 1, ...set });
const unit = (s: Store, slug: string, set: Row) =>
  s.upsert("units", { project: "p", squad: "one", slug }, { status: "dispatched", observed_at: 1, updated_at: 1, ...set });

test("a dirty unmerged unit and a dirty merged unit are each named with their file count", async () => {
  const { s, dir } = fixture();
  member(s, "builder", "u1-open", repo(dir, "a", ["one.txt", "src/two.txt"]));
  member(s, "builder", "u2-merged", repo(dir, "b", ["one.txt"]));
  unit(s, "u1-open", { pr: 7 });
  unit(s, "u2-merged", { pr: 8, status: "done" });
  expect(await archiveWarnings(s, "p", "one")).toEqual([
    "u1-open: 2 uncommitted files (PR not merged)",
    "u2-merged: 1 uncommitted file (PR merged)",
  ]);
});

test("a retired Builder's kept leftover counts; a Tester's leftover does not", async () => {
  const { s, dir } = fixture();
  const old = repo(dir, "old", ["lost.txt"]), tester = repo(dir, "tester", ["seen.txt"]);
  unit(s, "u3-retired", {});
  s.upsert("squads", { project: "p", topic: "one" }, { doc: JSON.stringify({ leftovers: [
    { wt: `r::${old}`, path: old, unit: "u3-retired" }, { wt: `r::${tester}`, path: tester },
  ] }) });
  expect(await archiveWarnings(s, "p", "one")).toEqual(["u3-retired: 1 uncommitted file (no PR)"]);
});

test("a clean squad, scratch files and a removed folder raise nothing", async () => {
  const { s, dir } = fixture();
  member(s, "builder", "u1-clean", repo(dir, "clean"));
  member(s, "builder", "u2-notes", repo(dir, "notes", [".scratch/plan.md", ".lavish/page.html", ".scratch/ü.md", "CLAUDE.local.md"]));
  member(s, "tester", "", repo(dir, "tester", [".scratch/run.log", "evidence.txt"]));
  member(s, "builder", "u3-removed", join(dir, "nowhere"));
  expect(await archiveWarnings(s, "p", "one")).toEqual([]);
});

test("a probe that fails or times out says it could not check", async () => {
  const { s, dir } = fixture();
  mkdirSync(join(dir, "nogit"));
  member(s, "builder", "u1-broken", join(dir, "nogit"));
  expect(await archiveWarnings(s, "p", "one")).toEqual(["could not check u1-broken for uncommitted edits"]);
  // A side host that never answers its probe job.
  member(s, "builder", "u1-broken", "/side/tree", { host: "h1" });
  let asked: unknown;
  const send = (_host: string, job: unknown) => { asked = job; return new Promise<never>(() => {}); };
  expect(await archiveWarnings(s, "p", "one", 20, { send })).toEqual(["could not check u1-broken for uncommitted edits"]);
  expect(asked).toMatchObject({ job: "probe", path: "/side/tree", skip_agent_dirs: true });
});
