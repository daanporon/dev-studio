// repo-refresh.test.ts — a Lead's, Thinker's or Studio's tick keeps its own worktree on origin's default branch. An
// old clean worktree moves and the tick names the changed rules files; one that must not move (its own commit, an
// edit or an ignored file in the way, a detached HEAD, another branch) stays byte for byte and hears why, once per
// set of newer rules. A Builder's tree, another role's tree, the main checkout and a local-only project never move.
// Hermetic: a bare repo as origin with a default branch not called `main`, a temp state root, no backend.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repoRefreshed } from "../../bin/commands/watch-ts.ts";
import { gather, checkFacts } from "../../bin/link/split.ts";
import { FETCH_STAMP } from "../../bin/lib/repo-refresh.ts";
import { sendMessage } from "../../bin/loop/messages/messages.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { canon, git } from "../../bin/loop/io/worktrees.ts";

const ENV = ["DS_STATE_ROOT", "DS_MEMBER", "DS_WT", "DS_INSTR_SEEN", "DS_FRESH_LS_MS", "DS_FRESH_FETCH_MS"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});
const temp = () => { const d = canon(mkdtempSync(join(tmpdir(), "zzrefresh-"))); temps.push(d); return d; };
const G = ["-c", "user.name=t", "-c", "user.email=t@example.com"];

async function run(dir: string, ...args: string[]): Promise<string> {
  const g = await git(["-C", dir, ...G, ...args]);
  if (g.code !== 0) throw new Error(`git ${args.join(" ")}: ${g.err}`);
  return g.out.trim();
}
async function commit(dir: string, files: Record<string, string | null>, msg: string): Promise<string> {
  for (const [f, text] of Object.entries(files)) {
    if (text === null) { await run(dir, "rm", "-q", f); continue; }
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
    await run(dir, "add", "-f", f);
  }
  await run(dir, "commit", "-q", "-m", msg);
  return run(dir, "rev-parse", "HEAD");
}
const head = (dir: string) => run(dir, "rev-parse", "HEAD");
const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
/** Everything a refused move must leave alone. */
const snapshot = async (dir: string, files: string[]) => ({ head: await head(dir), branch: await run(dir, "rev-parse", "--abbrev-ref", "HEAD"),
  status: await run(dir, "status", "--porcelain", "--ignored"), stash: await run(dir, "stash", "list"), files: files.map((f) => read(dir, f)) });

type Fx = { root: string; store: Store; up: string; main: string; add: (name: string, branch?: string | null) => Promise<string>; advance: (files?: Record<string, string | null>) => Promise<string> };
const RULES_NOW = { "AGENTS.md": "rules v2\n", ".claude/skills/ship/SKILL.md": "ship v2\n", "CLAUDE.md": null, "code.txt": "code v2\n" };

async function fixture(): Promise<Fx> {
  const base = temp(), origin = join(base, "origin.git"), up = join(base, "up"), main = join(base, "repo"), root = join(base, "state");
  for (const d of [origin, up, root]) mkdirSync(d, { recursive: true });
  await run(origin, "init", "-q", "--bare", "-b", "trunk");
  await run(up, "init", "-q", "-b", "trunk");
  await commit(up, { "AGENTS.md": "rules v1\n", "CLAUDE.md": "old\n", ".claude/skills/ship/SKILL.md": "ship v1\n", "code.txt": "code v1\n", ".gitignore": "*.local\n" }, "one");
  await run(up, "remote", "add", "origin", origin);
  await run(up, "push", "-q", "origin", "trunk");
  await run(base, "clone", "-q", origin, main);
  const store = open(root);
  stores.push(store);
  process.env.DS_STATE_ROOT = root;
  process.env.DS_INSTR_SEEN = join(base, "seen");
  delete process.env.DS_WT;
  return {
    root, store, up, main,
    add: async (name, branch = name) => {
      const at = join(base, "wt", name);
      await run(main, "worktree", "add", "-q", ...(branch === null ? ["--detach", at] : ["-b", branch, at]), "HEAD");
      return at;
    },
    advance: async (files = RULES_NOW) => {
      const sha = await commit(up, files, "newer");
      await run(up, "push", "-q", "origin", "trunk");
      return sha;
    },
  };
}
/** This process as `member`, in worktree `dir`. */
function seat(dir: string, member = "fx/demo/lead"): void { process.env.DS_MEMBER = member; process.env.DS_WT = dir; }
const expireFetch = (f: Fx) => rmSync(join(f.main, ".git", FETCH_STAMP), { force: true });

