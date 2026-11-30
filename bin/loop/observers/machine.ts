// machine.ts — the host machine observer (board machine panel U1): load, memory, swap, PSI, disks
// (on macOS from os.*, sysctl and vm_stat instead of /proc: see the macOS section below)
// and process-name groups from /proc and statfs into one observed_machine row (host 'local', like every observed
// row of this host; main files a side host's row under its name, bin/link/replica.ts). Host scope, every
// DS_LOOP_MACHINE_S (30 s). A missing /proc file leaves its columns NULL; no /proc/loadavg, no row.
// CPU % of a group is the tick delta of its processes between two samples kept in memory (KTD4):
// the first sample after a loop start stores NULL. cpu_busy_pct is the whole machine's busy CPU from the
// /proc/stat aggregate line (delta between two samples), not a sum of processes (machine-top-ram-clarity U6).
import { statfsSync, statSync } from "node:fs";
import { cpus as osCpus, loadavg as osLoadavg } from "node:os";
import type { Observer, TickCtx } from "../core/plugins.ts";
import { cpuDeltas, cpuPct, procKey, readText, scanOnce } from "../io/proc.ts";
import { bunRunner, CALL_TIMEOUT_MS, type Runner } from "../io/proc-darwin.ts";
import { limitLine } from "../settings/limits.ts";
import { envInt } from "../core/tick.ts";

const num = (s: string | undefined) => { const n = Number(s); return s !== undefined && s !== "" && Number.isFinite(n) ? n : null; };

export function meminfo(text: string | null): Record<string, number> {
  const m: Record<string, number> = {};
  for (const l of (text ?? "").split("\n")) { const x = /^(\w+):\s+(\d+)/.exec(l); if (x) m[x[1]] = Number(x[2]); }
  return m;
}

// /proc/pressure/<x>: "some avg10=0.00 avg60=… total=…" and "full …" lines.
export function psi(text: string | null, kind: "some" | "full"): number | null {
  const l = (text ?? "").split("\n").find((x) => x.startsWith(`${kind} `));
  return num(/avg10=([\d.]+)/.exec(l ?? "")?.[1]);
}

export function cores(stat: string | null): number | null {
  if (stat === null) return null;
  const n = stat.split("\n").filter((l) => /^cpu\d+\s/.test(l)).length;
  return n > 0 ? n : null;
}

// The aggregate `cpu` line of /proc/stat as {busy, all} jiffies. busy = user+nice+system+irq+softirq+steal;
// idle+iowait count as not busy; guest and guest_nice are already inside user/nice, so they are not added again.
export function cpuJiffies(stat: string | null): { busy: number; all: number } | null {
  const l = (stat ?? "").split("\n").find((x) => /^cpu\s/.test(x));
  if (!l) return null;
  const f = l.trim().split(/\s+/).slice(1, 9).map((x) => Number(x) || 0);
  const at = (i: number) => f[i] ?? 0;
  const all = f.reduce((a, b) => a + b, 0);
  return all > 0 ? { busy: at(0) + at(1) + at(2) + at(5) + at(6) + at(7), all } : null;
}

// Whole-machine busy CPU, 100 = one core: Δbusy / Δall × cores × 100 between two aggregate samples.
// NULL without a previous sample, with no cores, or when no time passed (or the counters went back).
export function cpuBusyPct(prev: { busy: number; all: number } | null, cur: { busy: number; all: number } | null, nCores: number | null): number | null {
  if (!prev || !cur || !nCores) return null;
  const dAll = cur.all - prev.all, dBusy = cur.busy - prev.busy;
  if (dAll <= 0 || dBusy < 0) return null;
  return Math.round(dBusy / dAll * nCores * 10000) / 100;
}

export function disks(paths: string[]): { path: string; total_kb: number; free_kb: number }[] {
  const seen = new Set<number>(), out: { path: string; total_kb: number; free_kb: number }[] = [];
  for (const p of paths) {
    try {
      const dev = statSync(p).dev;
      if (seen.has(dev)) continue;
      seen.add(dev);
      const s = statfsSync(p), bs = Number(s.bsize);
      out.push({ path: p, total_kb: Math.floor(Number(s.blocks) * bs / 1024), free_kb: Math.floor(Number(s.bavail) * bs / 1024) });
    } catch { /* unreadable path: no entry */ }
  }
  return out;
}

