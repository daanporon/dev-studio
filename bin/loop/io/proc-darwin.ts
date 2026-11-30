// proc-darwin.ts — the macOS side of the process reader (KTD17). macOS has no /proc, so proc.ts answers
// a darwin root from here: one `ps -axo` call per scan (pid, ppid, pgid, real uid, state, RSS, CPU time,
// start, the executable's name and the command line), one batched `lsof` per scan for every readable
// process's cwd and executable and every TCP listener, `lsof -p` per pid for open paths when tidy asks,
// one `lsof -u` for every path a uid holds when tidy builds its in-use set, and `sysctl kern.boottime` for boot time. Records match Linux's: start is in 1/100 s since boot
// (CLK_TCK), ticks are CPU time in 1/100 s, RSS in kB, comm the executable's basename as the kernel keeps
// it (`ucomm`, at most 16 characters, as Linux's comm keeps 15).
//
// A call that fails, exits wrong or times out reads as UNKNOWN, never as "no processes" (KTD17 rule 1).
// What macOS has no source for is left out, never guessed: reaped children's CPU (cticks is 0), cgroups,
// the " (deleted)" cwd mark. `ps` gives whole-second start times, so a start compared with
// observed_workers.started_at needs START_ROUND_S on top of the caller's own slack.
//
// Every command runs through an injectable Runner with a timeout, so tests feed fixture output on Linux.
import { basename } from "node:path";

export const UNKNOWN: unique symbol = Symbol("proc-unknown");
export type Unknown = typeof UNKNOWN;
export const isUnknown = (v: unknown): v is Unknown => v === UNKNOWN;

export const START_ROUND_S = 1;          // ps's start times are whole seconds
export const CALL_TIMEOUT_MS = 5_000;    // each ps / lsof / sysctl call
export const SNAP_MAX_AGE_MS = 5_000;    // a per-pid read outside a scan reuses a snapshot this young

// code null: the command did not start, was killed or timed out.
export type RunResult = { code: number | null; out: string };
export type Runner = (cmd: string[], timeoutMs: number) => RunResult;

export const bunRunner: Runner = (cmd, timeoutMs) => {
  try {
    const r = Bun.spawnSync(cmd, { timeout: timeoutMs, env: { ...process.env, LC_ALL: "C" }, stdout: "pipe", stderr: "ignore" });
    if (r.exitedDueToTimeout || r.signalCode) return { code: null, out: "" };
    return { code: r.exitCode, out: r.stdout.toString() };
  } catch { return { code: null, out: "" }; }
};

// The record a scan gives (proc.ts's Proc) plus what a per-pid read needs.
export type DProc = { pid: number; ppid: number; pgrp: number; state: string; uid: number; comm: string;
  start: number; ticks: number; cticks: number; rss_kb: number; argv: string[] };
export type DListen = { key: string; port: number; addr: "loopback" | "any" };
type Files = { cwd: string | null; exe: string | null; listen: DListen[] };
export type Snapshot = { procs: Map<number, DProc>; files: Map<number, Files> | Unknown };

// `-o` once per column; UCOMM and ARGS are named so their offsets come from the header line (all rows
// align with it in both BSD and procps ps). LC_ALL=C keeps lstart's English day and month names.
export const PS_COLS = ["-o", "pid", "-o", "ppid", "-o", "pgid", "-o", "ruid", "-o", "state", "-o", "rss", "-o", "time",
  "-o", "lstart", "-o", "ucomm=UCOMM", "-o", "args=ARGS"];
