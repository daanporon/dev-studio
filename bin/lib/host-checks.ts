// host-checks.ts — what would make work fail on this host, one `Check` per question (ds-doctor U1). `ds join`
// calls `toolsCheck` and `githubCheck` before it installs anything; the doctor fulfillers (U2, U3) call
// `runChecks` inside the loop's own process, so every check sees the loop's env and PATH, never a shell's.
// Each check is a function over an injectable Run (a command with a timeout), so tests feed fixtures.
// Nothing here changes a setting or starts work: a check only reads.
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Store } from "../loop/core/store.ts";
import { disks as readDisks } from "../loop/observers/machine.ts";
import { limitInt, sideAllowed } from "../loop/settings/limits.ts";
import { accountsRoot } from "./account-dirs.ts";
import { findKind, KINDS } from "./account-kinds/index.ts";
import { folderCheck } from "./account-folder.ts";
import { onMac } from "./account-kinds/claude.ts";
import { HERDR_VERSION, herdrBin } from "../backend/herdr-bin.ts";
import { herdrPlace, herdrStray } from "../backend/herdr.ts";
import { SERVER_BACKENDS, serverSeen, serverStop } from "../backend/project-servers.ts";
import { desktopSession, LIST_KEYCHAINS, outsideFix, outsideText, seenIn } from "./mac-session.ts";
import { backendChecks, row, toolsCheck, type Check, type Status } from "./tool-checks.ts";
import { needsOrca } from "../backend/registry.ts";
import { studioBackend } from "../loop/squad/studio.ts";

export { backendChecks, toolsCheck };
export type { Check, Status };

export type RunOut = { rc: number | null; out: string; err: string };
/** A command with a timeout; rc null = did not start or timed out. */
export type Run = (cmd: string[], o?: { timeoutMs?: number; env?: Record<string, string | undefined>; cwd?: string }) => Promise<RunOut>;

export const CMD_TIMEOUT_MS = 10_000;

export const bunRun: Run = async (cmd, o = {}) => {
  try {
    // Its own process group, so a timeout can end the command and everything it started (git-remote-*, ssh).
    const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: o.env ?? process.env, cwd: o.cwd, detached: true });
    const killTree = () => {
      try { process.kill(-p.pid, "SIGKILL"); } catch { /* group gone */ }
      try { p.kill("SIGKILL"); } catch { /* gone */ }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((res) => { timer = setTimeout(() => { killTree(); res(null); }, o.timeoutMs ?? CMD_TIMEOUT_MS); });
    const done = (async () => {
      const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      const rc = await p.exited;
      return { rc: p.signalCode ? null : rc, out, err };
    })();
    const r = await Promise.race([done, late]);
    clearTimeout(timer);
    if (r === null) { done.catch(() => {}); return { rc: null, out: "", err: "" }; }
    return r;
  } catch { return { rc: null, out: "", err: "" }; }
};

export type Deps = {
  run: Run;
  which: (bin: string) => boolean;
  env: Record<string, string | undefined>;
  herdr: () => string | null;
  disks: (paths: string[]) => { path: string; total_kb: number; free_kb: number }[];
};

export function defaultDeps(env: Record<string, string | undefined> = process.env): Deps {
  return {
    run: bunRun,
    which: (b) => Bun.which(b, { PATH: env.PATH ?? "" }) !== null,
    env,
    herdr: () => herdrBin({ env }),
    disks: readDisks,
  };
}


export const KEYRING_FIX = "run `gh auth login --insecure-storage`";

/** `gh` present and logged in; a github.com token in the keyring fails (the loop, run from cron or a service, cannot
 *  read it), unless `keyring` says the loop and every terminal server see it (`keychainChecks`, a Mac only). */
export async function githubCheck(d: Deps, loop = "loop", keyring = false): Promise<Check> {
  if (!d.which("gh")) return row("github login", "fail", "gh is not installed", "install it (https://cli.github.com/) and run `gh auth login`");
  const st = await d.run(["gh", "auth", "status"], { env: d.env });
  if (st.rc !== 0) return row("github login", "fail", "gh is not logged in", "run `gh auth login` (and `gh auth setup-git` for https remotes)");
  if (!keyring && /\(keyring\)/.test(`${st.out}\n${st.err}`)) return row("github login", "fail", `gh keeps its token in the system keyring, which the ${loop} (run from cron or a service) cannot read`, KEYRING_FIX);
  return row("github login", "pass", "gh is logged in");
}

