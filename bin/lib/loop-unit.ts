// loop-unit.ts — which loop a state root runs (side-loop-host U12): main's, or a side host's when `ds join`
// wrote <root>/link/host.json. `ds loop-ts`, `ds install-ts`, `ds up`, `ds join` and the side loop
// (link/side.ts) read it here. No imports of dev-studio code: the install reads it, and stays small.
// Below that, how a loop is found, started and replaced (the loop, `ds loop-ts`, update and install use it). systemd
// or a Mac's LaunchAgent (launchd.ts) starts the loop again when it stops for new code or an update; where neither
// runs it, the loop starts its successor itself, so the successor stays in the session it runs in.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

export const MAIN_UNIT = "ds-loop.service";
export const SIDE_UNIT = "ds-side-loop.service";

export type SideConfig = { main: string; name: string };

export const sideConfigPath = (stateRoot: string): string => join(stateRoot, "link", "host.json");

export function readDoc(file: string): Record<string, unknown> | null {
  try { const v = JSON.parse(readFileSync(file, "utf8")); return v && typeof v === "object" ? v : null; } catch { return null; }
}
export function writeDoc(file: string, doc: object): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(doc) + "\n");
  renameSync(`${file}.tmp`, file);
}

/** The main this state root joined, or null: it is not a side root. */
export function readSideConfig(stateRoot: string): SideConfig | null {
  const d = readDoc(sideConfigPath(stateRoot));
  return d && typeof d.main === "string" && typeof d.name === "string" ? { main: d.main, name: d.name } : null;
}
export const writeSideConfig = (stateRoot: string, c: SideConfig): void => writeDoc(sideConfigPath(stateRoot), c);

export const loopUnit = (stateRoot: string): string => (readSideConfig(stateRoot) ? SIDE_UNIT : MAIN_UNIT);
export const loopArgs = (stateRoot: string): string[] => (readSideConfig(stateRoot) ? ["--role", "side"] : []);

/** The process exists and may be signalled by us (`kill -0`). */
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** The loop's pid: the pidfile's, alive and running bin/loop/main.ts (not a reused pid). */
export function loopPid(stateRoot: string): number | undefined {
  let raw = "";
  try { raw = readFileSync(join(stateRoot, "loop.pid"), "utf8").trim(); } catch { return undefined; }
  if (!/^[0-9]+$/.test(raw) || !alive(Number(raw))) return undefined;
  let args: string;
  try { args = readFileSync(`/proc/${raw}/cmdline`, "utf8").replace(/\0/g, " "); } catch { args = ps(Number(raw), "args="); }
  return /bin\/loop\/main\.ts/.test(args) ? Number(raw) : undefined;
}
function ps(pid: number, field: string): string {
  try { return Bun.spawnSync(["ps", "-p", String(pid), "-o", field], { stdout: "pipe", stderr: "ignore" }).stdout.toString(); } catch { return ""; }
}

/** systemd runs this state root's loop: its unit is installed for the root and `systemctl --user` works. DS_LOOP_SYSTEMD=0 says no. */
export function systemdLoop(stateRoot: string): boolean {
  if ((process.env.DS_LOOP_SYSTEMD || "1") === "0") return false;
  const unit = join(process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? "", ".config"), "systemd", "user", loopUnit(stateRoot));
  try { if (!readFileSync(unit, "utf8").split("\n").includes(`Environment="DS_STATE_ROOT=${stateRoot}"`)) return false; } catch { return false; }
  // cron runs without the login session's XDG_RUNTIME_DIR, where `systemctl --user` finds its bus.
  const bus = `/run/user/${process.getuid?.() ?? 0}`;
  const env = process.env.XDG_RUNTIME_DIR || !existsSync(bus) ? process.env : { ...process.env, XDG_RUNTIME_DIR: bus };
  try { return Bun.spawnSync(["systemctl", "--user", "show-environment"], { env, stdout: "ignore", stderr: "ignore" }).exitCode === 0; } catch { return false; }
}