export const PS_ALL = ["ps", "-ax", ...PS_COLS];
export const psPid = (pid: number) => ["ps", ...PS_COLS, "-p", String(pid)];
// cwd and the program text of every process we may read, and every listening TCP socket. lsof ORs the
// selections, so the listeners come in whole; -w drops warnings, -n -P keep addresses and ports numeric.
export const LSOF_ALL = ["lsof", "-nP", "-w", "-F", "pftn", "-d", "cwd,txt", "-iTCP", "-sTCP:LISTEN"];
export const lsofPid = (pid: number) => ["lsof", "-nP", "-w", "-F", "pftn", "-p", String(pid)];
// Every file one uid's processes hold (tidy's in-use set): one call, not one `lsof -p` per process.
export const lsofUid = (uid: number) => ["lsof", "-nP", "-w", "-F", "pfn", "-u", String(uid)];
export const HELD_TIMEOUT_MS = 30_000;   // lsof over every file of a uid takes longer than a scan's calls
// The environment of some pids (U31, the agent walk's account): `ps -E` prints it after the command line,
// so the same call without -E gives the argv prefix to cut off. -ww keeps both lines whole.
export const psCmd = (pids: number[]) => ["ps", "-ww", "-o", "pid=", "-o", "command=", "-p", pids.join(",")];
export const psEnv = (pids: number[]) => ["ps", "-E", "-ww", "-o", "pid=", "-o", "command=", "-p", pids.join(",")];
export const SYSCTL_BOOT = ["sysctl", "-n", "kern.boottime"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// lstart: "Mon Nov 30 09:17:00 2026", local time → epoch seconds.
export function parseLstart(s: string): number | null {
  const m = /^\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(s.trim());
  const mon = m ? MONTHS.indexOf(m[1]) : -1;
  if (!m || mon < 0) return null;
  return Math.floor(new Date(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])).getTime() / 1000);
}
// CPU time in 1/100 s: BSD's "MMM:SS.cc" and procps's "[DD-]HH:MM:SS".
export function parseCpuTime(s: string): number | null {
  const m = /^(?:(\d+)-)?([\d:]+)(?:[.,](\d{1,2}))?$/.exec(s.trim());
  if (!m) return null;
  const parts = m[2].split(":").map(Number);
  if (parts.length > 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const secs = parts.reduce((acc, n) => acc * 60 + n, 0) + Number(m[1] ?? 0) * 86400;
  return secs * 100 + (m[3] ? Number(m[3].padEnd(2, "0")) : 0);
}
// BSD state letters to Linux's: I (idle over 20 s) sleeps, U (uninterruptible) is D.
const STATE: Record<string, string> = { I: "S", U: "D" };

// One `ps` output into records; null when there is no header (the call did not run as asked).
export function parsePs(out: string, boot: number | null): DProc[] | null {
  const lines = out.split("\n");
  const head = lines.findIndex((l) => /\bUCOMM\b/.test(l) && /\bARGS\b/.test(l));
  if (head < 0) return null;
  const iu = lines[head].indexOf("UCOMM"), ia = lines[head].indexOf("ARGS");
  const out2: DProc[] = [];
  for (const line of lines.slice(head + 1)) {
    if (!line.trim()) continue;
    const f = line.slice(0, iu).trim().split(/\s+/);
    if (f.length < 12) continue;
    const [pid, ppid, pgrp, uid, rss] = [f[0], f[1], f[2], f[3], f[5]].map(Number);
    const ticks = parseCpuTime(f[6]), epoch = parseLstart(f.slice(7, 12).join(" "));
    if (![pid, ppid, pgrp, uid, rss].every(Number.isFinite) || ticks === null || epoch === null) continue;
    // A name wider than its column pushes ARGS right: then the name ends at the first space.
    const fits = line.length <= ia || line[ia - 1] === " ";
    const comm = fits ? line.slice(iu, ia).trimEnd() : line.slice(iu).split(" ")[0];
    const args = (fits ? line.slice(ia) : line.slice(iu + comm.length)).trim();
    const st = f[4][0] ?? "";
    out2.push({ pid, ppid, pgrp, uid, state: STATE[st] ?? st, rss_kb: rss, ticks, cticks: 0, comm: basename(comm),
      start: boot === null ? 0 : Math.max(0, (epoch - boot) * 100), argv: args ? args.split(/\s+/) : [] });
  }
  return out2;
}

// "{ sec = 1732950000, usec = 123456 } Mon Nov 30 …" → 1732950000.
export function parseBoottime(out: string): number | null {
  const m = /\bsec\s*=\s*(\d+)/.exec(out);
  return m ? Number(m[1]) : null;
}

// "127.0.0.1:8080", "*:8080", "[::1]:8080", "[::ffff:127.0.0.1]:80" → port and whether loopback only.
export function parseListenName(n: string): { port: number; addr: "loopback" | "any" } | null {
  const i = n.lastIndexOf(":");
  const port = Number(n.slice(i + 1));
  if (i < 0 || !Number.isInteger(port) || port <= 0) return null;
  const host = n.slice(0, i).replace(/^\[|\]$/g, "").toLowerCase();
  const lo = host.startsWith("127.") || host === "::1" || host.startsWith("::ffff:127.");
  return { port, addr: lo ? "loopback" : "any" };
}

// lsof -F pftn: a "p<pid>" line opens a process, an "f<fd>" line a file, then "t<type>" and "n<name>".
// cwd and the first txt (the program; libraries follow it) give cwd and exe; an IPv4/IPv6 file is a
// listener (the call selected only TCP sockets in LISTEN), keyed by pid/fd.
export function parseLsof(out: string): Map<number, Files> {
  const files = new Map<number, Files>();
  let cur: Files | null = null, pid = 0, fd = "", type = "";
  for (const line of out.split("\n")) {
    const tag = line[0], v = line.slice(1);
    if (tag === "p") { pid = Number(v); cur = files.get(pid) ?? { cwd: null, exe: null, listen: [] }; files.set(pid, cur); fd = ""; type = ""; }
    else if (!cur) continue;
    else if (tag === "f") { fd = v; type = ""; }
    else if (tag === "t") type = v;
    else if (tag === "n") {
      if (fd === "cwd" && v.startsWith("/")) cur.cwd = v;
      else if (fd === "txt" && cur.exe === null && v.startsWith("/")) cur.exe = v;
      else if (/^\d+/.test(fd) && (type === "IPv4" || type === "IPv6")) {
        const l = parseListenName(v);
        if (l) cur.listen.push({ key: `${pid}/${fd.replace(/\D+$/, "")}`, ...l });
      }
    }
  }
  return files;
}

// The paths a process holds open (lsof -p): absolute names of its files, sockets and pipes left out.
export function parseOpenPaths(out: string): string[] {
  const paths: string[] = [];
  let fd = "";
  for (const line of out.split("\n")) {
    if (line[0] === "f") fd = line.slice(1);
    else if (line[0] === "n" && /^\d/.test(fd) && line[1] === "/") paths.push(line.slice(1));
  }
  return paths;
}

// lsof -F pfn over many processes: each pid's cwd and open absolute paths (as parseOpenPaths), cwd first.
export function parseHeld(out: string): Map<number, string[]> {
  const held = new Map<number, string[]>();
  let cur: string[] | null = null, fd = "";
  for (const line of out.split("\n")) {
    const tag = line[0], v = line.slice(1);
    if (tag === "p") { const pid = Number(v); cur = held.get(pid) ?? []; held.set(pid, cur); fd = ""; }
    else if (!cur) continue;
    else if (tag === "f") fd = v;
    else if (tag === "n" && v.startsWith("/") && (fd === "cwd" || /^\d/.test(fd))) { if (fd === "cwd") cur.unshift(v); else cur.push(v); }
  }
  return held;
}

// `ps -o pid= -o command=` lines by pid: "  123 /path/to/cmd args…".
export function parsePidCommand(out: string): Map<number, string> {
  const m = new Map<number, string>();
  for (const line of out.split("\n")) {
    const r = /^\s*(\d+) (.*)$/.exec(line);
    if (r) m.set(Number(r[1]), r[2]);
  }
  return m;
}
// The environment `ps -E` appended to a command line: NAME=value words, where a word that does not start a
// NAME= belongs to the value before it (a value with a space in it). [] when nothing follows the argv.
export function envVars(full: string, argv: string): string[] | null {
  if (!full.startsWith(argv)) return null;
  const vars: string[] = [];
  for (const w of full.slice(argv.length).split(" ")) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) vars.push(w);
    else if (vars.length) vars[vars.length - 1] += ` ${w}`;
  }
  return vars;
}