/** `git ls-remote <repo> HEAD` per repo: a read the loop must be able to do, never a prompt. */
export async function repoChecks(d: Deps, repos: string[]): Promise<Check[]> {
  if (!repos.length) return [row("repo access", "pass", "no project repo to read here (a side host reads the repos main names)")];
  if (!d.which("git")) return [row("repo access", "fail", "git is not on PATH", "install git")];
  const env = { ...d.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: d.env.GIT_SSH_COMMAND || "ssh -oBatchMode=yes" };
  const dir = mkdtempSync(join(tmpdir(), "ds-doctor-"));
  try {
    return await Promise.all(repos.map(async (repo) => {
      const r = await d.run(["git", "ls-remote", repo, "HEAD"], { env, cwd: dir });
      if (r.rc === 0) return row("repo access", "pass", `can read ${repo}`);
      const why = r.rc === null ? `no answer in ${Math.round(CMD_TIMEOUT_MS / 1000)}s` : r.err.trim().split("\n").filter(Boolean).slice(0, 2).join("; ") || `exit ${r.rc}`;
      return row("repo access", "fail", `cannot read ${repo}: ${why}`, "give this host read access (an ssh key, or `gh auth login` and `gh auth setup-git`)");
    }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export type Login = { agent: string; account: string; dir: string };

/** Each enabled account's login folder exists and holds a login; the agent itself is never called. */
export function loginChecks(logins: Login[], env: Record<string, string | undefined> = process.env): Check[] {
  if (!logins.length) return [row("agent logins", "pass", "no agent account here yet: this host runs no agent until one is added")];
  return logins.map((l) => {
    const kind = findKind(l.agent), name = `${l.agent}/${l.account}`;
    if (!kind) return row("agent logins", "warn", `${name}: unknown agent kind`, "");
    const fix = `log in as ${name} (ds account login, or ${kind.login ? "the agent's own login command" : "copy the login folder here"})`;
    let isDir = false;
    try { isDir = statSync(l.dir).isDirectory(); } catch { /* absent */ }
    if (!isDir) return row("agent logins", "fail", `${name}: login folder ${l.dir} does not exist`, fix);
    // On macOS the row says where the login was found: the check runs in the loop's own process, as its reads do.
    const kc = kind.keychain?.(l.dir, env);
    if (kc?.state === "unknown") return row("agent logins", "warn", `${name}: unknown (locked): the Keychain could not be read (security exit ${kc.code ?? "none"})`, "unlock the login keychain (log in to the Mac once after a reboot)");
    if (kc?.state === "yes") return row("agent logins", "pass", `${name} has credentials, by Keychain`);
    if (kc) return row("agent logins", "fail", `${name}: no login for ${l.dir}, neither by file nor by Keychain`, fix);
    const mac = kind.keychain && onMac(env);
    return folderCheck(kind, l.dir, false, env).creds
      ? row("agent logins", "pass", `${name} has credentials${mac ? ", by file" : ""}`)
      : row("agent logins", "fail", `${name}: ${l.dir} holds no credentials (${kind.credentialsFile})`, fix);
  });
}

/** Free space on each given path against the limit (a share of the disk, default 20). */
export function diskChecks(d: Deps, paths: string[], limitPct: number): Check[] {
  const list = d.disks(paths.filter((p) => existsSync(p))).filter((x) => x.total_kb > 0);
  if (!list.length) return [row("disk", "warn", "no disk could be read", "")];
  return list.map((x) => {
    const pct = (x.free_kb / x.total_kb) * 100, txt = `${pct.toFixed(0)}% free on ${x.path}`;
    return limitPct > 0 && pct < limitPct
      ? row("disk", "fail", `${txt}, below ${limitPct}%`, "free space: remove old worktrees and clones, or clear caches (a new Builder needs room)")
      : row("disk", "pass", txt);
  });
}

const gitGlobal = async (d: Deps, key: string): Promise<string> => {
  const r = await d.run(["git", "config", "--global", "--get", key], { env: d.env });
  return r.rc === 0 ? r.out.trim() : "";
};

/** Main's own global `user.email`, for the doctor host job (a side host compares its own with it); "" when unset. */
export const mainGitEmail = (d: Deps = defaultDeps()): Promise<string> => gitGlobal(d, "user.email");

export const IDENTITY_FIX = "git config --global user.name \"<name>\" and git config --global user.email \"<email>\"";

/** The host's global git `user.name` and `user.email` are set (fail when not); on a side host a differing email warns (`mainEmail` is main's). */
export async function gitIdentityCheck(d: Deps, mainEmail = ""): Promise<Check> {
  const [name, email] = await Promise.all([gitGlobal(d, "user.name"), gitGlobal(d, "user.email")]);
  const unset = [!name && "user.name", !email && "user.email"].filter(Boolean).join(" and ");
  if (unset) return row("git identity", "fail", `git ${unset} not set for this host`, IDENTITY_FIX);
  if (mainEmail && email.toLowerCase() !== mainEmail.toLowerCase()) {
    return row("git identity", "warn", `user.email is ${email} here, main commits as ${mainEmail}`, `git config --global user.email "${mainEmail}"`);
  }
  return row("git identity", "pass", `${name} <${email}>`);
}

export const SIGNING_FIX = "unlock the signing agent and lengthen its auto-lock while agents run, or set `commit.gpgsign false` on this host";

/** With `commit.gpgsign` on, sign a throwaway commit in a temp repo with no terminal; a failure (a locked signing agent) warns with git's last line. */
export async function gitSigningCheck(d: Deps): Promise<Check> {
  if ((await gitGlobal(d, "commit.gpgsign")).toLowerCase() !== "true") return row("git signing", "pass", "commit signing is off here");
  const dir = mkdtempSync(join(tmpdir(), "ds-doctor-sign-"));
  try {
    const env = { ...d.env, GIT_TERMINAL_PROMPT: "0" };
    const git = (...a: string[]) => d.run(["git", "-C", dir, ...a], { env });
    const init = await git("init", "-q");
    const tree = init.rc === 0 ? await git("write-tree") : init;
    const t = tree.out.trim();
    const c = tree.rc === 0 ? await git("-c", "user.name=ds-doctor", "-c", "user.email=ds-doctor@localhost", "-c", "commit.gpgsign=true", "commit-tree", "-S", "-m", "ds doctor", t) : tree;
    if (c.rc === 0) return row("git signing", "pass", "a signed commit works without a terminal");
    const last = `${c.err}\n${c.out}`.split("\n").map((l) => l.trim()).filter(Boolean).pop();
    return row("git signing", "warn", `signing a commit failed: ${last ?? (c.rc === null ? "no answer in time" : `git exited ${c.rc}`)}`, SIGNING_FIX);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** A project's own herdr server of another release stays until stopped: the loop reuses any server that answers.
 *  Asked of every project, since a squad can run on herdr under a Studio that does not. */
export async function herdrServerChecks(d: Deps, root: string, labels: string[]): Promise<Check[]> {
  const rows = await Promise.all(labels.map(async (label) => {
    const { socket } = herdrPlace(root, label), s = await herdrStray(socket);
    return s && row("backend", "fail", `herdr server ${s.version} (protocol ${String(s.protocol)}) of ${label} on ${socket} is not dev-studio's ${HERDR_VERSION}: every call to it is refused`,
      `run \`ds up ${label}\` (it stops that server), or stop it: HERDR_SOCKET_PATH='${socket}' '${d.herdr() ?? "herdr"}' server stop`);
  }));
  return rows.filter((r): r is Check => r !== null);
}

/** On a Mac: the loop (this process) and each running terminal server see the login keychain. `all` is true when every
 *  one of them says yes; one that does not know (a server started before the record existed) is no fail and no yes. */
export async function keychainChecks(d: Deps, root: string, labels: string[], side = false): Promise<{ all: boolean; rows: Check[] }> {
  if (!onMac(d.env)) return { all: false, rows: [] };
  const tmuxUp = async (socket: string) => d.which("tmux") && (await d.run(["tmux", "-L", socket, "list-sessions"], { env: d.env })).rc === 0;
  const [asked, servers] = await Promise.all([d.run(LIST_KEYCHAINS, { env: d.env }),
    Promise.all(labels.flatMap((label) => SERVER_BACKENDS.map(async (backend) => ({ label, backend, seen: await serverSeen(root, label, backend, tmuxUp) }))))]);
  const loop = seenIn(asked.rc, asked.out), running = servers.filter((s) => s.seen !== null);
  const rows: Check[] = [];
  let desktop: boolean | undefined; // asked only once a row fails
  const fail = (who: string, project: string | undefined, stops: string[]) => rows.push(row("login keychain", "fail", outsideText(who), outsideFix({ stops, project, desktop: (desktop ??= desktopSession(d.env)) })));
  for (const label of new Set(running.filter((s) => s.seen === "no").map((s) => s.label))) {
    const bad = running.filter((s) => s.label === label && s.seen === "no");
    fail(`the agents of ${label} run (${bad.map((s) => s.backend).join(" and ")})`, side ? undefined : label, bad.map((s) => serverStop(root, label, s.backend, d.herdr())));
  }
  if (loop === "no") fail("the loop runs", undefined, []);
  const all = loop === "yes" && running.every((s) => s.seen === "yes");
  if (all) rows.push(row("login keychain", "pass", `the loop${running.length ? " and its terminal servers" : ""} can reach the login keychain`));
  return { all, rows };
}

/** One host's run is capped here, below the CLI's 60 s wait, so the answer is always written before the CLI gives up. */
export const HOST_CAP_MS = 40_000;
/** The projects with a loop folder under a state root. */
function stateLabels(root: string): string[] {
  try { return readdirSync(root).filter((n) => !n.startsWith(".") && existsSync(join(root, n, "loop"))); } catch { return []; }
}
/** The repo URLs of the projects main runs: what main asks a side host to read. A project with `side_hosts off` is left out. */
export function mainRepos(store: Store): string[] {
  const rows = store.db.query("SELECT label, owner, name FROM projects").all() as { label: string; owner: string | null; name: string | null }[];
  return [...new Set(rows.filter((p) => p.owner && p.name && sideAllowed(store, p.label)).map((p) => `https://github.com/${p.owner}/${p.name}.git`))];
}
export type Opts = { side: boolean; deps?: Deps; repos?: string[]; roots?: string[]; capMs?: number; mainEmail?: string };

// A check that has not answered by the cap shows as one failed line, not as a hole in the answer.
function capped(name: string, ms: number, p: Promise<Check[]>): Promise<Check[]> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Check[]>((res) => { t = setTimeout(() => res([row(name, "fail", `no answer in ${Math.round(ms / 1000)}s`, "run it again; a check that hangs points at a stuck command on this host")]), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

/** Every check for this host, run in the caller's process (the loop's). The host's checks run in parallel. */
export async function runChecks(store: Store, o: Opts): Promise<Check[]> {
  const d = o.deps ?? defaultDeps();
  const accts = store.db.query("SELECT f.agent, f.account, f.dir FROM account_folders f JOIN accounts a ON a.agent = f.agent AND a.account = f.account WHERE f.host = 'local' AND f.dir IS NOT NULL AND COALESCE(a.state, 'active') = 'active'").all() as { agent: string; account: string; dir: string }[];
  const projects = store.db.query("SELECT label, owner, name, doc FROM projects").all() as { label: string; owner: string | null; name: string | null; doc: string | null }[];
  // One check per repo: two projects on the same owner/name share a URL.
  // A side host's own loop.db can hold projects of an earlier join: it checks the repos main names (or none), never those.
  const repos = o.repos ?? (o.side ? [] : [...new Set(projects.filter((p) => p.owner && p.name).map((p) => `https://github.com/${p.owner}/${p.name}.git`))]);
  const agents = [...new Set(accts.map((a) => a.agent))].filter((a) => KINDS.some((k) => k.agent === a));
  // Main checks what its projects run on (orca-lite needs the same Orca); with no project, Orca only when it is here.
  const used = [...new Set(projects.map((p) => studioBackend(p)).map((b) => (needsOrca(b) ? "orca" : b)))];
  const backends = o.side ? (d.which("tmux") || !d.herdr() ? ["tmux"] : ["herdr"])
    : projects.length ? used : d.which("orca") ? ["orca"] : [];
  // disk_card_free_pct is a [host] key: this host's value (env, `ds host set`, default) holds with no project, and the strictest wins with some (a higher free percentage is stricter).
  const limit = Math.max(limitInt(store, "", "disk_card_free_pct", 20), ...projects.map((p) => limitInt(store, p.label, "disk_card_free_pct", 20)));
  const roots = o.roots ?? [process.env.DS_STATE_ROOT ?? "/", accountsRoot(d.env)];
  const cap = o.capMs ?? HOST_CAP_MS;
  // A side host's servers carry main's labels, which its own projects table need not hold: it reads the state folders.
  const labels = o.side ? stateLabels(store.root) : projects.map((p) => p.label);
  const keychain = keychainChecks(d, store.root, labels, o.side);
  const parts = await Promise.all([
    capped("tools", cap, Promise.resolve().then(() => toolsCheck(d, { side: o.side, agents }))),
    capped("github login", cap, keychain.then(({ all }) => githubCheck(d, "loop", all)).then((c) => [c])),
    capped("login keychain", cap, keychain.then(({ rows }) => rows)),
    capped("repo access", cap, repoChecks(d, repos)),
    capped("agent logins", cap, Promise.resolve().then(() => loginChecks(accts, d.env))),
    capped("backend", cap, backends.length ? backendChecks(d, backends) : Promise.resolve([])),
    capped("herdr server", cap, herdrServerChecks(d, store.root, projects.map((p) => p.label))),
    capped("git identity", cap, gitIdentityCheck(d, o.side ? o.mainEmail : "").then((c) => [c])),
    capped("git signing", cap, gitSigningCheck(d).then((c) => [c])),
    capped("disk", cap, Promise.resolve().then(() => diskChecks(d, ["/", ...roots], limit))),
  ]);
  return parts.flat();
}

// ---------------------------------------------------------------- side hosts (ds-doctor U3)

export type LinkSeen = { state: string; why?: string; at?: number; main?: string } | null;

/** Run on the side host: its link to main (`<root>/link/status.json`, bin/link/side.ts). A fail names since when and why. */
export function linkCheck(st: LinkSeen, now = Math.floor(Date.now() / 1000)): Check {
  if (st?.state === "up") return row("link", "pass", "up to main");
  const since = st?.at ? ` since ${new Date(st.at * 1000).toISOString().slice(0, 16).replace("T", " ")}Z (${Math.max(0, now - st.at)}s ago)` : "";
  const why = st?.why ? `: ${st.why}` : "";
  if (!st) return row("link", "fail", "no link status here: the side loop has not run", "the side loop writes it when it dials main: run ds doctor again in a minute; if it stays, ds join <main> on this host again");
  // This check runs inside the side loop, so the loop is running: the cause is main or the way to it.
  const fix = st.state === "refused"
    ? `main refused this host${st.why ? ` (${st.why})` : ""}: fix it on main (for example ds host accept <name> there)`
    : `main${st.main ? ` at ${st.main}` : ""} does not answer: check main's loop and that link_listen is on, and the network between them`;
  return row("link", "fail", `${st.state}${since}${why}`, fix);
}

/** Seen from main: the side host's commit against main's. A warn, never a fail. */
export function versionCheck(hostRev: string, mainRev: string): Check {
  if (!hostRev || !mainRev) return row("version", "pass", `commit ${hostRev || "unknown"}`);
  return mainRev.startsWith(hostRev) || hostRev.startsWith(mainRev) ? row("version", "pass", `commit ${hostRev}`)
    : row("version", "warn", `commit ${hostRev}, main is on ${mainRev}`, "ds update on main reaches it");
}

/** What a side host answers to the `doctor` job: its own checks plus its link, run in the side loop. */
export async function sideChecks(store: Store, st: LinkSeen, o: Omit<Opts, "side"> = {}): Promise<Check[]> {
  return [...await runChecks(store, { ...o, side: true }), linkCheck(st)];
}
