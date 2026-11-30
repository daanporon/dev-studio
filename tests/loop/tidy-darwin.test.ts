// tidy-darwin.test.ts — pid checks and cleanup on a Mac side host (side-loop-host U30, KTD17): through a
// fixture `ps`/`lsof`/`sysctl` runner each check answers as on Linux (in-use paths, a worktree's
// processes, a TERM by start time, a live reviewer, a running side update, stop-mine by cwd, cleanup
// class a). A reader that does not answer makes removeGuarded refuse, stopProcs and stop-mine signal
// nothing, a side update read as running, a reviewer keep its state and class a keep its rows.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run as stopMine } from "../../bin/commands/stop-mine.ts";
import { open, type Row } from "../../bin/loop/core/store.ts";
import { Loop } from "../../bin/loop/core/tick.ts";
import { runAlive } from "../../bin/lib/side-update-job.ts";
import { UNKNOWN, useDarwin } from "../../bin/loop/io/proc.ts";
import { DarwinProc, parseHeld, type Runner } from "../../bin/loop/io/proc-darwin.ts";
import { HELD_UNKNOWN, inUse, procComm, procCwd, procsUnder, PROCS_UNKNOWN, removeGuarded, stopProcs } from "../../bin/loop/io/tidy.ts";
import { scanCleanup, writeCleanup } from "../../bin/loop/observers/cleanup.ts";
import { reviewerAlive, reviewOf, reviewsObserver } from "../../bin/loop/observers/reviews.ts";
import { observedWt, opts, project, store, tmp } from "./cleanup-fixture.ts";

const UID = process.getuid!();
const temps: string[] = [], roots: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
  for (const r of roots.splice(0)) useDarwin(r, null);
});
const dir = () => { const d = mkdtempSync(join(tmpdir(), "zztidymac-")); temps.push(d); return d; };

