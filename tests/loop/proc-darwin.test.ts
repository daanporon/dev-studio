// proc-darwin.test.ts — the macOS process reader (KTD17, U27): fixture ps, lsof and sysctl output through
// the injected runner gives the same records as Linux's /proc; a failing runner reads unknown, never empty;
// the Linux fixture tree reads as before.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootTime, isUnknown, pidCwd, pidOpenPaths, pidStat, readCgroup, readCmdline, readCwd, readCwdRaw, readExe,
  readFdTargets, readListening, readSocketInodes, readUid, scanOnce, scanProc, startRoundS, UNKNOWN, useDarwin } from "../../bin/loop/io/proc.ts";
import { bunRunner, CALL_TIMEOUT_MS, DarwinProc, parseCpuTime, parseListenName, parseLstart, parsePs, PS_ALL,
  type RunResult, type Runner } from "../../bin/loop/io/proc-darwin.ts";

const ROOT = "darwin-fixture";
const BOOT = Math.floor(new Date(2026, 10, 30, 8, 0, 0).getTime() / 1000);   // Mon Nov 30 08:00:00 2026, local

// A BSD ps line: the fixed columns, then UCOMM padded to its 16 characters, then ARGS.
const HEAD = "  PID  PPID  PGID  RUID STAT    RSS      TIME STARTED                  UCOMM            ARGS";
const row = (pid: number, ppid: number, pgid: number, uid: number, stat: string, rss: number, time: string, started: string, comm: string, args: string) =>
  `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${String(pgid).padStart(5)} ${String(uid).padStart(5)} ${stat.padEnd(4)} ${String(rss).padStart(6)} ${time.padStart(9)} ${started.padEnd(24)} ${comm.padEnd(16)} ${args}`;
const PS = [HEAD,
  row(1, 0, 1, 0, "Ss", 12000, "1:23.45", "Mon Nov 30 08:00:00 2026", "launchd", "/sbin/launchd"),
  row(100, 1, 100, 501, "S+", 81920, "125:03.12", "Mon Nov 30 09:17:00 2026", "node", "/usr/local/bin/node /Users/me/wt/a/server.js --port 8080"),
  row(101, 100, 100, 501, "I", 2048, "0:00.07", "Mon Nov 30 09:17:05 2026", "Google Chrome He", "/Applications/Google Chrome.app/Contents/Helper --type=gpu"),
  row(102, 100, 100, 501, "Z", 0, "0:00.00", "Mon Nov 30 09:20:00 2026", "zsh", "(zsh)"),
].join("\n") + "\n";
const LSOF = ["p1", "p100", "fcwd", "tDIR", "n/Users/me/wt/a", "ftxt", "tREG", "n/usr/local/bin/node", "ftxt", "tREG", "n/usr/lib/dyld",
  "f22", "tIPv4", "n127.0.0.1:8080", "f23", "tIPv6", "n*:3000",
  "p101", "fcwd", "tDIR", "n/Users/me/wt/a/sub", "ftxt", "tREG", "n/Applications/Google Chrome.app/Contents/Helper"].join("\n") + "\n";
const SYSCTL = `{ sec = ${BOOT}, usec = 412345 } Mon Nov 30 08:00:00 2026\n`;
const PS_ONE = (pid: number) => [HEAD, ...PS.split("\n").filter((l) => new RegExp(`^\\s*${pid}\\s`).test(l))].join("\n") + "\n";