export type DarwinOpts ={ run?: Runner; timeoutMs?: number; maxAgeMs?: number; now?: () => number };
export class DarwinProc {
  private run: Runner; private timeoutMs: number; private maxAgeMs: number; private now: () => number;
  private snap: Snapshot | Unknown | null = null;
  private snapAt = -Infinity;
  private boot: number | null = null;
  constructor(o: DarwinOpts = {}) {
    this.run = o.run ?? bunRunner; this.timeoutMs = o.timeoutMs ?? CALL_TIMEOUT_MS;
    this.maxAgeMs = o.maxAgeMs ?? SNAP_MAX_AGE_MS; this.now = o.now ?? (() => performance.now());
  }
  private call(cmd: string[]): RunResult { return this.run(cmd, this.timeoutMs); }

  // Boot time is fixed until a reboot: read once, retried while it fails.
  bootTime(): number | null {
    if (this.boot === null) { const r = this.call(SYSCTL_BOOT); if (r.code === 0) this.boot = parseBoottime(r.out); }
    return this.boot;
  }

  // A fresh snapshot: ps (UNKNOWN when it fails) and lsof (its part UNKNOWN when it fails). lsof exits 1
  // when one selection matched nothing, so any process in its output counts as an answer.
  take(): Snapshot | Unknown {
    const boot = this.bootTime();
    const ps = this.call(PS_ALL);
    const procs = boot === null || ps.code !== 0 ? null : parsePs(ps.out, boot);
    let snap: Snapshot | Unknown = UNKNOWN;
    if (procs !== null && procs.length > 0) {
      const ls = this.call(LSOF_ALL);
      const files = ls.code === null || !/^p\d/m.test(ls.out) ? UNKNOWN : parseLsof(ls.out);
      snap = { procs: new Map(procs.map((p) => [p.pid, p])), files };
    }
    this.snap = snap; this.snapAt = this.now();
    return snap;
  }
  // The scan's snapshot while it is young; else a new one.
  snapshot(): Snapshot | Unknown {
    return this.snap !== null && this.now() - this.snapAt <= this.maxAgeMs ? this.snap : this.take();
  }
  // The scan's processes, or UNKNOWN.
  scan(): DProc[] | Unknown {
    const s = this.take();
    return isUnknown(s) ? s : [...s.procs.values()];
  }

