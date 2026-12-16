// agent-mem.test.ts — each local agent under a memory limit of its own (bin/loop/observers/agent-mem.ts).
// The decisions run on a fixture /proc and cgroup tree with a fake systemd that moves the fixture's processes;
// the busctl/systemctl argv on fake binaries; and, where a user systemd answers, one real case: a small tree is
// moved, a hog in it is killed while its parent lives, and stopping the server unit takes the parent with it.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { agentMemObserver, busSystemd, limitBytes, liveLoop, scopeName, type Systemd } from "../../bin/loop/observers/agent-mem.ts";
import { setHostKey } from "../../bin/loop/settings/host-settings.ts";
import { SELF } from "../../bin/lib/host-settings.ts";

const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "zzagentmem-")); temps.push(d); return d; };

const GIB = 1024 ** 3;
const BTIME = 1_700_000_000;
const startedAt = (ticks: number) => BTIME + Math.floor(ticks / 100);
const USER = "/user.slice/user-1000.slice/user@1000.service";
const HERDR = `${USER}/app.slice/ds-herdr-p.service`;
const ORCA = `${USER}/orca_ptys_orca_daemon_1.slice/orca_pty_orca_daemon_1_7.scope`;

// A fixture host: /proc entries with their cgroup, a cgroup tree with memory files, and a fake systemd that
// moves the fixture's processes the way the real one does. `calls` records each call.
function host() {
  const proc = tmp(), cg = tmp();
  writeFileSync(join(proc, "stat"), `cpu  1 2 3 4\nbtime ${BTIME}\n`);
  const where = new Map<number, string>();
  const ps = (pid: number, ppid: number, cgroup: string, start = 1000 + pid) => {
    const d = join(proc, String(pid));
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "stat"), `${pid} (x) S ${ppid} 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${start} 0 0\n`);
    writeFileSync(join(d, "statm"), "100 25 0 0 0 0 0\n");
    moveTo(pid, cgroup);
  };
  const moveTo = (pid: number, cgroup: string) => { where.set(pid, cgroup); writeFileSync(join(proc, String(pid), "cgroup"), `0::${cgroup}\n`); };
  const limits = (cgroup: string, mem: number | null, swap: number | null) => {
    mkdirSync(join(cg, cgroup), { recursive: true });
    writeFileSync(join(cg, cgroup, "memory.max"), `${mem ?? "max"}\n`);
    writeFileSync(join(cg, cgroup, "memory.swap.max"), `${swap ?? "max"}\n`);
    if (!existsSync(join(cg, cgroup, "memory.events"))) writeFileSync(join(cg, cgroup, "memory.events"), "low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\n");
  };
  const kills = (cgroup: string, n: number) => writeFileSync(join(cg, cgroup, "memory.events"), `low 0\nhigh 0\nmax 0\noom ${n}\noom_kill ${n}\n`);
  const units = new Map<string, string>([[ORCA.slice(ORCA.lastIndexOf("/") + 1), ORCA]]);
  const calls: unknown[][] = [];
  const opt = { up: true, fail: null as string | null, inert: false, during: null as (() => void) | null };
  const sd: Systemd = {
    up: () => opt.up,
    startScope(o) {
      calls.push(["start", o.name, o.pids, o.memMax, o.swapMax, o.home]);
      opt.during?.();
      if (opt.fail) return opt.fail;
      if (opt.inert) return null;
      const path = `${USER}/app.slice/${o.name}`;
      units.set(o.name, path);
      limits(path, o.memMax, o.swapMax);
      for (const p of o.pids) moveTo(p, path);
      return null;
    },
    setLimit(unit, mem, swap) {
      calls.push(["set", unit, mem, swap]);
      if (opt.fail) return opt.fail;
      if (!opt.inert) limits(units.get(unit) as string, mem, swap);
      return null;
    },
    attach(unit, pids) {
      calls.push(["attach", unit, pids]);
      if (opt.fail) return opt.fail;
      for (const p of pids) moveTo(p, units.get(unit) as string);
      return null;
    },
  };
  const s = open(tmp());
  stores.push(s);
  const l = new Loop(s, { observers: [agentMemObserver({ proc, cgroupRoot: cg, systemd: sd, enabled: () => true, uid: 1000 })], reconcilers: [] },
    { act() {} }, { projects: () => [] });
  l.boot(1000);
  let at = 1000;
  const scan = async () => { await l.tick(at); at += 60; return calls.splice(0); };
  // An agent the loop knows: its member row and its observed worker with the given start time.
  const agent = (wt: string, pid: number, role = "builder", suffix = "u1", start = 1000 + pid) => {
    s.db.run("INSERT INTO members (project, squad, role, suffix, wt, observed_at, updated_at) VALUES ('p', 'sq', ?, ?, ?, 1, 1)", [role, suffix, wt]);
    s.upsert("observed_workers", { project: "p", wt }, { pid, started_at: startedAt(start), rss_kb: 100, gone_at: null, observed_at: 1 });
  };
  const events = (kind: string) => (s.db.query("SELECT member, project, squad, payload FROM events WHERE kind = ? ORDER BY id").all(kind) as { member: string; project: string; squad: string; payload: string }[])
    .map((e) => ({ ...e, payload: JSON.parse(e.payload) }));
  const gone = (pid: number) => { rmSync(join(proc, String(pid)), { recursive: true }); where.delete(pid); };
  return { s, ps, gone, moveTo, limits, kills, where, calls, opt, scan, agent, events };
}

