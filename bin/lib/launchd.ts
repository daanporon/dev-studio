// launchd.ts — the loop as a LaunchAgent on a Mac: its plist (launchd/ds-loop.plist, written by `ds install-ts`)
// and the launchctl calls `ds loop-ts` and the install make. The job lives in `gui/<uid>`, the desktop session, so the
// loop, its terminal server and the agents in it reach the logins in the login keychain. Cron stays the watchdog: it
// asks launchd to start the job and never starts a loop in its own session. Which root has one: loop-unit.ts.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loopAgent, loopArgs, xmlText } from "./loop-unit.ts";
import { desktopSession } from "./mac-session.ts";

const domain = `gui/${process.getuid?.() ?? 0}`;
const target = (label: string): string => `${domain}/${label}`;

function launchctl(...args: string[]): { rc: number; out: string; err: string } {
  try {
    const r = Bun.spawnSync(["launchctl", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 20_000 });
    return { rc: r.exitCode ?? 1, out: r.stdout.toString(), err: r.stderr.toString().trim() };
  } catch (e) { return { rc: 127, out: "", err: (e as Error).message }; }
}

export const agentLoaded = (label: string): boolean => launchctl("print", target(label)).rc === 0;

/** The pid of the job's running process. */
export function agentPid(label: string): number | undefined {
  const m = /^\s*pid = (\d+)\s*$/m.exec(launchctl("print", target(label)).out);
  return m ? Number(m[1]) : undefined;
}

const UNLOAD_WAIT_MS = 15_000;
/** Take the job out of launchd, which ends its loop. False when it is still there after 15 s. */
export async function unloadAgent(label: string): Promise<boolean> {
  if (!agentLoaded(label)) return true;
  launchctl("bootout", target(label));
  // bootout may answer before the loop has finished its tick.
  for (const end = Date.now() + UNLOAD_WAIT_MS; Date.now() < end; await Bun.sleep(100)) if (!agentLoaded(label)) return true;
  return false;
}

// Install changed the plist: launchd still runs the job (or cron's loop still runs) as it was. Written before the plist,
// so an install that is cut off never leaves a changed plist nobody loads.
const reloadMark = (stateRoot: string): string => join(stateRoot, "loop", "launchd.reload");
export const reloadAsked = (stateRoot: string): boolean => existsSync(reloadMark(stateRoot));
export function askReload(stateRoot: string): void {
  mkdirSync(dirname(reloadMark(stateRoot)), { recursive: true });
  writeFileSync(reloadMark(stateRoot), "");
}

const waitMark = (stateRoot: string): string => join(stateRoot, "loop", "desktop-wait");
/** A loop runs: the next time nobody is logged in is said again. */
export const desktopWaitOver = (stateRoot: string): void => rmSync(waitMark(stateRoot), { force: true });
export const WAITS = "nobody is logged in on this Mac's desktop, so the loop waits; it starts at the next desktop login";

/** Ask launchd to run the job now. Returns why it does not, or null. A wait for the desktop goes into loop.log once. */
export async function startAgent(stateRoot: string): Promise<string | null> {
  const { label, file } = loopAgent(stateRoot);
  if (!desktopSession()) {
    if (!existsSync(waitMark(stateRoot))) {
      mkdirSync(dirname(waitMark(stateRoot)), { recursive: true });
      writeFileSync(waitMark(stateRoot), "");
      appendFileSync(join(stateRoot, "loop.log"), `${new Date().toISOString()} loop: ${WAITS}\n`);
    }
    return WAITS;
  }
  if (reloadAsked(stateRoot) && !(await unloadAgent(label))) return `launchd did not unload ${label}`;
  if (!agentLoaded(label)) {
    // Before the bootstrap: an install that changes the plist after it asks again.
    rmSync(reloadMark(stateRoot), { force: true });
    const r = launchctl("bootstrap", domain, file);
    // A desktop login at this moment loads it too.
    if (r.rc !== 0 && !agentLoaded(label)) { askReload(stateRoot); return `launchd refused ${file}: ${r.err || `exit ${r.rc}`}`; }
  }
  // Nothing happens when RunAtLoad already started it.
  const r = launchctl("kickstart", target(label));
  return r.rc === 0 ? null : `launchd did not start ${label}: ${r.err || `exit ${r.rc}`}`;
}

/** The plist for this state root, from the template in this checkout. */
export function agentPlist(o: { checkout: string; stateRoot: string; bun: string; env: Record<string, string> }): string {
  const env = Object.entries({ DS_STATE_ROOT: o.stateRoot, ...o.env }).map(([k, v]) => `    <key>${k}</key><string>${xmlText(v)}</string>`);
  const fields: Record<string, string> = {
    LABEL: loopAgent(o.stateRoot).label, BUN: xmlText(o.bun), ROOT: xmlText(o.checkout), STATE_ROOT: xmlText(o.stateRoot),
    ARGS: loopArgs(o.stateRoot).map((a) => `    <string>${xmlText(a)}</string>\n`).join(""), ENV: env.join("\n"),
  };
  // In one pass: a value may hold what looks like a field.
  return readFileSync(join(o.checkout, "launchd", "ds-loop.plist"), "utf8").replace(/@ARGS@\n|@(LABEL|BUN|ROOT|STATE_ROOT|ENV)@/g, (_, k?: string) => fields[k ?? "ARGS"]!);
}

/** The value of `<key>` in a plist agentPlist wrote; "" when there is none. */
export function plistValue(text: string, key: string): string {
  const v = new RegExp(`<key>${key}</key><string>([^<]*)</string>`).exec(text)?.[1] ?? "";
  return v.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}