type Call = { cmd: string[]; timeoutMs: number };
// A runner answering by command; `fail` names commands that time out (code null) or exit 2.
function runner(o: { fail?: Record<string, "timeout" | "exit">; lsofPid?: Record<number, string> } = {}): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = (cmd, timeoutMs) => {
    calls.push({ cmd, timeoutMs });
    const how = o.fail?.[cmd[0]];
    if (how === "timeout") return { code: null, out: "" };
    if (how === "exit") return { code: 2, out: "" };
    if (cmd[0] === "sysctl") return { code: 0, out: SYSCTL };
    if (cmd[0] === "ps") { const p = cmd.indexOf("-p"); return p < 0 ? { code: 0, out: PS } : { code: PS_ONE(Number(cmd[p + 1])).split("\n").length > 2 ? 0 : 1, out: PS_ONE(Number(cmd[p + 1])) }; }
    if (cmd[0] === "lsof") {
      const p = cmd.indexOf("-p");
      if (p < 0) return { code: 1, out: LSOF };        // lsof exits 1 when one selection matched nothing
      const out = o.lsofPid?.[Number(cmd[p + 1])];
      return out === undefined ? { code: 1, out: "" } : { code: 0, out } satisfies RunResult;
    }
    return { code: null, out: "" };
  };
  return { run, calls };
}
const use = (o: Parameters<typeof runner>[0] = {}) => { const r = runner(o); useDarwin(ROOT, new DarwinProc({ run: r.run })); return r; };
afterEach(() => useDarwin(ROOT, null));

describe("darwin scan", () => {
  test("one ps gives Linux's records: start in 1/100 s since boot, CPU ticks, RSS kB, comm as the kernel names it", () => {
    use();
    const s = scanProc(ROOT);
    expect(s.unknown).toBeUndefined();
    expect(s.procs).toEqual([
      { pid: 1, ppid: 0, comm: "launchd", start: 0, ticks: 8345, cticks: 0, rss_kb: 12000 },
      { pid: 100, ppid: 1, comm: "node", start: 4620 * 100, ticks: (125 * 60 + 3) * 100 + 12, cticks: 0, rss_kb: 81920 },
      { pid: 101, ppid: 100, comm: "Google Chrome He", start: 4625 * 100, ticks: 7, cticks: 0, rss_kb: 2048 },
      { pid: 102, ppid: 100, comm: "zsh", start: 4800 * 100, ticks: 0, cticks: 0, rss_kb: 0 },
    ]);
    // a start compares to observed_workers.started_at as on Linux: btime + start / CLK_TCK
    expect(bootTime(ROOT)! + 4620).toBe(Math.floor(new Date(2026, 10, 30, 9, 17, 0).getTime() / 1000));
  });

  test("cwd, exe, argv, uid and listeners come from the scan's one lsof; cgroup is null", () => {
    use();
    scanProc(ROOT);
    expect(readCwdRaw(ROOT, 100)).toEqual({ path: "/Users/me/wt/a", deleted: false });
    expect(readCwd(ROOT, 101)).toBe("/Users/me/wt/a/sub");
    expect(readCwd(ROOT, 1)).toBeNull();              // another uid's cwd is unreadable, as on Linux
    expect(readExe(ROOT, 100)).toBe("/usr/local/bin/node");   // the first txt, not a library
    expect(readExe(ROOT, 101)).toBe("/Applications/Google Chrome.app/Contents/Helper");
    expect(readCmdline(ROOT, 100)).toEqual(["/usr/local/bin/node", "/Users/me/wt/a/server.js", "--port", "8080"]);
    expect(readUid(ROOT, 100)).toBe(501);
    expect(readUid(ROOT, 1)).toBe(0);
    expect(readCgroup(ROOT, 100)).toBeNull();
    expect(readListening(ROOT)).toEqual(new Map([["100/22", { port: 8080, addr: "loopback" }], ["100/23", { port: 3000, addr: "any" }]]));
    expect(readSocketInodes(ROOT, 100)).toEqual(["100/22", "100/23"]);
    expect(readSocketInodes(ROOT, 101)).toEqual([]);
  });

  test("scanOnce makes one ps and one lsof per tick, each with the timeout; per-pid reads answer from it", () => {
    const { calls } = use();
    const a = scanOnce(7, ROOT);
    readCwdRaw(ROOT, 100); readExe(ROOT, 101); readListening(ROOT); readSocketInodes(ROOT, 100); readCmdline(ROOT, 100); readUid(ROOT, 101);
    expect(scanOnce(7, ROOT)).toBe(a);
    expect(calls.map((c) => c.cmd[0])).toEqual(["sysctl", "ps", "lsof"]);
    expect(calls.every((c) => c.timeoutMs === CALL_TIMEOUT_MS)).toBe(true);
    scanOnce(8, ROOT);
    expect(calls.map((c) => c.cmd[0])).toEqual(["sysctl", "ps", "lsof", "ps", "lsof"]);   // boot time is read once
  });

  test("pidStat reads one pid fresh: state, group, uid and comm; a gone pid is null", () => {
    const { calls } = use();
    expect(pidStat(ROOT, 101)).toEqual({ pid: 101, ppid: 100, pgrp: 100, state: "S", uid: 501, comm: "Google Chrome He", start: 462500, ticks: 7, cticks: 0, rss_kb: 2048 });
    expect(pidStat(ROOT, 102)).toMatchObject({ state: "Z" });
    expect(pidStat(ROOT, 4242)).toBeNull();
    expect(calls.filter((c) => c.cmd[0] === "ps").every((c) => c.cmd.includes("-p"))).toBe(true);
  });

  test("open paths come from lsof -p when asked: a gone pid holds none, a live one lsof did not answer is unknown", () => {
    use({ lsofPid: { 100: ["p100", "fcwd", "n/Users/me/wt/a", "f3", "tREG", "n/Users/me/wt/a/log.txt", "f4", "tPIPE", "n->0x1", "f5", "tIPv4", "n*:3000"].join("\n") } });
    expect(pidOpenPaths(ROOT, 100)).toEqual(["/Users/me/wt/a/log.txt"]);
    expect(readFdTargets(ROOT, 100)).toEqual(["/Users/me/wt/a/log.txt"]);
    expect(pidOpenPaths(ROOT, 4242)).toEqual([]);
    expect(pidOpenPaths(ROOT, 101)).toBe(UNKNOWN);
    expect(readFdTargets(ROOT, 101)).toEqual([]);
  });

  test("ps's whole-second start needs a second of rounding on a Mac only", () => {
    expect(startRoundS(ROOT)).toBe(0);
    use();
    expect(startRoundS(ROOT)).toBe(1);
  });
});

