// pause-fixture.ts — one member of squad `one` on the contract fake (bin/loop/fakes/contract.ts), observed by
// the contract observer, as tests/loop/contract-rig.ts runs a squad off Orca (orca-backend-alternatives U17d):
// no Run, no dispatch. The member's agent runs in fake terminal `term` in its retained worktree. The host's
// process walk is the test's: an agent runs in each live terminal its launch line went into (or the fixture
// seeded), unless the test calls `stopAgent` (the process is gone, its pane left at a shell) or closes the
// terminal (`gone`). `busy(true)` makes the backend say the agent is working. Every Orca-shaped call goes to
// `refused`, so a case can prove none was made; only `walkVerb(true)` answers the adapter's `agent-accounts` (the
// fresh walk a contract start makes, U37: squad/old-gone.ts) from the same host walk.
import pauseResume from "../../bin/loop/reconcilers/pause-resume.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { open } from "../../bin/loop/core/store.ts";
import { LoopActuator } from "../../bin/loop/core/actuator.ts";
import pauseLifecycle from "../../bin/loop/fulfil/pause.ts";
import member from "../../bin/loop/fulfil/member.ts";
import decider from "../../bin/loop/core/decide.ts";
import { fakeContract } from "../../bin/loop/fakes/contract.ts";
import { fail } from "../../bin/backend/contract.ts";
import { acknowledge, journalPath } from "../../bin/loop/pause/pause.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";
import type { LiveAccount } from "../../bin/loop/observers/orca.ts";
import type { Orca } from "../../bin/loop/io/orca.ts";
import { contractObserver } from "../../bin/loop/observers/contract.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";

const ENV = ["DS_LOOP_LIVE_ACCOUNT_S", "DS_CLAUDE_SYSTEM_JSON_DIR", "DS_WORKTREE_ROOT", "DS_TOKEN_CACHE"] as const;
export const GEN = "g1";
// A launch line ran the agent: typed whole, or (U20a) as `exec bash '<file>'` whose file holds it.
const launched = (l: string): string | null => {
  const f = /^(?:\$ )?exec bash '(.*)'$/.exec(l)?.[1];
  if (f) return existsSync(f) && readFileSync(f, "utf8").includes("claude --") ? readFileSync(f, "utf8") : null;
  return l.includes("claude --") ? l : null;
};