  // One process, fresh from `ps -p`: null when it is gone, UNKNOWN when ps did not answer.
  pid(pid: number): DProc | null | Unknown {
    const boot = this.bootTime();
    const r = this.call(psPid(pid));
    if (boot === null || r.code === null) return UNKNOWN;
    const rows = parsePs(r.out, boot);
    if (rows === null) return UNKNOWN;
    return rows.find((p) => p.pid === pid) ?? null;
  }
  // From the snapshot when it holds the pid, else from ps -p.
  private known(pid: number): DProc | null | Unknown {
    const s = this.snapshot();
    return !isUnknown(s) && s.procs.has(pid) ? s.procs.get(pid)! : this.pid(pid);
  }
  argv(pid: number): string[] | Unknown { const p = this.known(pid); return isUnknown(p) ? p : p?.argv ?? []; }
  uid(pid: number): number | null | Unknown { const p = this.known(pid); return isUnknown(p) ? p : p?.uid ?? null; }

  private files(pid: number): Files | null | Unknown {
    const s = this.snapshot();
    if (isUnknown(s) || isUnknown(s.files)) return UNKNOWN;
    return s.files.get(pid) ?? null;
  }
  cwd(pid: number): string | null | Unknown { const f = this.files(pid); return isUnknown(f) ? f : f?.cwd ?? null; }
  exe(pid: number): string | null | Unknown { const f = this.files(pid); return isUnknown(f) ? f : f?.exe ?? null; }
  // Every listener of the snapshot by key, and one pid's keys.
  listening(): Map<string, DListen> | Unknown {
    const s = this.snapshot();
    if (isUnknown(s) || isUnknown(s.files)) return UNKNOWN;
    return new Map([...s.files.values()].flatMap((f) => f.listen.map((l) => [l.key, l] as const)));
  }
  listenKeys(pid: number): string[] | Unknown { const f = this.files(pid); return isUnknown(f) ? f : (f?.listen ?? []).map((l) => l.key); }

  // The environment of each pid (U31), from one `ps -E` and one argv-only `ps` over all of them: null for a pid
  // whose environment is not there (gone, another user's, or empty), UNKNOWN when a call timed out or gave
  // no line at all. ps exits 1 when one pid is gone, so lines count as an answer whatever the code.
  environ(pids: number[]): Map<number, string[] | null> | Unknown {
    const m = new Map<number, string[] | null>();
    if (!pids.length) return m;
    const answer = (cmd: string[]): Map<number, string> | Unknown => {
      const r = this.call(cmd);
      const rows = r.code === null ? new Map<number, string>() : parsePidCommand(r.out);
      return rows.size ? rows : UNKNOWN;
    };
    const full = answer(psEnv(pids));
    const argv = isUnknown(full) ? UNKNOWN : answer(psCmd(pids));
    if (isUnknown(full) || isUnknown(argv)) return UNKNOWN;
    for (const pid of pids) {
      const f = full.get(pid), a = argv.get(pid);
      const vars = f === undefined || a === undefined ? null : envVars(f, a);
      m.set(pid, vars?.length ? vars : null);
    }
    return m;
  }

  // A process's open paths, asked when tidy needs them. lsof exits 1 with nothing for a gone pid, so an
  // empty answer is checked with ps: gone gives [], alive (or ps silent) is UNKNOWN.
  openPaths(pid: number): string[] | Unknown {
    const r = this.call(lsofPid(pid));
    if (r.code === null) return UNKNOWN;
    if (/^p\d/m.test(r.out)) return parseOpenPaths(r.out);
    const p = this.pid(pid);
    return p === null ? [] : UNKNOWN;
  }
  // The paths every process of `uid` holds (cwd and open files), by pid. The caller runs as that uid, so
  // its own process is always in a real answer: output with no process in it is UNKNOWN, as is a timeout.
  held(uid: number): Map<number, string[]> | Unknown {
    const r = this.run(lsofUid(uid), Math.max(this.timeoutMs, HELD_TIMEOUT_MS));
    return r.code === null || !/^p\d/m.test(r.out) ? UNKNOWN : parseHeld(r.out);
  }
}