describe("a worktree that can move", () => {
  test("an old clean Lead tree moves to origin's newest commit, names the changed rules, and then says nothing", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo"), mainHead = await head(f.main), tip = await f.advance();
    seat(wt);
    const line = await repoRefreshed();
    expect(await head(wt)).toBe(tip);
    expect(read(wt, "AGENTS.md")).toBe("rules v2\n");
    expect(line).toStartWith("REPO: this worktree moved to origin/trunk");
    expect(line).toContain("AGENTS.md");
    expect(line).toContain(".claude/skills/ship/SKILL.md");
    expect(line).toContain("CLAUDE.md (removed)");
    expect(line).not.toContain("code.txt");
    expect(await repoRefreshed()).toBeNull();
    expect(await head(f.main)).toBe(mainHead);
  });

  test("a move that changes no rules file says nothing", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-thinker-demo"), tip = await f.advance({ "code.txt": "code v2\n" });
    seat(wt, "fx/demo/thinker");
    expect(await repoRefreshed()).toBeNull();
    expect(await head(wt)).toBe(tip);
  });

  test("the Studio's tree moves; a <user>/ branch is still its own; an unrelated untracked file survives", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-studio", "someone/ds-fx-studio"), tip = await f.advance();
    writeFileSync(join(wt, "notes.txt"), "mine\n");
    seat(wt, "fx/_studio/studio");
    expect(await repoRefreshed()).toContain("moved to origin/trunk");
    expect(await head(wt)).toBe(tip);
    expect(read(wt, "notes.txt")).toBe("mine\n");
  });

  test("a pooled slot, whose folder is named after the repo, goes by its row's name", async () => {
    const f = await fixture(), wt = await f.add("slot-repo", "ds-fx-lead-demo"), tip = await f.advance();
    f.store.db.run("INSERT INTO worktrees (host, path, provider, repo, name, branch, created_at) VALUES ('local', ?, 'treehouse', ?, 'ds-fx-lead-demo', 'ds-fx-lead-demo', 1)", [wt, f.main]);
    seat(wt);
    expect(await repoRefreshed()).toContain("moved");
    expect(await head(wt)).toBe(tip);
  });

  test("with no DS_WT the member row names the tree, wherever the tick is run from", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo"), tip = await f.advance();
    f.store.db.run("INSERT INTO squads (id, project, topic, status, observed_at, updated_at) VALUES (1, 'fx', 'demo', 'active', 1, 1)");
    f.store.db.run("INSERT INTO members (id, project, squad, role, suffix, wt, host, status, observed_at, updated_at) VALUES (1, 'fx', 'demo', 'lead', '', ?, 'local', 'running', 1, 1)", [`local::${wt}`]);
    process.env.DS_MEMBER = "fx/demo/lead";   // the test runs in another folder
    expect(await repoRefreshed()).toContain("moved");
    expect(await head(wt)).toBe(tip);
  });

  test("the repo's post-merge hook does not run", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo"), ran = join(f.root, "hook-ran");
    const hook = join(f.main, ".git", "hooks", "post-merge");
    writeFileSync(hook, `#!/bin/sh\ntouch '${ran}'\n`);
    chmodSync(hook, 0o755);
    await f.advance();
    seat(wt);
    expect(await repoRefreshed()).toContain("moved");
    expect(existsSync(ran)).toBe(false);
  });

  test("origin is asked at most once in ten minutes", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo"), first = await f.advance();
    seat(wt);
    await repoRefreshed();
    await f.advance({ "AGENTS.md": "rules v3\n" });
    expect(await repoRefreshed()).toBeNull();
    expect(await head(wt)).toBe(first);
    expireFetch(f);
    expect(await repoRefreshed()).toContain("AGENTS.md");
    expect(read(wt, "AGENTS.md")).toBe("rules v3\n");
  });
});