const local = (h: number, m: number, s: number) => Math.floor(new Date(2026, 10, 30, h, m, s).getTime() / 1000);
const BOOT = local(8, 0, 0);
const HEAD = "  PID  PPID  PGID  RUID STAT    RSS      TIME STARTED                  UCOMM            ARGS";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const lstart = (epoch: number) => {
  const d = new Date(epoch * 1000), p = (n: number) => String(n).padStart(2, "0");
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${MON[d.getMonth()]} ${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${d.getFullYear()}`;
};

type MP = { pid: number; ppid?: number; pgid?: number; uid?: number; comm?: string; args: string; started?: number; cwd?: string; open?: string[] };
const psLine = (p: MP) => `${String(p.pid).padStart(5)} ${String(p.ppid ?? 1).padStart(5)} ${String(p.pgid ?? p.pid).padStart(5)} ${String(p.uid ?? UID).padStart(5)} S    ${"1000".padStart(6)} ${"0:00.00".padStart(9)} ${lstart(p.started ?? local(9, 0, 0)).padEnd(24)} ${(p.comm ?? "node").padEnd(16)} ${p.args}`;
const lsofOf = (ps: MP[], withOpen: boolean) => ps.flatMap((p) => [`p${p.pid}`,
  ...(p.cwd ? ["fcwd", "tDIR", `n${p.cwd}`] : []),
  ...(withOpen ? (p.open ?? []).flatMap((f, i) => [`f${i + 3}`, "tREG", `n${f}`]) : [])]).join("\n") + "\n";

// A Mac whose processes the test sets; `fail` makes every ps (or every lsof) time out, `kill` drops the pid.
function mac(ps: MP[]) {
  const state = { ps, fail: null as null | "ps" | "lsof", signals: [] as [number, string][] };
  const run: Runner = (cmd) => {
    if (cmd[0] === "sysctl") return { code: 0, out: `{ sec = ${BOOT}, usec = 0 } Mon Nov 30 08:00:00 2026\n` };
    if (cmd[0] === state.fail) return { code: null, out: "" };
    if (cmd[0] === "ps") {
      const i = cmd.indexOf("-p"), list = i < 0 ? state.ps : state.ps.filter((p) => p.pid === Number(cmd[i + 1]));
      return { code: list.length ? 0 : 1, out: [HEAD, ...list.map(psLine)].join("\n") + "\n" };
    }
    if (cmd[0] === "lsof") {
      const u = cmd.indexOf("-u"), p = cmd.indexOf("-p");
      if (u >= 0) return { code: 0, out: lsofOf(state.ps.filter((x) => (x.uid ?? UID) === Number(cmd[u + 1])), true) };
      if (p >= 0) return { code: 0, out: lsofOf(state.ps.filter((x) => x.pid === Number(cmd[p + 1])), true) };
      return { code: 1, out: lsofOf(state.ps, false) };
    }
    return { code: null, out: "" };
  };
  const root = `darwin-tidy-${roots.length}-${Math.random().toString(36).slice(2)}`;
  roots.push(root);
  useDarwin(root, new DarwinProc({ run }));
  const kill = (pid: number, sig: NodeJS.Signals) => { state.signals.push([pid, sig]); state.ps = state.ps.filter((p) => p.pid !== pid); };
  return { root, state, kill };
}

describe("lsof -u: the paths one uid holds", () => {
  test("cwd first, then each numeric fd's absolute path; sockets and relative names left out", () => {
    const out = ["p10", "fcwd", "n/w/a", "ftxt", "n/bin/node", "f3", "n/w/a/log", "f4", "nlocalhost:7790", "p11", "f5", "n/tmp/x"].join("\n");
    expect([...parseHeld(out)]).toEqual([[10, ["/w/a", "/w/a/log"]], [11, ["/tmp/x"]]]);
  });
});

describe("tidy.inUse and removeGuarded", () => {
  test("a path a process holds (cwd or open file) is in use; a free one is removed", async () => {
    const root = dir(), busy = join(root, "busy"), held = join(root, "held"), free = join(root, "free");
    for (const d of [busy, held, free]) mkdirSync(d);
    writeFileSync(join(held, "log"), "x");
    const { root: proc } = mac([{ pid: 10, args: "node a", cwd: busy }, { pid: 11, args: "node b", cwd: "/", open: [join(held, "log")] }]);
    const use = inUse(proc, UID);
    expect([use.holder(busy), use.holder(held), use.holder(free), use.unknown]).toEqual([10, 11, null, undefined]);
    expect(await removeGuarded(busy, { root, uid: UID, inUse: use })).toEqual({ removed: false, reason: "in use by pid 10" });
    expect(await removeGuarded(free, { root, uid: UID, proc })).toMatchObject({ removed: true });
  });

  test("lsof names the resolved path: a file reached through a symlinked folder is still held", () => {
    const real = dir(), link = join(dir(), "tmp");
    writeFileSync(join(real, "log"), "x");
    symlinkSync(real, link);
    const { root: proc } = mac([{ pid: 12, args: "node", cwd: "/", open: [join(realpathSync(real), "log")] }]);
    const use = inUse(proc, UID);
    expect([use.exact?.(join(link, "log")), use.holder(join(link, "log"))]).toEqual([12, 12]);
  });

  test("lsof not answering: every path is held and removeGuarded refuses, saying why", async () => {
    const root = dir(), free = join(root, "free");
    mkdirSync(free);
    const { root: proc, state } = mac([]);
    state.fail = "lsof";
    const use = inUse(proc, UID);
    expect([use.holder(free), use.exact?.(free), use.unknown]).toEqual([HELD_UNKNOWN, HELD_UNKNOWN, PROCS_UNKNOWN]);
    expect(await removeGuarded(free, { root, uid: UID, proc })).toEqual({ removed: false, reason: PROCS_UNKNOWN });
  });
});

describe("tidy.procsUnder and stopProcs", () => {
  test("a worktree's processes by cwd, plus descendants; TERM by start time through the injected kill", async () => {
    const wt = dir();
    const { root: proc, state, kill } = mac([
      { pid: 20, args: "bun dev", cwd: wt },
      { pid: 21, ppid: 20, args: "esbuild", cwd: "/" },
      { pid: 22, args: "other", cwd: "/elsewhere" },
      { pid: 23, args: "foreign", cwd: wt, uid: UID + 1 },
    ]);
    const u = procsUnder(wt, { proc, uid: UID, self: 999_999 });
    expect([u.procs.map((p) => p.pid).sort(), u.unknown]).toEqual([[20, 21], undefined]);
    const s = await stopProcs(u.procs, { proc, kill, waitMs: 0 });
    expect([s.stopped.map((p) => p.pid).sort(), s.unknown, state.signals.map(([, g]) => g)]).toEqual([[20, 21], undefined, ["SIGTERM", "SIGTERM"]]);
  });

  test("a cwd whose folder is gone counts as deleted only when the path no longer exists; comm from ps", () => {
    const wt = dir();
    const { root: proc } = mac([{ pid: 30, args: "a", comm: "vite", cwd: wt }, { pid: 31, args: "b", cwd: join(wt, "gone") }]);
    expect([procCwd(proc, 30), procCwd(proc, 31), procComm(proc, 30)]).toEqual([{ path: wt, deleted: false }, { path: join(wt, "gone"), deleted: true }, "vite"]);
  });

  test("ps or lsof not answering: procsUnder lists nothing and stopProcs signals nothing", async () => {
    const wt = dir(), under = (fail: "ps" | "lsof") => {
      const m = mac([{ pid: 41, args: "bun dev", cwd: wt }]);
      m.state.fail = fail;
      return procsUnder(wt, { proc: m.root, uid: UID, self: 999_999 });
    };
    expect(under("ps")).toEqual({ procs: [], spared: [], unknown: PROCS_UNKNOWN });
    expect(under("lsof")).toEqual({ procs: [], spared: [], unknown: "a process's folder is unknown" });
    const { root: proc, state, kill } = mac([{ pid: 40, args: "bun dev", cwd: wt }]);
    const found = procsUnder(wt, { proc, uid: UID, self: 999_999 });
    state.fail = "ps";
    const s = await stopProcs(found.procs, { proc, kill, waitMs: 0 });
    expect([found.procs.map((p) => p.pid), s.stopped, s.unknown, state.signals]).toEqual([[40], [], PROCS_UNKNOWN, []]);
  });
});

describe("reviews: a live reviewer on a Mac", () => {
  const marker = (gdir: string, at: number, pid: number) => writeFileSync(join(gdir, "ds-review-start"), `${at}\tabc\tunit\t${pid}\n`);
  test("a pid started before the marker reads as reviewing; a reused pid started after does not", () => {
    const gdir = dir(), at = local(9, 0, 30);
    const { root: proc } = mac([{ pid: 50, args: "review", started: local(9, 0, 0) }, { pid: 51, args: "x", started: local(9, 10, 0) }]);
    expect([reviewerAlive(50, at, proc), reviewerAlive(51, at, proc), reviewerAlive(52, at, proc)]).toEqual([true, false, false]);
    marker(gdir, at, 50);
    expect(reviewOf(gdir, at + 60, false, proc)?.state).toBe("reviewing");
  });

  test("ps not answering: the reviewer is unknown and its unit's row keeps its previous state", async () => {
    const wt = dir(), gdir = join(wt, ".git"), at = local(9, 0, 30);
    spawnSync("git", ["init", "-q", wt]);
    marker(gdir, at, 50);
    const { root: proc, state } = mac([{ pid: 50, args: "review", started: local(9, 0, 0) }]);
    const s = open(dir());
    try {
      const l = new Loop(s, { observers: [reviewsObserver(proc)], reconcilers: [] }, { act() {} }, { projects: () => [] });
      l.boot(at + 60);
      s.upsert("units", { project: "p", squad: "sq", slug: "u" }, { status: "dispatched", builder_wt: `repo1::${wt}`, observed_at: 1, updated_at: 1 });
      await l.tick(at + 60);
      const before = s.db.query("SELECT state, observed_at FROM observed_reviews").all() as Row[];
      expect(before).toEqual([{ state: "reviewing", observed_at: at + 60 }]);
      state.fail = "ps";
      expect([reviewerAlive(50, at, proc), reviewOf(gdir, at + 60, false, proc)]).toEqual([UNKNOWN, null]);
      await l.tick(at + 3600);
      expect(s.db.query("SELECT state, observed_at FROM observed_reviews").all()).toEqual(before);
    } finally { s.close(); }
  });
});

describe("side update job on a Mac", () => {
  const rec = (pid: number) => ({ commit: "c", run: "r", state: "running" as const, started_at: 1, pid, unit: null });
  test("its pid's argv names update-host: running; another program: not; ps not answering: still running", () => {
    const { root: proc, state } = mac([{ pid: 60, args: "bash /opt/ds/bin/host/update-host.sh c" }, { pid: 61, args: "vim" }]);
    expect([runAlive(rec(60), proc), runAlive(rec(61), proc), runAlive(rec(62), proc)]).toEqual([true, false, false]);
    state.fail = "ps";
    expect(runAlive(rec(60), proc)).toBe(true);
  });
});

describe("ds stop-mine on a Mac", () => {
  test("matches by cwd under the worktree; a process elsewhere is left alone", async () => {
    const wt = dir(), log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const { root: proc } = mac([{ pid: 70, args: "bun run dev", cwd: wt }, { pid: 71, args: "bun run dev", cwd: "/elsewhere" }]);
      expect(await stopMine(["bun run dev", "--dry-run"], { proc, top: wt })).toBe(0);
      expect(log.mock.calls.map((c) => String(c[0]))).toEqual(["would stop 70 bun run dev", "left alone: 1 matching process outside " + wt + " (/elsewhere)", "dry-run: stopped nothing"]);
    } finally { log.mockRestore(); }
  });

  test("ps or lsof not answering: signals nothing and exits 3 with a message", async () => {
    const wt = dir(), err = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const fail of ["ps", "lsof"] as const) {
        const { root: proc, state } = mac([{ pid: 70, args: "bun run dev", cwd: wt }]);
        state.fail = fail;
        expect(await stopMine(["bun run dev"], { proc, top: wt })).toBe(3);
      }
      expect(String(err.mock.calls.at(-1)?.[0])).toContain("the process list is unknown");
    } finally { err.mockRestore(); }
  });
});

describe("cleanup class a on a Mac", () => {
  const AT = Math.floor(Date.now() / 1000);
  test("this uid's processes inside a ds worktree are rows with their start time; ps not answering keeps the rows", async () => {
    const s = store(), ws = tmp();
    project(s, "p");
    observedWt(s, "p", "l", `${ws}/ds-p-live`);
    mkdirSync(`${ws}/ds-p-live`);
    const started = local(9, 0, 0);
    const m = mac([
      { pid: 80, args: "node x", comm: "node", cwd: `${ws}/ds-p-live`, started },
      { pid: 81, args: "node y", cwd: `${ws}/ds-p-gone` },
      { pid: 82, args: "node z", cwd: `${ws}/ds-p-live`, uid: UID + 1 },
      { pid: 83, args: "node w", cwd: "/elsewhere" },
    ]);
    const r = await scanCleanup(s, AT, opts({ proc: m.root, uid: UID, tmpRoot: tmp() }));
    const a = r.rows.filter((x) => x.class === "a").sort((x, y) => Number(x.pid) - Number(y.pid));
    expect(a.map((x) => [x.pid, x.path, x.facts.deleted, x.facts.comm])).toEqual([[80, `${ws}/ds-p-live`, false, "node"], [81, `${ws}/ds-p-gone`, true, "node"]]);
    expect(a[0].key).toBe(`80:${(started - BOOT) * 100}`);
    writeCleanup(s, r);

    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      const m2 = mac([]);
      m2.state.fail = "ps";
      const r2 = await scanCleanup(s, AT + 60, opts({ proc: m2.root, uid: UID, tmpRoot: tmp() }));
      expect([r2.rows.filter((x) => x.class === "a"), r2.procError]).toEqual([[], PROCS_UNKNOWN]);
      writeCleanup(s, r2);
    } finally { err.mockRestore(); }
    const gone = s.db.query("SELECT key, gone_at FROM observed_cleanup WHERE class = 'a' ORDER BY key").all() as { key: string; gone_at: number | null }[];
    expect(gone.map((g) => g.gone_at)).toEqual([null, null]);
  });
});
