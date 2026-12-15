// leftover-remove.test.ts — archive-leftovers U1: a leftover worktree is removed only when every path it
// changes (commits on no remote, tracked changes, untracked files) is byte for byte the same path on the
// default branch, and a retired member's removal is no longer dropped as "generation changed". Real git
// repos in a temp dir with a bare origin, through the real actuator with fake Orca, as fulfil-actions.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Action, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import lifecycle from "../../bin/loop/reconcilers/lifecycle.ts";
import { actionBlock, gateBlock } from "../../bin/loop/pause/pause.ts";
import { alertGone } from "../../bin/loop/reconcilers/alerts.ts";

const REPO = join(import.meta.dir, "..", "..");
const T = 1_800_000_000;
const ENV = ["DS_CLOSE_ROLE", "BACKEND", "FAKE_LOG", "DS_LOOP_LIFECYCLE_RETRY_S"];
const temps: string[] = [], stores: Store[] = [];
const saved = new Map(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "zzleftover-")); temps.push(d); return d; };
const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);

// Squad t1 of project fx: a Lead and Builder u1 (wtb; its PR 7 open, or with `merged` the unit done), with one leftover.
// `closed` archives it as the loop does (row closed, file in archive/); `archived` also sets its wish `gone`.
function rig(wt: string, path: string, opts: { closed?: boolean; archived?: boolean; merged?: boolean; lifecycle?: boolean } = {}) {
  const t = tmp(), S = join(t, "state");
  for (const f of ["bin", "conventions", "roles", "AGENTS.md"]) symlinkSync(join(REPO, f), join(t, f));
  mkdirSync(join(S, "fx", "squads"), { recursive: true });
  writeFileSync(join(S, "fx", "dispatcher.json"), '{"home_repo":"fx"}');
  writeFileSync(join(S, "fx", "squads", "t1.json"), JSON.stringify({
    topic: "t1", repo: "fx", type: "feature", status: "running", lead_wt: "wtl", worktrees: ["wtl", "wtb"],
    members: [{ role: "lead", wt: "wtl" }, { role: "builder", suffix: "u1", wt: "wtb" }],
    units: [{ slug: "u1", status: opts.merged ? "done" : "dispatched", tier: "hard", builder_wt: "wtb", pr: "7" }], leftovers: [{ wt, path, branch: "work", unit: "u1" }],
  }));
  const s = open(S);
  stores.push(s);
  importJson(s);
  writeFileSync(join(S, ".loop-migrated"), "");
  // A closed squad: its row reads closed and its state file lives in archive/ (what fulfil/squad.ts archive leaves).
  const archived = join(S, "fx", "archive", "t1-20261120-101500.json");
  if (opts.closed || opts.archived) {
    mkdirSync(join(S, "fx", "archive"), { recursive: true });
    const live = join(S, "fx", "squads", "t1.json"), doc = JSON.parse(readFileSync(live, "utf8"));
    writeFileSync(archived, JSON.stringify({ ...doc, status: "closed" }));
    rmSync(live);
    s.db.run(`UPDATE squads SET status = 'closed'${opts.archived ? ", want = 'gone'" : ""} WHERE project = 'fx' AND topic = 't1'`);
  }
  const fake = join(t, "fakeb");
  writeFileSync(fake, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$FAKE_LOG"\ncase "$1" in current) echo wt-elsewhere ;; ps) echo '{"result":{"worktrees":[]}}' ;; *) echo '{}' ;; esac\n`);
  chmodSync(fake, 0o755);
  Object.assign(process.env, { DS_CLOSE_ROLE: join(t, "bin", "close-role.sh"), BACKEND: fake, FAKE_LOG: join(t, "backend.log") });
  const orca = new FakeOrca(), queue: Action[] = [];
  const emit: Reconciler = { name: "emit", run: () => queue.splice(0) };
  const act = new LoopActuator({ orca, fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: [...fulfillers, emit, ...(opts.lifecycle ? [lifecycle] : [])] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  let at = T;
  const action: Action = { project: "fx", squad: "t1", subject: wt, kind: "worktree.remove", episode: `leftover:${wt}@1`,
    payload: { label: "fx", topic: "t1", wt, path, branch: "work", unit: "u1", merged: !!opts.merged } };
  const send = async () => { queue.push({ ...action }); at += 1; await loop.tick(at); await act.drain(); };
  const tick = async () => { at += 1; await loop.tick(at); await act.drain(); };
  return { s, orca, send, tick, action, archived, live: join(S, "fx", "squads", "t1.json") };
}
const events = (s: Store, kind: string) => (s.db.query("SELECT payload FROM events WHERE kind = ? ORDER BY id").all(kind) as { payload: string }[]).map((e) => JSON.parse(e.payload));
const results = (s: Store) => events(s, "action_done").filter((e) => e.kind === "worktree.remove").map((e) => e.result);
const leftovers = (s: Store) => (JSON.parse(String(s.get("squads", { project: "fx", topic: "t1" })!.doc)).leftovers ?? []) as Row[];

function git(dir: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args]);
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString();
}
// A bare origin whose main holds a.txt and a .gitignore (.env), a seed clone that lands work on main (a
// squash merge is a new commit on main with the branch's files), and the leftover: a clone on branch work.
function repos() {
  const d = tmp(), bare = join(d, "origin.git"), seed = join(d, "seed"), wt = join(d, "wt");
  mkdirSync(bare); mkdirSync(seed);
  git(bare, "init", "-q", "--bare", "-b", "main");
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, ".gitignore"), ".env\nnode_modules/\nCLAUDE.local.md\n");
  writeFileSync(join(seed, "a.txt"), "base\n");
  git(seed, "add", ".");
  git(seed, "commit", "-qm", "base");
  git(seed, "remote", "add", "origin", bare);
  git(seed, "push", "-q", "origin", "main");
  Bun.spawnSync(["git", "clone", "-q", bare, wt]);
  git(wt, "checkout", "-q", "-b", "work");
  const land = (files: Record<string, string>) => {
    git(seed, "pull", "-q", "--ff-only", "origin", "main");
    for (const [f, c] of Object.entries(files)) writeFileSync(join(seed, f), c);
    git(seed, "add", ".");
    git(seed, "commit", "-qm", "squash");
    git(seed, "push", "-q", "origin", "main");
  };
  const commit = (files: Record<string, string>, msg = "work") => {
    for (const [f, c] of Object.entries(files)) writeFileSync(join(wt, f), c);
    git(wt, "add", ".");
    git(wt, "commit", "-qm", msg);
  };
  return { wt, land, commit };
}