// ---- macOS (KTD17): the same row from os.*, sysctl and vm_stat; what a Mac has no source for stays NULL ----

export type MacSource = { run: Runner; cpus: () => { times: { user: number; nice: number; sys: number; idle: number; irq: number } }[]; loadavg: () => number[] };
const macDefaults: MacSource = { run: bunRunner, cpus: osCpus, loadavg: osLoadavg };

// Busy and total CPU time (ms) summed over all cores; idle is the only not-busy time on a Mac.
export function macCpuJiffies(cpus: ReturnType<MacSource["cpus"]>): { busy: number; all: number } | null {
  let busy = 0, all = 0;
  for (const c of cpus) { const t = c.times; busy += t.user + t.nice + t.sys + t.irq; all += t.user + t.nice + t.sys + t.irq + t.idle; }
  return all > 0 ? { busy, all } : null;
}

// `vm_stat`: the page size comes from its own header ("page size of 16384 bytes" on Apple Silicon, 4096 on
// Intel). Available memory = (free + inactive + speculative + purgeable) pages × page size: the pages the
// kernel hands out without evicting anything in use (Activity Monitor's "cached files" plus free; compressed
// and wired pages are not counted). Any of the four missing, or no header: NULL, never a guess.
export function vmStatAvailKb(out: string): number | null {
  const ps = /page size of (\d+) bytes/.exec(out)?.[1];
  if (!ps || Number(ps) <= 0) return null;
  let pages = 0;
  for (const k of ["free", "inactive", "speculative", "purgeable"]) {
    const n = new RegExp(`^Pages ${k}:\\s+(\\d+)\\.?\\s*$`, "m").exec(out)?.[1];
    if (n === undefined) return null;
    pages += Number(n);
  }
  return Math.floor(pages * Number(ps) / 1024);
}

// `sysctl -n vm.swapusage`: "total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)".
export function swapUsage(out: string): { total_kb: number; free_kb: number } | null {
  const f = (k: string) => {
    const m = new RegExp(`${k} = ([\\d.]+)([KMGT])`).exec(out);
    return m ? Math.round(Number(m[1]) * 1024 ** "KMGT".indexOf(m[2])) : null;
  };
  const total_kb = f("total"), free_kb = f("free");
  return total_kb === null || free_kb === null ? null : { total_kb, free_kb };
}

// `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical. It is the kernel's level, not an
// average, so it lands in psi_mem_some as 0, the host's machine_psi_warn or machine_psi_crit. Any other
// value, a failed read or a limit set to `-` is NULL.
export function pressureLevelPsi(out: string | null, warn: number | null, crit: number | null): number | null {
  const v = out === null ? NaN : Number(out.trim());
  return v === 1 ? 0 : v === 2 ? warn : v === 4 ? crit : null;
}

