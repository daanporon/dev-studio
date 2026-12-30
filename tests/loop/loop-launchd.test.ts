// On a Mac with the LaunchAgent installed launchd owns the loop (bin/lib/launchd.ts, bin/commands/loop-ts.ts). Real
// loops on temp state roots under a made-up launchd (fake-launchctl.ts); SESSION in a loop's environment stands for the
// session it runs in: "launchd" is the desktop session, "cron" and "desk" are the caller's.
import { afterAll, afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentPlist, askReload, plistValue, reloadAsked } from "../../bin/lib/launchd.ts";
import { hostUpdateHold } from "../../bin/loop/core/code-watch.ts";
import { alive, loopPid, writeSideConfig } from "../../bin/lib/loop-unit.ts";
import { WITH_LOGIN } from "./mac-rig.ts";

const ROOT = join(import.meta.dir, "..", ".."), MAIN = join(ROOT, "bin", "loop", "main.ts");
const dirs: string[] = [], macs: { state: string; dir: string }[] = [];

function tmp(name: string): string {
  const d = mkdtempSync(join(tmpdir(), `loop-launchd-${name}-`));
  dirs.push(d);
  return d;
}
function stub(dir: string, name: string, body: string): void {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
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
const envOf = (pid: number): Record<string, string> =>
  Object.fromEntries(readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
/** The live loops of a state root, found by their own environment, not by the pidfile. */
function loops(state: string): number[] {
  return readdirSync("/proc").filter((p) => /^\d+$/.test(p)).map(Number).filter((p) => {
    try { return readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0").includes(MAIN) && envOf(p).DS_STATE_ROOT === state; } catch { return false; }
  });
}
async function until(what: string, f: () => boolean, ms = 40_000): Promise<void> {
  for (const end = Date.now() + ms; !f();) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
}

/** A made-up Mac with the LaunchAgent installed for a temp state root, and nothing loaded or running yet. */
function mac(o: { side?: boolean; desktop?: boolean } = {}) {
  const state = join(tmp("state"), "state"), code = tmp("repo"), home = tmp("home"), dir = tmp("mac"), bin = join(dir, "bin");
  const label = o.side ? "ds-side-loop" : "ds-loop", file = join(home, "Library", "LaunchAgents", `${label}.plist`);
  macs.push({ state, dir });
  for (const d of [join(state, "loop"), join(home, "Library", "LaunchAgents"), bin]) mkdirSync(d, { recursive: true });
  if (o.side) writeSideConfig(state, { main: "http://127.0.0.1:9", name: "side-a" });
  git(code, "init", "-q", "-b", "main");
  newCode(code);
  stub(bin, "launchctl", `exec '${process.execPath}' '${join(import.meta.dir, "fake-launchctl.ts")}' '${dir}' "$@"`);
  stub(bin, "orca", "echo '{}'");
  stub(bin, "security", `[ "$1" = list-keychains ] || exit 1\ncat <<'EOF'\n${WITH_LOGIN}EOF`);
  for (const name of ["crontab", "systemctl"]) stub(bin, name, "exit 1");
  const desktop = (on: boolean) => (on ? writeFileSync(join(dir, "desktop"), "") : rmSync(join(dir, "desktop"), { force: true }));
  desktop(o.desktop ?? true);
  const loopEnv: Record<string, string> = {
    PATH: `${bin}:${process.env.PATH}`, DS_PLATFORM: "darwin", DS_ORCA_CLI_BIN_DIR: bin, DS_LOOP_TICK_S: "0.3", DS_LOOP_UPDATE_S: "0",
    DS_LOOP_CODE_ROOT: code, DS_LOOP_CODE_WATCH: "1", DS_LOOP_CODE_CHECK_MS: "200",
    ...(process.env.DS_LOOP_DB_TEMPLATE ? { DS_LOOP_DB_TEMPLATE: process.env.DS_LOOP_DB_TEMPLATE } : {}),
  };
  /** What install writes: the mark first when the text changes. */
  const install = (more: Record<string, string> = {}) => writeFileSync(file, agentPlist({ checkout: ROOT, stateRoot: state, bun: process.execPath, env: { ...loopEnv, ...more } }));
  install();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(DS_|ORCA_|SYSTEMD_|CLAUDE|XDG_)/.test(k)) env[k] = v;
  Object.assign(env, loopEnv, { HOME: home, DS_STATE_ROOT: state });
  const sh = async (cmd: string[], more: Record<string, string> = {}): Promise<{ rc: number; out: string }> => {
    const p = Bun.spawn(cmd, { env: { ...env, SESSION: "cron", ...more }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err, rc] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { rc, out: out + err };
  };
  const loop = (flag: string, more: Record<string, string> = {}) => sh([join(ROOT, "bin", "loop", "loop.sh"), flag], more);
  const ds = (args: string[], more: Record<string, string> = {}) => sh([join(ROOT, "bin", "ds"), ...args], more);
  const ticking = (pid: number): boolean => {
    if (!existsSync(join(state, "loop.db"))) return false;
    const d = new Database(join(state, "loop.db"), { readonly: true });
    try { return Number((d.query("SELECT tick_no FROM health WHERE id = 1 AND pid = ?").get(pid) as { tick_no: number } | null)?.tick_no ?? 0) >= 1; } catch { return false; } finally { d.close(); }
  };
  /** The loop once it ticks, another one than <old>. */
  const next = async (old?: number): Promise<number> => {
    await until("a ticking loop", () => { const n = loopPid(state); return n !== undefined && n !== old && ticking(n); });
    return loopPid(state)!;
  };
  /** The loop as cron started it before the LaunchAgent was there. */
  const cronLoop = async (): Promise<number> => {
    rmSync(file);
    expect((await loop("--ensure")).rc).toBe(0);
    install();
    return next();
  };
  /** What a desktop login does: launchd loads the plist by itself. */
  const login = () => sh(["launchctl", "bootstrap", `gui/${process.getuid!()}`, file]);
  const refuse = (verb: string): void => writeFileSync(join(dir, "refuse"), verb);
  const calls = (verb: string): string[] => { try { return readFileSync(join(dir, "calls"), "utf8").split("\n").filter((l) => l.startsWith(`${verb} `)); } catch { return []; } };
  const waits = (): number => { try { return readFileSync(join(state, "loop.log"), "utf8").split("so the loop waits").length - 1; } catch { return 0; } };
  return { state, code, label, desktop, install, login, refuse, loop, ds, next, cronLoop, calls, waits, session: (pid: number) => envOf(pid).SESSION, loaded: () => existsSync(join(dir, `${label}.job`)) };
}

afterEach(async () => {
  for (const { state, dir } of macs.splice(0)) {
    for (const f of readdirSync(dir)) if (f.endsWith(".job")) rmSync(join(dir, f), { force: true });
    for (let i = 0; i < 2; i++) {
      const pids = loops(state);
      for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
      await until("the test's loops to end", () => !pids.some(alive));
      await Bun.sleep(400);
    }
  }
});
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test("cron's --ensure has launchd load the job, and leaves the loop that runs alone", async () => {
  const m = mac();
  expect((await m.loop("--ensure")).rc).toBe(0);
  const pid = await m.next();
  expect(m.session(pid)).toBe("launchd");
  expect((await m.loop("--status")).out).toContain(`loop: running (pid ${pid}, LaunchAgent ds-loop)`);
  expect((await m.loop("--ensure")).out).toBe(`loop: running (pid ${pid})\n`);
  expect(loops(m.state)).toEqual([pid]);
  expect(m.calls("bootstrap").length).toBe(1);
}, 120_000);

test("a desktop login starts the loop with no --ensure", async () => {
  const m = mac();
  expect((await m.login()).rc).toBe(0);
  expect(m.session(await m.next())).toBe("launchd");
}, 120_000);

test("--stop unloads the job, so launchd does not restart it; the next --ensure loads it again", async () => {
  const m = mac();
  await m.loop("--ensure");
  const old = await m.next();
  expect((await m.loop("--stop")).out).toBe("loop: stopped\n");
  expect(m.loaded()).toBe(false);
  await Bun.sleep(1500);
  expect(loops(m.state)).toEqual([]);
  expect((await m.loop("--ensure")).rc).toBe(0);
  expect(m.session(await m.next(old))).toBe("launchd");
}, 120_000);

test("a loaded job whose loop ended cleanly is started, not loaded again", async () => {
  const m = mac();
  await m.loop("--ensure");
  const old = await m.next();
  process.kill(old, "SIGTERM");
  await until("the loop to end", () => !alive(old));
  expect((await m.loop("--ensure")).rc).toBe(0);
  expect(m.session(await m.next(old))).toBe("launchd");
  expect(m.calls("bootstrap").length).toBe(1);
}, 120_000);

test("a plist changed while its loaded job has no loop is loaded again before the start", async () => {
  const m = mac();
  await m.loop("--ensure");
  const old = await m.next();
  process.kill(old, "SIGTERM");
  await until("the loop to end", () => !alive(old));
  askReload(m.state);
  m.install({ MARK: "new" });
  expect((await m.loop("--ensure")).rc).toBe(0);
  expect(envOf(await m.next(old)).MARK).toBe("new");
}, 120_000);

test("launchd refuses the plist, the start or the unload: loop.sh says so and exits 1", async () => {
  const m = mac();
  m.refuse("bootstrap");
  expect(await m.loop("--ensure")).toEqual({ rc: 1, out: expect.stringContaining("launchd refused") });
  expect(reloadAsked(m.state)).toBe(true);
  m.refuse("kickstart");
  expect(await m.loop("--ensure")).toEqual({ rc: 1, out: expect.stringContaining("launchd did not start ds-loop") });
  m.refuse("bootout");
  const pid = await m.next();
  expect(await m.loop("--stop")).toEqual({ rc: 1, out: expect.stringContaining("launchd did not unload ds-loop") });
  expect(alive(pid)).toBe(true);
}, 120_000);

test("nobody logged in on the desktop: the loop waits, says so once in its log, and starts after a login", async () => {
  const m = mac({ desktop: false });
  for (let i = 0; i < 2; i++) expect(await m.loop("--ensure")).toEqual({ rc: 1, out: expect.stringContaining("nobody is logged in on this Mac's desktop") });
  expect(loops(m.state)).toEqual([]);
  expect(m.waits()).toBe(1);
  expect((await m.loop("--status")).out).toContain("it starts at the next desktop login");
  m.desktop(true);
  expect((await m.loop("--ensure")).rc).toBe(0);
  expect(m.session(await m.next())).toBe("launchd");
  await m.loop("--stop");
  m.desktop(false);
  await m.loop("--ensure");
  expect(m.waits()).toBe(2);
}, 120_000);

test("DS_LOOP_LAUNCHD=0 starts the loop as a process of its own", async () => {
  const m = mac();
  expect((await m.loop("--ensure", { DS_LOOP_LAUNCHD: "0" })).rc).toBe(0);
  expect(m.session(await m.next())).toBe("cron");
  expect(m.calls("bootstrap")).toEqual([]);
}, 120_000);

test("a loop that stopped ticking is replaced under launchd", async () => {
  const m = mac();
  await m.loop("--ensure");
  const old = await m.next();
  process.kill(old, "SIGSTOP");
  await Bun.sleep(4000);
  expect((await m.loop("--ensure", { DS_LOOP_STALE_TICKS: "2" })).out).toContain(`pid ${old} has not ticked`);
  const pid = await m.next(old);
  expect(m.session(pid)).toBe("launchd");
  expect(loops(m.state)).toEqual([pid]);
}, 120_000);

test("new loop code: the loop ends, launchd starts the next one, and the loop starts none itself", async () => {
  const m = mac();
  await m.loop("--ensure");
  const old = await m.next();
  newCode(m.code);
  const pid = await m.next(old);
  await Bun.sleep(1000);
  expect(loops(m.state)).toEqual([pid]);
  // The job's own process, not one the old loop started: that one would run in the same session.
  expect((await m.loop("--status")).out).toContain(`(pid ${pid}, LaunchAgent ds-loop)`);
}, 120_000);

test("new loop code with the plist installed and no job: the loop starts no successor in its own session", async () => {
  const m = mac();
  const old = await m.cronLoop();
  newCode(m.code);
  await until("the loop to end", () => !alive(old));
  await Bun.sleep(1500);
  expect(loops(m.state)).toEqual([]);
}, 120_000);

test("a loop cron started moves over to launchd after the install, but not while nobody is logged in or an update holds the checkout", async () => {
  const m = mac();
  const old = await m.cronLoop();
  expect((await m.loop("--status")).out).toContain(`loop: running (pid ${old})\n`);
  askReload(m.state);
  m.desktop(false);
  expect((await m.loop("--ensure")).out).toBe(`loop: running (pid ${old})\n`);
  m.desktop(true);
  writeFileSync(hostUpdateHold(m.state), JSON.stringify({ pid: process.pid }));
  expect((await m.loop("--ensure")).out).toBe(`loop: running (pid ${old})\n`);
  rmSync(hostUpdateHold(m.state));
  expect((await m.loop("--ensure")).rc).toBe(0);
  const pid = await m.next(old);
  expect(m.session(pid)).toBe("launchd");
  expect(loops(m.state)).toEqual([pid]);
  expect(reloadAsked(m.state)).toBe(false);
}, 120_000);

test("a changed plist is loaded by the next --ensure, once", async () => {
  const m = mac();
  await m.loop("--ensure");
  const old = await m.next();
  askReload(m.state);
  m.install({ MARK: "a & <b>" });
  expect((await m.loop("--ensure")).rc).toBe(0);
  const pid = await m.next(old);
  expect(envOf(pid).MARK).toBe("a & <b>");
  expect((await m.loop("--ensure")).out).toBe(`loop: running (pid ${pid})\n`);
}, 120_000);

test("a side host's job runs the side loop", async () => {
  const m = mac({ side: true });
  expect((await m.loop("--ensure")).rc).toBe(0);
  await until("the side loop", () => loopPid(m.state) !== undefined);
  const pid = loopPid(m.state)!;
  expect(readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")).toContain("side");
  expect(m.session(pid)).toBe("launchd");
  expect(m.calls("bootstrap")[0]).toContain("ds-side-loop.plist");
}, 120_000);

test("ds fix-session starts the loop through launchd, with no second one beside the job", async () => {
  const m = mac();
  const old = await m.cronLoop();
  const r = await m.ds(["fix-session", "--yes"], { SESSION: "desk" });
  expect(r).toEqual({ rc: 0, out: expect.any(String) });
  const pid = await m.next(old);
  expect(m.session(pid)).toBe("launchd");
  await Bun.sleep(1000);
  expect(loops(m.state)).toEqual([pid]);
  expect(m.loaded()).toBe(true);
}, 120_000);

test("the plist starts nothing when the checkout has no loop, and reads back what was written", () => {
  const checkout = tmp("checkout");
  mkdirSync(join(checkout, "launchd"));
  copyFileSync(join(ROOT, "launchd", "ds-loop.plist"), join(checkout, "launchd", "ds-loop.plist"));
  const text = agentPlist({ checkout, stateRoot: "/s/<a>&b", bun: "/bin/echo", env: { PATH: "/x/@ROOT@:/y&z" } });
  expect(plistValue(text, "PATH")).toBe("/x/@ROOT@:/y&z");
  expect(plistValue(text, "DS_STATE_ROOT")).toBe("/s/<a>&b");
  const cmd = [.../<array>([\s\S]*?)<\/array>/.exec(text)![1]!.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]!.replaceAll("&quot;", '"'));
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  expect([r.exitCode, r.stdout.toString()]).toEqual([0, ""]);
  // An unload must not end the update or the terminal servers the loop started.
  expect(text).toContain("<key>AbandonProcessGroup</key><true/>");
});