describe("leftover rule (archive-leftovers U1)", () => {
  const removed = (r: ReturnType<typeof rig>, wt = "wtx") => {
    expect(r.orca.of("worktree-rm").map((c) => c.args)).toEqual([[`id:${wt}`, "force"]]);
    expect(results(r.s)).toEqual(["removed: all on main"]);
    expect(leftovers(r.s)).toEqual([]);
  };
  const kept = (r: ReturnType<typeof rig>, why: string) => {
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(results(r.s)).toEqual([why]);
    expect(leftovers(r.s)).toHaveLength(1);
  };

  test("(a) an unpushed commit with a line not on main is kept while its PR is open (archive rule e)", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.commit({ "a.txt": "base\nmine\n" });
    await r.send();
    kept(r, "left: 1 commit, 1 file not on main");
  });

  test("(b) uncommitted edits not on main are kept", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    writeFileSync(join(g.wt, "a.txt"), "edited\n");
    await r.send();
    kept(r, "left: 0 commits, 1 file not on main");
  });

  test("(c) unpushed commits whose files main holds after a squash merge are removed", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.commit({ "b.txt": "one\n" }, "first");
    g.commit({ "b.txt": "two\n", "c.txt": "c\n" }, "second");
    g.land({ "b.txt": "two\n", "c.txt": "c\n" });
    await r.send();
    removed(r);
  });

  test("(d) dirty files whose content main holds are removed", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.land({ "b.txt": "same\n", "a.txt": "new\n" });
    writeFileSync(join(g.wt, "b.txt"), "same\n");
    writeFileSync(join(g.wt, "a.txt"), "new\n");
    await r.send();
    removed(r);
  });

  test("(e) a clean, pushed tree is removed", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.commit({ "b.txt": "b\n" });
    git(g.wt, "push", "-q", "origin", "work");
    await r.send();
    removed(r);
  });

  test("a symlink counts as equal only when main has the same link", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.commit({ "t.txt": "t\n" });
    symlinkSync("a.txt", join(g.wt, "same"));
    symlinkSync("t.txt", join(g.wt, "other"));
    g.land({ "t.txt": "t\n" });
    git(join(g.wt, "..", "seed"), "pull", "-q", "--ff-only", "origin", "main");
    symlinkSync("a.txt", join(g.wt, "..", "seed", "same"));
    symlinkSync("a.txt", join(g.wt, "..", "seed", "other"));
    git(join(g.wt, "..", "seed"), "add", ".");
    git(join(g.wt, "..", "seed"), "commit", "-qm", "links");
    git(join(g.wt, "..", "seed"), "push", "-q", "origin", "main");
    await r.send();
    kept(r, "left: 0 commits, 1 file not on main");
  });

  test("staged content not on main is kept, though the working file equals main", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    writeFileSync(join(g.wt, "a.txt"), "staged\n");
    git(g.wt, "add", "a.txt");
    writeFileSync(join(g.wt, "a.txt"), "base\n");
    await r.send();
    kept(r, "left: 0 commits, 1 file not on main");
  });

  test("a mode change not on main is kept", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    chmodSync(join(g.wt, "a.txt"), 0o755);
    await r.send();
    kept(r, "left: 0 commits, 1 file not on main");
  });

  test("(f) an untracked .env is kept", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    writeFileSync(join(g.wt, ".env"), "SECRET=1\n");
    await r.send();
    kept(r, "left: ignored files");
  });

  // The removal is forced, so these exemptions are all that keeps an ignored file from going with the tree.
  const ignoreNotes = (wt: string) => writeFileSync(join(wt, ".git", "info", "exclude"), "docs/plans/\n.scratch/*.md\n");

  test("ignored notes under the rescue's folders are copied out and the tree removed", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    ignoreNotes(g.wt);
    mkdirSync(join(g.wt, "docs", "plans", "sub"), { recursive: true });
    writeFileSync(join(g.wt, "docs", "plans", "plan.md"), "# plan\n");
    writeFileSync(join(g.wt, "docs", "plans", "sub", "view.html"), "<p>v</p>");
    mkdirSync(join(g.wt, ".scratch"));
    writeFileSync(join(g.wt, ".scratch", "note.md"), "note\n");
    await r.send();
    removed(r);
    const rescued = join(r.s.root, "fx", "pages", "t1", "rescued", "builder-u1");
    expect(readFileSync(join(rescued, "docs", "plans", "sub", "view.html"), "utf8")).toBe("<p>v</p>");
    expect(readFileSync(join(rescued, ".scratch", "note.md"), "utf8")).toBe("note\n");
  });

  test("an ignored note folder holding anything but notes is kept", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    ignoreNotes(g.wt);
    mkdirSync(join(g.wt, "docs", "plans"), { recursive: true });
    writeFileSync(join(g.wt, "docs", "plans", "plan.md"), "# plan\n");
    writeFileSync(join(g.wt, "docs", "plans", "data.json"), "{}\n");
    await r.send();
    kept(r, "left: ignored files");
  });

  test("(g) a retired member's removal passes both later gates and the child gate", async () => {
    const g = repos(), r = rig("wtb", g.wt);
    r.s.db.run("UPDATE members SET status = 'gone', want = 'gone', want_payload = NULL WHERE wt = 'wtb'");
    expect(actionBlock(r.s, { ...r.action, pauseVersion: undefined })).toBeNull();
    await r.send();
    removed(r, "wtb");
    for (const c of r.orca.of("worktree-rm")) {
      const env = (c as unknown as { via: { env: Record<string, string> } }).via.env;
      expect(gateBlock(r.s, JSON.parse(env.DS_LOOP_ACTIVITY))).toBeNull();
    }
  });

  test("(h) a live or restarting member on the tree still blocks it", async () => {
    const g = repos(), r = rig("wtb", g.wt);
    r.s.db.run("UPDATE members SET status = 'running', want = 'gone', want_payload = NULL WHERE wt = 'wtb'");
    await r.send();
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(r.orca.of("terminal-close-worktree")).toEqual([]);
    expect(r.s.get("episodes", { project: "fx", subject: "wtb", kind: "action:worktree.remove" })!.state).toBe("dropped");
  });

  test("(i) a failed fetch with a stale local main keeps a squash-merged tree", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.commit({ "b.txt": "two\n" });
    g.land({ "b.txt": "two\n" });
    const url = git(g.wt, "remote", "get-url", "origin").trim();
    git(g.wt, "remote", "set-url", "origin", `${url}-gone`);
    git(g.wt, "config", "remote.origin.pushurl", url);
    await r.send();
    kept(r, "left: 1 commit, 1 file not on main");
    expect(events(r.s, "leftover_fetch_failed")).toHaveLength(1);
  });

  test("(j) a plain merge of origin/main as the only unpushed commit is removed, main moved on", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.land({ "c.txt": "1\n" });
    git(g.wt, "fetch", "-q", "origin");
    git(g.wt, "merge", "-q", "--no-ff", "--no-edit", "origin/main");
    g.land({ "c.txt": "2\n", "a.txt": "moved\n" });
    await r.send();
    removed(r);
  });

  test("(k) a removed tree's .lavish page is rescued first", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    mkdirSync(join(g.wt, ".lavish"));
    writeFileSync(join(g.wt, ".lavish", "review.html"), "<p>page</p>");
    await r.send();
    removed(r);
    const copy = join(r.s.root, "fx", "pages", "t1", "rescued", "builder-u1", ".lavish", "review.html");
    expect(readFileSync(copy, "utf8")).toBe("<p>page</p>");
    expect(events(r.s, "pages_rescued").map((e) => e.count)).toEqual([1]);
    expect(existsSync(g.wt)).toBe(true);   // fake Orca's worktree-rm leaves the folder: the copy came first
  });
});
// archive-leftovers U3: each probe writes its result as one `leftover-check` episode per leftover.
describe("leftover check episode (archive-leftovers U3)", () => {
  const episode = (s: Store, wt = "wtx") => s.db.query("SELECT * FROM episodes WHERE project = 'fx' AND subject = ? AND kind = 'leftover-check'").get(wt) as Row | null;
  const body = (s: Store, wt = "wtx") => JSON.parse(String(episode(s, wt)!.result));
  test("a kept tree's episode holds its commits and files; the fingerprint changes when the tree does", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.commit({ "a.txt": "base\nmine\n" }, "first work");
    g.commit({ "b.txt": "b\n" }, "second work");
    await r.send();
    const c = body(r.s);
    expect(c.safe).toBe(false);
    expect(c.commits.map((k: Row) => k.title)).toEqual(["second work", "first work"]);
    expect(c.differ).toEqual(["a.txt", "b.txt"]);
    expect(c.n_differ).toBe(2);
    expect(c.target).toBe("origin/HEAD");
    expect(c.target_sha).toBe(git(g.wt, "rev-parse", "origin/main").trim());
    expect(c.head).toBe(git(g.wt, "rev-parse", "HEAD").trim());
    expect(episode(r.s)!.episode_key).toBe(c.fingerprint);
    r.action.episode = "leftover:wtx@2";   // a new retry: the same episode would be one action
    await r.send();
    expect(events(r.s, "action_done").filter((e) => e.kind === "worktree.remove")).toHaveLength(2);
    expect(body(r.s).fingerprint).toBe(c.fingerprint);
    writeFileSync(join(g.wt, "b.txt"), "changed\n");
    r.action.episode = "leftover:wtx@3";
    await r.send();
    expect(body(r.s).fingerprint).not.toBe(c.fingerprint);
  });
  test("a removable tree's episode says safe, and it goes with the tree", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    await r.send();
    expect(episode(r.s)).toBeNull();   // removed in the same pass: nothing is left to show
  });
  test("a safe tree kept for another reason shows safe", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    writeFileSync(join(g.wt, ".env"), "SECRET=1\n");
    await r.send();
    expect(body(r.s).safe).toBe(true);
    expect(results(r.s)).toEqual(["left: ignored files"]);
  });
});