/** The LaunchAgent of this state root's loop: its label, and the file install writes. */
export function loopAgent(stateRoot: string, unit = loopUnit(stateRoot)): { label: string; file: string } {
  const label = unit.replace(/\.service$/, "");
  return { label, file: join(process.env.HOME ?? "", "Library", "LaunchAgents", `${label}.plist`) };
}

export const xmlText = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The LaunchAgent file at `file` runs the loop of this state root. */
export function agentFor(file: string, stateRoot: string): boolean {
  try { return readFileSync(file, "utf8").includes(`<key>DS_STATE_ROOT</key><string>${xmlText(stateRoot)}</string>`); } catch { return false; }
}

/**
 * launchd runs this state root's loop: a Mac whose LaunchAgent is installed for the root. DS_LOOP_LAUNCHD=0 says no.
 * Whether somebody is logged in on the desktop does not count: without a desktop the loop waits (`ds loop-ts`),
 * because one started in another session cannot read the logins.
 */
export function launchdLoop(stateRoot: string): boolean {
  if ((process.env.DS_PLATFORM || process.platform) !== "darwin" || process.env.DS_LOOP_LAUNCHD === "0") return false;
  return agentFor(loopAgent(stateRoot).file, stateRoot);
}

/** This loop process starts its own successor: neither systemd nor launchd does. */
export function startsSuccessor(stateRoot: string): boolean {
  return process.env.SYSTEMD_EXEC_PID !== String(process.pid) && !systemdLoop(stateRoot) && !launchdLoop(stateRoot);
}

export const ensureLockFile = (stateRoot: string): string => join(stateRoot, "loop", "ensure.lock");

/** Take the --ensure lock: an O_EXCL file holding our pid. A file whose pid is gone is taken over. Returns a release, or undefined when a live ensure holds it. */
export function takeEnsureLock(file: string): (() => void) | undefined {
  mkdirSync(dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, "wx");
      try { writeSync(fd, `${process.pid}\n`); } finally { closeSync(fd); }
      return () => { try { if (readFileSync(file, "utf8").trim() === String(process.pid)) unlinkSync(file); } catch { /* gone */ } };
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    }
    let raw = "";
    try { raw = readFileSync(file, "utf8").trim(); } catch { continue; }
    if (/^[0-9]+$/.test(raw) && alive(Number(raw))) return undefined;
    // A holder that is dead (or a half-written file): take over by removing the file once more, then retry.
    if (raw === "" && attempt === 0) { Bun.sleepSync(50); continue; }
    try { unlinkSync(file); } catch { /* another ensure took it over first */ }
  }
  return undefined;
}

/** A live process holds the --ensure lock: a loop is being started, or is handing over to its successor. */
export function ensureHeld(stateRoot: string): boolean {
  let raw = "";
  try { raw = readFileSync(ensureLockFile(stateRoot), "utf8").trim(); } catch { return false; }
  return /^[0-9]+$/.test(raw) && alive(Number(raw));
}

/** Start the loop as a process of its own, nobody's child, logging to <root>/loop.log. Returns its pid (setsid and nohup exec it). */
export function spawnLoop(checkout: string, stateRoot: string, env: EnvEdit = {}): number {
  const all: Record<string, string | undefined> = { ...process.env };
  // DS_NOW pins the clock of a test's shell, not the loop's.
  delete all.DS_NOW;
  for (const [k, v] of Object.entries(env)) if (v === null) delete all[k]; else all[k] = v;
  const log = openSync(join(stateRoot, "loop.log"), "a"), setsid = Bun.which("setsid");
  try {
    const p = Bun.spawn([setsid ?? Bun.which("nohup") ?? "nohup", process.execPath, join(checkout, "bin", "loop", "main.ts"), ...loopArgs(stateRoot)], {
      stdin: "ignore", stdout: log, stderr: log, env: all as Record<string, string>,
      // macOS has no setsid command, and nohup alone leaves the loop in the Terminal's process group, where a Ctrl-C
      // ends it. Not beside setsid: that forks when it already leads a group, and the pid would be the wrong one.
      detached: setsid === null,
    });
    p.unref();
    return p.pid;
  } finally { closeSync(log); }
}