// `opts`: the fixture actuator's own options (a test's tracker, linear-tracker U4).
export function fixture(role = "builder", suffix = "task", opts: Partial<ConstructorParameters<typeof LoopActuator>[0]> = {}) {
  const root = tempRoot("pause-lifecycle-");
  const found = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  onTestEnd(() => { for (const k of ENV) { if (found[k] === undefined) delete process.env[k]; else process.env[k] = found[k]; } });
  const home = join(root, "home"); mkdirSync(home);
  writeFileSync(join(home, ".claude.json"), `${JSON.stringify({ numStartups: 3 })}\n`);
  process.env.DS_LOOP_LIVE_ACCOUNT_S = "1";          // the walk every tick (each tick is one second on)
  process.env.DS_CLAUDE_SYSTEM_JSON_DIR = home;       // a start marks its folder trusted here, never in the real ~/.claude.json
  process.env.DS_WORKTREE_ROOT = join(root, "wts");
  process.env.DS_TOKEN_CACHE = "0";
  const store = open(root); onTestEnd(() => store.close());
  const target = { project: "p", squad: "one", role, suffix };
  const path = join(root, "retained"); mkdirSync(path); writeFileSync(join(path, "unfinished"), "local changes");
  const wt = `local::${path}`;
  let at = 10;
  const fake = fakeContract({ state: "native", turn_confirm: "none" }, { name: "tmux", now: () => at });
  store.upsert("projects", { label: "p" }, { doc: JSON.stringify({ studio_backend: "tmux" }), observed_at: 1 });
  store.upsert("squads", { project: "p", topic: "one" }, { status: "running", backend: "tmux", worktree_provider: "git", repo: "path:/fake", observed_at: 1, updated_at: 1 });
  store.upsert("members", target, { wt, gen: GEN, status: "running", want: "running", agent: "claude", model: "opus", account: "system", observed_at: 1, updated_at: 1 });
  store.upsert("units", { project: "p", squad: "one", slug: "task" }, { status: "dispatched", builder_wt: wt, tier: "hard", observed_at: 1, updated_at: 1 });

  // The host: the agents the walk sees (one per terminal the agent was launched in), and the launches.
  const stopped = new Set<string>();
  // Each launch: its terminal, folder and line (`line` with the shell's backslash escapes undone, so a case reads the brief).
  const starts: { id: string; cwd: string; raw: string; line: string }[] = [];
  const call = fake.call.bind(fake);
  // A case's hooks: `fail(op, message)` refuses the next call of op; `closeFails` holds terminals whose
  // close is refused; `before` runs as a call is made, `after` once it is answered.
  const failures = new Map<string, string[]>();
  const closeFails = new Set<string>();
  // Either may return a promise the call waits on (a start held in flight, or one that never answers).
  type Hook<A extends unknown[]> = (op: string, req: Record<string, any>, ...a: A) => void | Promise<unknown>;
  const hooks: { before?: Hook<[]>; after?: Hook<[boolean]> } = {};
  fake.call = (async (op, req) => {
    const r = req as { id?: string; text?: string };
    await hooks.before?.(op, r);
    const refuse = failures.get(op)?.shift() ?? (op === "terminal.close" && closeFails.has(String(r.id)) ? "terminal busy" : undefined);
    if (refuse !== undefined) { fake.calls.push({ op, req }); await hooks.after?.(op, r, false); return fail("failed", refuse); }
    const a = await call(op, req);
    if (op === "terminal.send" && r.text) {
      const line = launched(r.text);
      if (line) starts.push({ id: String(r.id), cwd: fake.terms.get(String(r.id))?.t.cwd ?? "", raw: line, line: line.replace(/\\(.)/g, "$1") });
    }
    await hooks.after?.(op, r, a.ok);
    return a;
  }) as typeof fake.call;
  const runs = (id: string) => !stopped.has(id) && !!fake.terms.get(id)?.lines.some((l) => launched(l.replace(/^\$ /, "")) != null);
  // A terminal the agent runs in, as the loop's start makes one: DS_GEN in its env, the launch line typed.
  let made = 0;   // ids are never reused, after a close either
  const agent = (cwd: string, gen: string | null = GEN, label = `${role}${suffix ? `-${suffix}` : ""}`): string => {
    const id = `seeded_${++made}`;
    fake.terms.set(id, { t: { id, cwd, label, group: "one", parent: null, gen, created_at: at }, env: gen ? { DS_GEN: gen } : {},
      lines: gen ? ["$ claude --model opus"] : [], input: "", state: "idle", last: null });
    return id;
  };
  const shell = (cwd: string, label = "shell") => agent(cwd, null, label);
  const term = agent(path);
  const pids = new Map<string, number>();
  let walkFails = false;   // the walk's verb fails this tick: no process facts
  const walk = async (): Promise<LiveAccount[]> => { if (walkFails) throw new Error("agent-accounts: exit 1"); return [...fake.terms.values()].filter((x) => runs(x.t.id)).map((x) => {
    if (!pids.has(x.t.id)) pids.set(x.t.id, 4000 + pids.size);
    return { cwd: x.t.cwd, agent: "claude", account: "system", kind: "main", model: "opus", pid: pids.get(x.t.id), start: x.t.created_at };
  }); };
  const backends = () => ({ backend: fake, caps: fake.caps });
  const observer = contractObserver({ backends, walk });
  const refused: { op: string; args: string[] }[] = [];
  let walkVerb = false;
  const orca: Orca = { run: async (op, args) => {
    if (op === "agent-accounts" && walkVerb) {
      const ps = await walk().catch(() => null);
      return ps ? { code: 0, out: ps.map((x) => `${[x.cwd, "main", x.agent, x.model, x.account, "-", x.pid, x.start, 1].join("\t")}\n`).join(""), err: "" } : { code: 1, out: "", err: "agent-accounts: exit 1" };
    }
    refused.push({ op, args }); return { code: 1, out: "", err: `no Orca on a contract squad: ${op}` };
  } };
  // An actuator on this fake (a case that reopens the store makes a second one, as a loop restart does).
  const actuator = (o: Partial<ConstructorParameters<typeof LoopActuator>[0]> = {}) =>
    new LoopActuator({ orca, backends, fulfillers: [pauseLifecycle, member], pick: async () => ({ agent: "claude", model: "opus", account: "system", effort: null }), ...o });
  const act = actuator(opts);
  const ctx = (): TickCtx => ({ store, project: "p", tick: at, now: at++, fired: [], poked: new Set() });
  const tick = async () => { const c = ctx(); await observer.run(c); pauseResume.run(c); for (const a of await pauseLifecycle.run(c) ?? []) await act.act(a, c); for (const a of await decider.run(c) ?? []) await act.act(a, c); await act.drain(); };
  const checkpoint = () => {
    const row = store.get("pause_members", target)!;
    const file = journalPath(store, target); mkdirSync(join(root, "p", "journals"), { recursive: true });
    writeFileSync(file, `- checkpoint ${row.generation}: test green; unfinished local changes; branch feature; PR remote CI; continue implementation\n`);
    return acknowledge(store, target, String(row.generation), String(row.session), String(row.dispatch ?? "-"), file, at);
  };
  // What the backend saw: each kind of call, the pause instructions typed, the terminals closed.
  const of = (op: string) => fake.calls.filter((c) => c.op === op).map((c) => c.req as Record<string, any>);
  const delivered = () => of("terminal.send").filter((r) => String(r.text ?? "").startsWith("dev-studio pause control:"));
  const closed = () => of("terminal.close").map((r) => String(r.id));
  // The calls that change something (a start, a typed line, a close), not the observer's reads.
  const READS = new Set(["backend.info", "terminal.list", "terminal.observe", "terminal.read", "terminal.last_output", "agent.state", "worktree.parent"]);
  const changes = () => fake.calls.filter((c) => !READS.has(c.op));
  // The agents the walk sees, by terminal; each live terminal in `cwd`.
  const agents = () => [...fake.terms.values()].filter((x) => runs(x.t.id)).map((x) => ({ id: x.t.id, cwd: x.t.cwd }));
  const live = (cwd = path) => [...fake.terms.values()].filter((x) => x.t.cwd === cwd).map((x) => x.t.id);
  const busy = (on: boolean, id = term) => fake.setState(id, on ? "working" : "idle");
  const gone = (id?: string) => { for (const k of id ? [id] : [...fake.terms.keys()]) fake.exit(k); };
  const stopAgent = (id = term) => { stopped.add(id); };
  return { store, target, path, wt, fake, term, act, actuator, backends, tick, checkpoint, ctx, root, observer, starts, refused, hooks, closeFails,
    fail: (op: string, message: string) => { failures.set(op, [...(failures.get(op) ?? []), message]); },
    of, delivered, closed, changes, agents, live, busy, gone, stopAgent, agent, shell, failWalk: (on: boolean) => { walkFails = on; }, walkVerb: (on: boolean) => { walkVerb = on; }, now: () => at, setNow: (n: number) => { at = n; } };
}