describe("a worktree that must not move", () => {
  const stays = async (wt: string, files: string[], why: string) => {
    const before = await snapshot(wt, files);
    const line = await repoRefreshed();
    expect(await snapshot(wt, files)).toEqual(before);
    expect(line).toStartWith("REPO: this worktree stays at ");
    expect(line).toContain(why);
    expect(line).toContain("AGENTS.md");
    expect(line).toContain("git show origin/trunk:<file>");
    expect(await repoRefreshed()).toBeNull();   // once per set of newer rules
  };

  test("its own commit; newer rules are then told again", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo");
    await commit(wt, { "own.txt": "mine\n" }, "own");
    await f.advance();
    seat(wt);
    await stays(wt, ["AGENTS.md", "own.txt"], "it has commits that origin/trunk lacks");
    await f.advance({ "AGENTS.md": "rules v3\n" });
    expireFetch(f);
    expect(await repoRefreshed()).toContain("stays");
  });

  test("an edit the update would touch, even with merge.autostash set", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo");
    await run(f.main, "config", "merge.autostash", "true");
    writeFileSync(join(wt, "AGENTS.md"), "my edit\n");
    await f.advance();
    seat(wt);
    await stays(wt, ["AGENTS.md", "code.txt"], "git refused the fast-forward");
  });

  test("an ignored file that origin now tracks", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo");
    writeFileSync(join(wt, "settings.local"), "my secret\n");
    await f.advance({ "AGENTS.md": "rules v2\n", "settings.local": "theirs\n" });
    seat(wt);
    await stays(wt, ["settings.local", "AGENTS.md"], "git refused the fast-forward");
  });

  test("a detached HEAD", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo", null);
    await f.advance();
    seat(wt);
    await stays(wt, ["AGENTS.md"], "a detached HEAD");
  });

  test("another branch", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo", "feat/something");
    await f.advance();
    seat(wt);
    await stays(wt, ["AGENTS.md"], "on branch feat/something");
  });
});

describe("trees the tick leaves alone, silently", () => {
  const untouched = async (wt: string) => {
    const before = await head(wt);
    expect(await repoRefreshed()).toBeNull();
    expect(await head(wt)).toBe(before);
  };

  test("a Builder's, a Tester's and a Researcher's", async () => {
    const f = await fixture();
    await f.advance();
    for (const role of ["builder-u1", "tester", "researcher"]) {
      const wt = await f.add(`ds-fx-${role}-demo`);
      seat(wt, `fx/demo/${role}`);
      expireFetch(f);
      await untouched(wt);
    }
  });

  test("another role's tree: a Studio session whose folder is a Builder's", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-builder-u1-demo");
    await f.advance();
    seat(wt, "fx/_studio/studio");
    await untouched(wt);
  });

  test("the repo's main checkout", async () => {
    const f = await fixture();
    await run(f.main, "checkout", "-q", "-b", "repo");
    await f.advance();
    seat(f.main);
    await untouched(f.main);
  });

  test("a local-only project", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo");
    await f.advance();
    f.store.db.run("INSERT INTO config (project, file, key, value, observed_at) VALUES ('fx', 'ship-mode', 'mode', 'local-only', 1)");
    seat(wt);
    await untouched(wt);
  });

  test("a squad on another repo that is local-only", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo");
    await f.advance();
    f.store.db.run("INSERT INTO squads (id, project, topic, repo, status, observed_at, updated_at) VALUES (1, 'fx', 'demo', 'path:/r/offline', 'active', 1, 1)");
    f.store.db.run("INSERT INTO config (project, file, key, value, observed_at) VALUES ('', 'projects.conf', 'offline', 'local-only', 1)");
    seat(wt);
    await untouched(wt);
  });
});