const SUCCESSOR_WAIT_MS = 30_000;
/**
 * The last step of a loop that replaces itself: its lock is free and it holds the ensure lock, so no cron run
 * starts one meanwhile. Blocks on purpose (no await): what the old loop still had in flight must not go on beside
 * the new loop. False when no loop came up; the caller exits either way and cron starts one.
 */
export function startSuccessor(checkout: string, stateRoot: string, env: LoopEnv = {}): boolean {
  let pid: number;
  try { pid = spawnLoop(checkout, stateRoot, env); } catch { return false; }
  for (let waited = 0; waited < SUCCESSOR_WAIT_MS; waited += 100) {
    if (loopPid(stateRoot) !== undefined) return true;
    // A child that ended stays a zombie while this process blocks, so `kill -0` cannot tell.
    if (waited % 1000 === 900 && /^\s*(Z|$)/.test(ps(pid, "stat="))) return loopPid(stateRoot) !== undefined;
    Bun.sleepSync(100);
  }
  return false;
}

/** What install writes into the watchdog line and a running loop cannot know: null takes the variable away. */
export type LoopEnv = Partial<Record<"PATH" | "ORCA_USER_DATA_PATH" | "DS_ORCA_CLI_BIN_DIR", string | null>>;
/** Changes to this process's environment for a loop it starts: null takes the variable away. */
export type EnvEdit = Record<string, string | null | undefined>;

/**
 * What a loop started from a person's shell needs to run as it does from cron: without that shell's ORCA_* and
 * CLAUDE*, and with what install wrote into this checkout's watchdog line of `crontab` (install-ts.ts, cronQuote).
 */
export function cronLoopEnv(checkout: string, crontab: string, env: Record<string, string | undefined>): EnvEdit {
  const edit: EnvEdit = { DS_ORCA_CLI_BIN_DIR: null };
  for (const k of Object.keys(env)) if (/^(ORCA_|CLAUDE)/.test(k)) edit[k] = null;
  const ensure = ` ${checkout}/bin/loop/loop.sh --ensure `;
  const line = crontab.split("\n").find((l) => l.includes(ensure) && !l.startsWith("#"));
  // cron turns \% into % before sh reads the line; then a word is '…' runs and \x escapes.
  const words = line?.slice(0, line.lastIndexOf(ensure)).replaceAll("\\%", "%") ?? "";
  for (const [, key, word] of words.matchAll(/ (PATH|ORCA_USER_DATA_PATH|DS_ORCA_CLI_BIN_DIR)=((?:'[^']*'|\\.|[^\s'\\])*)/g))
    edit[key!] = word!.replace(/'([^']*)'|\\(.)/g, (_, quoted?: string, escaped?: string) => quoted ?? escaped ?? "");
  return edit;
}
/** `now`: asked by the update that holds the checkout (host-update.hold), so the loop need not wait for that hold. */
export type RestartAsk = { by: string; now: boolean; env: LoopEnv };
const askFile = (stateRoot: string): string => join(stateRoot, "loop", "restart.request");

export function restartAsked(stateRoot: string): RestartAsk | null {
  const d = readDoc(askFile(stateRoot));
  return d && typeof d.by === "string" ? { by: d.by, now: d.now === true, env: (d.env ?? {}) as LoopEnv } : null;
}
/** Ask the running loop to replace itself between two ticks. An earlier ask's env is kept. */
export function askRestart(stateRoot: string, by: string, o: { now?: boolean; env?: LoopEnv } = {}): void {
  const was = restartAsked(stateRoot);
  writeDoc(askFile(stateRoot), { by, now: o.now ?? was?.now ?? false, env: { ...was?.env, ...o.env } });
}
export function dropRestartAsk(stateRoot: string): void {
  try { unlinkSync(askFile(stateRoot)); } catch { /* none */ }
}