describe("a failing runner reads unknown, never no processes", () => {
  for (const [what, fail] of [["ps times out", { ps: "timeout" }], ["ps exits non-zero", { ps: "exit" }], ["sysctl fails", { sysctl: "exit" }]] as const) {
    test(what, () => {
      use({ fail });
      const s = scanProc(ROOT);
      expect(s.unknown).toBe(true);
      expect(s.procs).toEqual([]);
      expect(isUnknown(pidStat(ROOT, 100))).toBe(true);
      expect(pidCwd(ROOT, 100)).toBe(UNKNOWN);
      expect(readCwdRaw(ROOT, 100)).toBeNull();
      expect(readListening(ROOT)).toBeNull();
      expect(readSocketInodes(ROOT, 100)).toBeNull();
    });
  }

  test("ps answering with a header only is unknown too", () => {
    useDarwin(ROOT, new DarwinProc({ run: (cmd) => ({ code: 0, out: cmd[0] === "sysctl" ? SYSCTL : `${HEAD}\n` }) }));
    expect(scanProc(ROOT).unknown).toBe(true);
  });

  test("lsof failing leaves the scan known and its cwds, exes and listeners unknown", () => {
    use({ fail: { lsof: "timeout" } });
    expect(scanProc(ROOT).procs.length).toBe(4);
    expect(pidCwd(ROOT, 100)).toBe(UNKNOWN);
    expect(readExe(ROOT, 100)).toBeNull();
    expect(readListening(ROOT)).toBeNull();
    expect(readSocketInodes(ROOT, 100)).toBeNull();
    expect(readUid(ROOT, 100)).toBe(501);
    expect(pidOpenPaths(ROOT, 100)).toBe(UNKNOWN);
  });
});

