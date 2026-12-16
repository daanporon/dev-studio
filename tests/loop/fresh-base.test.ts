// fresh-base.test.ts — a role's new worktree starts at origin's default branch, not at the main checkout's HEAD.
// The main checkout is behind origin, its default branch is not called `main`, origin/HEAD is unset, and it holds a
// commit and changes of its own. Each role's start through the loop (tmux, herdr), the Studio's `ds up` spec, a side
// host's job and each provider start at origin's newest commit, and the main checkout's HEAD, branch and files stay
// as they were. Origin unreachable: this host's copy of the default branch. No origin, or a local-only project: HEAD.
// A kept branch with no commits of its own moves up to the base; one with its own commits stays. An adopted worktree
// is not moved. Hermetic: a copy of the fixture state, a bare repo as origin, fake backends and host jobs.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller, type Picker } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { fakeContract } from "../../bin/loop/fakes/contract.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Reconciler } from "../../bin/loop/core/plugins.ts";
import decider from "../../bin/loop/core/decide.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { canon, createWorktree, git, type Spec } from "../../bin/loop/io/worktrees.ts";
import { useOrca } from "../../bin/loop/io/providers/orca.ts";
import { addWorktreeOn, runHere, type HostJob, type Send } from "../../bin/link/host-jobs.ts";
import { studioSpec } from "../../bin/loop/squad/studio.ts";
import { studioOn } from "./studio-on.ts";

const FIXTURE = join(import.meta.dir, "..", "..", "tests", "fixtures", "loop", "state");
const T = 1_800_000_000;
const HOST = "side-a";
const ENV = ["DS_LOOP_RETRY_S", "DS_WORKTREE_ROOT", "DS_CLAUDE_SYSTEM_JSON_DIR", "DS_TOKEN_CACHE", "DS_STATE_ROOT", "DS_LIMIT_LINK_LISTEN",
  "DS_ORCA_WORKSPACES", "DS_FRESH_LS_MS", "DS_FRESH_FETCH_MS"] as const;

const temps: string[] = [], stores: Store[] = [];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
  useOrca(null);
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});
const temp = (p: string) => { const d = canon(mkdtempSync(join(tmpdir(), p))); temps.push(d); return d; };
const G = ["-c", "user.name=t", "-c", "user.email=t@example.com"];

async function run(args: string[]): Promise<string> {
  const g = await git(args);
  if (g.code !== 0) throw new Error(`git ${args.join(" ")}: ${g.err}`);
  return g.out.trim();
}
async function commit(dir: string, file: string, text: string, msg: string): Promise<string> {
  writeFileSync(join(dir, file), text);
  await run(["-C", dir, "add", file]);
  await run(["-C", dir, ...G, "commit", "-q", "-m", msg]);
  return run(["-C", dir, "rev-parse", "HEAD"]);
}
const head = (dir: string) => run(["-C", dir, "rev-parse", "HEAD"]);

// What must not change in the main checkout: HEAD, branch, status and the files.
async function snapshot(repo: string) {
  return { head: await head(repo), branch: await run(["-C", repo, "symbolic-ref", "HEAD"]),
    status: await run(["-C", repo, "status", "--porcelain"]),
    files: ["a.txt", "mine.txt", "loose.txt"].map((f) => readFileSync(join(repo, f), "utf8")) };
}

type World = Awaited<ReturnType<typeof world>>;
/** origin (default branch `trunk`, origin/HEAD unset here) one commit ahead of the main checkout `repo`, which has a
 *  commit of its own, a changed file and an untracked one. `seed` pushes to origin. */
async function world() {
  const d = temp("zzfresh-");
  const bare = join(d, "origin.git"), seed = join(d, "seed"), repo = join(d, "repo");
  await run(["init", "-q", "--bare", "-b", "trunk", bare]);
  mkdirSync(seed);
  await run(["-C", seed, "init", "-q", "-b", "trunk"]);
  await run(["-C", seed, "remote", "add", "origin", bare]);
  const old = await commit(seed, "a.txt", "a\n", "a");
  await run(["-C", seed, "push", "-q", "origin", "trunk"]);
  await run(["clone", "-q", bare, repo]);
  await run(["-C", repo, "remote", "set-head", "origin", "-d"]);
  const own = await commit(repo, "mine.txt", "mine\n", "the checkout's own");
  writeFileSync(join(repo, "a.txt"), "changed here\n");
  writeFileSync(join(repo, "loose.txt"), "untracked\n");
  const newest = await commit(seed, "b.txt", "b\n", "b");
  await run(["-C", seed, "push", "-q", "origin", "trunk"]);
  return { d, bare, seed, repo, old, own, newest, before: await snapshot(repo) };
}
const unchanged = async (w: World) => expect(await snapshot(w.repo)).toEqual(w.before);
const created = (s: Store, path: string) =>
  JSON.parse(String((s.db.query("SELECT payload FROM events WHERE kind = 'worktree_created' AND payload LIKE ? ORDER BY id DESC").get(`%${path}%`) as Row).payload));