describe("the tick", () => {
  async function tick(f: Fx, wt: string, args: string[] = [], extra: Record<string, string> = {}) {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DS_|ORCA_)/.test(k) && k !== "CLAUDE_PROJECT_DIR") env[k] = v;
    Object.assign(env, { DS_STATE_ROOT: f.root, DS_MEMBER: "fx/demo/lead", DS_WT: wt, DS_INSTR_SEEN: process.env.DS_INSTR_SEEN!, ...extra });
    const p = Bun.spawn([join(import.meta.dir, "..", "..", "bin", "lib", "watch.sh"), "--worktree", "1", ...args], { cwd: wt, env, stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { out, code };
  }
  function lead(f: Fx, wt: string): void {
    writeFileSync(join(f.root, ".loop-migrated"), "");
    const put = (table: string, row: Row) => {
      const all: Row = { ...row, ...(f.store.columns(table).has("observed_at") ? { observed_at: 1 } : {}), updated_at: 1 };
      const ks = Object.keys(all);
      f.store.db.run(`INSERT INTO ${table} (${ks.join(", ")}) VALUES (${ks.map(() => "?").join(", ")})`, ks.map((k) => all[k] as never));
    };
    put("squads", { id: 1, project: "fx", topic: "demo", status: "active" });
    put("members", { id: 1, project: "fx", squad: "demo", role: "lead", suffix: "", wt, host: "local", status: "running", gen: "g1" });
    sendMessage(f.store, { to: { project: "fx", squad: "demo", role: "lead", suffix: "" },
      from: { project: "fx", squad: "demo", role: "thinker", suffix: "", member: "local::/w/t" }, subject: "plan", body: "plan is ready" });
  }

  test("watch.sh prints the REPO: line with the messages; a --poll peek moves nothing", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo"), old = await head(wt), tip = await f.advance();
    lead(f, wt);
    expect((await tick(f, wt, ["--poll"])).code).toBe(0);
    expect(await head(wt)).toBe(old);
    const r = await tick(f, wt);
    expect(r.out).toContain("REPO: this worktree moved to origin/trunk");
    expect(r.out).toContain("plan is ready");
    expect(await head(wt)).toBe(tip);
  }, 30_000);

  test("a dead origin still reads the inbox", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo"), old = await head(wt);
    await run(f.main, "remote", "set-url", "origin", join(f.root, "gone.git"));
    lead(f, wt);
    const r = await tick(f, wt);
    expect(r.code).toBe(0);
    expect(r.out).toContain("plan is ready");
    expect(r.out).not.toContain("REPO:");
    expect(await head(wt)).toBe(old);
  }, 30_000);

  test("on main a side member's call prints the line its side gathered, and moves nothing here", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo"), old = await head(wt);
    await f.advance();
    lead(f, wt);
    const facts = JSON.stringify({ instr: "unchanged", repo: "REPO: from the side" });
    const r = await tick(f, wt, [], { DS_LINK_FORWARDED: "1", DS_LINK_WT: `local::${wt}`, DS_LINK_FACTS: facts });
    expect(r.out).toContain("REPO: from the side");
    expect(await head(wt)).toBe(old);
  }, 30_000);

  test("on a side host the side's half moves the tree and carries the line to main", async () => {
    const f = await fixture(), wt = await f.add("ds-fx-lead-demo"), tip = await f.advance();
    seat(wt);
    const facts = await gather("watch-ts", ["--worktree", "1"]);
    expect(await head(wt)).toBe(tip);
    expect(facts.repo).toContain("REPO: this worktree moved");
    expect(checkFacts("watch-ts", facts)).toBeNull();
    expect(checkFacts("watch-ts", { instr: "unchanged", repo: "x".repeat(9000) })).not.toBeNull();
    expect(checkFacts("watch-ts", { instr: "unchanged", repo: 7 })).not.toBeNull();
  });
});
