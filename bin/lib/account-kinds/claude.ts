// claude.ts — Claude's account kind (KTD16): a login folder is a CLAUDE_CONFIG_DIR; the system login runs with
// it unset (~/.claude, its .claude.json in $HOME); the login id is `.claude.json` oauthAccount.accountUuid.
// The login command (`ds account add`, U5) is `claude auth login --claudeai`: with BROWSER=true it prints the
// authorize URL and waits at "Paste code here if prompted >" (the paste flow). It writes no onboarding keys, so
// afterLogin copies the system login's, else the agent's first start in the folder asks the setup questions.
// On macOS the login is in the login Keychain, not in `<folder>/.credentials.json`: claudeCredentials reads either.
// It only ever reads the Keychain, and the secret never reaches a row, event, log or error text.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { AccountKind, Env } from "./index.ts";

/** A JSON file's string field at `path`, null when the file, the field or a string is missing. */
export function jsonField(file: string, path: string[]): string | null {
  try {
    let v: unknown = JSON.parse(readFileSync(file, "utf8"));
    for (const k of path) v = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined;
    return typeof v === "string" && v.trim() ? v.trim() : null;
  } catch { return null; }
}

/** A Claude folder's `.claude.json`: the system login's is in $HOME (DS_CLAUDE_SYSTEM_JSON_DIR in tests). */
const claudeJson = (folder: string, system: boolean, env: Env): string =>
  join(system ? env.DS_CLAUDE_SYSTEM_JSON_DIR || env.HOME || "" : folder, ".claude.json");

/** Where a folder's login is. `json` is the credentials document (a secret: never print or store it). `unknown`:
 *  the Keychain could not be read (locked, not allowed, a timeout, not JSON); `code` is `security`'s exit code. */
export type ClaudeCredentials =
  | { state: "yes"; by: "file" | "keychain"; json: string }
  | { state: "no" }
  | { state: "unknown"; code: number | null };

export const onMac = (env: Env): boolean => (env.DS_PLATFORM || process.platform) === "darwin";

/** The Keychain entry of a login folder, as Claude Code names it (read from its 2.1.337 source): bare for the
 *  system login (CLAUDE_CONFIG_DIR unset), else suffixed with a hash of the exact CLAUDE_CONFIG_DIR string. */
export function keychainService(folder: string, env: Env): string {
  const system = folder === join(env.HOME || "", ".claude") || folder === env.DS_CLAUDE_HOME;
  return system ? "Claude Code-credentials"
    : `Claude Code-credentials-${createHash("sha256").update(folder.normalize("NFC")).digest("hex").slice(0, 8)}`;
}

function keychainUser(env: Env): string {
  let u = env.USER || "";
  try { u ||= userInfo().username; } catch { /* no passwd entry */ }
  return /^[a-zA-Z0-9._-]+$/.test(u) ? u : "claude-code-user";
}

const KEYCHAIN_MS = 5_000, KEYCHAIN_TTL_MS = 60_000, NOT_FOUND = 44;
const cache = new Map<string, { at: number; got: ClaudeCredentials }>();
/** Tests: drop what was read from the Keychain. */
export const forgetKeychain = (): void => cache.clear();
/** Tests: make every cached answer old, so the next call asks again but the last known one is still there. */
export const expireKeychain = (): void => { for (const c of cache.values()) c.at = 0; };

function readKeychain(service: string, user: string, env: Env): ClaudeCredentials {
  // The keychain's path is given: a cron session does not search the login keychain.
  const r = spawnSync("security", ["find-generic-password", "-s", service, "-a", user, "-w",
    join(env.HOME || "", "Library", "Keychains", "login.keychain-db")],
    { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: KEYCHAIN_MS, stdio: ["ignore", "pipe", "ignore"] });
  if (r.status === NOT_FOUND) return { state: "no" };
  if (r.status === 0) {
    const json = r.stdout.trim();
    try {
      const v: unknown = JSON.parse(json);
      if (v && typeof v === "object" && !Array.isArray(v)) return { state: "yes", by: "keychain", json };
    } catch { /* not JSON: unknown */ }
  }
  return { state: "unknown", code: r.status };
}