describe("archived squads' leftovers (archive-leftovers U2)", () => {
  const inFile = (f: string) => (JSON.parse(readFileSync(f, "utf8")).leftovers ?? []) as Row[];

  test("a closed squad's safe leftover is removed and dropped from its archived file and row", async () => {
    const g = repos(), r = rig("wtx", g.wt, { closed: true, lifecycle: true });
    expect(inFile(r.archived)).toHaveLength(1);
    await r.tick();
    expect(r.orca.of("worktree-rm").map((c) => c.args)).toEqual([["id:wtx", "force"]]);
    expect(results(r.s)).toEqual(["removed: all on main"]);
    expect(inFile(r.archived)).toEqual([]);
    rmSync(g.wt, { recursive: true, force: true }); // the fake Orca leaves the folder: the real one removes it
    await r.tick(); // the folder is gone: the reconciler drops the row's record
    expect(leftovers(r.s)).toEqual([]);
  });

  // An import prune marks a squad closed without the wish gone: not archived, so the live rule holds (archive rule l).
  test("a closed squad's leftover with work stays, in the file and the row, when its wish is not gone", async () => {
    const g = repos(), r = rig("wtx", g.wt, { closed: true, lifecycle: true });
    g.commit({ "a.txt": "base\nmine\n" });
    await r.tick();
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(results(r.s)).toEqual(["left: 1 commit, 1 file not on main"]);
    expect(inFile(r.archived)).toHaveLength(1);
    expect(leftovers(r.s)).toHaveLength(1);
  });

  test("a gone folder's record is dropped for an archived squad, row and file", async () => {
    const g = repos(), r = rig("wtx", join(g.wt, "..", "nowhere"), { closed: true, lifecycle: true });
    await r.tick();
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(results(r.s)).toEqual(["dropped: folder gone"]);
    expect(inFile(r.archived)).toEqual([]);
    expect(leftovers(r.s)).toEqual([]);
  });

  // U7: the row keeps a gone folder's record until the state file lost it, so a dropped removal is sent again.
  test("a dropped gone removal is sent again on a later retry, and the file then loses the record", async () => {
    process.env.DS_LOOP_LIFECYCLE_RETRY_S = "1";
    const g = repos(), r = rig("wtx", join(g.wt, "..", "nowhere"), { closed: true, lifecycle: true });
    const worktree = fulfillers.find((f) => f.kinds?.includes("worktree.remove"))!, real = worktree.exec!;
    let calls = 0;
    worktree.exec = (a, x) => (calls++ === 0 ? { done: true, result: "dropped by the test" } : real.call(worktree, a, x));
    try {
      await r.tick();
      expect(calls).toBe(1);
      expect(inFile(r.archived)).toHaveLength(1);
      expect(leftovers(r.s)).toHaveLength(1); // the row still names it
      await r.tick();
      await r.tick();
    } finally { worktree.exec = real; }
    expect(calls).toBeGreaterThan(1);
    expect(inFile(r.archived)).toEqual([]);
    expect(leftovers(r.s)).toEqual([]);
  });
  test("a gone folder's record is dropped for a live squad, row and file", async () => {
    const g = repos(), r = rig("wtx", join(g.wt, "..", "nowhere"), { lifecycle: true });
    expect(inFile(r.live)).toHaveLength(1);
    await r.tick();
    expect(results(r.s)).toEqual(["dropped: folder gone"]);
    expect(inFile(r.live)).toEqual([]);
    expect(leftovers(r.s)).toEqual([]);
  });
});

