// machine-darwin.test.ts — the machine observer on a Mac (KTD17): fixture vm_stat, sysctl and os values
// give the expected observed_machine row; pressure levels 1, 2, 4 and an unexpected one; unknown scan.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { machineLevels } from "../../bin/loop/capacity/machine-level.ts";
import { macCpuJiffies, machineObserver, pressureLevelPsi, swapUsage, vmStatAvailKb } from "../../bin/loop/observers/machine.ts";
import { DarwinProc, type Runner } from "../../bin/loop/io/proc-darwin.ts";
import { useDarwin } from "../../bin/loop/io/proc.ts";

const ROOT = "/zz-machine-darwin";
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  useDarwin(ROOT, null);
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "zzmdar-")); temps.push(d); return d; };

const VM = (page: number) => `Mach Virtual Memory Statistics: (page size of ${page} bytes)
Pages free:                               10000.
Pages active:                            200000.
Pages inactive:                           30000.
Pages speculative:                         5000.
Pages throttled:                              0.
Pages wired down:                         90000.
Pages purgeable:                           2000.
Pages stored in compressor:              111111.
`;
const SWAP = "total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)\n";

function runner(o: { page?: number; pressure?: string; swap?: string; fail?: string[]; ps?: boolean } = {}): Runner {
  return (cmd) => {
    const key = cmd[0] === "sysctl" ? cmd[2] : cmd[0];
    if (o.fail?.includes(key)) return { code: null, out: "" };
    switch (key) {
      case "hw.memsize": return { code: 0, out: "17179869184\n" };
      case "vm_stat": return { code: 0, out: VM(o.page ?? 16384) };
      case "vm.swapusage": return { code: 0, out: o.swap ?? SWAP };
      case "kern.memorystatus_vm_pressure_level": return { code: 0, out: `${o.pressure ?? "1"}\n` };
      case "kern.boottime": return { code: 0, out: "{ sec = 1700000000, usec = 0 } Mon Nov 14 22:13:20 2023\n" };
      default: return { code: o.ps === false ? null : 0, out: o.ps === false ? "" : "" };
    }
  };
}
const cpu = (user: number, idle: number) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });
function rig(run: Runner, cpus: () => ReturnType<typeof cpu>[], psRun: Runner = run) {
  useDarwin(ROOT, new DarwinProc({ run: psRun }));
  const s = open(tmp());
  stores.push(s);
  const l = new Loop(s, { observers: [machineObserver(ROOT, { run, cpus, loadavg: () => [1.5, 2.25, 3] })], reconcilers: [] }, { act() {} }, { projects: () => [] });
  return { s, l };
}
const row = (s: Store) => s.db.query("SELECT * FROM observed_machine").get() as Row | null;

describe("macOS parsers", () => {
  test("vm_stat available = free + inactive + speculative + purgeable pages, page size from the header", () => {
    expect(vmStatAvailKb(VM(16384))).toBe((10000 + 30000 + 5000 + 2000) * 16);
    expect(vmStatAvailKb(VM(4096))).toBe((10000 + 30000 + 5000 + 2000) * 4);
    expect(vmStatAvailKb(VM(16384).replace(/\(page size of \d+ bytes\)/, ""))).toBeNull();
    expect(vmStatAvailKb(VM(16384).replace("Pages purgeable:", "Pages other:"))).toBeNull();
  });
  test("vm.swapusage in K, M and G; no match is null", () => {
    expect(swapUsage(SWAP)).toEqual({ total_kb: 2097152, free_kb: Math.round(1023.5 * 1024) });
    expect(swapUsage("total = 1.00G  used = 0.00M  free = 1.00G  (encrypted)")).toEqual({ total_kb: 1048576, free_kb: 1048576 });
    expect(swapUsage("total = 0.00M  used = 0.00M  free = 0.00M")).toEqual({ total_kb: 0, free_kb: 0 });
    expect(swapUsage("garbage")).toBeNull();
  });
  test("pressure level 1, 2, 4 map to 0, warn, crit; anything else, a failed read or an unset limit is null", () => {
    expect([1, 2, 4].map((n) => pressureLevelPsi(`${n}\n`, 10, 25))).toEqual([0, 10, 25]);
    expect([pressureLevelPsi("3\n", 10, 25), pressureLevelPsi("", 10, 25), pressureLevelPsi(null, 10, 25), pressureLevelPsi("2", null, 25), pressureLevelPsi("4", 10, null)]).toEqual([null, null, null, null, null]);
  });
  test("cpu jiffies sum the cores' busy and total time", () => {
    expect(macCpuJiffies([cpu(10, 90), cpu(30, 70)])).toEqual({ busy: 40, all: 200 });
    expect(macCpuJiffies([])).toBeNull();
  });
});