/** `folder`'s login: its credentials file, else on macOS its Keychain entry, asked at most once a minute unless
 *  `fresh`. When the Keychain cannot be read, the last known answer of this process stands; on a `fresh` read only
 *  a known login does (an earlier "no" may be from before a login that has just ended). */
export function claudeCredentials(folder: string, env: Env, fresh = false): ClaudeCredentials {
  const file = join(folder, ".credentials.json");
  if (existsSync(file)) {
    let json = "";
    try { json = readFileSync(file, "utf8"); } catch { /* there, not readable */ }
    return { state: "yes", by: "file", json };
  }
  if (!onMac(env)) return { state: "no" };
  const service = keychainService(folder, env), user = keychainUser(env), key = `${env.HOME}\0${user}\0${service}`;
  const was = cache.get(key);
  if (was && !fresh && Date.now() - was.at < KEYCHAIN_TTL_MS) return was.got;
  let got = readKeychain(service, user, env);
  if (got.state === "unknown" && was && (was.got.state === "yes" || (!fresh && was.got.state === "no"))) got = was.got;
  cache.set(key, { at: Date.now(), got });
  return got;
}

const AUTHORIZE = /^https:\/\/claude\.(ai|com)\/\S*oauth\/authorize/;
const ONBOARDING = ["hasCompletedOnboarding", "lastOnboardingVersion"];

function readJson(file: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
  } catch { return {}; }
}

/** The login screen: the authorize URL (a wrapped one joined back: a URL line followed by lines with no space)
 *  and whether it waits for the pasted code. */
export function readLoginScreen(screen: string): { url?: string; prompt: boolean } {
  const lines = screen.split("\n").map((l) => l.trim());
  let url: string | undefined;
  for (let i = 0; i < lines.length && !url; i++) {
    let u = lines[i].match(/https:\/\/\S+/)?.[0];
    if (!u) continue;
    for (let j = i + 1; j < lines.length && /^\S+$/.test(lines[j]) && !/^https:/.test(lines[j]); j++) u += lines[j];
    if (AUTHORIZE.test(u)) url = u;
  }
  return { ...(url ? { url } : {}), prompt: /Paste code here/i.test(screen) };
}

export const claude: AccountKind = {
  agent: "claude",
  systemId: "system",
  multi: true,
  envVar: "CLAUDE_CONFIG_DIR",
  systemDir: (env: Env) => join(env.HOME || "", ".claude"),
  // What Orca's profiles link into ~/.claude: shared history, projects, plugins and skills; never
  // .claude.json or .credentials.json, which are the login.
  links: ["projects", "plugins", "skills", "commands", "hooks", "history.jsonl", "file-history", "paste-cache",
    "plans", "tasks", "todos", "transcripts", "shell-snapshots", "session-env", "context-mode"],
  credentialsFile: ".credentials.json",
  hasLogin(folder: string, env: Env, fresh?: boolean) {
    const c = claudeCredentials(folder, env, fresh);
    return c.state === "unknown" ? null : c.state === "yes";
  },
  keychain(folder: string, env: Env) {
    return onMac(env) && !existsSync(join(folder, ".credentials.json")) ? claudeCredentials(folder, env) : null;
  },
  loginId: (folder: string, system: boolean, env: Env) => jsonField(claudeJson(folder, system, env), ["oauthAccount", "accountUuid"]),
  // `oauthAccount` is the login's identity (its id, email, organization): a terminal /login rewrites it.
  loginFile: { path: (folder, system, env) => claudeJson(folder, system, env), keys: ["oauthAccount"] },
  login: {
    command: ["claude", "auth", "login", "--claudeai"],
    flow: "paste",
    read: readLoginScreen,
  },
  afterLogin(folder: string, env: Env) {
    const sys = readJson(join(env.DS_CLAUDE_SYSTEM_JSON_DIR || env.HOME || "", ".claude.json"));
    const file = join(folder, ".claude.json"), mine = readJson(file);
    const keys = ONBOARDING.filter((k) => sys[k] !== undefined && mine[k] === undefined);
    if (!keys.length) return;
    for (const k of keys) mine[k] = sys[k];
    writeFileSync(file, `${JSON.stringify(mine, null, 2)}\n`, { mode: 0o600 });
  },
  side: true,
  usage: true,
  resets: true,
};
