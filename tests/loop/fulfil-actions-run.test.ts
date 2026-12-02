// fulfil-actions-run.test.ts — the cases of fulfil-actions.test.ts that stop or close a member through worker-stop and worker-release on its Run, under the loop's coordinator pane. Split from fulfil-actions.test.ts
// (orca-backend-alternatives U17b): they need an Orca Run, so they go with that code in U18
// (docs/backends/tests-to-delete.txt). The rest stays covered in fulfil-actions.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { FakeBackend as FakeOrca } from "../../bin/loop/fakes/orca.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import { DIRS, load, type Action, type Reconciler } from "../../bin/loop/core/plugins.ts";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";

const REPO = join(import.meta.dir, "..", "..");
const T = 1_800_000_000;
const ENV = ["DS_CLOSE_ROLE", "BACKEND", "FAKE_LOG"];

const temps: string[] = [], stores: Store[] = [];
const saved = new Map(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
function tmp(): string { const d = mkdtempSync(join(tmpdir(), "zzactions-")); temps.push(d); return d; }

type Leftover = { wt: string; path: string; branch?: string; unit?: string };

const fulfillers = await load<Fulfiller & Reconciler>(DIRS.fulfil);

// A migrated root holding squad t1: a Lead, and Builder u1 whose unit is done.
function rig(leftovers: Leftover[] = []) {
  const t = tmp(), S = join(t, "state");
  for (const f of ["bin", "conventions", "roles", "AGENTS.md"]) symlinkSync(join(REPO, f), join(t, f));
  mkdirSync(join(S, "fx", "squads"), { recursive: true });
  writeFileSync(join(S, "fx", "dispatcher.json"), '{"home_repo":"fx"}');
  writeFileSync(join(S, "fx", "squads", "t1.json"), JSON.stringify({
    topic: "t1", repo: "fx", type: "feature", status: "running", run_id: "run1", lead_wt: "wtl", worktrees: ["wtl", "wtb"],
    members: [{ role: "lead", wt: "wtl" }, { role: "builder", suffix: "u1", wt: "wtb" }],
    units: [{ slug: "u1", status: "done", tier: "hard", builder_wt: "wtb", pr: "7" }], leftovers,
  }));
  const s = open(S);
  stores.push(s);
  importJson(s);
  writeFileSync(join(S, ".loop-migrated"), "");
  const fake = join(t, "fakeb");
  writeFileSync(fake, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$FAKE_LOG"\ncase "$1" in current) echo wt-elsewhere ;; ps) echo '{"result":{"worktrees":[]}}' ;; *) echo '{}' ;; esac\n`);
  chmodSync(fake, 0o755);
  Object.assign(process.env, { DS_CLOSE_ROLE: join(t, "bin", "close-role.sh"), BACKEND: fake, FAKE_LOG: join(t, "backend.log") });

  const orca = new FakeOrca(), queue: Action[] = [];
  const emit: Reconciler = { name: "emit", run: () => queue.splice(0) };
  const act = new LoopActuator({ orca, fulfillers: fulfillers.filter((f) => f.kinds) });
  const loop = new Loop(s, { observers: [], reconcilers: [...fulfillers, emit] }, act, { projects: () => ["fx"] });
  loop.boot(T);
  let at = T;
  const tick = async () => { at += 1; await loop.tick(at); await act.drain(); };
  const send = async (a: Action) => { queue.push(a); await tick(); };
  const backend = () => (existsSync(join(t, "backend.log")) ? readFileSync(join(t, "backend.log"), "utf8") : "");
  return { s, orca, act, send, tick, backend };
}

const events = (s: Store, kind: string) => (s.db.query("SELECT payload FROM events WHERE kind = ? ORDER BY id").all(kind) as { payload: string }[]).map((e) => JSON.parse(e.payload));
const claim = (s: Store, subject: string, kind: string) => s.get("episodes", { project: "fx", subject, kind: `action:${kind}` });
const alertsFile = (s: Store) => join(s.root, "fx", "alerts.json");
const alerts = (s: Store) => (existsSync(alertsFile(s)) ? (JSON.parse(readFileSync(alertsFile(s), "utf8")).alerts as Row[]) : []);
const doneResult = (s: Store, kind: string) => events(s, "action_done").filter((e) => e.kind === kind).map((e) => e.result);
const builder = (s: Store) => s.db.query("SELECT * FROM members WHERE project = 'fx' AND squad = 't1' AND wt = 'wtb' ORDER BY id DESC").get() as Row;

const closeAct = (id: number, phase: string, episode = `close:${phase}:gone:1`): Action => ({ project: "fx", squad: "t1", member: "wtb", subject: `member:${id}`, kind: "member.close", episode,
  payload: { id, phase, why: "archived" } });

describe("member stop (U153)", () => {
  test("a stop action closes the agent (worker-stop, release, close terminals) and keeps the member", async () => {
    const r = rig();
    const b = builder(r.s);
    r.s.upsert("members", { id: b.id }, { want: "running", status: "running" });
    r.s.db.run("UPDATE units SET status = 'dispatched' WHERE project = 'fx' AND squad = 't1' AND slug = 'u1'");
    r.s.upsert("coordinators", { project: "fx", squad: "t1" }, { handle: "term_loop", run_id: "run1", created_at: T, bound_at: T });
    r.s.upsert("picks", { member: b.id }, { project: "fx", squad: "t1", role: "builder", agent: "claude", model: "opus", slot: 1, picked_at: T });
    r.orca.agent("wtb", "term_b");
    r.s.upsert("observed_workers", { project: "fx", wt: "wtb" }, { presence: "running", state: "idle", observed_at: T });
    await r.send({ project: "fx", squad: "t1", member: "wtb", subject: `member:${b.id}`, kind: "member", episode: "stop:restart:1", payload: { id: Number(b.id), stop: true, why: "restart" } });
    expect(r.orca.of("worker-stop").length).toBe(1);
    expect(r.orca.of("worker-release").length).toBe(1);
    expect(r.orca.of("terminal-close-worktree").length).toBe(1);
    expect(r.orca.agents.filter((a) => a.wt === "wtb")).toEqual([]);
    expect(builder(r.s).want).toBe("running");   // the start row restarts it fresh next tick
  });
});

describe("a stop stops its own member (U200)", () => {
  function two() {
    const r = rig(), b = builder(r.s);
    r.s.db.run("UPDATE units SET status = 'dispatched' WHERE project = 'fx' AND squad = 't1' AND slug = 'u1'");
    r.s.upsert("coordinators", { project: "fx", squad: "t1" }, { handle: "term_loop", run_id: "run1", created_at: T, bound_at: T });
    r.s.upsert("members", { id: b.id }, { want: "running", status: "running" });
    r.s.upsert("members", { project: "fx", squad: "t1", wt: "wtc" }, { role: "builder", suffix: "u2", agent: "claude", model: "opus", want: "running", status: "running", observed_at: T, updated_at: T });
    const c = r.s.db.query("SELECT * FROM members WHERE project = 'fx' AND wt = 'wtc'").get() as Row;
    for (const [m, wt, h] of [[b, "wtb", "term_b"], [c, "wtc", "term_c"]] as [Row, string, string][]) {
      r.s.upsert("picks", { member: m.id }, { project: "fx", squad: "t1", role: "builder", agent: "claude", model: "opus", slot: 1, picked_at: T });
      r.orca.agent(wt, h);
      r.s.upsert("observed_workers", { project: "fx", wt }, { presence: "running", state: "idle", observed_at: T });
    }
    const stop = (m: Row): Action => ({ project: "fx", squad: "t1", member: String(m.wt), subject: `member:${m.id}`, kind: "member", episode: "stop:restart:1", payload: { id: Number(m.id), stop: true, why: "restart" } });
    return { r, b, c, stop };
  }

  test("two members stopped under one episode each run their own calls, and a done row of one never answers the other", async () => {
    const { r, b, c, stop } = two();
    await r.send(stop(b));
    r.s.upsert("observed_workers", { project: "fx", wt: "wtb" }, { presence: "none", state: "idle", observed_at: T });
    await r.tick();
    await r.send(stop(c));
    for (const op of ["worker-stop", "worker-release", "terminal-close-worktree"]) expect(r.orca.of(op).length).toBe(2);
    expect(r.orca.of("worker-stop").map((x) => x.args[1]).sort()).toEqual(["wtb", "wtc"]);
    const rows = r.s.db.query("SELECT member, key FROM orca_calls WHERE key LIKE 'stop:%' AND op = 'worker-stop'").all() as Row[];
    expect(rows.map((x) => x.member).sort()).toEqual(["wtb", "wtc"]);
    expect(new Set(rows.map((x) => x.key)).size).toBe(2);
  });

  test("a stop whose calls went out but whose worker still reads running waits; once it reads gone it is done", async () => {
    const { r, b, stop } = two();
    await r.send(stop(b));
    expect(r.orca.of("worker-stop").length).toBe(1);
    expect(r.s.get("members", { id: b.id })?.want_result ?? null).toBeNull();
    expect(events(r.s, "member_stopped")).toEqual([]);
    r.s.upsert("observed_workers", { project: "fx", wt: "wtb" }, { presence: "none", state: "idle", observed_at: T });
    for (let i = 0; i < 5 && events(r.s, "member_stopped").length === 0; i++) await r.tick();
    expect(events(r.s, "member_stopped").length).toBe(1);
    expect(r.orca.of("worker-stop").length).toBe(1);   // the retry did not stop it again
  });
});

describe("member.close (U155)", () => {
  test("stop closes the agent and keeps the worktree, branch and PR; a stopped member is not removed", async () => {
    const r = rig(), b = builder(r.s);
    r.s.upsert("members", { id: b.id }, { want: "stopped", status: "running" });
    r.s.db.run("UPDATE units SET status = 'dispatched' WHERE project = 'fx' AND squad = 't1' AND slug = 'u1'");
    r.s.upsert("coordinators", { project: "fx", squad: "t1" }, { handle: "term_loop", run_id: "run1", created_at: T, bound_at: T });
    r.orca.agent("wtb", "term_b");
    r.s.upsert("observed_workers", { project: "fx", wt: "wtb" }, { presence: "running", state: "idle", observed_at: T });
    await r.send({ ...closeAct(Number(b.id), "stop"), payload: { id: Number(b.id), phase: "stop", why: "stopped" } });
    expect(r.orca.of("worker-stop").length).toBe(1);
    expect(r.orca.of("worktree-rm")).toEqual([]);
    expect(r.orca.of("pr-close")).toEqual([]);
    expect(r.backend()).toBe("");
    expect(builder(r.s)).toMatchObject({ want: "stopped", want_result: "done: stopped" });
    expect(builder(r.s).status).not.toBe("gone");
  });

  test("remove of a clean pushed worktree prunes the roster and never touches the PR", async () => {
    const wt = repo(), r = rig(), b = builder(r.s);
    r.s.upsert("members", { id: b.id }, { want: "gone", status: "running" });
    r.s.upsert("observed_workers", { project: "fx", wt: "wtb" }, { presence: "none", state: "idle", observed_at: T });
    r.s.upsert("observed_worktrees", { project: "fx", wt: "wtb" }, { path: wt, branch: "work", observed_at: T });
    await r.send(closeAct(Number(b.id), "remove"));
    expect(r.orca.of("worktree-rm").map((c) => c.args)).toEqual([["id:wtb"]]);
    expect(r.orca.of("worker-release").map((c) => c.args)).toEqual([["run1", "wtb"]]);   // its dispatch is released
    expect(r.orca.of("pr-close")).toEqual([]);
    expect(builder(r.s)).toMatchObject({ status: "gone", want: "gone" });
    expect(String(builder(r.s).want_result)).toStartWith("done:");
  });

  test("U203: a done unit's Builder working only through a background task is closed, not dropped as stale", async () => {
    const r = rig(), b = builder(r.s);
    r.s.db.run("UPDATE units SET status = 'done' WHERE project = 'fx' AND squad = 't1' AND slug = 'u1'");
    r.s.upsert("members", { id: b.id }, { want: "running", status: "running" });
    r.s.upsert("coordinators", { project: "fx", squad: "t1" }, { handle: "term_loop", run_id: "run1", created_at: T, bound_at: T });
    r.orca.agent("wtb", "term_b");
    r.s.upsert("observed_workers", { project: "fx", wt: "wtb" }, { presence: "running", state: "working", observed_at: T });
    const path = join(r.s.root, "t.jsonl");
    const line = (c: Row[]) => JSON.stringify({ message: { content: c } });
    writeFileSync(path, [line([{ type: "tool_use", id: "a", name: "Bash", input: { run_in_background: true } }]), line([{ type: "tool_result", tool_use_id: "a", content: "running in background with ID: bg1" }]), line([{ type: "text", text: "done" }])].join("\n") + "\n");
    r.s.upsert("observed_transcripts", { path }, { project: "fx", wt: "wtb", mtime: T, size: 1, observed_at: T });
    await r.send({ ...closeAct(Number(b.id), "stop"), payload: { id: Number(b.id), phase: "stop", why: "archived" } });
    expect(r.orca.of("worker-stop").length).toBe(1);
  });

  test("is dropped as stale when the member is gone", async () => {
    const r = rig(), b = builder(r.s);
    r.s.upsert("coordinators", { project: "fx", squad: "t1" }, { handle: "term_loop", run_id: "run1", created_at: T, bound_at: T });
    r.s.db.run("UPDATE members SET status = 'gone' WHERE wt = 'wtb'");
    await r.send(closeAct(Number(b.id), "stop"));
    expect(claim(r.s, `member:${b.id}`, "member.close")!.state).toBe("dropped");
  });
});

function git(dir: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args]);
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString();
}
// A real worktree, clean and pushed to a bare remote; `.env` is gitignored.
function repo(): string {
  const d = tmp(), bare = join(d, "remote.git"), wt = join(d, "wt");
  mkdirSync(bare); mkdirSync(wt);
  git(bare, "init", "-q", "--bare");
  git(wt, "init", "-q", "-b", "work");
  writeFileSync(join(wt, ".gitignore"), ".env\nnode_modules/\nCLAUDE.local.md\n");
  git(wt, "add", ".");
  git(wt, "commit", "-qm", "one");
  git(wt, "remote", "add", "origin", bare);
  git(wt, "push", "-q", "origin", "work");
  return wt;
}
const remove = (path: string, merged = false, episode = "leftover:wtx@1"): Action => ({ project: "fx", squad: "t1", subject: "wtx", kind: "worktree.remove", episode,
  payload: { label: "fx", topic: "t1", wt: "wtx", path, branch: "work", unit: "u9", merged } });
const leftovers = (s: Store) => (JSON.parse(String(s.get("squads", { project: "fx", topic: "t1" })!.doc)).leftovers ?? []) as Row[];
const left = (path: string): Leftover[] => [{ wt: "wtx", path, branch: "work", unit: "u9" }];