export function machineObserver(proc = "/proc", mac?: Partial<MacSource> | null): Observer {
  let prev: { at: number; ticks: Map<string, number> } | null = null;
  let prevCpu: { busy: number; all: number } | null = null;
  const macSrc: MacSource | null = mac ? { ...macDefaults, ...mac } : proc === "/proc" && process.platform === "darwin" ? macDefaults : null;
  return {
    name: "machine",
    scope: "host",
    every: envInt("DS_LOOP_MACHINE_S", 30),
    run(ctx) {
      const { store, tick, now } = ctx;
      if (macSrc) return runMac(macSrc, ctx);
      const la = readText(`${proc}/loadavg`);
      if (la === null) return;
      const l = la.split(" ");
      const mem = meminfo(readText(`${proc}/meminfo`));
      const pc = readText(`${proc}/pressure/cpu`), pm = readText(`${proc}/pressure/memory`), pi = readText(`${proc}/pressure/io`);
      const scan = scanOnce(tick, proc);
      const groups = sampleGroups(scan, now);
      const stat = readText(`${proc}/stat`), nCores = cores(stat), jf = cpuJiffies(stat);
      const busyPct = cpuBusyPct(prevCpu, jf, nCores);
      prevCpu = jf;
      const wts = (store.db.query("SELECT DISTINCT path FROM observed_worktrees WHERE gone_at IS NULL AND path IS NOT NULL").all() as { path: string }[]).map((r) => r.path);
      store.tx(() => store.upsert("observed_machine", { host: "local" }, {
        cores: nCores, cpu_busy_pct: busyPct, load1: num(l[0]), load5: num(l[1]), load15: num(l[2]),
        mem_total_kb: mem.MemTotal ?? null, mem_avail_kb: mem.MemAvailable ?? null,
        swap_total_kb: mem.SwapTotal ?? null, swap_free_kb: mem.SwapFree ?? null,
        psi_cpu_some: psi(pc, "some"), psi_mem_some: psi(pm, "some"), psi_mem_full: psi(pm, "full"),
        psi_io_some: psi(pi, "some"), psi_io_full: psi(pi, "full"),
        disks: JSON.stringify(disks(["/", store.root, ...wts])), groups: JSON.stringify(groups),
        scan_ms: scan.ms, observed_at: now,
      }));
    },
  };

  // Process-name groups of one scan with their CPU % against the previous sample (kept in `prev`). An unknown
  // scan (a Mac whose ps failed) gives null, not an empty list, and leaves the previous sample as it was.
  function sampleGroups(scan: ReturnType<typeof scanOnce>, now: number) {
    if (scan.unknown) return null;
    const delta = cpuDeltas(prev, scan.procs, now);
    const secs = prev ? now - prev.at : 0;
    const g = new Map<string, { comm: string; procs: number; rss_kb: number; ticks: number }>();
    for (const p of scan.procs) {
      const e = g.get(p.comm) ?? { comm: p.comm, procs: 0, rss_kb: 0, ticks: 0 };
      e.procs++; e.rss_kb += p.rss_kb; e.ticks += delta?.get(procKey(p)) ?? 0;
      g.set(p.comm, e);
    }
    const groups = [...g.values()].map((e) => ({ comm: e.comm, procs: e.procs, rss_kb: e.rss_kb, cpu_pct: delta ? cpuPct(e.ticks, secs) : null }))
      .sort((a, b) => b.rss_kb - a.rss_kb);
    prev = { at: now, ticks: new Map(scan.procs.map((p) => [procKey(p), p.ticks])) };
    return groups;
  }

  function runMac(src: MacSource, { store, tick, now }: TickCtx) {
    const sysctl = (key: string): string | null => { const r = src.run(["sysctl", "-n", key], CALL_TIMEOUT_MS); return r.code === 0 && r.out.trim() ? r.out : null; };
    const memsize = Number(sysctl("hw.memsize")?.trim());
    const vm = src.run(["vm_stat"], CALL_TIMEOUT_MS);
    const swap = swapUsage(sysctl("vm.swapusage") ?? "");
    const lim = (k: string) => num(limitLine(store, "", k)?.split(/\s+/)[0]);
    const la = src.loadavg();
    const cpuList = src.cpus(), nCores = cpuList.length || null, jf = macCpuJiffies(cpuList);
    const busyPct = cpuBusyPct(prevCpu, jf, nCores);
    prevCpu = jf;
    const scan = scanOnce(tick, proc);
    const groups = sampleGroups(scan, now);
    const wts = (store.db.query("SELECT DISTINCT path FROM observed_worktrees WHERE gone_at IS NULL AND path IS NOT NULL").all() as { path: string }[]).map((r) => r.path);
    store.tx(() => store.upsert("observed_machine", { host: "local" }, {
      cores: nCores, cpu_busy_pct: busyPct, load1: num(String(la[0])), load5: num(String(la[1])), load15: num(String(la[2])),
      mem_total_kb: memsize > 0 ? Math.floor(memsize / 1024) : null, mem_avail_kb: vm.code === 0 ? vmStatAvailKb(vm.out) : null,
      swap_total_kb: swap?.total_kb ?? null, swap_free_kb: swap?.free_kb ?? null,
      psi_cpu_some: null, psi_mem_some: pressureLevelPsi(sysctl("kern.memorystatus_vm_pressure_level"), lim("machine_psi_warn"), lim("machine_psi_crit")), psi_mem_full: null,
      psi_io_some: null, psi_io_full: null,
      disks: JSON.stringify(disks(["/", store.root, ...wts])), groups: groups ? JSON.stringify(groups) : null,
      scan_ms: scan.ms, observed_at: now,
    }));
  }
}

export default machineObserver();