// The rule by the squad's state: an archived squad's leftover is removed whatever it holds; a live squad's goes when
// everything equals main, or when its PR merged and nothing is uncommitted or untracked; else it stays, with no card.
describe("leftovers by squad state", () => {
  const gone = (r: ReturnType<typeof rig>, how: string) => {
    expect(r.orca.of("worktree-rm").map((c) => c.args)).toEqual([["id:wtx", "force"]]);
    expect(results(r.s).at(-1)).toBe(`removed: ${how}`);
    // An archived squad's record goes from its archive file; the row's, once the reconciler sees the folder gone.
    if (existsSync(r.archived)) expect(JSON.parse(readFileSync(r.archived, "utf8")).leftovers).toEqual([]);
    else expect(leftovers(r.s)).toEqual([]);
  };
  const cards = (r: ReturnType<typeof rig>) => {
    const f = join(r.s.root, "fx", "alerts.json");
    return (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).alerts as Row[] : []).filter((c) => c.kind === "leftover_stuck");
  };
  const refused = (r: ReturnType<typeof rig>) => r.s.get("episodes", { project: "fx", subject: "wtx", kind: "leftover-refused" });
  const ref = (wt: string) => git(wt, "rev-parse", `refs/ds-leftovers/${basename(wt)}`).trim();
  const retry = async (r: ReturnType<typeof rig>, n: number) => { r.action.episode = `leftover:wtx@${n}`; await r.send(); };

  test("(a) archived with uncommitted edits: removed, no patch or tar written", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    writeFileSync(join(g.wt, "a.txt"), "base\nmine\n");
    writeFileSync(join(g.wt, "new.txt"), "new\n");
    await r.send();
    gone(r, "squad archived");
    expect(existsSync(join(r.s.root, "fx", "pages", "t1", "leftovers"))).toBe(false);
    expect(ref(g.wt)).toBe(git(g.wt, "rev-parse", "HEAD").trim());
  });

  test("(b) archived with a .env and a nested node_modules: removed", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    writeFileSync(join(g.wt, ".env"), "SECRET=1\n");
    mkdirSync(join(g.wt, "pkg", "node_modules", "x"), { recursive: true });
    writeFileSync(join(g.wt, "pkg", "node_modules", "x", "i.js"), "");
    await r.send();
    gone(r, "squad archived");
  });

  test("(c) live and dirty: kept through five retries, with no card and no count", async () => {
    const g = repos(), r = rig("wtx", g.wt, { merged: true });
    writeFileSync(join(g.wt, "new.txt"), "work\n");
    for (const n of [1, 2, 3, 4, 5]) await retry(r, n);
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(results(r.s)).toEqual(Array(5).fill("left: 0 commits, 1 file not on main"));
    expect(leftovers(r.s)).toHaveLength(1);
    expect(cards(r)).toEqual([]);
    expect(refused(r)).toBeNull();
  });

  test("(d) live, commits only, its PR merged: removed, the branch and the ref kept", async () => {
    const g = repos(), r = rig("wtx", g.wt, { merged: true });
    g.commit({ "a.txt": "base\nmine\n" });
    const head = git(g.wt, "rev-parse", "HEAD").trim();
    await r.send();
    gone(r, "PR merged");
    expect(ref(g.wt)).toBe(head);
    expect(git(g.wt, "rev-parse", "--verify", "refs/heads/work").trim()).toBe(head);
  });

  test("(d) live, its PR merged, an untracked file: kept", async () => {
    const g = repos(), r = rig("wtx", g.wt, { merged: true });
    g.commit({ "a.txt": "base\nmine\n" });
    writeFileSync(join(g.wt, "new.txt"), "new\n");
    await r.send();
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(results(r.s)).toEqual(["left: 1 commit, 2 files not on main"]);
  });

  test("(e) live, commits only, its PR open: kept", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    g.commit({ "a.txt": "base\nmine\n" });
    await r.send();
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(results(r.s)).toEqual(["left: 1 commit, 1 file not on main"]);
  });

  test("(f) archived on a detached HEAD: the ref holds its commit", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    git(g.wt, "checkout", "-q", "--detach");
    g.commit({ "b.txt": "detached\n" });
    const head = git(g.wt, "rev-parse", "HEAD").trim();
    await r.send();
    gone(r, "squad archived");
    expect(ref(g.wt)).toBe(head);
  });

  test("(g) archived, and a member of another squad works in the folder: kept", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    r.s.db.run("INSERT INTO members (project, squad, wt, role, suffix, status, want, observed_at, updated_at) VALUES ('fx', 't2', 'wtx', 'builder', 'u5', 'running', 'running', 1, 1)");
    await r.send();
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(r.orca.of("terminal-close-worktree")).toEqual([]);
    expect(r.s.get("episodes", { project: "fx", subject: "wtx", kind: "action:worktree.remove" })!.state).toBe("dropped");
    expect(leftovers(r.s)).toHaveLength(1);
  });

  test("(g) the folder's path names the member too", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    r.s.db.run("INSERT INTO members (project, squad, wt, role, status, want, observed_at, updated_at) VALUES ('fx', 't2', ?, 'lead', 'running', 'running', 1, 1)", [`repo::${g.wt}`]);
    await r.send();
    expect(r.orca.of("worktree-rm")).toEqual([]);
  });

  test("(h) archived in a paused project: kept", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    r.s.db.run("INSERT INTO pause_intents (scope, project, squad, role, suffix, source, generation, requested_at) VALUES ('project', 'fx', '', '', '', 'manual', 'g1', 1)");
    await r.send();
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(results(r.s)).toEqual([]);   // held, not done
    expect(leftovers(r.s)).toHaveLength(1);
  });

  test("(i) a removal that keeps failing raises one card, and a moved main raises no second", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    for (let i = 0; i < 5; i++) r.orca.fail("worktree-rm", { code: 1, out: "", err: "refused" });
    for (const n of [1, 2, 3]) await retry(r, n);
    expect(cards(r)).toHaveLength(1);
    g.land({ "c.txt": "moved\n" });
    git(g.wt, "fetch", "-q", "origin");
    for (const n of [4, 5]) await retry(r, n);
    expect(r.orca.of("worktree-rm")).toHaveLength(5);
    expect(cards(r)).toHaveLength(1);
    expect(alertGone(r.s, "fx", cards(r)[0]!)).toBe(false);
  });

  test("(j) an open card of a live squad clears", async () => {
    const g = repos(), r = rig("wtx", g.wt);
    const card = { id: "leftover-stuck.t1.u1", kind: "leftover_stuck", squad: "t1", wt: "wtx", sig: "abc" };
    expect(alertGone(r.s, "fx", card)).toBe("its squad is live: the loop keeps its leftover without a card");
  });

  test("(k) archived, its notes over the rescue's limit: removed", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    process.env.DS_RESCUE_SCRATCH_MB = "0.0001";
    try {
      mkdirSync(join(g.wt, ".scratch"));
      writeFileSync(join(g.wt, ".scratch", "big.md"), "x".repeat(4096));
      await r.send();
    } finally { delete process.env.DS_RESCUE_SCRATCH_MB; }
    gone(r, "squad archived");
  });

  test("(m) archived, with three refusals and an open card from before: removed and its card cleared", async () => {
    const g = repos(), r = rig("wtx", g.wt, { archived: true });
    g.commit({ "a.txt": "base\nmine\n" });
    writeFileSync(join(g.wt, "new.txt"), "new\n");
    r.s.upsert("episodes", { project: "fx", subject: "wtx", kind: "leftover-refused" },
      { squad: "t1", state: "fp1", result: JSON.stringify({ tries: 3, carded: true, why: "left: 1 commit, 2 files not on main" }), source: "loop", observed_at: 1 });
    const card = { id: "leftover-stuck.t1.u1", kind: "leftover_stuck", squad: "t1", wt: "wtx", sig: "fp1" };
    mkdirSync(join(r.s.root, "fx"), { recursive: true });
    writeFileSync(join(r.s.root, "fx", "alerts.json"), JSON.stringify({ alerts: [card] }));
    expect(alertGone(r.s, "fx", card)).toBe(false);
    await r.send();
    gone(r, "squad archived");
    expect(refused(r)).toBeNull();
    expect(alertGone(r.s, "fx", card)).not.toBe(false);   // cleared now; "gone" once the reconciler drops the row's record
  });
});
