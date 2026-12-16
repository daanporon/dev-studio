// agent-mem.ts — every local agent under a memory limit of its own (agent-oom U2; conventions/backend.md,
// "Each agent has a memory limit of its own"). One runaway test once filled the host and the kernel's kill
// took a whole backend server, and every agent on it, down. With a limit per agent the kernel kills inside
// that agent only, normally its biggest process (the test), and the agent, the other agents and the server
// live on.
//
// Host scope, every DS_LOOP_MACHINE_S (30 s), on a Linux host whose user systemd answers. For each agent the
// loop holds a live pid for (observed_workers, host 'local', its start time matching started_at as procs.ts
// checks it, so a reused pid is never touched), by the leaf cgroup it runs in:
//   - `ds-agent-*.scope`: ours already. Its limit is set again when memory.max differs from the setting (a
//     changed setting reaches it without a restart), and a process the agent started while it was being
//     moved, still in the agent's home unit (its parent's cgroup), is attached (AttachProcessesToUnit).
//   - `orca_pty_*.scope` holding no other agent: an Orca terminal's own scope; the limit goes on it in place
//     (`systemctl --user set-property --runtime`).
//   - any other unit of the user manager (a herdr or tmux server, an Orca scope two agents share): the agent
//     and its descendants in that cgroup move to a new `ds-agent-<project>-<member>-<pid>.scope`
//     (StartTransientUnit with PIDs) with MemoryMax, MemorySwapMax (AGENT_SWAP_GB, at most the limit), OOMPolicy=continue,
//     CollectMode=inactive-or-failed, Delegate=yes (AttachProcessesToUnit refuses a unit without it) and
//     BindsTo= plus After= the unit it left, so stopping or restarting the server still stops the agent.
//   - anything else (a cgroup outside the user manager, the root): left alone.
// The limit is the [host] key agent_mem_max_gb (default 48; `-` = off). Off moves nothing and lifts the limit
// (infinity) from a scope that has one. systemd is called only when a cgroup file says something is to do;
// a call that fails, or a move that has not taken by the next scan, is one `agent_mem_failed` event and is
// not tried again for that agent process until the setting changes. Each new oom_kill in a limited scope's
// memory.events is one `agent_mem_oom_kill` event with project, member and limit. Moves and in-place limits
// are `agent_mem_scoped` events.
//
// Without systemd (no busctl, systemctl or user bus), on macOS, or for a test's loop (a state root other than
// the checkout's own `state/`) it does nothing. DS_AGENT_MEM=on|off forces it on or off.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Observer } from "../core/plugins.ts";
import { ROOT, stateRoot } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { bootTime, CLK_TCK, isDarwin, procKey, readCgroup, scanOnce, startRoundS, type Proc } from "../io/proc.ts";
import { limit } from "../settings/limits.ts";

export const KEY = "agent_mem_max_gb";
export const DEFAULT_GB = 48;
export const AGENT_SWAP_GB = 4;          // a little swap (at most the limit), as idle agents use it today; unlimited would let a runaway fill it
const GIB = 1024 ** 3;
const PAGE = 65_536;                       // memory.max is kept in whole pages: a value this close counts as equal
const BTIME_SLACK_S = 1;
export const SCOPE_RE = /^ds-agent-.+\.scope$/;
export const ORCA_PTY_RE = /^orca_pty_.+\.scope$/;

// What the observer asks of systemd: each answers null when done, else the error.
export type Systemd = {
  up(): boolean;
  startScope(o: { name: string; pids: number[]; memMax: number; swapMax: number; home: string; description: string }): string | null;
  setLimit(unit: string, memMax: number | null, swapMax: number | null): string | null;
  attach(unit: string, pids: number[]): string | null;
};
export type AgentMemOpts = {
  proc?: string;            // the /proc root
  cgroupRoot?: string;      // /sys/fs/cgroup
  systemd?: Systemd;        // default: busctl and systemctl on PATH
  enabled?: () => boolean;  // default: liveLoop()
  uid?: number;             // the user manager's uid (process.getuid())
};