describe("agent-mem: moving agents into their own scope", () => {
  test("an agent in a herdr server's unit moves with its descendants in that unit, once", async () => {
    const h = host();
    h.ps(50, 1, HERDR);            // the herdr server
    h.ps(60, 50, HERDR);           // the agent
    h.ps(61, 60, HERDR);           // its test runner
    h.ps(62, 61, HERDR);           // and the runner's child
    h.ps(63, 60, `${USER}/app.slice/ds-herdr-other.service`);   // a server the agent started: stays where it is
    h.agent("/wt/u1", 60);
    const name = scopeName("p", "builder-u1", 60);
    expect(await h.scan()).toEqual([["start", name, [60, 61, 62], 48 * GIB, 4 * GIB, "ds-herdr-p.service"]]);
    expect(name).toBe("ds-agent-p-builder-u1-60.scope");
    expect(h.where.get(50)).toBe(HERDR);
    expect(h.where.get(63)).toBe(`${USER}/app.slice/ds-herdr-other.service`);
    expect(h.events("agent_mem_scoped")).toEqual([{ member: "builder-u1", project: "p", squad: "sq",
      payload: { pid: 60, scope: name, from: "ds-herdr-p.service", how: "moved", limit_gb: 48, pids: 3 } }]);
    expect(await h.scan()).toEqual([]);   // in its scope with the limit: no systemd call
  });

  test("a pid whose start time does not match the worker (a reused pid) is never moved", async () => {
    const h = host();
    h.ps(60, 1, HERDR, 5000);
    h.agent("/wt/u1", 60, "builder", "u1", 1060);
    expect(await h.scan()).toEqual([]);
  });

  test("an Orca terminal's own scope gets the limit in place; one two agents share is left and both move", async () => {
    const h = host();
    h.limits(ORCA, null, null);
    h.ps(70, 1, ORCA);
    h.agent("/wt/a", 70, "lead", "");
    expect(await h.scan()).toEqual([["set", "orca_pty_orca_daemon_1_7.scope", 48 * GIB, 4 * GIB]]);
    expect(h.events("agent_mem_scoped").map((e) => [e.member, e.payload.how])).toEqual([["lead", "set"]]);
    expect(await h.scan()).toEqual([]);
    h.ps(71, 1, ORCA);
    h.agent("/wt/b", 71, "builder", "u2");
    const moved = (await h.scan()).map((c) => [c[0], c[1]]);
    expect(moved).toEqual([["start", scopeName("p", "lead", 70)], ["start", scopeName("p", "builder-u2", 71)]]);
  });

  test("a process the agent started during the move is attached to its scope on the next scan", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.agent("/wt/u1", 60);
    await h.scan();
    h.ps(64, 60, HERDR);
    const name = scopeName("p", "builder-u1", 60);
    expect(await h.scan()).toEqual([["attach", name, [64]]]);
    expect(await h.scan()).toEqual([]);
  });

  test("an attach that fails is one event and is not asked again", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.agent("/wt/u1", 60);
    await h.scan();
    h.ps(64, 60, HERDR);
    h.opt.fail = "No such process";
    expect((await h.scan()).length).toBe(1);
    expect(await h.scan()).toEqual([]);
    expect(h.events("agent_mem_failed").map((e) => [e.payload.action, e.payload.error])).toEqual([["attach:64", "No such process"]]);
  });

  test("a unit outside the user manager is left alone", async () => {
    const h = host();
    h.ps(60, 1, "/system.slice/foo.service");
    h.agent("/wt/u1", 60);
    expect(await h.scan()).toEqual([]);
  });
});

