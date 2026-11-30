// procs-darwin.test.ts — the per-worktree process observer on a Mac side host (side-loop-host U29, KTD17):
// a fixture `ps`/`lsof`/`sysctl` scan through the injected runner lands two worktrees, a reparented
// background process and a listener in the right rows; the agent's own socket is left out; mem_kb and
// the cgroup figures are NULL; the loop's load is its process tree; a unit's CPU is charged; a scan or
// lsof that does not answer skips the tick and leaves every row as it was.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { useDarwin } from "../../bin/loop/io/proc.ts";
import { DarwinProc, type Runner } from "../../bin/loop/io/proc-darwin.ts";
import { procsObserver } from "../../bin/loop/observers/procs.ts";

const temps: string[] = [], stores: Store[] = [], roots: string[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  for (const r of roots.splice(0)) useDarwin(r, null);
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "zzprocsmac-")); temps.push(d); return d; };

const local = (h: number, m: number, s: number) => Math.floor(new Date(2026, 10, 30, h, m, s).getTime() / 1000);
const BOOT = local(8, 0, 0);
const HEAD = "  PID  PPID  PGID  RUID STAT    RSS      TIME STARTED                  UCOMM            ARGS";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const lstart = (epoch: number) => {
  const d = new Date(epoch * 1000), p = (n: number) => String(n).padStart(2, "0");
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${MON[d.getMonth()]} ${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${d.getFullYear()}`;
};
// CPU seconds as BSD ps prints them ("MMM:SS.cc").
const cpu = (secs: number) => `${Math.floor(secs / 60)}:${(secs % 60).toFixed(2).padStart(5, "0")}`;

type MP = { pid: number; ppid: number; comm: string; args: string; started: number; cpu?: number; rss?: number; cwd?: string; exe?: string; listen?: [number, string][] };
const psOut = (ps: MP[]) => [HEAD, ...ps.map((p) => `${String(p.pid).padStart(5)} ${String(p.ppid).padStart(5)} ${String(p.pid).padStart(5)}   501 S    ${String(p.rss ?? 1000).padStart(6)} ${cpu(p.cpu ?? 0).padStart(9)} ${lstart(p.started).padEnd(24)} ${p.comm.padEnd(16)} ${p.args}`)].join("\n") + "\n";
const lsofOut = (ps: MP[]) => ps.flatMap((p) => [`p${p.pid}`,
  ...(p.cwd ? ["fcwd", "tDIR", `n${p.cwd}`] : []), ...(p.exe ? ["ftxt", "tREG", `n${p.exe}`] : []),
  ...(p.listen ?? []).flatMap(([fd, name]) => [`f${fd}u`, "tIPv4", `n${name}`])]).join("\n") + "\n";

// A Mac whose process table the test changes between ticks; `fail` makes ps or lsof time out.
function mac(ps: MP[]) {
  const state = { ps, fail: null as null | "ps" | "lsof" };
  const run: Runner = (cmd) => {
    if (cmd[0] === "sysctl") return { code: 0, out: `{ sec = ${BOOT}, usec = 0 } Mon Nov 30 08:00:00 2026\n` };
    if (cmd[0] === state.fail) return { code: null, out: "" };
    if (cmd[0] === "ps") {
      const i = cmd.indexOf("-p");
      return { code: 0, out: psOut(i < 0 ? state.ps : state.ps.filter((p) => p.pid === Number(cmd[i + 1]))) };
    }
    if (cmd[0] === "lsof") return { code: 1, out: lsofOut(state.ps) };
    return { code: null, out: "" };
  };
  const root = `darwin-procs-${roots.length}-${Math.random().toString(36).slice(2)}`;
  roots.push(root);
  useDarwin(root, new DarwinProc({ run }));
  return { root, state };
}

function loop(root: string, selfPid: number) {
  const s = open(tmp());
  stores.push(s);
  const l = new Loop(s, { observers: [procsObserver({ proc: root, inspect: async () => null, cgroupRoot: tmp(), selfPid })], reconcilers: [] },
    { act() {} }, { projects: () => [] });
  return { s, l };
}
const rows = (s: Store) => Object.fromEntries((s.db.query("SELECT * FROM observed_procs ORDER BY project, wt").all() as Row[]).map((r) => [`${r.project}/${r.wt}`, r]));
const host = (s: Store) => s.db.query("SELECT * FROM observed_host_procs").get() as Row;
const groups = (s: Store) => Object.fromEntries((JSON.parse(host(s).groups as string) as Row[]).map((g) => [g.label, g]));

const A = "/Users/me/wt/a", B = "/Users/me/wt/b";
const AGENT_A = local(9, 0, 0), AGENT_B = local(9, 5, 0);
// Two worktrees: a's agent with a dev server child that listens (and the agent's own socket), b's agent
// and a background job reparented to launchd with its cwd under b; an unowned python tool, and the loop.
const table = (t = 0): MP[] => [
  { pid: 1, ppid: 0, comm: "launchd", args: "/sbin/launchd", started: BOOT, rss: 12000, cwd: "/", exe: "/sbin/launchd" },
  { pid: 100, ppid: 1, comm: "claude", args: "claude --model opus", started: AGENT_A, rss: 300000, cpu: 10 + t, cwd: A, exe: "/opt/claude", listen: [[30, "127.0.0.1:9000"]] },
  { pid: 101, ppid: 100, comm: "node", args: "/usr/local/bin/node server.mjs --port 8080", started: AGENT_A + 60, rss: 80000, cpu: 5 + t * 2, cwd: A, exe: "/usr/local/bin/node", listen: [[22, "127.0.0.1:8080"], [23, "*:8080"]] },
  { pid: 200, ppid: 1, comm: "claude", args: "claude", started: AGENT_B, rss: 250000, cwd: B, exe: "/opt/claude" },
  { pid: 300, ppid: 1, comm: "bun", args: "bun run dev", started: AGENT_B + 30, rss: 40000, cpu: 1, cwd: `${B}/web`, exe: "/opt/bun", listen: [[12, "*:5173"]] },
  { pid: 400, ppid: 1, comm: "Python", args: "/usr/bin/python3 /opt/tools/sync.py", started: BOOT + 10, rss: 20000, cwd: "/", exe: "/usr/bin/python3" },
  { pid: 600, ppid: 1, comm: "bun", args: "bun bin/loop/main.ts", started: BOOT + 20, rss: 90000, cpu: 2 + t, cwd: "/Users/me/ds", exe: "/opt/bun" },
  { pid: 601, ppid: 600, comm: "git", args: "git status", started: BOOT + 25, rss: 3000, cwd: "/Users/me/ds", exe: "/usr/bin/git" },
];
function seed(s: Store, startedB = AGENT_B) {
  for (const [wt, path] of [["a", A], ["b", B]]) s.upsert("observed_worktrees", { project: "p", wt }, { path, observed_at: 1 });
  s.upsert("observed_workers", { project: "p", wt: "a" }, { pid: 100, started_at: AGENT_A, observed_at: 1 });
  s.upsert("observed_workers", { project: "p", wt: "b" }, { pid: 200, started_at: startedB, observed_at: 1 });
  s.upsert("members", { project: "p", squad: "sq", wt: "a" }, { role: "builder", suffix: "u1", observed_at: 1, updated_at: 1 });
  s.upsert("units", { project: "p", squad: "sq", slug: "u1" }, { status: "dispatched", builder_wt: "a", observed_at: 1, updated_at: 1 });
}

describe("procs observer on a Mac", () => {
  test("two worktrees, a reparented job and listeners land in the right rows; the agent's own socket is left out", async () => {
    const m = mac(table());
    const { s, l } = loop(m.root, 600);
    seed(s);
    l.boot(1000); await l.tick(1000);
    const r = rows(s);
    expect(Object.keys(r)).toEqual(["p/a", "p/b"]);
    expect(r["p/a"]).toMatchObject({ procs: 2, rss_kb: 380000, root_pid: 100, mem_kb: null, cpu_cg_pct: null, psi_cpu: null, psi_mem: null, cpu_pct: null });
    expect(JSON.parse(r["p/a"].listen as string)).toEqual([{ port: 8080, addr: "any", pid: 101, comm: "node", since: 1000, src: "proc" }]);
    // b: its agent by the ancestor rule, the dev server reparented to launchd by its cwd
    expect(r["p/b"]).toMatchObject({ procs: 2, rss_kb: 290000, root_pid: 200, mem_kb: null });
    expect(JSON.parse(r["p/b"].listen as string)).toEqual([{ port: 5173, addr: "any", pid: 300, comm: "bun", since: 1000, src: "proc" }]);
    // the rest by executable (and script for an interpreter); the loop's tree is its own load
    const g = groups(s);
    expect(g["python3 sync.py"]).toMatchObject({ procs: 1, rss_kb: 20000, mem_kb: null, cpu_cg_pct: null });
    expect(g.launchd).toMatchObject({ procs: 1 });
    expect(host(s)).toMatchObject({ procs: 4, loop_source: "tree", loop_mem_kb: 93000, loop_cpu_pct: null, loop_cache_kb: null });
  });

  test("ps's whole-second start matches within its rounding; a start further off is a reused pid", async () => {
    const m = mac(table());
    const near = loop(m.root, 600);
    seed(near.s, AGENT_B + 2);   // 1 s slack + 1 s rounding
    near.l.boot(1000); await near.l.tick(1000);
    expect(rows(near.s)["p/b"]).toMatchObject({ root_pid: 200 });
    const far = loop(m.root, 600);
    seed(far.s, AGENT_B + 3);
    far.l.boot(1000); await far.l.tick(1000);
    // not trusted as the agent: no root, so its own processes come in by cwd only
    expect(rows(far.s)["p/b"]).toMatchObject({ root_pid: null, procs: 2 });
  });

  test("a second sample gives CPU %, the loop's tree CPU, and charges the Builder's unit", async () => {
    const m = mac(table());
    const { s, l } = loop(m.root, 600);
    seed(s);
    l.boot(1000); await l.tick(1000);
    m.state.ps = table(15);   // 15 s more for the agent and the loop, 30 s more for the server, over 30 s
    await l.tick(1030);
    expect(rows(s)["p/a"]).toMatchObject({ cpu_pct: 150 });
    expect(host(s)).toMatchObject({ loop_source: "tree", loop_cpu_pct: 50 });
    const u = s.db.query("SELECT * FROM unit_cpu WHERE slug = 'u1'").get() as Row;
    // the first sample charges nothing; the second the 45 s delta (no reaped-children CPU on a Mac)
    expect(u).toMatchObject({ cpu_s: 45, peak_cpu_pct: 150, wt: "a" });
  });

  test("a scan or lsof that does not answer skips the tick: every row stays as it was", async () => {
    const m = mac(table());
    const { s, l } = loop(m.root, 600);
    seed(s);
    l.boot(1000); await l.tick(1000);
    const before = { rows: rows(s), host: host(s) };
    for (const fail of ["ps", "lsof"] as const) {
      m.state.fail = fail;
      m.state.ps = table(15).filter((p) => p.pid !== 300);
      await l.tick(1030 + (fail === "ps" ? 0 : 30));
      expect({ rows: rows(s), host: host(s) }).toEqual(before);
    }
    // answered again: the reparented job is gone from b
    m.state.fail = null;
    await l.tick(1090);
    expect(rows(s)["p/b"]).toMatchObject({ procs: 1, observed_at: 1090 });
  });
});
