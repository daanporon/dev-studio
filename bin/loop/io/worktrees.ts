// worktrees.ts — the loop makes and removes worktrees itself (orca-backend-alternatives U7), through one
// provider interface: `create`, `remove`, `list`, `prune`. A provider is one file, bin/loop/io/providers/
// <name>.ts, found by name (`provider()`), so a later provider (orca U8b) adds only its own file. `git`
// (plain `git worktree add/remove`) is the first, `treehouse` (a leased slot of its warm pool, U8) the second. Each call writes or updates the worktree's
// `worktrees` row (U5, keyed by host + path) with the provider's name; only the provider reads its own id
// (`orca_id`, `lease`). Only squads on a new backend will call it (wired up in U11); `ds worktree` wraps
// it for tests and operators.
//
// Crash safety: `create` writes the row (gone_at NULL) before the provider runs and fills it in after, so
// a crash between the two leaves a row that names the folder: the next create of the same path adopts
// what the provider already made, and the next `list` or `prune` of its repo marks it gone when the
// provider has no such worktree. A `remove` whose folder is already gone marks the row gone. Nothing here
// deletes a row (only `ds remove-project` does, into the project's archive). A provider that picks the folder itself (`pathFor` gives null: treehouse's pool slot) can
// only be recorded after it ran, so it must adopt what an interrupted create made (treehouse finds its slot
// by the lease holder); its other live rows of the same name are marked gone. The host is always `local` for now (other hosts come later, through a sideloop).
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { now as nowS, type Row, type Store } from "../core/store.ts";
import { childEnv, type Out } from "./orca.ts";

export type Spec = {
  repo: string;            // the main checkout's absolute path
  name: string;            // the worktree's name (one path segment)
  branch: string;          // the branch it holds (made from `base` when new)
  base: string;            // the ref a new branch starts from
  parent?: string | null;  // the parent worktree's path
  project?: string | null;
  squad?: string | null;
  role?: string | null;
  path?: string | null;    // where it goes; else the provider's pathFor()
  host?: string;
  fetch?: string | null;   // side-loop-host U15: a branch fetched from origin into refs/remotes/origin/ before it is made
  fresh?: boolean;         // a role's start: origin's default branch, read and fetched where the repo is (freshBase), replaces `base`
};
/** What the provider made, or found already made at the path (`adopted`). */
export type Made = { path: string; branch: string; adopted: boolean; lease?: string | null; orca_id?: string | null };
export type RemoveOpts = { force?: boolean; deleteBranch?: boolean; base?: string };
/** removed: the folder went (or was already gone); branch: what became of its branch. */
export type Gone = { removed: boolean; already: boolean; branch: "kept" | "deleted" | "none"; why?: string };
/** lease: the lease holding it, when the provider leases (a row on another lease is gone). orca_id: the
 *  provider's own id when it reports one; a live row takes it (an `orca` worktree re-linked by path). */
export type Listed = { path: string; branch: string | null; head: string | null; prunable: boolean; lease?: string | null; orca_id?: string | null };

export interface Provider {
  name: string;
  /** Where the spec's worktree goes; null when the provider picks it (then `create` gets null). */
  pathFor(spec: Spec): string | null;
  create(spec: Spec, path: string | null): Promise<Made>;
  remove(row: Row, opts: RemoveOpts): Promise<Gone>;
  list(repo: string): Promise<Listed[]>;
  prune(repo: string): Promise<Out>;
}

/** A refusal the caller can show as is (a bad name, a path that holds another branch, git's error). */
export class WorktreeError extends Error {}