describe("macOS machine observer", () => {
  test("a Mac sample writes its row: busy CPU NULL first, then a delta; PSI cpu and io NULL", async () => {
    let c = [cpu(100, 900), cpu(100, 900)];
    const { s, l } = rig(runner({ pressure: "2" }), () => c);
    l.boot(1000); await l.tick(1000);
    let r = row(s)!;
    expect(r).toMatchObject({ cores: 2, cpu_busy_pct: null, load1: 1.5, load5: 2.25, load15: 3, mem_total_kb: 16777216,
      mem_avail_kb: 47000 * 16, swap_total_kb: 2097152, swap_free_kb: Math.round(1023.5 * 1024), psi_mem_some: 10,
      psi_cpu_some: null, psi_io_some: null, psi_mem_full: null, psi_io_full: null, observed_at: 1000 });
    expect(JSON.parse(r.disks as string).length).toBeGreaterThan(0);
    c = [cpu(150, 950), cpu(100, 1000)];   // 50 busy of 200 over two cores: 25% of the machine = 50 (100 = one core)
    await l.tick(1030);
    r = row(s)!;
    expect(r.cpu_busy_pct).toBe(50);
  });

  test("pressure 1 reads 0, 4 reads machine_psi_crit, an unexpected value NULL", async () => {
    const out: unknown[] = [];
    for (const p of ["1", "4", "8"]) {
      const { s, l } = rig(runner({ pressure: p }), () => [cpu(1, 1)]);
      l.boot(1000); await l.tick(1000);
      out.push(row(s)!.psi_mem_some);
      stores.splice(0).forEach((x) => x.close()); useDarwin(ROOT, null);
    }
    expect(out).toEqual([0, 25, null]);
  });

  test("a failing read leaves its columns NULL; an unknown scan leaves groups NULL, not an empty list", async () => {
    const { s, l } = rig(runner({ fail: ["vm_stat", "vm.swapusage", "kern.memorystatus_vm_pressure_level", "hw.memsize"] }), () => [cpu(1, 1)], () => ({ code: null, out: "" }));
    l.boot(1000); await l.tick(1000);
    expect(row(s)).toMatchObject({ mem_total_kb: null, mem_avail_kb: null, swap_total_kb: null, swap_free_kb: null, psi_mem_some: null, groups: null });
  });

  test("full swap with normal pressure is warn, with critical pressure crit", async () => {
    const full = "total = 2048.00M  used = 2048.00M  free = 0.00M  (encrypted)\n";
    const lv = async (pressure: string) => {
      const { s, l } = rig(runner({ pressure, swap: full }), () => [cpu(1, 1)]);
      l.boot(1000); await l.tick(1000);
      const m = machineLevels(row(s)!, (k) => ({ machine_swap_warn_pct: 50, machine_swap_crit_pct: 90, machine_psi_warn: 10, machine_psi_crit: 25 } as Record<string, number>)[k] ?? null);
      stores.splice(0).forEach((x) => x.close()); useDarwin(ROOT, null);
      return m.lv.swap;
    };
    expect(await lv("1")).toBe("warn");
    expect(await lv("4")).toBe("crit");
  });
});
