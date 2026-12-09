// account-keychain.test.ts — Claude logins in the macOS Keychain: a stub `security` on PATH and the platform faked
// as darwin (DS_PLATFORM), a login folder with no .credentials.json. Never the real Keychain; made-up tokens only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeToken } from "../../bin/lib/accounts-provider.ts";
import { folderCheck, swapLogin } from "../../bin/lib/account-folder.ts";
import { claude, claudeCredentials, expireKeychain, forgetKeychain, keychainService } from "../../bin/lib/account-kinds/claude.ts";
import { accountList } from "../../bin/lib/accounts-list.ts";
import { loginChecks } from "../../bin/lib/host-checks.ts";
import { moveProblem, reloginTarget } from "../../bin/loop/capacity/accounts.ts";
import { open } from "../../bin/loop/core/store.ts";

const TOKEN = "made-up-keychain-token";
const temps: string[] = [];
beforeEach(forgetKeychain);
afterEach(() => {
  forgetKeychain();
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

/** A fake HOME, an account folder with no credentials file, and a `security` that exits with what `answer` holds
 *  (0 also prints the login) and records its arguments, one call per line. */
function rig(platform = "darwin") {
  const d = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzkc-"));
  temps.push(d);
  const home = join(d, "home"), bin = join(d, "bin"), folder = join(d, "acct");
  for (const p of [join(home, ".claude"), bin, folder]) mkdirSync(p, { recursive: true });
  writeFileSync(join(d, "answer"), "0");
  writeFileSync(join(bin, "security"), `#!/bin/sh
echo "$*" >> '${d}/calls'
rc=$(cat '${d}/answer')
[ "$rc" = 0 ] && echo '{"claudeAiOauth":{"accessToken":"${TOKEN}","refreshToken":"r","expiresAt":9999999999999}}'
echo "security: made-up noise" >&2
exit "$rc"
`);
  chmodSync(join(bin, "security"), 0o755);
  const env = { HOME: home, USER: "demo", PATH: `${bin}:/usr/bin:/bin`, DS_PLATFORM: platform, DS_STATE_ROOT: join(d, "state"),
    DS_ORCA_DATA: join(d, "orca"), DS_CLAUDE_SYSTEM_JSON_DIR: home };
  const calls = (): string[] => existsSync(join(d, "calls")) ? readFileSync(join(d, "calls"), "utf8").trim().split("\n") : [];
  const answer = (rc: number) => writeFileSync(join(d, "answer"), String(rc));
  return { d, home, folder, env, calls, answer };
}

test("a folder with no credentials file is logged in through the Keychain, and the token is read from it", () => {
  const { folder, home, env, calls } = rig();
  expect(claude.hasLogin(folder, env)).toBe(true);
  expect(claudeToken(folder, env).tok).toBe(TOKEN);
  const hash = createHash("sha256").update(folder).digest("hex").slice(0, 8);
  expect(calls()).toEqual([`find-generic-password -s Claude Code-credentials-${hash} -a demo -w ${home}/Library/Keychains/login.keychain-db`]);
  expect(keychainService(join(home, ".claude"), env)).toBe("Claude Code-credentials");
});

test("on linux the Keychain is never asked", () => {
  const { folder, env, calls } = rig("linux");
  expect(claude.hasLogin(folder, env)).toBe(false);
  expect(claudeToken(folder, env).tok).toBe("");
  expect(calls()).toEqual([]);
});

test("exit 44 is no login; a locked keychain keeps the last known answer; a second call within 60s asks nothing", () => {
  const { folder, env, calls, answer } = rig();
  answer(44);
  expect(claude.hasLogin(folder, env)).toBe(false);
  answer(0);
  expect(claude.hasLogin(folder, env)).toBe(false);
  expect(calls().length).toBe(1);
  expireKeychain();
  expect(claude.hasLogin(folder, env)).toBe(true);
  answer(36);
  expireKeychain();
  expect(claude.hasLogin(folder, env)).toBe(true);
  expect(claudeToken(folder, env).tok).toBe(TOKEN);
  expect(calls().length).toBe(3);
});

test("unknown with nothing known before is neither logged in nor logged out, and carries only the exit code", () => {
  const { folder, env, answer } = rig();
  answer(36);
  expect(claude.hasLogin(folder, env)).toBeNull();
  expect(claudeCredentials(folder, env)).toEqual({ state: "unknown", code: 36 });
});

test("account add's done step finishes once the Keychain answers, and reads fresh when the login command ended", () => {
  const { folder, env, answer } = rig();
  answer(44);
  expect(folderCheck(claude, folder, false, env)).toMatchObject({ creds: false, exit: null });
  answer(0);
  writeFileSync(join(folder, ".ds-login-exit"), "0\n");
  expect(folderCheck(claude, folder, false, env)).toMatchObject({ creds: true, exit: 0 });
});

test("a Keychain that cannot be read once the login ended is unknown, not an earlier no", () => {
  const { folder, env, answer } = rig();
  answer(44);
  expect(folderCheck(claude, folder, false, env)).toEqual({ creds: false, login_id: null, exit: null });
  answer(36);
  writeFileSync(join(folder, ".ds-login-exit"), "0\n");
  expect(folderCheck(claude, folder, false, env)).toEqual({ creds: false, login_id: null, exit: 0, unknown: true });
});

test("a move and a relogin of a Keychain login are refused", () => {
  const { d, folder, env } = rig();
  const s = open(env.DS_STATE_ROOT);
  try {
    s.db.run("INSERT INTO accounts (agent, account, config_dir, source, login_id, orca_listed, observed_at) VALUES ('claude', 'a', ?, 'orca', 'uuid-a', 0, 1)", [folder]);
    expect(moveProblem(s, "claude", "a", false, env)).toBe("on macOS this login is in the Keychain under the folder's path: log in again in the new folder (`ds account add`)");
    expect((reloginTarget(s, "claude", "a", env) as { error: string }).error).toContain(`CLAUDE_CONFIG_DIR='${folder}' claude auth login`);
  } finally { s.close(); }
  const scratch = join(d, "scratch");
  mkdirSync(scratch);
  expect(() => swapLogin(claude, scratch, folder, false, env)).toThrow("in the Keychain");
});

test("~/.claude with a Keychain login is listed", async () => {
  const { d, env } = rig();
  mkdirSync(env.DS_STATE_ROOT, { recursive: true });
  const list = await accountList(env.DS_STATE_ROOT, env);
  expect(list!.some((l) => l.startsWith("claude\tsystem\t"))).toBe(true);
  expect(readFileSync(join(env.DS_STATE_ROOT, "account-folders.tsv"), "utf8")).toContain(`claude\t${d}/home/.claude\t-\t1`);
});

test("a locked Keychain keeps ~/.claude listed and not logged out", async () => {
  const { d, env, answer } = rig();
  answer(36);
  mkdirSync(env.DS_STATE_ROOT, { recursive: true });
  const list = await accountList(env.DS_STATE_ROOT, env);
  expect(list!.some((l) => l.startsWith("claude\tsystem\t"))).toBe(true);
  expect(readFileSync(join(env.DS_STATE_ROOT, "account-folders.tsv"), "utf8")).toContain(`claude\t${d}/home/.claude\t-\t1`);
});

test("the doctor says how each login was found, and never prints the secret", () => {
  const { folder, env, answer } = rig();
  const row = () => loginChecks([{ agent: "claude", account: "a", dir: folder }], env)[0];
  const seen = [row()];
  expect(seen[0]).toMatchObject({ status: "pass", detail: "claude/a has credentials, by Keychain" });
  for (const [rc, status, words] of [[44, "fail", "neither by file nor by Keychain"], [36, "warn", "unknown (locked)"]] as const) {
    forgetKeychain();
    answer(rc);
    seen.push(row());
    expect(seen.at(-1)).toMatchObject({ status });
    expect(seen.at(-1)!.detail).toContain(words);
  }
  writeFileSync(join(folder, ".credentials.json"), "{}");
  expect(row().detail).toBe("claude/a has credentials, by file");
  expect(JSON.stringify(seen)).not.toContain(TOKEN);
});