const which = (cmd: string): string | null => Bun.which(cmd, { PATH: process.env.PATH ?? "" });
function run(argv: string[]): string | null {
  try {
    const r = Bun.spawnSync(argv, { timeout: 10_000, stdout: "ignore", stderr: "pipe" });
    return r.exitCode === 0 ? null : (r.stderr.toString().trim().split("\n").pop() || `exit ${r.exitCode ?? "timeout"}`);
  } catch (e) { return String((e as Error).message ?? e); }
}
const BUS = ["org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager"];

/** systemd through `busctl --user` (StartTransientUnit, AttachProcessesToUnit) and `systemctl --user set-property`. */
export function busSystemd(): Systemd {
  let upAt = -Infinity, upWas = false;
  return {
    up() {
      // Asked again every 10 minutes: a user bus that comes up later is found without a loop restart.
      if (Date.now() - upAt < 600_000) return upWas;
      upAt = Date.now();
      const busctl = which("busctl"), ctl = which("systemctl");
      upWas = !!busctl && !!ctl && run([ctl, "--user", "show-environment"]) === null;
      return upWas;
    },
    startScope(o) {
      const busctl = which("busctl");
      if (!busctl) return "no busctl";
      return run([busctl, "--user", "call", ...BUS, "StartTransientUnit", "ssa(sv)a(sa(sv))", o.name, "fail", "9",
        "PIDs", "au", String(o.pids.length), ...o.pids.map(String),
        "MemoryMax", "t", String(o.memMax), "MemorySwapMax", "t", String(o.swapMax),
        "OOMPolicy", "s", "continue", "CollectMode", "s", "inactive-or-failed", "Delegate", "b", "true",
        "BindsTo", "as", "1", o.home, "After", "as", "1", o.home, "Description", "s", o.description, "0"]);
    },
    setLimit(unit, memMax, swapMax) {
      const ctl = which("systemctl");
      if (!ctl) return "no systemctl";
      return run([ctl, "--user", "set-property", "--runtime", unit, `MemoryMax=${memMax ?? "infinity"}`, `MemorySwapMax=${swapMax ?? "infinity"}`]);
    },
    attach(unit, pids) {
      const busctl = which("busctl");
      if (!busctl) return "no busctl";
      return run([busctl, "--user", "call", ...BUS, "AttachProcessesToUnit", "ssau", unit, "", String(pids.length), ...pids.map(String)]);
    },
  };
}

/** True for the host's own loop: its state root is the checkout's `state/` (a test's loop runs on a temp one). */
export function liveLoop(): boolean {
  const v = process.env.DS_AGENT_MEM;
  if (v === "on") return true;
  if (v === "off") return false;
  const real = (d: string): string => { try { return realpathSync(d); } catch { return d; } };
  return real(stateRoot()) === real(join(ROOT, "state"));
}

/** The limit in bytes (whole pages), or null when off. Unset or unreadable is the default. */
export function limitBytes(v: string | null): number | null {
  const s = (v ?? "").trim();
  if (s === "-") return null;
  const gb = /^\d+(\.\d+)?$/.test(s) && Number(s) > 0 ? Number(s) : DEFAULT_GB;
  return Math.floor((gb * GIB) / 4096) * 4096;
}
const gbOf = (bytes: number | null): number | null => (bytes === null ? null : Math.round((bytes / GIB) * 100) / 100);

// A cgroup file's value: a number of bytes, "max" as Infinity, null when it can't be read.
function readMax(file: string): number | null {
  try { const t = readFileSync(file, "utf8").trim(); return t === "max" ? Infinity : /^\d+$/.test(t) ? Number(t) : null; } catch { return null; }
}
const same = (a: number | null, want: number | null): boolean => a === null || (want === null ? a === Infinity : Math.abs(a - want) < PAGE);
function oomKills(file: string): number | null {
  try { const m = /^oom_kill (\d+)$/m.exec(readFileSync(file, "utf8")); return m ? Number(m[1]) : null; } catch { return null; }
}

const unitSafe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "-");
export const scopeName = (project: string, member: string, pid: number): string =>
  `ds-agent-${unitSafe(project).slice(0, 60)}-${unitSafe(member).slice(0, 120)}-${pid}.scope`;
const leafOf = (cg: string): string => cg.slice(cg.lastIndexOf("/") + 1);

type Worker = { project: string; wt: string; pid: number; started_at: number | null; squad: string | null; role: string | null; suffix: string | null };
type Agent = { project: string; squad: string | null; member: string; key: string; p: Proc; cg: string };