const store = (w: World) => { const s = open(join(w.d, `state-${stores.length}`)); stores.push(s); return s; };
const spec = (w: World, name: string, extra: Partial<Spec> = {}): Spec =>
  ({ repo: w.repo, name, branch: name, base: "HEAD", fresh: true, path: join(w.d, "wts", name), project: "realp", squad: "sq", role: "lead", ...extra });

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);
const reconcilers = await load<Reconciler>(DIRS.reconcilers);
const picker: Picker = async () => ({ agent: "claude", model: "opus", effort: null, account: "acct-a" });

/** The loop on the fixture project `fx`, its squad on `backend` with the git provider and `w.repo` as its repo; a
 *  side host whose clone is `sideRepo` runs its worktree job for real (runHere). */
async function loopRig(w: World, backend: string, sideRepo?: string) {
  for (const k of ENV) delete process.env[k];
  const state = join(w.d, "state"), home = join(w.d, "home");
  cpSync(FIXTURE, state, { recursive: true });
  mkdirSync(home);
  writeFileSync(join(home, ".claude.json"), `${JSON.stringify({ numStartups: 3 })}\n`);
  Object.assign(process.env, { DS_LOOP_RETRY_S: "1", DS_WORKTREE_ROOT: join(w.d, "wts"), DS_CLAUDE_SYSTEM_JSON_DIR: home, DS_TOKEN_CACHE: "0",
    DS_LIMIT_LINK_LISTEN: "off", DS_STATE_ROOT: state });
  const s = open(state); stores.push(s);
  importJson(s);
  for (const [role, value] of [["lead", "claude sonnet always"], ["thinker", "claude opus ondemand"], ["builder", "claude opus ondemand"], ["tester", "claude opus ondemand"]] as const)
    s.upsert("config", { project: "fx", file: "roles.conf", key: role }, { value, observed_at: T });
  s.db.run("INSERT INTO hosts (name, status, public_key, fingerprint, seats, requested_at, accepted_at, last_seen_at) VALUES (?, 'accepted', 'a2V5', 'aaaa', 2, ?, ?, ?)", [HOST, T, T, T]);
  s.db.run("INSERT INTO account_folders (agent, account, host, dir, observed_at) VALUES ('claude', 'acct-a', ?, '/side/home/.claude', ?)", [HOST, T]);
  mkdirSync(join(w.d, "acct-a"));
  s.db.run("UPDATE accounts SET config_dir = ? WHERE agent = 'claude' AND account = 'acct-a'", [join(w.d, "acct-a")]);
  let at = T;
  const local = fakeContract({}, { name: backend, now: () => at }), side = fakeContract({}, { name: backend, now: () => at });
  const jobs: HostJob[] = [];
  const send: Send = async (_host, body) => {
    jobs.push(body);
    if (body.job === "clone") return { path: sideRepo!, cloned: false };
    if (body.job === "worktree.add" || body.job === "launch.write") return runHere(body, { root: join(w.d, "side-state") });
    throw new Error(`no fake for ${body.job}`);
  };
  const act = new LoopActuator({ orca: new FakeOrca(), pick: picker, fulfillers: fulfillers.filter((f) => f.kinds), jobs: send,
    backends: () => ({ backend: local, caps: local.caps }), remote: () => side });
  const loop = new Loop(s, { observers: [], reconcilers: [decider, ...reconcilers, ...fulfillers] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  const tick = async () => { at += 5; await loop.tick(at); await act.drain(); };
  s.upsert("projects", { label: "fx" }, { doc: JSON.stringify({ ...JSON.parse(String(s.get("projects", { label: "fx" })?.doc ?? "{}")), studio_backend: backend }), observed_at: T });
  studioOn(s, "fx", backend, T);
  const sq = "fresh";
  s.want("squad", `fx/${sq}`, "running", { payload: { repo: `path:${w.repo}`, type: "feature" },
    fill: { repo: `path:${w.repo}`, type: "feature", backend, worktree_provider: "git" }, by: "test" });
  s.db.run("INSERT INTO units (project, squad, slug, status, tier, observed_at, updated_at) VALUES ('fx', ?, 'u1', 'dispatched', 'hard', ?, ?)", [sq, T, T]);
  /** Start `role` (on `host`) and return the folder its worktree is in. */
  const start = async (role: string, suffix: string, host: string | null = null): Promise<string> => {
    // The Lead is the squad's own (`always`); every other role is started here, as the Lead's spawn would.
    for (let i = 0; role === "lead" && i < 6 && !s.db.query("SELECT 1 FROM members WHERE squad = ? AND role = 'lead'").get(sq); i++) await tick();
    if (role !== "lead") s.db.run("INSERT INTO members (project, squad, role, suffix, agent, model, account, host, observed_at, updated_at) VALUES ('fx', ?, ?, ?, 'claude', 'opus', 'acct-a', ?, ?, ?)",
      [sq, role, suffix, host, T, T]);
    const id = Number((s.db.query("SELECT id FROM members WHERE squad = ? AND role = ? AND suffix = ?").get(sq, role, suffix) as Row).id);
    s.want("member", String(id), "running", { payload: { prompt: `be the ${role}` } });
    const wt = () => String((s.db.query("SELECT wt FROM members WHERE id = ?").get(id) as Row).wt ?? "");
    for (let i = 0; i < 12 && !wt(); i++) await tick();
    if (!wt()) throw new Error(`${role}: ${JSON.stringify(s.db.query("SELECT id, role, suffix, status, wt, host, phase FROM members WHERE squad = ?").all(sq))}`);
    return wt().replace(/^[^:]+::/, "");
  };
  return { s, start, jobs };
}

describe("a role's new worktree starts at origin's default branch", () => {
  for (const backend of ["tmux", "herdr"]) {
    test(`each role's start on ${backend}: Lead, Thinker, Builder and Tester at origin's newest commit; the main checkout untouched`, async () => {
      const w = await world();
      const r = await loopRig(w, backend);
      for (const [role, suffix] of [["lead", ""], ["thinker", ""], ["builder", "u1"], ["tester", ""]]) {
        const path = await r.start(role, suffix);
        expect(await head(path)).toBe(w.newest);
        expect(created(r.s, path)).toMatchObject({ base: "refs/remotes/origin/trunk", base_why: "origin's trunk, fetched" });
      }
      await unchanged(w);
    });
  }

  test("a side host's start: its own clone, behind origin too, gives a worktree at origin's newest commit", async () => {
    const w = await world();
    const sideRepo = join(w.d, "side-clone");
    await run(["clone", "-q", "--branch", "trunk", w.bare, sideRepo]);
    await run(["-C", sideRepo, "reset", "-q", "--hard", w.old]);
    await run(["-C", sideRepo, "update-ref", "refs/remotes/origin/trunk", w.old]);
    await run(["-C", sideRepo, "remote", "set-head", "origin", "-d"]);
    const r = await loopRig(w, "tmux", sideRepo);
    const path = await r.start("builder", "u1", HOST);
    const add = r.jobs.find((j) => j.job === "worktree.add") as Extract<HostJob, { job: "worktree.add" }>;
    expect(add.spec.fresh).toBe(true);
    expect(await head(path)).toBe(w.newest);
    expect(await head(sideRepo)).toBe(w.old);
    const ev = r.s.db.query("SELECT payload FROM events WHERE kind = 'worktree_created' ORDER BY id DESC").get() as Row;
    expect(JSON.parse(String(ev.payload))).toMatchObject({ host: HOST, base: "refs/remotes/origin/trunk" });
    await unchanged(w);
  });

  test("a side host's job checks `fresh` and resolves it in its own clone (addWorktreeOn over runHere)", async () => {
    const w = await world();
    const s = store(w), root = join(w.d, "side-state");
    const send: Send = async (_h, body) => runHere(body, { root });
    const { row } = await addWorktreeOn(s, HOST, "git", spec(w, "sidejob"), { send });
    expect(await head(String(row.path))).toBe(w.newest);
    await expect(addWorktreeOn(s, HOST, "git", { ...spec(w, "bad"), fresh: "yes" as unknown as boolean }, { send })).rejects.toThrow("fresh is true");
    await unchanged(w);
  });

  test("the Studio's worktree from `ds up` starts there too", async () => {
    const w = await world();
    const s = store(w);
    const sp = studioSpec(s, "realp", w.repo, "realp-studio");
    expect(sp.fresh).toBe(true);
    const { row } = await createWorktree(s, "git", { ...sp, path: join(w.d, "wts", "realp-studio") });
    expect(await head(String(row.path))).toBe(w.newest);
    await unchanged(w);
  });

  test("the orca provider is handed the fetched base too", async () => {
    const w = await world();
    const fake = new FakeOrca();
    useOrca(fake);
    fake.wtRoot = process.env.DS_ORCA_WORKSPACES = join(w.d, "ows");
    const s = store(w);
    const { row } = await createWorktree(s, "orca", { ...spec(w, "viaorca"), path: null });
    expect(await head(String(row.path))).toBe(w.newest);
    await unchanged(w);
  });
});

describe("when origin cannot give it", () => {
  test("origin unreachable: this host's copy of the default branch, never the checkout's own HEAD", async () => {
    const w = await world();
    renameSync(w.bare, `${w.bare}.away`);
    const s = store(w);
    const { row } = await createWorktree(s, "git", spec(w, "offline"));
    expect(await head(String(row.path))).toBe(w.old);
    const ev = created(s, String(row.path));
    expect(ev.base).toBe("refs/remotes/origin/trunk");
    expect(ev.base_why).toStartWith("origin unreachable");
    await unchanged(w);
  });

  test("no origin: the checkout's HEAD, as before", async () => {
    const w = await world();
    await run(["-C", w.repo, "remote", "remove", "origin"]);
    w.before.status = await run(["-C", w.repo, "status", "--porcelain"]);
    const s = store(w);
    const { row } = await createWorktree(s, "git", spec(w, "noorigin"));
    expect(await head(String(row.path))).toBe(w.own);
    expect(created(s, String(row.path))).toMatchObject({ base: "HEAD", base_why: "no origin: the checkout's HEAD" });
    await unchanged(w);
  });

  test("a local-only project keeps the checkout's HEAD, decided on main: the start spec carries no `fresh`", async () => {
    const w = await world();
    const r = await loopRig(w, "tmux");
    r.s.upsert("config", { project: "fx", file: "ship-mode", key: "mode" }, { value: "local-only", observed_at: T });
    const path = await r.start("lead", "");
    expect(await head(path)).toBe(w.own);
    expect(studioSpec(r.s, "fx", w.repo, "fx-studio").fresh).toBeUndefined();
    await unchanged(w);
  });
});

describe("a branch that already exists, and a worktree that already stands", () => {
  test("a kept branch with no commits of its own moves up to the base", async () => {
    const w = await world();
    await run(["-C", w.repo, "branch", "kept", w.old]);
    const s = store(w);
    const { row } = await createWorktree(s, "git", spec(w, "kept"));
    expect(await head(String(row.path))).toBe(w.newest);
    expect(await run(["-C", w.repo, "rev-parse", "kept"])).toBe(w.newest);
    await unchanged(w);
  });

  test("a kept branch with commits of its own stays as it was", async () => {
    const w = await world();
    await run(["-C", w.repo, "branch", "ownwork", w.old]);
    const tip = await run(["-C", w.repo, ...G, "commit-tree", "-p", w.old, "-m", "own work", `${w.old}^{tree}`]);
    await run(["-C", w.repo, "update-ref", "refs/heads/ownwork", tip]);
    const s = store(w);
    const { row } = await createWorktree(s, "git", spec(w, "ownwork"));
    expect(await head(String(row.path))).toBe(tip);
    await unchanged(w);
  });

  test("a worktree that already stands is adopted as is: no fetch, no move", async () => {
    const w = await world();
    const s = store(w);
    const sp = spec(w, "standing");
    const { row } = await createWorktree(s, "git", sp);
    const later = await commit(w.seed, "c.txt", "c\n", "c");
    await run(["-C", w.seed, "push", "-q", "origin", "trunk"]);
    const again = await createWorktree(s, "git", sp);
    expect(again.adopted).toBe(true);
    expect(await head(String(row.path))).toBe(w.newest);
    expect(await run(["-C", w.repo, "rev-parse", "refs/remotes/origin/trunk"])).not.toBe(later);
    expect(existsSync(String(row.path))).toBe(true);
    await unchanged(w);
  });
});
