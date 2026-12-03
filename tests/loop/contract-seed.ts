// contract-seed.ts — the fixture project `fx` with its squad `demo` off Orca (orca-backend-alternatives U17e):
// the fixture state (tests/fixtures/loop/state) with every worktree of `fx/squads/demo.json` rewritten to a
// contract backend's `local::` id, the squad and the Studio on a contract backend (the fake,
// bin/loop/fakes/contract.ts) and read by the contract observer, as tests/loop/contract-rig.ts and
// tests/loop/pause-fixture.ts run a squad off Orca. No Run, no dispatch: every Orca-shaped call goes to
// `refused`, so a case can prove none was made.
//
// The host's process walk is the test's: an agent runs in each live terminal with a launch line (`up` seeds
// one with the member's generation, `dup` a second one with another), until the test calls `stop` (the
// process is gone, its pane left at a shell) or closes the terminal (`gone`). `shell` seeds a plain shell
// (no generation). The clock is the test's: `at(n)` sets it, and the fake's terminals are stamped with it.
import { mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { basename, join } from "node:path";
import { LoopActuator, type Fulfiller } from "../../bin/loop/core/actuator.ts";
import { fail, type Capabilities } from "../../bin/backend/contract.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { Observer, Reconciler, TickCtx } from "../../bin/loop/core/plugins.ts";
import { open, type Row } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { fakeContract } from "../../bin/loop/fakes/contract.ts";
import { contractObserver } from "../../bin/loop/observers/contract.ts";
import type { LiveAccount } from "../../bin/loop/observers/orca.ts";
import type { Orca } from "../../bin/loop/io/orca.ts";
import type { StartMeta } from "../../bin/loop/drivers/types.ts";
import { studioOn } from "./studio-on.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "loop", "state");
export const T = 1_800_000_000;
const ENV = ["DS_STATE_ROOT", "DS_LOOP_RETRY_S", "DS_LOOP_LIVE_ACCOUNT_S", "DS_CLAUDE_SYSTEM_JSON_DIR", "DS_WORKTREE_ROOT", "DS_TOKEN_CACHE", "DS_ORCA_DATA", "CODEX_HOME"] as const;
// A launch line ran the agent: typed whole, or (U20a) as `exec bash '<file>'`.
const launched = (l: string) => l.includes("claude --") || /^(?:\$ )?exec bash '/.test(l);

let found: Record<string, string | undefined> | null = null;

export type Seed = ReturnType<typeof seed>;
export function seed(o: { caps?: Partial<Capabilities>; backend?: string } = {}) {
  const backend = o.backend ?? "tmux";
  const d = tempRoot("zzcontract-seed-");
  // The env as the test found it, saved by its first seed only: a case may seed twice (a later save would
  // hold the first seed's values and put them back).
  if (!found) {
    const was = found = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    onTestEnd(() => { found = null; for (const k of ENV) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; } });
  }
  cpSync(FIXTURE, d, { recursive: true });
  const squadFile = join(d, "fx", "squads", "demo.json");
  writeFileSync(squadFile, readFileSync(squadFile, "utf8").replaceAll("0a1b2c3d-0000-4000-8000-00000000d3a0::", "local::"));
  const home = join(d, ".home"); mkdirSync(home);
  writeFileSync(join(home, ".claude.json"), `${JSON.stringify({ numStartups: 3 })}\n`);
  process.env.DS_STATE_ROOT = d;
  process.env.DS_LOOP_LIVE_ACCOUNT_S = "1";       // the walk every tick
  process.env.DS_LOOP_RETRY_S = "1";               // a refusal is tried again on the next tick (U150)
  process.env.DS_CLAUDE_SYSTEM_JSON_DIR = home;    // a start marks its folder trusted here, never in the real ~/.claude.json
  process.env.DS_WORKTREE_ROOT = join(d, ".wts");
  process.env.DS_TOKEN_CACHE = "0";
  const s = open(d); onTestEnd(() => { try { s.close(); } catch { /* closed */ } });
  // The backend is written once, at spawn, before the squad's file is read (migration 0054).
  s.upsert("squads", { project: "fx", topic: "demo" }, { backend, worktree_provider: "git", observed_at: T, updated_at: T });
  importJson(s);
  studioOn(s, "fx", backend, T);   // U54: one backend per project

  let now = T;
  const fake = fakeContract({ state: "native", turn_confirm: "none", ...o.caps }, { name: backend, now: () => now });
  // A case's hooks: `fail(op, message)` refuses the next call of op, `closeFails` holds terminals whose close is
  // refused, `before` sees each call before the fake answers it (a terminal that prints or goes meanwhile).
  const failures = new Map<string, string[]>(), closeFails = new Set<string>();
  const hooks: { before?: (op: string, req: Record<string, unknown>) => void } = {};
  const call = fake.call.bind(fake);
  fake.call = (async (op, req) => {
    const r = req as Record<string, unknown>;
    hooks.before?.(op, r);
    const refuse = failures.get(op)?.shift() ?? (op === "terminal.close" && closeFails.has(String(r.id)) ? "terminal busy" : undefined);
    if (refuse === undefined) return call(op, req);
    fake.calls.push({ op, req });
    return fail("failed", refuse);
  }) as typeof fake.call;
  const backends = () => ({ backend: fake, caps: fake.caps });
  const stopped = new Set<string>(), pids = new Map<string, number>();
  const runs = (id: string) => !stopped.has(id) && !!fake.terms.get(id)?.lines.some((l) => launched(l));
  let walkFails = false;
  const walk = async (): Promise<LiveAccount[]> => {
    if (walkFails) throw new Error("agent-accounts: exit 1");
    return [...fake.terms.values()].filter((x) => runs(x.t.id)).map((x) => {
      if (!pids.has(x.t.id)) pids.set(x.t.id, 4000 + pids.size);
      return { cwd: x.t.cwd, agent: "claude", account: "system", kind: "main", model: "opus", pid: pids.get(x.t.id), start: x.t.created_at };
    });
  };
  const observer = contractObserver({ backends, walk });
  const refused: { op: string; args: string[] }[] = [];
  const orca: Orca = { run: async (op, args) => { refused.push({ op, args }); return { code: 1, out: "", err: `no Orca on a contract squad: ${op}` }; } };

  const wt = (role: string) => String((s.db.query("SELECT wt FROM members WHERE project = 'fx' AND squad = 'demo' AND role = ?").get(role) as Row).wt);
  const path = (role: string) => wt(role).replace(/^local::/, "");
  // A terminal in `cwd` (ids are never reused); with a generation, an agent the loop started runs in it.
  let made = 0;
  const terminal = (cwd: string, gen: string | null, label: string): string => {
    const id = `term_${++made}`;
    fake.terms.set(id, { t: { id, cwd, label, group: "demo", parent: null, gen, created_at: now }, env: gen ? { DS_GEN: gen } : {},
      lines: gen ? ["$ claude --model opus"] : [], input: "", state: "idle", last: null });
    return id;
  };
  // The member's agent up in its own terminal, its generation on the member row.
  const up = (role: string, gen = `g-${role}`): string => {
    s.db.run("UPDATE members SET gen = ?, status = 'running' WHERE project = 'fx' AND squad = 'demo' AND role = ?", [gen, role]);
    return terminal(path(role), gen, role);
  };
  const dup = (role: string, gen = `g-${role}-older`) => terminal(path(role), gen, role);
  const shell = (cwd: string, label = "shell") => terminal(cwd, null, label);
  let looks = 0;   // the observer reads the walk once per tick number: each look is a new tick
  const ctx = (tick = looks): TickCtx => ({ store: s, project: "fx", tick, now, fired: [], poked: new Set() });
  const actuator = (fulfillers: Fulfiller[]) =>
    new LoopActuator({ orca, backends, fulfillers, pick: async () => ({ agent: "claude", model: "opus", account: "system", effort: null }) });
  // The loop over this project: the contract observer and any other given, then the given reconcilers; `tick(at)`
  // runs one pass at `at`.
  const loop = (reconcilers: Reconciler[], fulfillers: Fulfiller[], observers: Observer[] = []) => {
    const act = actuator(fulfillers.filter((f) => f.kinds));
    const l = new Loop(s, { observers: [observer, ...observers], reconcilers }, act, { projects: () => ["fx"] });
    l.boot(now);
    return { act, loop: l, tick: async (at: number) => { now = at; await l.tick(at); await act.drain(); } };
  };
  // The observer alone, at `at`: for a case that calls a reconciler itself.
  const look = async (at = now) => { now = at; await observer.run(ctx(++looks)); };
  return {
    s, d, fake, backends, observer, orca, refused, wt, path, up, dup, shell, terminal, ctx, actuator, loop, look, walk, hooks, closeFails,
    now: () => now, at: (n: number) => { now = n; },
    stop: (id: string) => { stopped.add(id); },
    gone: (id: string) => fake.exit(id),
    failWalk: (on: boolean) => { walkFails = on; },
    fail: (op: string, message: string) => { failures.set(op, [...(failures.get(op) ?? []), message]); },
    of: (op: string) => fake.calls.filter((c) => c.op === op).map((c) => c.req as Record<string, unknown>),
  };
}