describe("agent-mem: the setting", () => {
  test("a changed setting reaches a running agent's scope; off lifts it and moves no new agent", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.agent("/wt/u1", 60);
    await h.scan();
    const name = scopeName("p", "builder-u1", 60);
    setHostKey(h.s, SELF, "agent_mem_max_gb", "1", "t");
    expect(await h.scan()).toEqual([["set", name, GIB, GIB]]);
    expect(await h.scan()).toEqual([]);
    setHostKey(h.s, SELF, "agent_mem_max_gb", "-", "t");
    h.ps(80, 50, HERDR);
    h.agent("/wt/u3", 80, "builder", "u3");
    expect(await h.scan()).toEqual([["set", name, null, null]]);
    expect(await h.scan()).toEqual([]);
  });

  test("limitBytes: the default for unset or junk, whole pages, null for off", () => {
    expect(limitBytes(null)).toBe(48 * GIB);
    expect(limitBytes("lots")).toBe(48 * GIB);
    expect(limitBytes("-")).toBeNull();
    expect(limitBytes("0.1")! % 4096).toBe(0);
  });
});

describe("agent-mem: kills and failures", () => {
  test("each new oom_kill in an agent's scope is one event with project, member and limit", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.agent("/wt/u1", 60);
    await h.scan();
    const path = `${USER}/app.slice/${scopeName("p", "builder-u1", 60)}`;
    h.kills(path, 1);   // a scope this loop made counts from no kills
    await h.scan();
    await h.scan();
    h.kills(path, 3);
    await h.scan();
    expect(h.events("agent_mem_oom_kill").map((e) => [e.project, e.member, e.payload.kills, e.payload.total, e.payload.limit_gb]))
      .toEqual([["p", "builder-u1", 1, 1, 48], ["p", "builder-u1", 2, 3, 48]]);
  });

  test("a kill of the agent process itself is still one event", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.ps(61, 60, HERDR);
    h.agent("/wt/u1", 60);
    await h.scan();     // moved
    await h.scan();     // its count read
    const path = `${USER}/app.slice/${scopeName("p", "builder-u1", 60)}`;
    h.kills(path, 1);
    h.gone(60);         // the kernel took the agent; its child still holds the scope
    await h.scan();
    await h.scan();
    expect(h.events("agent_mem_oom_kill").map((e) => [e.member, e.payload.pid, e.payload.kills, e.payload.agent_gone]))
      .toEqual([["builder-u1", 60, 1, true]]);
  });

  test("a scope found already limited only sets its count on the first read", async () => {
    const h = host();
    h.limits(ORCA, 48 * GIB, 4 * GIB);
    h.kills(ORCA, 2);
    h.ps(70, 1, ORCA);
    h.agent("/wt/a", 70, "lead", "");
    await h.scan();
    expect(h.events("agent_mem_oom_kill")).toEqual([]);
    h.kills(ORCA, 4);
    await h.scan();
    expect(h.events("agent_mem_oom_kill").map((e) => e.payload.kills)).toEqual([2]);
  });

  test("a failed call is one event and is not asked again", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.agent("/wt/u1", 60);
    h.opt.fail = "Access denied";
    expect((await h.scan()).length).toBe(1);
    expect(await h.scan()).toEqual([]);
    expect(h.events("agent_mem_failed").map((e) => [e.member, e.payload.action.split(":")[0], e.payload.error])).toEqual([["builder-u1", "move", "Access denied"]]);
  });

  test("a move that failed because a child exited meanwhile is asked again, with the pids left", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.ps(61, 60, HERDR);   // a short tool call
    h.agent("/wt/u1", 60);
    h.opt.fail = "No such process";
    h.opt.during = () => h.gone(61);
    expect((await h.scan()).map((c) => c[2])).toEqual([[60, 61]]);
    h.opt.fail = null;
    h.opt.during = null;
    expect((await h.scan()).map((c) => c[2])).toEqual([[60]]);
    expect(h.where.get(60)).toBe(`${USER}/app.slice/${scopeName("p", "builder-u1", 60)}`);
    expect(h.events("agent_mem_failed")).toEqual([]);
  });

  test("a move that did not take by the next scan is one event and is not asked again", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.agent("/wt/u1", 60);
    h.opt.inert = true;
    expect((await h.scan()).length).toBe(1);
    expect(await h.scan()).toEqual([]);
    expect(h.events("agent_mem_failed").map((e) => e.payload.error)).toEqual(["did not take by the next scan"]);
    expect(await h.scan()).toEqual([]);
  });

  test("without systemd, or for a test's loop, nothing is asked", async () => {
    const h = host();
    h.ps(50, 1, HERDR);
    h.ps(60, 50, HERDR);
    h.agent("/wt/u1", 60);
    h.opt.up = false;
    expect(await h.scan()).toEqual([]);
    expect(h.events("agent_mem_failed")).toEqual([]);
    expect(liveLoop()).toBe(false);   // the preload's DS_AGENT_MEM=off
  });
});

