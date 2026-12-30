// mac-session.ts — can a process on this Mac read the logins in the login keychain?
//
// Only processes in the desktop session (and an unlocked SSH session) search the login keychain. A loop that cron
// started does not, and neither do the terminal server it starts and the agents in it: Claude then says "Not logged
// in" while the account is fine. The check asks for the search list, because a read by explicit path
// (account-kinds/claude.ts) works in any session. macOS only: nothing here runs a command on another host.
//
// A server outlives the loop that started it, so whoever starts one (backend/server-unit.ts) writes the answer to
// `<server log>.keychain`, as `<yes|no|unknown> <server pid>`: a record of a server that is gone says nothing about
// the one that runs now. No keychain content is kept: only the answer leaves this file.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { onMac } from "./account-kinds/claude.ts";

type Env = Record<string, string | undefined>;
export type Seen = "yes" | "no" | "unknown";

const ASK_MS = 5_000;
export const LIST_KEYCHAINS = ["security", "list-keychains"];

/** The answer in `security list-keychains`' exit code and output (one quoted path a line). */
export function seenIn(rc: number | null, out: string): Seen {
  if (rc !== 0 || !out.trim()) return "unknown";
  return /\/login\.keychain(-db)?"?\s*$/m.test(out) ? "yes" : "no";
}

function ask(cmd: string[], env: Env): { rc: number | null; out: string } {
  const r = spawnSync(cmd[0], cmd.slice(1), { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: ASK_MS, stdio: ["ignore", "pipe", "ignore"] });
  return { rc: r.status, out: r.stdout ?? "" };
}

/** Does this process, and what it starts, search the login keychain? */
export function loginKeychainSeen(env: Env = process.env): Seen {
  if (!onMac(env)) return "unknown";
  const r = ask(LIST_KEYCHAINS, env);
  return seenIn(r.rc, r.out);
}

/** The launchd domain of this user's desktop session. */
export const guiDomain = `gui/${process.getuid?.() ?? 0}`;
/** False when nobody is logged in on this Mac's desktop (launchd has no `gui/<uid>` domain); true when it cannot be asked. */
export function desktopSession(env: Env = process.env): boolean {
  if (!onMac(env)) return true;
  const { rc } = ask(["launchctl", "print", guiDomain], env);
  return rc === null || rc === 0;
}

/** Does this process itself run in the desktop session? An SSH session can list the login keychain while it is locked,
 *  so `loginKeychainSeen` alone does not say so. */
export const inDesktopSession = (env: Env = process.env): boolean => onMac(env) && ask(["launchctl", "managername"], env).out.trim() === "Aqua";

const recordOf = (log: string): string => `${log}.keychain`;

/** Write what the server just started (its log is `log`) can see; nothing on another host than a Mac. */
export function recordServer(log: string, pid: number, env: Env = process.env): void {
  if (!onMac(env)) return;
  try { rmSync(recordOf(log), { force: true }); writeFileSync(recordOf(log), `${loginKeychainSeen(env)} ${pid}\n`); }
  catch { /* no record: unknown */ }
}

/** The record beside `log`; null when there is none, or its pid is not `alive`. */
export function recordedServer(log: string, alive: (pid: number) => boolean): Seen | null {
  try {
    const m = readFileSync(recordOf(log), "utf8").match(/^(yes|no|unknown) (\d+)\s*$/);
    return m && alive(Number(m[2])) ? (m[1] as Seen) : null;
  } catch { return null; }
}

/** What is wrong, in one sentence. The card and `ds doctor` share it. */
export const outsideText = (who: string): string =>
  `${who} outside the Mac's desktop session and cannot reach the login keychain, so an agent there says "Not logged in" while its account is fine`;

/** The command that repairs it (commands/fix-session.ts), by the path that works in any shell. */
export const FIX_SESSION = "~/.dev-studio/bin/ds fix-session";

/** How a person repairs it. `desktop`: somebody is logged in on that Mac's desktop. */
export const outsideFix = (desktop: boolean): string => (desktop
  ? `in Terminal on the Mac's own desktop (not over SSH) run \`${FIX_SESSION}\`. It lists the agents it stops and asks first; they start again from their journals`
  : "nobody is logged in on this Mac's desktop: run `security unlock-keychain` in another terminal on the Mac, as Claude's own line says");