/** Fetch `branch` from origin into refs/remotes/origin/<branch> (U15: a retry starts from the old branch as pushed). */
export async function fetchBranch(repo: string, branch: string): Promise<void> {
  if (!branch || branch.startsWith("-") || /[\0\s:]/.test(branch)) throw new WorktreeError(`worktrees: '${branch}' is not a branch to fetch`);
  const g = await git(["-C", repo, "fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  if (g.code === 0) return;
  // A later start of the same attempt: the branch may be gone from origin by now (its old PR closed), but the copy
  // fetched for the first start is still here, and that start's worktree already exists.
  if ((await git(["-C", repo, "rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`])).code === 0) return;
  throw new WorktreeError(`worktrees: fetching ${branch} from origin failed: ${(g.err || g.out).trim().slice(0, 300)}`);
}

/** The base a fresh start used, and why that one (recorded on its `worktree_created` event). */
export type Based = { base: string; why: string };
const BRANCH_OK = /^[A-Za-z0-9._/-]+$/;
const msEnv = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : d; };
const hasRef = async (repo: string, ref: string) => (await git(["-C", repo, "rev-parse", "--verify", "-q", `${ref}^{commit}`], 30_000)).code === 0;

async function localDefault(repo: string): Promise<string | null> {
  const sym = await git(["-C", repo, "symbolic-ref", "-q", "refs/remotes/origin/HEAD"], 30_000);
  const up = await git(["-C", repo, "rev-parse", "-q", "--symbolic-full-name", "HEAD@{upstream}"], 30_000);
  const refs = [sym.code === 0 ? sym.out.trim() : "", up.code === 0 ? up.out.trim() : "", "refs/remotes/origin/main", "refs/remotes/origin/master"];
  for (const ref of refs) if (ref.startsWith("refs/remotes/origin/") && ref !== "refs/remotes/origin/HEAD" && await hasRef(repo, ref)) return ref;
  return null;
}

/** The base of a role's new worktree in `repo`: origin's default branch, named by origin itself (`ls-remote --symref`;
 *  a local origin/HEAD can be unset or stale) and fetched into refs/remotes/origin/. The repo's checkout, its HEAD,
 *  branch and files, is never touched. Origin unreachable: the newest copy of its default branch this host has.
 *  No origin, or no copy: HEAD, as before. Never throws: a start never fails for the fetch. */
export async function freshBase(repo: string, wait: { ls?: number; fetch?: number } = {}): Promise<Based> {
  if ((await git(["-C", repo, "remote", "get-url", "origin"], 30_000)).code !== 0) return { base: "HEAD", why: "no origin: the checkout's HEAD" };
  const ls = await git(["-C", repo, "ls-remote", "--symref", "origin", "HEAD"], msEnv("DS_FRESH_LS_MS", wait.ls ?? 20_000));
  const branch = ls.code === 0 ? /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(ls.out)?.[1] ?? null : null;
  let why = ls.code !== 0 ? `origin unreachable (${lastLine(ls)})` : "origin named no default branch";
  if (branch && BRANCH_OK.test(branch) && !branch.startsWith("-") && !branch.includes("..")) {
    const ref = `refs/remotes/origin/${branch}`;
    const f = await git(["-C", repo, "fetch", "-q", "--no-tags", "origin", `+refs/heads/${branch}:${ref}`], msEnv("DS_FRESH_FETCH_MS", wait.fetch ?? 90_000));
    if (f.code === 0) return { base: ref, why: `origin's ${branch}, fetched` };
    if (await hasRef(repo, ref)) return { base: ref, why: `fetching origin's ${branch} failed (${lastLine(f)}): this host's copy` };
    why = `fetching origin's ${branch} failed (${lastLine(f)})`;
  }
  const have = await localDefault(repo);
  return have ? { base: have, why: `${why}: this host's copy, ${have.slice(5)}` } : { base: "HEAD", why: `${why}, and this host has no copy of its default branch: the checkout's HEAD` };
}

/** The spec a start makes: a fresh one gets its base from freshBase (`based`), any other keeps its own. */
export async function resolveSpec(spec: Spec): Promise<{ spec: Spec; based: Based | null }> {
  if (!spec.fresh) return { spec, based: null };
  const based = await freshBase(spec.repo);
  return { spec: { ...spec, base: based.base }, based };
}

/** After a fresh start made a worktree anew (not adopted): fast-forward it to the fetched base, so a kept branch with
 *  no commits of its own, or a pooled slot cut from an old local branch, starts at the base too. A refusal (its own
 *  commits, a conflict) leaves it as made. The repo's hooks do not run: a post-merge hook often installs packages. */
export async function catchUp(path: string, based: Based | null): Promise<void> {
  if (!based || based.base === "HEAD") return;
  await git(["-C", path, "-c", "core.hooksPath=/dev/null", "merge", "--ff-only", "-q", based.base], 120_000);
}

const HOST = "local";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A path as git lists it: the real path of its nearest existing folder, the rest joined on. A worktree
 *  root reached through a symlink would otherwise key the row by a path git never prints. */
export function canon(path: string): string {
  const abs = resolve(path);
  let head = abs;
  const rest: string[] = [];
  while (!existsSync(head) && dirname(head) !== head) { rest.unshift(basename(head)); head = dirname(head); }
  try { return join(realpathSync(head), ...rest); } catch { return abs; }
}

/** The provider called `name` (bin/loop/io/providers/<name>.ts). */
export async function provider(name: string): Promise<Provider> {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new WorktreeError(`worktrees: '${name}' is not a provider name`);
  const file = resolve(import.meta.dir, "providers", `${name}.ts`);
  if (!existsSync(file)) throw new WorktreeError(`worktrees: no provider '${name}' (no ${file})`);
  const mod = await import(file) as { default?: Provider };
  if (!mod.default || mod.default.name !== name) throw new WorktreeError(`worktrees: ${file} exports no provider '${name}'`);
  return mod.default;
}

// git without the caller's repo variables (a hook or a test can set them): every call names its repo.
const GIT_REPO_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_PREFIX"];
export async function git(args: string[], timeoutMs = 120_000): Promise<Out> {
  const env = childEnv();
  for (const k of GIT_REPO_VARS) delete env[k];
  env.GIT_TERMINAL_PROMPT = "0";
  try {
    const p = Bun.spawn(["git", ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out, err };
  } catch (e) { return { code: -1, out: "", err: (e as Error)?.message ?? String(e) }; }
}
/** The last non-empty line of a failed call, for a refusal. */
export const lastLine = (o: Out): string => (o.err + "\n" + o.out).split("\n").map((l) => l.trim()).filter(Boolean).at(-1)?.slice(0, 300) ?? `exit ${o.code}`;

const rowAt = (s: Store, path: string, host = HOST): Row | null => s.get("worktrees", { host, path });
/** The `worktrees` row at `path` on this host, live or gone. */
export const worktreeAt = (s: Store, path: string): Row | null => rowAt(s, canon(path));
const ctx = (r: { project?: unknown; squad?: unknown }) => ({ project: r.project == null ? undefined : String(r.project), squad: r.squad == null ? undefined : String(r.squad) });

function check(spec: Spec): void {
  if ((spec.host ?? HOST) !== HOST) throw new WorktreeError(`worktrees: only host '${HOST}' is supported, not '${spec.host}'`);
  if (!isAbsolute(spec.repo)) throw new WorktreeError(`worktrees: the repo is an absolute path, not '${spec.repo}'`);
  if (!NAME.test(spec.name)) throw new WorktreeError(`worktrees: '${spec.name}' is not a worktree name (letters, digits, . _ -)`);
  if (!spec.branch || spec.branch.startsWith("-")) throw new WorktreeError("worktrees: a branch is required");
  if (!spec.base || spec.base.startsWith("-")) throw new WorktreeError("worktrees: a base ref is required");
  if (spec.path && !isAbsolute(spec.path)) throw new WorktreeError(`worktrees: the path is absolute, not '${spec.path}'`);
  if (spec.parent && !isAbsolute(spec.parent)) throw new WorktreeError(`worktrees: the parent is a path, not '${spec.parent}'`);
}

/** Make a worktree through `providerName` and record it; the same spec again returns the row (adopted). */
export async function createWorktree(s: Store, providerName: string, spec: Spec, at = nowS()): Promise<{ row: Row; adopted: boolean }> {
  check(spec);
  const p = await provider(providerName);
  const repo = canon(spec.repo);
  spec = { ...spec, repo };
  if (spec.fetch) await fetchBranch(repo, spec.fetch);
  const fixed = p.pathFor(spec);
  const path = fixed == null ? null : canon(spec.path || fixed);
  const standing = path != null && liveRow(rowAt(s, path)) != null && existsSync(path);
  let based: Based | null = null;
  if (!standing) ({ spec, based } = await resolveSpec(spec));
  if (path == null) return createPicked(s, p, spec, at, based);
  const had = rowAt(s, path);
  if (had && had.gone_at == null) {
    if (had.provider !== p.name) throw new WorktreeError(`worktrees: ${path} is recorded for provider '${had.provider}', not '${p.name}'`);
    if (had.branch && had.branch !== spec.branch) throw new WorktreeError(`worktrees: ${path} is recorded on branch '${had.branch}', not '${spec.branch}'`);
  }
  // The intent: the row names the folder before the provider makes it (see the header).
  const live = liveRow(had);
  const fields = fieldsFor(spec, p, live);
  s.upsert("worktrees", { host: HOST, path }, { ...fields, created_at: live ? live.created_at : at });
  let made: Made;
  try { made = await p.create(spec, path); } catch (e) {
    // Nothing was made: the row goes back to gone (a fresh one was never a worktree), with the why.
    if (!had || had.gone_at != null) {
      s.fact("worktree_gone", [{ table: "worktrees", key: { host: HOST, path }, set: { gone_at: at } }],
        { ...ctx(fields), payload: { path, provider: p.name, why: `create failed: ${(e as Error).message.slice(0, 200)}` } });
    }
    throw e;
  }
  if (!made.adopted) await catchUp(path, based);
  return recordMade(s, p, path, fields, live, made, at, based);
}

const liveRow = (r: Row | null): Row | null => (r && r.gone_at == null ? r : null);
/** The base a fresh start of a new worktree used, for its `worktree_created` event (none on an adopt). */
export const basedFields = (made: { adopted: boolean }, based: Based | null) => (based && !made.adopted ? { base: based.base, base_why: based.why } : {});

// The row's fields for a spec; a field the spec leaves out keeps what the live row already records.
function fieldsFor(spec: Spec, p: Provider, live: Row | null) {
  const keep = (v: string | null | undefined, k: string) => v ?? (live ? (live[k] as string | null) ?? null : null);
  return { project: keep(spec.project, "project"), name: spec.name, parent_path: keep(spec.parent, "parent_path"), branch: spec.branch,
    squad: keep(spec.squad, "squad"), role: keep(spec.role, "role"), provider: p.name, repo: spec.repo, gone_at: null };
}

// What the provider made, on the row at `path` (one `worktree_created` unless an adopt changed nothing).
function recordMade(s: Store, p: Provider, path: string, fields: ReturnType<typeof fieldsFor>, live: Row | null, made: Made, at: number, based: Based | null): { row: Row; adopted: boolean } {
  const set = { ...fields, branch: made.branch, lease: made.lease ?? null, orca_id: made.orca_id ?? null };
  const changed = !live || !made.adopted || Object.entries(set).some(([k, v]) => (live[k] ?? null) !== v);
  if (changed) {
    s.fact("worktree_created", [{ table: "worktrees", key: { host: HOST, path }, set: live ? set : { ...set, created_at: at } }],
      { ...ctx(fields), payload: { path, provider: p.name, branch: made.branch, adopted: made.adopted, ...(fields.parent_path ? { parent: fields.parent_path } : {}), ...basedFields(made, based) } });
  }
  return { row: rowAt(s, path) as Row, adopted: made.adopted };
}

// A provider that picks the folder (see the header): it runs first, and the row is written at the path it
// gave. A live row of the same name and repo on another branch is refused before it runs.
async function createPicked(s: Store, p: Provider, spec: Spec, at: number, based: Based | null): Promise<{ row: Row; adopted: boolean }> {
  const same = s.db.query("SELECT * FROM worktrees WHERE host = ? AND provider = ? AND repo = ? AND name = ? AND gone_at IS NULL ORDER BY created_at DESC")
    .all(HOST, p.name, spec.repo, spec.name) as Row[];
  const other = same.find((r) => r.branch && r.branch !== spec.branch);
  if (other) throw new WorktreeError(`worktrees: '${spec.name}' is recorded at ${other.path} on branch '${other.branch}', not '${spec.branch}'`);
  const made = await p.create(spec, null);
  const path = canon(made.path);
  if (!made.adopted) await catchUp(path, based);
  let live = liveRow(rowAt(s, path));
  if (live && live.provider !== p.name) throw new WorktreeError(`worktrees: ${p.name} gave ${path}, which is recorded for provider '${live.provider}'`);
  // A reused folder whose row still names another worktree (a lease returned outside the loop, no list
  // since): that one is gone, and this create starts a row of its own.
  if (live && (live.name !== spec.name || (made.lease != null && live.lease != null && live.lease !== made.lease))) {
    s.fact("worktree_gone", [{ table: "worktrees", key: { host: HOST, path }, set: { gone_at: at } }],
      { ...ctx(live), payload: { path, provider: p.name, why: `'${spec.name}' now holds it` } });
    live = null;
  }
  for (const r of same) {
    if (r.path === path) continue;
    s.fact("worktree_gone", [{ table: "worktrees", key: { host: HOST, path: r.path }, set: { gone_at: at } }],
      { ...ctx(r), payload: { path: String(r.path), provider: p.name, why: `'${spec.name}' is now at ${path}` } });
  }
  return recordMade(s, p, path, fieldsFor(spec, p, live), live, made, at, based);
}

/** Remove the worktree at `path` through the provider that made it; its branch is kept unless
 *  opts.deleteBranch and the provider finds it merged into opts.base. A refusal leaves the row live. */
export async function removeWorktree(s: Store, path: string, opts: RemoveOpts = {}, at = nowS()): Promise<{ row: Row; gone: Gone }> {
  const abs = canon(path);
  const r = rowAt(s, abs);
  if (!r) throw new WorktreeError(`worktrees: no worktree recorded at ${abs}`);
  if (r.gone_at != null) return { row: r, gone: { removed: true, already: true, branch: "none", why: "already recorded gone" } };
  const p = await provider(String(r.provider));
  const gone = await p.remove(r, opts);
  if (!gone.removed) throw new WorktreeError(`worktrees: ${abs} not removed: ${gone.why ?? "refused"}`);
  s.fact("worktree_removed", [{ table: "worktrees", key: { host: HOST, path: abs }, set: { gone_at: at } }],
    { ...ctx(r), payload: { path: abs, provider: p.name, branch: gone.branch, already: gone.already, ...(gone.why ? { why: gone.why } : {}) } });
  return { row: rowAt(s, abs) as Row, gone };
}

export type ListOpts = { project?: string; provider?: string; repo?: string; all?: boolean };

// Check the live rows of each (provider, repo) against the provider's own list: a row whose worktree the
// provider no longer has is marked gone (a crash after `git worktree remove`, a folder removed by hand, a
// create that died before git ran), and a branch or provider id the provider reports differently is updated. Returns the
// paths it marked gone.
async function reconcile(s: Store, o: ListOpts, at: number): Promise<string[]> {
  const where = ["host = ?", "gone_at IS NULL", "repo IS NOT NULL"], args: string[] = [HOST];
  if (o.provider) { where.push("provider = ?"); args.push(o.provider); }
  if (o.repo) { where.push("repo = ?"); args.push(canon(o.repo)); }
  if (o.project) { where.push("project = ?"); args.push(o.project); }
  const rows = s.db.query(`SELECT * FROM worktrees WHERE ${where.join(" AND ")}`).all(...args) as Row[];
  const groups = new Map<string, Row[]>();
  for (const r of rows) { const k = `${r.provider}\0${r.repo}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
  const marked: string[] = [];
  for (const [k, rs] of groups) {
    const [name, repo] = k.split("\0");
    const p = await provider(name);
    if (!existsSync(repo)) continue;   // the repo itself is gone or not mounted: change nothing
    let listed: Listed[];
    try { listed = await p.list(repo); } catch { continue; }
    const by = new Map(listed.map((l) => [l.path, l]));
    for (const r of rs) {
      const l = by.get(String(r.path));
      const moved = l && l.lease !== undefined && r.lease != null && l.lease !== r.lease;
      if (l && !l.prunable && !moved && existsSync(String(r.path))) {
        const set: Record<string, string> = {};
        if (l.branch && l.branch !== r.branch) set.branch = l.branch;
        if (l.orca_id && l.orca_id !== r.orca_id) set.orca_id = l.orca_id;
        if (Object.keys(set).length) s.upsert("worktrees", { host: HOST, path: r.path }, set);
        continue;
      }
      s.fact("worktree_gone", [{ table: "worktrees", key: { host: HOST, path: r.path }, set: { gone_at: at } }],
        { ...ctx(r), payload: { path: String(r.path), provider: name, why: moved ? `lease ${r.lease} no longer holds it` : l ? "folder gone" : `not a ${name} worktree of ${repo}` } });
      marked.push(String(r.path));
    }
  }
  return marked;
}

/** The recorded worktrees (live ones unless opts.all), after checking every live row the providers own. */
export async function listWorktrees(s: Store, o: ListOpts = {}, at = nowS()): Promise<{ rows: Row[]; marked: string[] }> {
  const marked = await reconcile(s, o, at);
  const where = ["host = ?"], args: string[] = [HOST];
  if (!o.all) where.push("gone_at IS NULL");
  if (o.provider) { where.push("provider = ?"); args.push(o.provider); }
  if (o.repo) { where.push("repo = ?"); args.push(canon(o.repo)); }
  if (o.project) { where.push("project = ?"); args.push(o.project); }
  const rows = s.db.query(`SELECT * FROM worktrees WHERE ${where.join(" AND ")} ORDER BY project, path`).all(...args) as Row[];
  return { rows, marked };
}

/** Let each provider forget worktrees whose folders are gone (`git worktree prune`), then check the rows. */
export async function pruneWorktrees(s: Store, o: ListOpts = {}, at = nowS()): Promise<{ marked: string[]; pruned: string[] }> {
  const where = ["host = ?", "repo IS NOT NULL"], args: string[] = [HOST];
  if (o.provider) { where.push("provider = ?"); args.push(o.provider); }
  if (o.repo) { where.push("repo = ?"); args.push(canon(o.repo)); }
  if (o.project) { where.push("project = ?"); args.push(o.project); }
  const pairs = s.db.query(`SELECT DISTINCT provider, repo FROM worktrees WHERE ${where.join(" AND ")}`).all(...args) as Row[];
  if (o.repo && o.provider && !pairs.length) pairs.push({ provider: o.provider, repo: canon(o.repo) });
  const pruned: string[] = [];
  for (const pr of pairs) {
    if (!existsSync(String(pr.repo))) continue;
    const out = await (await provider(String(pr.provider))).prune(String(pr.repo));
    if (out.code === 0) pruned.push(String(pr.repo));
  }
  return { marked: await reconcile(s, o, at), pruned };
}

/** One line per row for `ds worktree list`. */
export function worktreeLine(r: Row): string {
  const who = r.squad ? `${r.squad}/${r.role ?? "-"}` : "-";
  return `${r.gone_at == null ? "live" : "gone"}  ${r.provider}  ${r.project ?? "-"}  ${who}  ${r.branch ?? "-"}  ${r.path}${r.parent_path ? `  (parent ${r.parent_path})` : ""}`;
}