describe("darwin parsers", () => {
  test("CPU time in BSD and procps forms", () => {
    expect(parseCpuTime("0:00.07")).toBe(7);
    expect(parseCpuTime("125:03.12")).toBe(750312);
    expect(parseCpuTime("00:30:46")).toBe(184600);
    expect(parseCpuTime("2-01:00:00")).toBe((2 * 86400 + 3600) * 100);
    expect(parseCpuTime("x")).toBeNull();
  });
  test("lstart, local time", () => {
    expect(parseLstart("Mon Nov  2 09:05:01 2026")).toBe(Math.floor(new Date(2026, 10, 2, 9, 5, 1).getTime() / 1000));
    expect(parseLstart("Mon Foo 2 09:05:01 2026")).toBeNull();
  });
  test("listener names", () => {
    expect(parseListenName("127.0.0.1:8080")).toEqual({ port: 8080, addr: "loopback" });
    expect(parseListenName("[::1]:5432")).toEqual({ port: 5432, addr: "loopback" });
    expect(parseListenName("[::ffff:127.0.0.1]:80")).toEqual({ port: 80, addr: "loopback" });
    expect(parseListenName("*:3000")).toEqual({ port: 3000, addr: "any" });
    expect(parseListenName("[::]:3000")).toEqual({ port: 3000, addr: "any" });
    expect(parseListenName("*:*")).toBeNull();
  });
  test("this host's real ps parses through the same header offsets", () => {
    const r = bunRunner(PS_ALL, CALL_TIMEOUT_MS);
    expect(r.code).toBe(0);
    const me = parsePs(r.out, 0)!.find((p) => p.pid === process.pid);
    expect(me).toMatchObject({ pid: process.pid, ppid: process.ppid });
    expect(me!.argv.length).toBeGreaterThan(0);
  });
});

describe("the Linux fixture tree reads as before", () => {
  const roots: string[] = [];
  afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
  function tree(): string {
    const root = mkdtempSync(join(tmpdir(), "zzprocdw-"));
    roots.push(root);
    writeFileSync(join(root, "stat"), "cpu  1 2 3 4\nbtime 1700000000\n");
    const d = join(root, "42");
    mkdirSync(d);
    writeFileSync(join(d, "stat"), "42 (my proc) S 7 42 0 0 -1 0 0 0 0 0 30 12 5 6 20 0 1 0 5000 0 0\n");
    writeFileSync(join(d, "statm"), "100 25 0 0 0 0 0\n");
    writeFileSync(join(d, "status"), "Name:\tmy proc\nUid:\t1000\t1000\t1000\t1000\n");
    writeFileSync(join(d, "cmdline"), "node\0server.js\0");
    symlinkSync("/srv/gone (deleted)", join(d, "cwd"));
    return root;
  }
  test("scan, per-pid reads and the new accessors give the /proc answers", () => {
    const root = tree();
    expect(scanProc(root)).toMatchObject({ procs: [{ pid: 42, ppid: 7, comm: "my proc", start: 5000, ticks: 42, cticks: 11, rss_kb: 100 }] });
    expect(scanProc(root).unknown).toBeUndefined();
    expect(readCwdRaw(root, 42)).toEqual({ path: "/srv/gone", deleted: true });
    expect(pidCwd(root, 42)).toEqual({ path: "/srv/gone", deleted: true });
    expect(readCmdline(root, 42)).toEqual(["node", "server.js"]);
    expect(readUid(root, 42)).toBe(1000);
    expect(bootTime(root)).toBe(1700000000);
    expect(pidStat(root, 42)).toEqual({ pid: 42, ppid: 7, pgrp: 42, state: "S", uid: 1000, comm: "my proc", start: 5000, ticks: 42, cticks: 11, rss_kb: 100 });
    expect(pidStat(root, 43)).toBeNull();
    expect(pidOpenPaths(root, 42)).toEqual([]);
    expect(startRoundS(root)).toBe(0);
  });
});
