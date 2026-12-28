// Without systemd a loop that stops for new code or an update starts its successor itself (bin/loop/main.ts,
// bin/lib/loop-unit.ts), so the new loop keeps the session the old one ran in. Real loops on temp state roots,
// with a fake orca CLI and a temp HOME; SESSION in a loop's environment stands for the session it came from.
import { afterAll, afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostUpdateHold } from "../../bin/loop/core/code-watch.ts";
import { RECONCILE } from "../../bin/loop/db/reconcile-mark.ts";
import { alive, askRestart, ensureLockFile, loopPid, restartAsked, writeSideConfig, type LoopEnv } from "../../bin/lib/loop-unit.ts";

const ROOT = join(import.meta.dir, "..", "..");
const MAIN = join(ROOT, "bin", "loop", "main.ts");
const dirs: string[] = [], states: string[] = [];

function tmp(name: string): string {
  const d = mkdtempSync(join(tmpdir(), `loop-successor-${name}-`));
  dirs.push(d);
  return d;
}
function script(dir: string, name: string, body: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
  return dir;
}

function git(repo: string, ...args: string[]): void {
  const r = Bun.spawnSync(["git", "-C", repo, ...args], {
    stdout: "ignore", stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: repo, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}
let edits = 0;
function newCode(repo: string): void {
  mkdirSync(join(repo, "bin", "loop"), { recursive: true });
  writeFileSync(join(repo, "bin", "loop", "x.ts"), `export const x = ${++edits};\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "c");
}

/** The live loops of a state root, found by their own environment, not by the pidfile. */
function loops(state: string): number[] {
  const out: number[] = [];
  for (const p of readdirSync("/proc")) {
    if (!/^\d+$/.test(p)) continue;
    try {
      if (readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0").includes(MAIN) && envOf(Number(p)).DS_STATE_ROOT === state) out.push(Number(p));
    } catch { /* gone, or not ours */ }
  }
  return out;
}
function envOf(pid: number): Record<string, string> {
  return Object.fromEntries(readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

type Opts = { env?: Record<string, string>; side?: boolean; watch?: "0" | "1"; path?: string; home?: string; viaSh?: boolean; ask?: LoopEnv };
function start(o: Opts = {}) {
  const state = join(tmp("state"), "state"), code = tmp("repo");
  states.push(state);
  mkdirSync(join(state, "loop"), { recursive: true });
  if (o.side) writeSideConfig(state, { main: "http://127.0.0.1:9", name: "side-a" });
  if (o.ask) askRestart(state, "install", { env: o.ask });
  git(code, "init", "-q", "-b", "main");
  newCode(code);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DS_|ORCA_|SYSTEMD_)/.test(k)) env[k] = v;
  if (process.env.DS_LOOP_DB_TEMPLATE) env.DS_LOOP_DB_TEMPLATE = process.env.DS_LOOP_DB_TEMPLATE;
  const base = { ...env };
  Object.assign(env, {
    HOME: o.home ?? tmp("home"), DS_STATE_ROOT: state, DS_ORCA_CLI_BIN_DIR: script(tmp("orca"), "orca", "echo '{}'"),
    DS_LOOP_TICK_S: "0.3", DS_LOOP_UPDATE_S: "0", DS_LOOP_CODE_ROOT: code, DS_LOOP_CODE_WATCH: o.watch ?? "1", DS_LOOP_CODE_CHECK_MS: "200",
    SESSION: "desk", ...(o.path ? { PATH: `${o.path}:${base.PATH}` } : {}), ...o.env,
  });
  delete env.XDG_CONFIG_HOME;
  const main = [process.execPath, MAIN, ...(o.side ? ["--role", "side"] : [])];
  const p = Bun.spawn(o.viaSh ? ["sh", "-c", 'SYSTEMD_EXEC_PID=$$ exec "$@"', "sh", ...main] : main, { env, stdout: "ignore", stderr: "ignore" });
  /** What the minutely cron line runs, from a session of its own. */
  const cron = async (): Promise<string> => {
    const c = Bun.spawn([join(ROOT, "bin", "loop", "loop.sh"), "--ensure"], { env: { ...env, PATH: base.PATH!, SESSION: "cron" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, rc] = await Promise.all([new Response(c.stdout).text(), new Response(c.stderr).text(), c.exited]);
    if (rc !== 0) throw new Error(`loop.sh --ensure: ${rc} ${out}${err}`);
    return out;
  };
  const payloads = (kind: string): any[] => {
    if (!existsSync(join(state, "loop.db"))) return [];
    const d = new Database(join(state, "loop.db"), { readonly: true });
    try { return (d.query("SELECT payload FROM events WHERE kind = ? ORDER BY rowid").all(kind) as { payload: string }[]).map((r) => JSON.parse(r.payload)); } catch { return []; } finally { d.close(); }
  };
  const ticking = (pid: number): boolean => {
    if (!existsSync(join(state, "loop.db"))) return false;
    const d = new Database(join(state, "loop.db"), { readonly: true });
    try { return Number((d.query("SELECT tick_no FROM health WHERE id = 1 AND pid = ?").get(pid) as { tick_no: number } | null)?.tick_no ?? 0) >= 1; } catch { return false; } finally { d.close(); }
  };
  const exit = (ms = 40_000) => Promise.race([p.exited, Bun.sleep(ms).then(() => "still running")]);
  /** The next loop after <old>, once it ticks. */
  const next = async (old: number): Promise<number> => {
    await until(`a loop after ${old}`, () => { const n = loopPid(state); return n !== undefined && n !== old && ticking(n); });
    return loopPid(state)!;
  };
  return { p, state, code, cron, payloads, ticking, exit, next };
}

async function until(what: string, f: () => boolean, ms = 40_000): Promise<void> {
  for (const end = Date.now() + ms; !f();) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
}

afterEach(async () => {
  for (const s of states.splice(0)) {
    // Twice: a loop that was handing over may have started one more.
    for (let i = 0; i < 2; i++) {
      const pids = loops(s);
      for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
      await until("the test's loops to end", () => !pids.some(alive));
    }
  }
});
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test("new code while cron runs --ensure: exactly one loop afterwards, from the old loop's session", async () => {
  const l = start();
  await until("the first tick", () => l.ticking(l.p.pid));
  let crons = 0, over = false;
  // Cron runs without a pause, over the whole hand-over.
  const cron = (async () => { while (!over) { await l.cron(); crons++; } })();
  try {
    newCode(l.code);
    expect(await l.exit()).toBe(75);
    const pid = await l.next(l.p.pid);
    expect(envOf(pid).SESSION).toBe("desk");
    const seen = crons;
    await until("a cron run that started after the hand-over", () => crons >= seen + 2);
    expect(loops(l.state)).toEqual([pid]);
    expect(l.payloads("loop_code_changed").length).toBe(1);
    // No second loop was even tried.
    expect(l.payloads("loop_skip").length).toBe(0);
  } finally { over = true; await cron; }
  expect(existsSync(ensureLockFile(l.state))).toBe(false);
}, 120_000);

test("a cron run that holds the ensure lock: the loop keeps its place until it is free", async () => {
  const l = start();
  await until("the first tick", () => l.ticking(l.p.pid));
  writeFileSync(ensureLockFile(l.state), `${process.pid}\n`);
  newCode(l.code);
  await Bun.sleep(2000);
  expect(l.p.exitCode).toBeNull();
  expect(loops(l.state)).toEqual([l.p.pid]);
  rmSync(ensureLockFile(l.state));
  expect(await l.exit()).toBe(75);
  expect(envOf(await l.next(l.p.pid)).SESSION).toBe("desk");
}, 120_000);

test("a stop that comes while the loop waits to hand over starts no successor", async () => {
  const l = start();
  await until("the first tick", () => l.ticking(l.p.pid));
  writeFileSync(ensureLockFile(l.state), `${process.pid}\n`);
  newCode(l.code);
  await Bun.sleep(1500);
  l.p.kill("SIGTERM");
  rmSync(ensureLockFile(l.state));
  expect([0, 75]).toContain(await l.exit());
  await Bun.sleep(1000);
  expect(loops(l.state)).toEqual([]);
}, 120_000);

test("a successor that does not come up: the loop still ends with 75 and cron starts one", async () => {
  const broken = script(tmp("bin"), "setsid", "echo no-session >&2; exit 1");
  const l = start({ path: broken });
  await until("the first tick", () => l.ticking(l.p.pid));
  newCode(l.code);
  expect(await l.exit(20_000)).toBe(75);
  expect(readFileSync(join(l.state, "loop.log"), "utf8")).toContain("no-session");
  expect(loops(l.state)).toEqual([]);
  expect(existsSync(ensureLockFile(l.state))).toBe(false);
  expect(await l.cron()).toContain("loop: started");
  const pid = await l.next(l.p.pid);
  expect(envOf(pid).SESSION).toBe("cron");
  expect(loops(l.state)).toEqual([pid]);
}, 120_000);

test("new code twice in a row: each loop hands over to the next", async () => {
  const l = start();
  await until("the first tick", () => l.ticking(l.p.pid));
  newCode(l.code);
  expect(await l.exit()).toBe(75);
  const second = await l.next(l.p.pid);
  newCode(l.code);
  const third = await l.next(second);
  await until("the second loop to end", () => !loops(l.state).includes(second));
  expect(loops(l.state)).toEqual([third]);
  expect(envOf(third).SESSION).toBe("desk");
  expect(l.payloads("loop_code_changed").length).toBe(2);
}, 120_000);

test("an update that holds the checkout asks: the loop replaces itself at once", async () => {
  const l = start({ watch: "0" });
  await until("the first tick", () => l.ticking(l.p.pid));
  writeFileSync(hostUpdateHold(l.state), JSON.stringify({ pid: process.pid }));
  // What an update leaves for the next loop: a look at the files, and requests still open.
  writeFileSync(join(l.state, RECONCILE), "");
  const db = new Database(join(l.state, "loop.db"));
  db.run("PRAGMA busy_timeout = 5000");
  db.run("INSERT INTO requests (project, kind, created_at) VALUES ('alpha', 'made-up', ?)", [Math.floor(Date.now() / 1000) - 60]);
  db.close();
  askRestart(l.state, "update-host", { now: true });
  expect(await l.exit()).toBe(75);
  const pid = await l.next(l.p.pid);
  expect(envOf(pid).SESSION).toBe("desk");
  expect(l.payloads("loop_replaced")).toEqual([{ by: "update-host" }]);
  expect(existsSync(join(l.state, RECONCILE))).toBe(false);
  expect(l.payloads("queued_given_up")).toEqual([]);
  // Answered: the new loop does not restart again.
  expect(restartAsked(l.state)).toBeNull();
  await Bun.sleep(1500);
  expect(loops(l.state)).toEqual([pid]);
}, 120_000);

test("an install's new PATH and data path wait for the update, then reach the successor", async () => {
  const l = start({ watch: "0", env: { ORCA_USER_DATA_PATH: "/made-up/old" } });
  await until("the first tick", () => l.ticking(l.p.pid));
  const hold = hostUpdateHold(l.state), path = `${tmp("newbin")}:${process.env.PATH}`;
  writeFileSync(hold, JSON.stringify({ pid: process.pid }));
  askRestart(l.state, "install", { env: { PATH: path, ORCA_USER_DATA_PATH: null } });
  await Bun.sleep(1500);
  expect(l.p.exitCode).toBeNull();
  rmSync(hold);
  expect(await l.exit()).toBe(75);
  const env = envOf(await l.next(l.p.pid));
  expect(env.PATH).toBe(path);
  expect(env.ORCA_USER_DATA_PATH).toBeUndefined();
  expect(env.SESSION).toBe("desk");
}, 120_000);

test("an ask that comes while the loop hands over for new code still reaches the successor", async () => {
  const l = start(), path = `${tmp("newbin")}:${process.env.PATH}`;
  await until("the first tick", () => l.ticking(l.p.pid));
  writeFileSync(ensureLockFile(l.state), `${process.pid}\n`);
  newCode(l.code);
  await Bun.sleep(1500);
  askRestart(l.state, "install", { env: { PATH: path } });
  rmSync(ensureLockFile(l.state));
  expect(await l.exit()).toBe(75);
  expect(envOf(await l.next(l.p.pid)).PATH).toBe(path);
  expect(restartAsked(l.state)).toBeNull();
}, 120_000);

test("an ask that a starting loop finds is acted on, once", async () => {
  const path = `${tmp("newbin")}:${process.env.PATH}`, l = start({ watch: "0", ask: { PATH: path } });
  expect(await l.exit()).toBe(75);
  const pid = await l.next(l.p.pid);
  expect(envOf(pid).PATH).toBe(path);
  await Bun.sleep(1500);
  expect(loops(l.state)).toEqual([pid]);
}, 120_000);

test("a later ask keeps the environment an earlier one named", () => {
  const state = tmp("ask");
  askRestart(state, "install", { env: { PATH: "/a", ORCA_USER_DATA_PATH: null } });
  askRestart(state, "update-host", { now: true });
  expect(restartAsked(state)).toEqual({ by: "update-host", now: true, env: { PATH: "/a", ORCA_USER_DATA_PATH: null } });
});

test("a side loop's successor is a side loop", async () => {
  const l = start({ side: true });
  await until("the first tick", () => l.ticking(l.p.pid));
  newCode(l.code);
  expect(await l.exit()).toBe(75);
  const pid = await l.next(l.p.pid);
  expect(readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).slice(-2)).toEqual(["--role", "side"]);
  expect(envOf(pid).SESSION).toBe("desk");
  expect(loops(l.state)).toEqual([pid]);
}, 120_000);

test("a loop systemd started ends with 75 and starts nothing itself", async () => {
  const l = start({ viaSh: true });
  await until("the first tick", () => l.ticking(l.p.pid));
  newCode(l.code);
  expect(await l.exit()).toBe(75);
  await Bun.sleep(1500);
  expect(loops(l.state)).toEqual([]);
}, 120_000);

test("on a host whose systemd has this root's unit the loop starts nothing itself", async () => {
  const home = tmp("home"), l = start({ home, path: script(tmp("bin"), "systemctl", "exit 0") });
  const units = join(home, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(join(units, "ds-loop.service"), `[Service]\nEnvironment="DS_STATE_ROOT=${l.state}"\n`);
  await until("the first tick", () => l.ticking(l.p.pid));
  newCode(l.code);
  expect(await l.exit()).toBe(75);
  await Bun.sleep(1500);
  expect(loops(l.state)).toEqual([]);
}, 120_000);