describe("agent-mem: busctl and systemctl", () => {
  test("the calls systemd gets", () => {
    const bin = tmp(), log = join(bin, "log");
    for (const b of ["busctl", "systemctl"]) {
      writeFileSync(join(bin, b), `#!/bin/sh\nprintf '%s\\n' "${b} $*" >> "${log}"\ncase "$*" in *AttachProcessesToUnit*) echo "Process migration not available" >&2; exit 1;; esac\nexit 0\n`);
      chmodSync(join(bin, b), 0o755);
    }
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const sd = busSystemd();
      expect(sd.up()).toBe(true);
      expect(sd.startScope({ name: "ds-agent-p-lead-7.scope", pids: [7, 8], memMax: GIB, swapMax: GIB, home: "ds-herdr-p.service", description: "d" })).toBeNull();
      expect(sd.setLimit("orca_pty_1.scope", null, null)).toBeNull();
      expect(sd.attach("ds-agent-p-lead-7.scope", [9])).toBe("Process migration not available");
    } finally { process.env.PATH = path; }
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
      "systemctl --user show-environment",
      "busctl --user call org.freedesktop.systemd1 /org/freedesktop/systemd1 org.freedesktop.systemd1.Manager StartTransientUnit ssa(sv)a(sa(sv)) ds-agent-p-lead-7.scope fail 9 PIDs au 2 7 8 MemoryMax t 1073741824 MemorySwapMax t 1073741824 OOMPolicy s continue CollectMode s inactive-or-failed Delegate b true BindsTo as 1 ds-herdr-p.service After as 1 ds-herdr-p.service Description s d 0",
      "systemctl --user set-property --runtime orca_pty_1.scope MemoryMax=infinity MemorySwapMax=infinity",
      "busctl --user call org.freedesktop.systemd1 /org/freedesktop/systemd1 org.freedesktop.systemd1.Manager AttachProcessesToUnit ssau ds-agent-p-lead-7.scope  1 9",
    ]);
  });
});