// A seeded squad that can start members (U17f): a git repo to make their worktrees from, the logins a start
// reads in the seed's own root (never the host's), and the Lead up in its terminal for the loop's pokes.
// `starts()` is what each start asked: its folder's name, and its prompt, model and account (the StartMeta on
// the start's orca_calls row, found by the terminal's DS_GEN). `told()` is the text typed into the Lead.
export function startable(r: Seed, accounts = ["acct-a", "acct-b", "acct-c"]) {
  const repo = join(r.d, ".repo"); mkdirSync(repo);
  for (const a of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"]]) {
    const g = Bun.spawnSync(["git", "-C", repo, ...a]);
    if (g.exitCode !== 0) throw new Error(g.stderr.toString());
  }
  r.s.db.run("UPDATE squads SET repo = ? WHERE project = 'fx' AND topic = 'demo'", [`path:${repo}`]);
  process.env.DS_ORCA_DATA = join(r.d, ".orca");
  for (const a of accounts) mkdirSync(join(r.d, ".orca", "claude-profiles", a, "home"), { recursive: true });
  process.env.CODEX_HOME = join(r.d, ".codex"); mkdirSync(process.env.CODEX_HOME);
  const lead = r.up("lead");
  const starts = () => r.of("terminal.create").map((c) => {
    const row = r.s.db.query("SELECT payload FROM orca_calls WHERE retry_id = ?").get((c.env as Record<string, string>).DS_GEN) as Row;
    const meta = JSON.parse((JSON.parse(String(row.payload)) as string[])[1]) as StartMeta;
    return { ...meta, cwd: String(c.cwd), name: basename(String(c.cwd)) };
  });
  const told = () => r.of("terminal.send").filter((c) => c.id === lead && typeof c.text === "string").map((c) => String(c.text));
  return { repo, lead, starts, told };
}
