// mac-rig.ts — a made-up Mac for tests: DS_PLATFORM=darwin and stub `security` and `launchctl` first on PATH, set on
// this process (the loop's code reads process.env) until `restoreMac()`. Never the real tools; nothing here is a login.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { herdrPlace } from "../../bin/backend/herdr.ts";
import { tmuxPlace } from "../../bin/backend/tmux.ts";

export const SECRET = "made-up-keychain-content";
export const WITH_LOGIN = `    "/home/user/Library/Keychains/login.keychain-db"\n    "/Library/Keychains/System.keychain"\n`;
export const WITHOUT_LOGIN = `    "/Library/Keychains/System.keychain"\n`;
type Mac = { calls: () => string[]; sees: (list: string | null) => void; desktop: (on: boolean) => void; session: (name: string) => void };
const undo: (() => void)[] = [];

/** `session("Background")` is a shell outside the desktop session (cron, SSH), `desktop(false)` a Mac nobody is logged in on.
 *  `sees(null)` makes `security list-keychains` fail; any other `security` call prints SECRET. */
export function fakeMac(platform: "darwin" | "linux" = "darwin"): Mac {
  const d = mkdtempSync(join(tmpdir(), "zzmac-")), was = { PATH: process.env.PATH, DS_PLATFORM: process.env.DS_PLATFORM };
  const stub = (name: string, body: string) => { writeFileSync(join(d, name), `#!/bin/sh\necho "${name} $*" >> '${d}/calls'\n${body}\n`); chmodSync(join(d, name), 0o755); };
  stub("security", `[ "$1" = list-keychains ] || { echo ${SECRET}; exit 0; }\ntest -f '${d}/list' || { echo ${SECRET} >&2; exit 1; }\ncat '${d}/list'`);
  stub("launchctl", `[ "$1" = managername ] && { cat '${d}/session'; exit 0; }\ntest -f '${d}/desktop'`);
  const sees = (list: string | null) => (list === null ? rmSync(join(d, "list"), { force: true }) : writeFileSync(join(d, "list"), list));
  const desktop = (on: boolean) => (on ? writeFileSync(join(d, "desktop"), "") : rmSync(join(d, "desktop"), { force: true }));
  const session = (name: string) => writeFileSync(join(d, "session"), `${name}\n`);
  sees(WITH_LOGIN); desktop(true); session("Aqua");
  process.env.PATH = `${d}:${was.PATH}`; process.env.DS_PLATFORM = platform;
  undo.push(() => {
    for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(d, { recursive: true, force: true });
  });
  return { calls: () => (existsSync(join(d, "calls")) ? readFileSync(join(d, "calls"), "utf8").trim().split("\n") : []), sees, desktop, session };
}
export function restoreMac(): void { for (const f of undo.splice(0).reverse()) f(); }

type Seen = "yes" | "no" | "unknown";
function record(log: string, seen: Seen, pid: number): void {
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(`${log}.keychain`, `${seen} ${pid}\n`);
}
/** The project's tmux server is recorded as `seen`, with this test's own pid as the live server. */
export const tmuxRecord = (root: string, project: string, seen: Seen, pid = process.pid): void => record(tmuxPlace(root, project).log, seen, pid);
/** The same for its herdr server. */
export const herdrRecord = (root: string, project: string, seen: Seen, pid = process.pid): void => record(join(herdrPlace(root, project).dir, "server.log"), seen, pid);