// The real thing, on a host whose user systemd answers (skipped without it, as in CI).
const sh = (argv: string[]) => { const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" }); return { ok: r.exitCode === 0, out: r.stdout.toString().trim() }; };
const realSystemd = process.platform === "linux" && !!Bun.which("busctl") && !!Bun.which("systemd-run") && !!Bun.which("python3")
  && sh(["systemctl", "--user", "show-environment"]).ok;
describe.skipIf(!realSystemd)("agent-mem: on the host's systemd", () => {
  test("a moved agent's hog is killed, the agent lives, and stopping the server takes the agent", async () => {
    const dir = tmp(), unit = `ds-zz-agentmem-${process.pid}.service`;
    // The agent: starts a hog each time `go` appears, else sleeps. The server unit holds it.
    writeFileSync(join(dir, "agent.sh"), `while :; do if [ -f "${dir}/go" ]; then rm -f "${dir}/go"; python3 -c 'b = bytearray(600 * 1024 * 1024); import time; time.sleep(60)' & fi; sleep 0.2; done\n`);
    expect(sh(["systemd-run", "--user", "--collect", "--quiet", "--unit", unit, "-p", "OOMPolicy=continue", "sh", "-c", `sh ${dir}/agent.sh & wait`]).ok).toBe(true);
    const s = open(tmp());
    stores.push(s);
    let agent = 0;
    try {
      for (let i = 0; i < 50 && !agent; i++) {
        const main = Number(sh(["systemctl", "--user", "show", "-p", "MainPID", "--value", unit]).out);
        const kids = main ? (readFileSync(`/proc/${main}/task/${main}/children`, "utf8").trim().split(/\s+/).map(Number).filter(Boolean)) : [];
        agent = kids[0] ?? 0;
        if (!agent) await Bun.sleep(100);
      }
      expect(agent).toBeGreaterThan(0);
      const start = Number(readFileSync(`/proc/${agent}/stat`, "utf8").split(") ")[1].split(" ")[19]);
      const btime = Number(/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))![1]);
      s.db.run("INSERT INTO members (project, squad, role, suffix, wt, observed_at, updated_at) VALUES ('zzp', 'sq', 'builder', 'u1', '/wt/u1', 1, 1)");
      s.upsert("observed_workers", { project: "zzp", wt: "/wt/u1" }, { pid: agent, started_at: btime + Math.floor(start / 100), rss_kb: 100, gone_at: null, observed_at: 1 });
      setHostKey(s, SELF, "agent_mem_max_gb", "0.1", "t");
      const l = new Loop(s, { observers: [agentMemObserver({ enabled: () => true })], reconcilers: [] }, { act() {} }, { projects: () => [] });
      l.boot(1000);
      await l.tick(1000);
      // StartTransientUnit queues a job: the move lands a moment later.
      let cg = "";
      for (let i = 0; i < 50 && !(cg = readFileSync(`/proc/${agent}/cgroup`, "utf8")).includes("/ds-agent-"); i++) await Bun.sleep(100);
      expect(cg).toContain(`/ds-agent-zzp-builder-u1-${agent}.scope`);
      writeFileSync(join(dir, "go"), "");
      const events = join("/sys/fs/cgroup", cg.trim().slice(3), "memory.events");
      for (let i = 0; i < 100 && !/^oom_kill [1-9]/m.test(readFileSync(events, "utf8")); i++) await Bun.sleep(100);
      expect(existsSync(`/proc/${agent}`)).toBe(true);
      await l.tick(1060);
      expect(s.db.query("SELECT member FROM events WHERE kind = 'agent_mem_oom_kill'").all()).toEqual([{ member: "builder-u1" }]);
      sh(["systemctl", "--user", "stop", unit]);
      for (let i = 0; i < 50 && existsSync(`/proc/${agent}`); i++) await Bun.sleep(100);
      expect(existsSync(`/proc/${agent}`)).toBe(false);
    } finally {
      sh(["systemctl", "--user", "stop", unit, `ds-agent-zzp-builder-u1-${agent}.scope`]);
    }
  });
});