export function agentMemObserver(opts: AgentMemOpts = {}): Observer {
  const proc = opts.proc ?? "/proc", cgroupRoot = opts.cgroupRoot ?? "/sys/fs/cgroup";
  const sd = opts.systemd ?? busSystemd(), enabled = opts.enabled ?? liveLoop;
  const uid = opts.uid ?? process.getuid?.() ?? -1;
  // agent process key (pid:start) → the action last asked of systemd for it; the same action due again means it
  // did not take, and it is not asked again (`gaveUp`) until the setting changes.
  const tried = new Map<string, string>(), gaveUp = new Map<string, string>();
  // a limited scope's cgroup → the oom_kill count last read, and whose scope it is (for a kill of the agent itself)
  const kills = new Map<string, { n: number; ctx: { project: string; squad: string | null; member: string }; pid: number }>();
  const made = new Set<string>();             // scopes this loop made: their first read counts from no kills
  const userUnit = new RegExp(`/user@${uid}\\.service/(.+/)?[^/]+\\.(service|scope)$`);
  return {
    name: "agent-mem",
    scope: "host",
    every: envInt("DS_LOOP_MACHINE_S", 30),
    run({ store, tick }) {
      if (!enabled() || isDarwin(proc) || !sd.up()) return;
      const want = limitBytes(limit(store, "", KEY)), swap = want === null ? null : Math.min(AGENT_SWAP_GB * GIB, want);
      const scan = scanOnce(tick, proc);
      if (scan.unknown || !scan.procs.length) return;
      const btime = bootTime(proc);
      if (btime === null) return;
      const slack = BTIME_SLACK_S + startRoundS(proc);
      const byPid = new Map(scan.procs.map((p) => [p.pid, p]));
      const kids = new Map<number, Proc[]>();
      for (const p of scan.procs) { const k = kids.get(p.ppid); if (k) k.push(p); else kids.set(p.ppid, [p]); }
      const cgs = new Map<number, string | null>();
      const cgOf = (pid: number) => { if (!cgs.has(pid)) cgs.set(pid, readCgroup(proc, pid)); return cgs.get(pid)!; };

      const workers = store.db.query(`SELECT w.project, w.wt, w.pid, w.started_at, m.squad, m.role, m.suffix FROM observed_workers w
        LEFT JOIN members m ON m.id = (SELECT id FROM members WHERE project = w.project AND wt = w.wt ORDER BY id DESC LIMIT 1)
        WHERE w.gone_at IS NULL AND w.pid IS NOT NULL AND w.host = 'local'`).all() as Worker[];
      const agents: Agent[] = [];
      for (const w of workers) {
        const p = byPid.get(w.pid);
        if (!p || w.started_at === null || Math.abs(btime + Math.floor(p.start / CLK_TCK) - w.started_at) > slack) continue;
        const cg = cgOf(p.pid);
        if (!cg) continue;
        const member = w.role ? `${w.role}${w.suffix ? `-${w.suffix}` : ""}` : w.wt;
        agents.push({ project: w.project, squad: w.squad, member, key: procKey(p), p, cg });
      }
      const perCg = new Map<string, number>();
      for (const a of agents) perCg.set(a.cg, (perCg.get(a.cg) ?? 0) + 1);
      const sig = `${want ?? "off"}`;
      const live = new Set(agents.map((a) => a.key)), limited = new Set<string>();

      // The agent's descendants still in cgroup `cg` (a process that moved itself elsewhere is left there).
      const descendantsIn = (root: number, cg: string): number[] => {
        const out: number[] = [], todo = [root];
        while (todo.length) for (const c of kids.get(todo.pop()!) ?? []) { todo.push(c.pid); if (cgOf(c.pid) === cg) out.push(c.pid); }
        return out;
      };
      const ctx = (a: Agent) => ({ project: a.project, squad: a.squad, member: a.member });
      // Ask systemd once per agent process and action; a failure, or the same action due again, gives up on it.
      // A call that failed while one of its pids exited (a short tool call) is asked again next scan, fresh.
      const ask = (a: Agent, action: string, pids: number[], call: () => string | null, ok: () => void): void => {
        if (gaveUp.get(a.key) === sig) return;
        const error = tried.get(a.key) === `${sig}:${action}` ? "did not take by the next scan" : call();
        if (error && pids.some((pid) => !existsSync(join(proc, String(pid))))) { tried.delete(a.key); return; }
        if (error) {
          gaveUp.set(a.key, sig); tried.delete(a.key);
          store.fact("agent_mem_failed", [], { ...ctx(a), payload: { pid: a.p.pid, action, error: error.slice(0, 300), limit_gb: gbOf(want) } });
          return;
        }
        tried.set(a.key, `${sig}:${action}`);
        ok();
      };

      for (const a of agents) {
        const leaf = leafOf(a.cg), dir = join(cgroupRoot, a.cg);
        const ours = SCOPE_RE.test(leaf), inPlace = ORCA_PTY_RE.test(leaf) && perCg.get(a.cg) === 1;
        if (ours || inPlace) {
          if (want !== null || ours) limited.add(a.cg);
          const mem = readMax(join(dir, "memory.max")), sw = readMax(join(dir, "memory.swap.max"));
          if (!same(mem, want) || !same(sw, swap)) {
            ask(a, `set:${leaf}`, [], () => sd.setLimit(leaf, want, swap), () => {
              if (!ours) store.fact("agent_mem_scoped", [], { ...ctx(a), payload: { pid: a.p.pid, scope: leaf, how: "set", limit_gb: gbOf(want) } });
            });
            continue;
          }
          // Stragglers: started while the agent was being moved, still in its home unit (its parent's cgroup).
          const home = ours && want !== null ? cgOf(a.p.ppid) : null;
          const left = home && home !== a.cg && userUnit.test(home) ? descendantsIn(a.p.pid, home) : [];
          if (left.length) ask(a, `attach:${left.join(",")}`, left, () => sd.attach(leaf, left), () => {});
          else tried.delete(a.key);
          continue;
        }
        if (want === null || swap === null || !userUnit.test(a.cg)) continue;
        const name = scopeName(a.project, a.member, a.p.pid);
        const pids = [a.p.pid, ...descendantsIn(a.p.pid, a.cg)];
        ask(a, `move:${name}`, pids, () => sd.startScope({ name, pids, memMax: want, swapMax: swap, home: leaf,
          description: `dev-studio agent ${a.project} ${a.member} (memory limit ${gbOf(want)} GB)` }), () => {
          made.add(name);
          store.fact("agent_mem_scoped", [], { ...ctx(a), payload: { pid: a.p.pid, scope: name, from: leaf, how: "moved", limit_gb: gbOf(want), pids: pids.length } });
        });
      }

      // Kills: each new oom_kill in a limited scope is one event. The first read of a scope this loop did not make
      // only sets its count (its kills before are not known to be new).
      const seen = new Set<string>();
      for (const a of agents) {
        if (!limited.has(a.cg)) continue;
        const dir = join(cgroupRoot, a.cg);
        seen.add(dir);
        const n = oomKills(join(dir, "memory.events"));
        if (n === null) continue;
        const was = kills.get(dir)?.n ?? (made.has(leafOf(a.cg)) ? 0 : undefined);
        kills.set(dir, { n, ctx: ctx(a), pid: a.p.pid });
        if (was !== undefined && n > was)
          store.fact("agent_mem_oom_kill", [], { ...ctx(a), payload: { pid: a.p.pid, scope: leafOf(a.cg), kills: n - was, total: n, limit_gb: gbOf(want) } });
      }
      // A scope whose agent is gone: the kill may have been the agent itself. Its last count is read once more
      // (while the scope still holds a process), then it is forgotten.
      for (const [dir, k] of [...kills]) {
        if (seen.has(dir)) continue;
        kills.delete(dir);
        const n = oomKills(join(dir, "memory.events"));
        if (n !== null && n > k.n)
          store.fact("agent_mem_oom_kill", [], { ...k.ctx, payload: { pid: k.pid, scope: leafOf(dir), kills: n - k.n, total: n, limit_gb: gbOf(want), agent_gone: true } });
      }
      for (const n of [...made]) if (!agents.some((a) => leafOf(a.cg) === n || n.endsWith(`-${a.p.pid}.scope`))) made.delete(n);
      for (const k of [...tried.keys()]) if (!live.has(k)) tried.delete(k);
      for (const k of [...gaveUp.keys()]) if (!live.has(k)) gaveUp.delete(k);
    },
  };
}

export default agentMemObserver();
