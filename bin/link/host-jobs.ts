// host-jobs.ts — side-loop-host U5 (issue #127): the git and folder jobs main asks a named host to run. Each job is
// one checked request and one checked answer on the `host-jobs` channel (channels/host-jobs.ts, answered on the side):
//   clone            {project, url, dest?}          → {path, cloned}     clone a project (an existing clone of the same
//                                                                          origin is adopted; dest defaults to
//                                                                          <DS_SIDE_CLONE_ROOT, else ~/dev-studio-repos>/<project>)
//   worktree.add     {provider, spec}               → Made + {repo}      the provider's `create` (io/worktrees.ts)
//   worktree.remove  {provider, path, repo, branch, opts} → Gone         the provider's `remove`
//   probe            {path, timeout_ms, secured?, skip_agent_dirs?} → Out                the remove-safety probe (io/wt-probe.ts)
//   rescue           {path, project, squad, label}  → {listed, capped, files, kept_dest, kept}
//                                                                         the rescue plan (io/rescue.ts); files up to the
//                                                                          upload cap travel as base64, the rest are copied
//                                                                          into the side host's own rescue folder
//   ref.read         {path, ref}                    → Out + {missing}    `git rev-parse <ref>`
//   ref.set          {path, ref, sha, no_deref?}    → Out                `git update-ref [--no-deref] <ref> <sha>`
//   push             {path, branch, remote?}        → Out                `git push <remote> refs/heads/<b>:refs/heads/<b>`, never forced
//   launch.write     {project, member, gen, line}   → {text}             a member's launch file under this host's state root
//                                                                          (squad/launch-file.ts, U10); text is the `exec bash` to type
//   account.folder   {agent, name, request}         → {folder}           a new login folder under this host's accounts root
//                                                                          (account-folder.ts makeAccountFolder, U20)
//   account.check    {agent, folder, after?}        → {creds, login_id, exit}
//                                                                          that folder's login: credentials there, its login id,
//                                                                          the login command's exit; `after` runs the kind's
//                                                                          afterLogin once the credentials are there (U20)
//   update           {commit, run}                  → {state, rev, line, log}
//                                                                          this host's update to main's commit, started once
//                                                                          per `run` outside the side loop; asked again until
//                                                                          `done` or `failed` (lib/side-update-job.ts, U24)
//   doctor           {}                             → {checks, commit}   this host's `ds doctor` checks and its link to main, run in
//                                                                          the side loop (lib/host-checks.ts sideChecks, ds-doctor U3)
//   expose.stop      {project, squad, cmd, cwd?, low, timeout_s}
//                                                   → {code, ms, timed_out, cwd, cwd_fallback, tail}
//                                                                          the stop of an entry a member here owns, run here
//                                                                          (io/stop-run.ts stopHere, u8b); main never runs it
// The `*On(host, …)` functions are what main calls. For host `local` each runs the same code as before this unit
// (createWorktree, removeWorktree, wtProbe, rescuePages, the same git calls); for any other host it sends the job down
// that host's link (server.ts linkRequest, or `o.send` in tests) and checks the answer's shape before using it. Both
// ends check a job's arguments (`checkJob`): absolute paths, names, refs, shas and remotes of a fixed form, nothing
// that git could read as an option. A side worktree is recorded on main as `worktrees (host, path)` with the side's
// path; the side records nothing (its rows come down from main, replica.ts). Before main writes a rescued file each
// path must be relative with no `..` or `.` segment and no NUL, resolve under that member's
// `<state root>/<project>/pages/<squad>/rescued/<label>/`, reach it through real folders only and land on a regular
// file or nothing: one bad path refuses the whole answer and nothing is written.
import { existsSync, lstatSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { now as nowS, open, stateRoot, type Row, type Store } from "../loop/core/store.ts";
import { spawn, type Out } from "../loop/io/orca.ts";
import { wtProbe, type ProbeOpts } from "../loop/io/wt-probe.ts";
import {
  basedFields, canon, catchUp, createWorktree, fetchBranch, git, lastLine, provider, removeWorktree, resolveSpec, WorktreeError, type Based, type Gone, type Made, type RemoveOpts, type Spec,
} from "../loop/io/worktrees.ts";
import { placeBody, planRescue, rescueDest, rescuePages, securable, sessionFiles, type Rescued } from "../loop/io/rescue.ts";
import { writeLaunch } from "../loop/squad/launch-file.ts";
import { STOP_S_MAX, stopHere, type StopRun } from "../loop/io/stop-run.ts";
import { badStop } from "../loop/squad/exposed.ts";
import { accountsRoot } from "../lib/account-dirs.ts";
import { folderCheck, makeAccountFolder, type FolderCheck } from "../lib/account-folder.ts";
import { findKind, type AccountKind, type Env } from "../lib/account-kinds/index.ts";
import { sideChecks, type Check, type Opts } from "../lib/host-checks.ts";
import { codeRev } from "./client.ts";
import { readSideStatus } from "./side.ts";
import { LOCAL_HOST } from "./host-keys.ts";
import { linkRequest } from "./server.ts";
import { sideUpdate, type SideUpdateAnswer, type SideUpdateDeps } from "../lib/side-update-job.ts";

export const CHANNEL = "host-jobs";

export type HostJob =
  | { job: "clone"; project: string; url: string; dest?: string }
  | { job: "worktree.add"; provider: string; spec: Spec }
  | { job: "worktree.remove"; provider: string; path: string; repo: string; branch: string | null; opts: RemoveOpts }
  | { job: "probe"; path: string; timeout_ms: number; secured?: string[]; skip_agent_dirs?: boolean }
  | { job: "rescue"; path: string; project: string; squad: string; label: string }
  | { job: "ref.read"; path: string; ref: string }
  | { job: "ref.set"; path: string; ref: string; sha: string; no_deref?: boolean }
  | { job: "push"; path: string; branch: string; remote?: string }
  | { job: "launch.write"; project: string; member: string; gen: string; line: string }
  | { job: "account.folder"; agent: string; name: string; request: number }
  | { job: "account.check"; agent: string; folder: string; after?: boolean }
  | { job: "update"; commit: string; run: string }
  | { job: "doctor"; main_email?: string; repos?: string[] }
  | { job: "expose.stop"; project: string; squad: string; cmd: string; cwd?: string; low: number; timeout_s: number };
export type JobName = HostJob["job"];

export type Cloned = { path: string; cloned: boolean };
export type Uploaded = { rel: string; size: number; data: string };
export type Collected = { listed: boolean; capped: number; files: Uploaded[]; kept_dest: string | null; kept: string[] };
export type RefRead = Out & { missing: boolean };

/** How main sends one job to a host; the default goes through the link server's unix socket. */
export type Send = (host: string, body: HostJob, timeoutMs: number) => Promise<unknown>;
export type JobOpts = { root?: string; send?: Send };

/** A job or an answer that failed its check, or a job the host refused. */
export class HostJobError extends Error {}

// ---------------------------------------------------------------- the checks (both ends)

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PROVIDER = /^[a-z][a-z0-9-]*$/;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const BRANCH = /^[A-Za-z0-9._/-]+$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (what: string): never => { throw new HostJobError(`host-jobs: ${what}`); };

function absPath(v: unknown, what: string): string {
  if (typeof v !== "string" || !isAbsolute(v) || /[\0\n\r]/.test(v)) bad(`${what} is an absolute path, not ${JSON.stringify(v)}`);
  return v as string;
}
function name(v: unknown, what: string): string {
  if (typeof v !== "string" || v.length > 200 || !NAME.test(v)) bad(`${what} is a name (letters, digits, . _ -), not ${JSON.stringify(v)}`);
  return v as string;
}
function branchName(v: unknown, what: string): string {
  if (typeof v !== "string" || !v || v.length > 250 || v.startsWith("-") || v.startsWith("/") || v.endsWith("/") || v.endsWith(".lock") || v.includes("..") || v.includes("//") || !BRANCH.test(v)) {
    bad(`${what} is a branch name, not ${JSON.stringify(v)}`);
  }
  return v as string;
}
function refName(v: unknown): string {
  if (v === "HEAD") return v;
  if (typeof v !== "string" || !v.startsWith("refs/")) bad(`a ref is HEAD or refs/…, not ${JSON.stringify(v)}`);
  branchName((v as string).slice(5), "a ref");
  return v as string;
}
function optStr(v: unknown, what: string): string | null | undefined {
  if (v === undefined || v === null) return v as null | undefined;
  if (typeof v !== "string" || /[\0\n\r]/.test(v)) bad(`${what} is text, not ${JSON.stringify(v)}`);
  return v as string;
}

/** Why `rel` is not a safe path inside a rescue folder, or null. */
export function relProblem(rel: unknown): string | null {
  if (typeof rel !== "string" || !rel || rel.length > 4096) return "not a path";
  if (rel.includes("\0")) return "it holds a NUL";
  if (isAbsolute(rel)) return "it is absolute";
  const parts = rel.split("/");
  if (parts.some((p) => p === ".." || p === ".")) return "it has a . or .. segment";
  if (parts.some((p) => p === "")) return "it has an empty segment";
  return null;
}

function checkSpec(v: unknown): Spec {
  if (!isObj(v)) return bad("a worktree spec is an object");
  const s = v as Record<string, unknown>;
  if (s.host !== undefined && s.host !== LOCAL_HOST) bad(`a spec sent to a host names no other host ('${String(s.host)}')`);
  const base = s.base;
  if (typeof base !== "string" || !base || base.startsWith("-") || /[\0\n\r\s]/.test(base)) bad(`a base ref is required, not ${JSON.stringify(base)}`);
  return {
    repo: absPath(s.repo, "the repo"), name: name(s.name, "the worktree name"), branch: branchName(s.branch, "the branch"), base: base as string,
    parent: s.parent == null ? null : absPath(s.parent, "the parent"), path: s.path == null ? null : absPath(s.path, "the path"),
    project: optStr(s.project, "the project") ?? null, squad: optStr(s.squad, "the squad") ?? null, role: optStr(s.role, "the role") ?? null,
    ...(s.fetch == null ? {} : { fetch: branchName(s.fetch, "the fetched branch") }),
    ...(s.fresh == null ? {} : { fresh: s.fresh === true ? true : bad(`fresh is true, not ${JSON.stringify(s.fresh)}`) }),
  };
}
function checkOpts(v: unknown): RemoveOpts {
  if (v == null) return {};
  if (!isObj(v)) return bad("remove options are an object");
  const o: RemoveOpts = {};
  if (v.force !== undefined) { if (typeof v.force !== "boolean") bad("force is true or false"); o.force = v.force as boolean; }
  if (v.deleteBranch !== undefined) { if (typeof v.deleteBranch !== "boolean") bad("deleteBranch is true or false"); o.deleteBranch = v.deleteBranch as boolean; }
  if (v.base !== undefined) {
    if (typeof v.base !== "string" || v.base.startsWith("-") || /[\0\n\r\s]/.test(v.base)) bad(`a base ref is not ${JSON.stringify(v.base)}`);
    o.base = v.base as string;
  }
  return o;
}

/** The job in `v`, rebuilt from its checked fields only; throws HostJobError on anything else. */
export function checkJob(v: unknown): HostJob {
  if (!isObj(v)) return bad("a job is an object");
  switch (v.job) {
    case "clone": {
      const url = v.url;
      if (typeof url !== "string" || !url || url.length > 2048 || url.startsWith("-") || /[\0\s]/.test(url)) bad(`a clone url is not ${JSON.stringify(url)}`);
      return { job: "clone", project: name(v.project, "the project"), url: url as string, ...(v.dest == null ? {} : { dest: absPath(v.dest, "the clone folder") }) };
    }
    case "worktree.add": {
      if (typeof v.provider !== "string" || !PROVIDER.test(v.provider)) bad(`'${String(v.provider)}' is not a provider name`);
      return { job: "worktree.add", provider: v.provider as string, spec: checkSpec(v.spec) };
    }
    case "worktree.remove": {
      if (typeof v.provider !== "string" || !PROVIDER.test(v.provider)) bad(`'${String(v.provider)}' is not a provider name`);
      return { job: "worktree.remove", provider: v.provider as string, path: absPath(v.path, "the worktree"), repo: absPath(v.repo, "the repo"),
        branch: v.branch == null || v.branch === "" ? null : branchName(v.branch, "the branch"), opts: checkOpts(v.opts) };
    }
    case "probe": {
      const t = v.timeout_ms;
      if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > 600_000) bad(`a probe timeout is 1..600000 ms, not ${JSON.stringify(t)}`);
      let secured: string[] | undefined;
      if (v.secured !== undefined) {
        if (!Array.isArray(v.secured) || v.secured.some((s) => relProblem(s) !== null)) bad("secured is a list of relative paths");
        secured = (v.secured as string[]).slice();
      }
      return { job: "probe", path: absPath(v.path, "the worktree"), timeout_ms: t as number, ...(secured ? { secured } : {}), ...(v.skip_agent_dirs === true ? { skip_agent_dirs: true } : {}) };
    }
    case "rescue":
      return { job: "rescue", path: absPath(v.path, "the worktree"), project: name(v.project, "the project"), squad: name(v.squad, "the squad"), label: name(v.label, "the label") };
    case "ref.read":
      return { job: "ref.read", path: absPath(v.path, "the worktree"), ref: refName(v.ref) };
    case "ref.set": {
      if (typeof v.sha !== "string" || !SHA.test(v.sha)) bad(`a sha is 40 or 64 hex digits, not ${JSON.stringify(v.sha)}`);
      if (v.no_deref !== undefined && typeof v.no_deref !== "boolean") bad("no_deref is true or false");
      return { job: "ref.set", path: absPath(v.path, "the worktree"), ref: refName(v.ref), sha: v.sha as string, ...(v.no_deref ? { no_deref: true } : {}) };
    }
    case "push":
      return { job: "push", path: absPath(v.path, "the worktree"), branch: branchName(v.branch, "the branch"), ...(v.remote == null ? {} : { remote: name(v.remote, "the remote") }) };
    case "launch.write": {
      const text = (x: unknown, what: string, max: number): string => {
        if (typeof x !== "string" || !x || x.length > max || x.includes("\0")) bad(`${what} is text of at most ${max} characters`);
        return x as string;
      };
      return { job: "launch.write", project: name(v.project, "the project"), member: text(v.member, "the member", 4096), gen: text(v.gen, "the generation", 200), line: text(v.line, "the launch line", 262_144) };
    }
    case "account.folder": {
      if (!Number.isSafeInteger(v.request) || (v.request as number) <= 0) bad("the request is a positive integer");
      return { job: "account.folder", agent: name(v.agent, "the agent"), name: name(v.name, "the account"), request: v.request as number };
    }
    case "account.check":
      return { job: "account.check", agent: name(v.agent, "the agent"), folder: absPath(v.folder, "the login folder"), ...(v.after ? { after: true } : {}) };
    case "update":
      if (typeof v.commit !== "string" || !SHA.test(v.commit)) bad(`the commit is a full sha, not ${JSON.stringify(v.commit)}`);
      return { job: "update", commit: v.commit as string, run: name(v.run, "the run") };
    case "doctor": {
      const e = v.main_email;
      if (e === undefined) return { job: "doctor" };
      if (typeof e !== "string" || e.length > 200 || /[\r\n]/.test(e)) bad("main_email is one line of at most 200 characters");
      const rp = v.repos;
      if (rp !== undefined && (!Array.isArray(rp) || rp.length > 50 || rp.some((x) => typeof x !== "string" || x.length > 300 || /[\r\n]/.test(x)))) bad("repos is at most 50 one-line strings");
      return { job: "doctor", ...(e ? { main_email: e as string } : {}), ...(Array.isArray(rp) ? { repos: rp as string[] } : {}) };
    }
    case "expose.stop": {
      // The command is the one `ds expose --stop` stored (squad/exposed.ts badStop): one line of at most STOP_MAX.
      const why = typeof v.cmd !== "string" || !v.cmd.trim() ? "--stop is empty" : badStop(v.cmd);
      if (why) bad(`a stop command: ${why}`);
      if (!Number.isSafeInteger(v.low) || (v.low as number) <= 0) bad("the entry id is a positive integer");
      const t = v.timeout_s;
      if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > STOP_S_MAX) bad(`a stop timeout is 1..${STOP_S_MAX} s, not ${JSON.stringify(t)}`);
      return { job: "expose.stop", project: name(v.project, "the project"), squad: name(v.squad, "the squad"), cmd: v.cmd as string, low: v.low as number,
        timeout_s: t as number, ...(v.cwd == null ? {} : { cwd: absPath(v.cwd, "the owner's worktree") }) };
    }
    default:
      return bad(`unknown job '${String(v.job)}'`);
  }
}

// The answer checks: each returns the answer rebuilt from its checked fields, or throws.
const wrong = (host: string, job: string, why: string): never => { throw new HostJobError(`host-jobs: ${job} answer from ${host} is malformed: ${why}`); };
function outOf(v: unknown, host: string, job: string): Out {
  if (!isObj(v) || typeof v.code !== "number" || typeof v.out !== "string" || typeof v.err !== "string") return wrong(host, job, "not {code, out, err}");
  return { code: v.code as number, out: v.out as string, err: v.err as string };
}
function clonedOf(v: unknown, host: string): Cloned {
  if (!isObj(v) || typeof v.path !== "string" || !isAbsolute(v.path) || typeof v.cloned !== "boolean") return wrong(host, "clone", "not {path, cloned}");
  return { path: v.path as string, cloned: v.cloned as boolean };
}
type SideMade = Made & { repo: string; base?: string; base_why?: string };
function madeOf(v: unknown, host: string): SideMade {
  if (!isObj(v) || typeof v.path !== "string" || !isAbsolute(v.path) || typeof v.repo !== "string" || !isAbsolute(v.repo)
    || typeof v.branch !== "string" || typeof v.adopted !== "boolean") return wrong(host, "worktree.add", "not {path, repo, branch, adopted}");
  const s = (k: string) => (typeof v[k] === "string" ? v[k] as string : null);
  return { path: v.path as string, repo: v.repo as string, branch: v.branch as string, adopted: v.adopted as boolean, lease: s("lease"), orca_id: s("orca_id"),
    ...(s("base") ? { base: s("base")!, base_why: s("base_why") ?? "" } : {}) };
}
function goneOf(v: unknown, host: string): Gone {
  if (!isObj(v) || typeof v.removed !== "boolean" || typeof v.already !== "boolean" || !["kept", "deleted", "none"].includes(String(v.branch))) {
    return wrong(host, "worktree.remove", "not {removed, already, branch}");
  }
  return { removed: v.removed as boolean, already: v.already as boolean, branch: v.branch as Gone["branch"], ...(typeof v.why === "string" ? { why: v.why } : {}) };
}
function stopRunOf(v: unknown, host: string): StopRun {
  if (!isObj(v) || !(v.code === null || typeof v.code === "number") || typeof v.ms !== "number" || typeof v.timed_out !== "boolean"
    || typeof v.cwd !== "string" || typeof v.cwd_fallback !== "boolean" || typeof v.tail !== "string") return wrong(host, "expose.stop", "not {code, ms, timed_out, cwd, cwd_fallback, tail}");
  return { code: v.code as number | null, ms: v.ms as number, timed_out: v.timed_out as boolean, cwd: v.cwd as string, cwd_fallback: v.cwd_fallback as boolean, tail: (v.tail as string).slice(-2000) };
}
function collectedOf(v: unknown, host: string): Collected {
  if (!isObj(v) || typeof v.listed !== "boolean" || typeof v.capped !== "number" || !Array.isArray(v.files) || !Array.isArray(v.kept)
    || !(v.kept_dest === null || typeof v.kept_dest === "string")) return wrong(host, "rescue", "not {listed, capped, files, kept_dest, kept}");
  const files = (v.files as unknown[]).map((f) => {
    if (!isObj(f) || typeof f.rel !== "string" || typeof f.size !== "number" || typeof f.data !== "string") return wrong(host, "rescue", "a file is not {rel, size, data}");
    return { rel: f.rel as string, size: f.size as number, data: f.data as string };
  });
  if ((v.kept as unknown[]).some((k) => typeof k !== "string")) wrong(host, "rescue", "kept is a list of paths");
  return { listed: v.listed as boolean, capped: v.capped as number, files, kept_dest: v.kept_dest as string | null, kept: v.kept as string[] };
}

// ---------------------------------------------------------------- the jobs on this host (the side runs these)

/** Where a side host clones a project when main names no folder. */
export const cloneRoot = (): string => resolve(process.env.DS_SIDE_CLONE_ROOT || join(homedir(), "dev-studio-repos"));
/** How many bytes of rescued files one answer carries (2 MB, at most 2.5 MB: base64 must fit a 4 MB frame). */
export function uploadCap(): number {
  const v = Number(process.env.DS_LINK_RESCUE_UPLOAD_MB);
  return Math.floor((Number.isFinite(v) && v > 0 ? Math.min(v, 2.5) : 2) * 1024 * 1024);
}

async function cloneHere(j: Extract<HostJob, { job: "clone" }>): Promise<Cloned> {
  const dest = canon(j.dest ?? join(cloneRoot(), j.project));
  if (existsSync(dest)) {
    const o = await git(["-C", dest, "remote", "get-url", "origin"]);
    if (o.code === 0 && o.out.trim() === j.url) return { path: dest, cloned: false };
    throw new HostJobError(`host-jobs: ${dest} exists and is not a clone of ${j.url}`);
  }
  const o = await git(["clone", "--quiet", "--", j.url, dest], 900_000);
  if (o.code !== 0) throw new HostJobError(`host-jobs: git clone ${j.url} failed: ${lastLine(o)}`);
  return { path: canon(dest), cloned: true };
}

async function addHere(j: Extract<HostJob, { job: "worktree.add" }>): Promise<SideMade> {
  const p = await provider(j.provider);
  let spec: Spec = { ...j.spec, repo: canon(j.spec.repo) };
  if (spec.fetch) await fetchBranch(spec.repo, spec.fetch);
  const fixed = p.pathFor(spec), at = fixed == null ? null : canon(spec.path || fixed);
  let based: Based | null = null;
  if (!(at && existsSync(at))) ({ spec, based } = await resolveSpec(spec));
  const made = await p.create(spec, at);
  const path = canon(made.path);
  if (!made.adopted) await catchUp(path, based);
  return { ...made, path, repo: spec.repo, ...basedFields(made, based) };
}

const stores = new Map<string, Store>();
function storeAt(root: string): Store | null {
  let s = stores.get(root);
  if (!s) { try { s = open(root); stores.set(root, s); } catch { return null; } }
  return s;
}

// The side's half of a rescue: the same plan as rescuePages; files up to the upload cap go up, the rest are copied
// into this host's own rescue folder, so nothing in the plan is lost.
async function collectHere(j: Extract<HostJob, { job: "rescue" }>, root: string, store?: Store): Promise<Collected> {
  const s = store ?? storeAt(root);
  let pages: string[] = [];
  try { pages = s ? sessionFiles(s, j.path) : []; } catch { pages = []; }
  const { plan, capped, listed } = await planRescue(j.path, pages);
  const out: Collected = { listed, capped, files: [], kept_dest: null, kept: [] };
  const keptDest = rescueDest(root, j.project, j.squad, j.label);
  let left = uploadCap();
  for (const { rel } of plan) {
    let body: Buffer;
    try { body = await readFile(join(j.path, rel)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;   // gone since the listing
      throw e;
    }
    if (body.length <= left) { out.files.push({ rel, size: body.length, data: body.toString("base64") }); left -= body.length; continue; }
    await placeBody(body, join(keptDest, rel));
    out.kept_dest = keptDest;
    out.kept.push(rel);
  }
  return out;
}

const refRead = async (path: string, ref: string): Promise<RefRead> =>
  ({ ...(await spawn(["git", "-C", path, "rev-parse", ref], {}, 30_000)), missing: !existsSync(path) });
const refSet = (path: string, ref: string, sha: string, noDeref: boolean): Promise<Out> =>
  spawn(["git", "-C", path, "update-ref", ...(noDeref ? ["--no-deref"] : []), ref, sha], {}, 30_000);
/** `git push` of one branch to the same name, never forced; also the side loop's own push (side-loop-host U14). */
export const pushHere = (path: string, branch: string, remote = "origin", timeoutMs = 300_000): Promise<Out> =>
  git(["-C", path, "push", "--porcelain", remote, `refs/heads/${branch}:refs/heads/${branch}`], timeoutMs);

/** Run a checked job on this host: what the side's `host-jobs` channel answers. `root` is this host's state root. */
// A login job's kind: one with more than one login (account-kinds), as `ds account add` takes.
function loginKind(agent: string): AccountKind {
  const kind = findKind(agent);
  if (!kind?.multi) bad(`no account kind '${agent}' with more than one login`);
  return kind!;
}
// The folder must be one login folder of the kind under this host's accounts root: the job reads no other folder.
function checkHere(j: Extract<HostJob, { job: "account.check" }>, env: Env): FolderCheck {
  const kind = loginKind(j.agent), top = join(accountsRoot(env), kind.agent);
  if (dirname(resolve(j.folder)) !== top) bad(`${j.folder} is not a login folder under ${top}`);
  return folderCheck(kind, j.folder, !!j.after, env);
}

export async function runHere(job: unknown, ctx: { root: string; store?: Store; env?: Env; update?: SideUpdateDeps; doctor?: Omit<Opts, "side"> }): Promise<unknown> {
  const j = checkJob(job);
  switch (j.job) {
    case "clone": return cloneHere(j);
    case "worktree.add": return addHere(j);
    case "worktree.remove": return (await provider(j.provider)).remove({ path: j.path, repo: j.repo, branch: j.branch } as Row, j.opts);
    case "probe": return wtProbe(j.path, j.timeout_ms, j.skip_agent_dirs ? { skipAgentDirs: true } : j.secured ? { secured: j.secured } : undefined);
    case "rescue": return collectHere(j, ctx.root, ctx.store);
    case "ref.read": return refRead(j.path, j.ref);
    case "ref.set": return refSet(j.path, j.ref, j.sha, !!j.no_deref);
    case "push": return pushHere(j.path, j.branch, j.remote);
    case "launch.write": return { text: writeLaunch(ctx.root, j.project, j.member, j.gen, j.line) };
    case "account.folder": return { folder: makeAccountFolder(loginKind(j.agent), j.name, j.request, ctx.env ?? process.env) };
    case "account.check": return checkHere(j, ctx.env ?? process.env);
    case "update": return sideUpdate(ctx.root, j, ctx.update);
    case "doctor": {
      const store = ctx.store ?? storeAt(ctx.root);
      if (!store) bad("doctor needs this host's store");
      return { checks: await sideChecks(store!, readSideStatus(ctx.root), { ...ctx.doctor, ...(j.main_email ? { mainEmail: j.main_email } : {}), ...(j.repos ? { repos: j.repos } : {}) }), commit: codeRev() };
    }
    case "expose.stop": return stopHere(ctx.root, j);
  }
}

// ---------------------------------------------------------------- main's side

const TIMEOUT: Record<JobName, number> = {
  "clone": 910_000, "worktree.add": 630_000, "worktree.remove": 180_000, "probe": 0, "rescue": 180_000,
  "ref.read": 45_000, "ref.set": 45_000, "push": 330_000, "launch.write": 45_000,
  "account.folder": 45_000, "account.check": 45_000, "update": 45_000, "doctor": 50_000, "expose.stop": 0,
};
// A probe and a stop wait their own timeout plus a margin (a stop: runOnClose's TERM-to-KILL wait and the reply).
const timeoutOf = (j: HostJob) => (j.job === "probe" ? j.timeout_ms + 15_000 : j.job === "expose.stop" ? j.timeout_s * 1000 + 30_000 : TIMEOUT[j.job]);

/** Send one job to a side host and return its raw answer (checked by the caller). */
async function sendJob(host: string, job: HostJob, o: JobOpts): Promise<unknown> {
  if (host === LOCAL_HOST) throw new HostJobError("host-jobs: host 'local' runs its jobs in place");
  const j = checkJob(job);
  const send: Send = o.send ?? ((h, body, ms) => linkRequest(o.root ?? stateRoot(), h, CHANNEL, body, ms));
  try { return await send(host, j, timeoutOf(j)); } catch (e) {
    throw new HostJobError(`host ${host}: ${j.job}: ${(e as Error).message}`);
  }
}

/** The host a member's worktree is on: its newest `members` row's host, else `local`. */
export function hostOfWt(store: Store, project: string | null | undefined, wt: string): string {
  const r = store.db.query("SELECT host FROM members WHERE project = ? AND wt = ? ORDER BY id DESC LIMIT 1").get(project ?? "", wt) as { host: string | null } | null;
  return r?.host || LOCAL_HOST;
}

function updateOf(v: unknown, host: string): SideUpdateAnswer {
  if (!isObj(v) || !["running", "done", "failed"].includes(String(v.state)) || typeof v.rev !== "string" || !(v.rev === "" || SHA.test(v.rev))
    || typeof v.line !== "string" || typeof v.log !== "string") return wrong(host, "update", "not {state, rev, line, log}");
  return { state: v.state as SideUpdateAnswer["state"], rev: v.rev as string, line: v.line as string, log: v.log as string };
}

/** Ask side host `host` to update itself to main's `commit` (U24); asked again with the same `run` until it ends. */
export async function updateOn(host: string, job: { commit: string; run: string }, o: JobOpts = {}): Promise<SideUpdateAnswer> {
  return updateOf(await sendJob(host, { job: "update", ...job }, o), host);
}

export type DoctorAnswer = { checks: Check[]; commit: string };
const STATUSES = ["pass", "warn", "fail"];

/** Side host `host`'s doctor checks, run in its own loop (ds-doctor U3). An older host throws "unknown job". */
export async function doctorOn(host: string, o: JobOpts = {}, mainEmail = "", repos: string[] = []): Promise<DoctorAnswer> {
  const a = await sendJob(host, { job: "doctor", ...(mainEmail ? { main_email: mainEmail } : {}), ...(repos.length ? { repos } : {}) }, o);
  const ok = isObj(a) && Array.isArray(a.checks) && typeof a.commit === "string" && a.checks.length <= 100
    && a.checks.every((c) => isObj(c) && typeof c.check === "string" && STATUSES.includes(String(c.status)) && typeof c.detail === "string" && typeof c.fix === "string");
  if (!ok) return wrong(host, "doctor", "not {checks: [{check, status, detail, fix}], commit}");
  const r = a as { checks: Check[]; commit: string };
  return { checks: r.checks.map((c) => ({ check: c.check, status: c.status, detail: c.detail, fix: c.fix })), commit: r.commit };
}

/** Run one group of expose stop commands on side host `host` (side-loop-host u8b): the stop of an entry a member
 *  there owns runs there, never on main. Main runs its own members' stops in place (fulfil/expose-stop.ts). */
export async function exposeStopOn(host: string, job: Omit<Extract<HostJob, { job: "expose.stop" }>, "job">, o: JobOpts = {}): Promise<StopRun> {
  return stopRunOf(await sendJob(host, { job: "expose.stop", ...job }, o), host);
}

/** Clone a project on `host`. Local: `git clone` here, the same as a side host runs it. */
export async function cloneOn(host: string, job: { project: string; url: string; dest?: string }, o: JobOpts = {}): Promise<Cloned> {
  const j = checkJob({ job: "clone", ...job }) as Extract<HostJob, { job: "clone" }>;
  if (host === LOCAL_HOST) return cloneHere(j);
  return clonedOf(await sendJob(host, j, o), host);
}

/** Make a worktree on `host` through `providerName` and record it. Local: io/worktrees.ts createWorktree, as
 *  before. A side host: its provider makes it there, and main records `worktrees (host, <side path>)`. */
export async function addWorktreeOn(store: Store, host: string, providerName: string, spec: Spec, o: JobOpts = {}, at = nowS()): Promise<{ row: Row; adopted: boolean }> {
  if (host === LOCAL_HOST) return createWorktree(store, providerName, spec, at);
  const { host: _h, ...rest } = spec;
  let made: SideMade;
  try { made = madeOf(await sendJob(host, { job: "worktree.add", provider: providerName, spec: rest }, { root: store.root, ...o }), host); }
  catch (e) { throw new WorktreeError((e as Error).message); }
  const key = { host, path: made.path };
  const had = store.get("worktrees", key), live = had && had.gone_at == null ? had : null;
  const set = { project: spec.project ?? null, name: spec.name, parent_path: spec.parent ?? null, branch: made.branch, squad: spec.squad ?? null,
    role: spec.role ?? null, provider: providerName, repo: made.repo, gone_at: null, lease: made.lease ?? null, orca_id: made.orca_id ?? null };
  store.fact("worktree_created", [{ table: "worktrees", key, set: live ? set : { ...set, created_at: at } }],
    { project: spec.project ?? undefined, squad: spec.squad ?? undefined, payload: { path: made.path, provider: providerName, branch: made.branch, adopted: made.adopted, host, ...(made.base ? { base: made.base, base_why: made.base_why } : {}) } });
  return { row: store.get("worktrees", key) as Row, adopted: made.adopted };
}

/** Remove the worktree at `path` on `host` through the provider that made it. Local: io/worktrees.ts removeWorktree,
 *  as before. A side host: its provider removes it there; a refusal throws and leaves the row live. */
export async function removeWorktreeOn(store: Store, host: string, path: string, opts: RemoveOpts = {}, o: JobOpts = {}, at = nowS()): Promise<{ row: Row; gone: Gone }> {
  if (host === LOCAL_HOST) return removeWorktree(store, path, opts, at);
  const key = { host, path };
  const r = store.get("worktrees", key);
  if (!r) throw new WorktreeError(`worktrees: no worktree recorded at ${host}::${path}`);
  if (r.gone_at != null) return { row: r, gone: { removed: true, already: true, branch: "none", why: "already recorded gone" } };
  let gone: Gone;
  try {
    gone = goneOf(await sendJob(host, { job: "worktree.remove", provider: String(r.provider), path, repo: String(r.repo ?? ""), branch: r.branch ? String(r.branch) : null, opts },
      { root: store.root, ...o }), host);
  } catch (e) { throw new WorktreeError((e as Error).message); }
  if (!gone.removed) throw new WorktreeError(`worktrees: ${host}::${path} not removed: ${gone.why ?? "refused"}`);
  store.fact("worktree_removed", [{ table: "worktrees", key, set: { gone_at: at } }],
    { project: r.project == null ? undefined : String(r.project), squad: r.squad == null ? undefined : String(r.squad),
      payload: { path, provider: String(r.provider), branch: gone.branch, already: gone.already, host, ...(gone.why ? { why: gone.why } : {}) } });
  return { row: store.get("worktrees", key) as Row, gone };
}

/** Write a member's launch file on `host` under that host's state root; the `exec bash <file>` line to type there.
 *  Local: squad/launch-file.ts writeLaunch under `root`, as before (side-loop-host U10). */
export async function writeLaunchOn(host: string, root: string, job: { project: string; member: string; gen: string; line: string }, o: JobOpts = {}): Promise<string> {
  const j = checkJob({ job: "launch.write", ...job }) as Extract<HostJob, { job: "launch.write" }>;
  if (host === LOCAL_HOST) return writeLaunch(root, j.project, j.member, j.gen, j.line);
  const a = await sendJob(host, j, { root, ...o });
  if (!isObj(a) || typeof a.text !== "string" || !a.text.startsWith("exec bash '") || /[\0\n\r]/.test(a.text)) return wrong(host, "launch.write", "not {text: \"exec bash '<file>'\"}");
  return a.text;
}

/** A new login folder for `agent`:`name` (request `request`) on side host `host`; the side's path. */
export async function accountFolderOn(host: string, job: { agent: string; name: string; request: number }, o: JobOpts = {}): Promise<string> {
  const a = await sendJob(host, { job: "account.folder", ...job }, o);
  if (!isObj(a) || typeof a.folder !== "string" || !isAbsolute(a.folder) || /[\0\n\r]/.test(a.folder)) return wrong(host, "account.folder", "not {folder: <absolute path>}");
  return a.folder;
}

/** The login in side host `host`'s folder `folder` (account.check); `after` runs the kind's afterLogin there. */
export async function accountCheckOn(host: string, job: { agent: string; folder: string; after?: boolean }, o: JobOpts = {}): Promise<FolderCheck> {
  const a = await sendJob(host, { job: "account.check", ...job }, o);
  if (!isObj(a) || typeof a.creds !== "boolean" || !(a.login_id === null || typeof a.login_id === "string") || !(a.exit === null || Number.isFinite(a.exit))) {
    return wrong(host, "account.check", "not {creds, login_id, exit}");
  }
  return { creds: a.creds, login_id: a.login_id as string | null, exit: a.exit as number | null, ...(a.unknown === true ? { unknown: true as const } : {}) };
}

/** The remove-safety probe of the tree at `path` on `host` (io/wt-probe.ts's output). */
export async function probeOn(host: string, path: string, timeoutMs: number, opts?: ProbeOpts, o: JobOpts = {}): Promise<Out> {
  if (host === LOCAL_HOST) return wtProbe(path, timeoutMs, opts);
  const secured = opts && !opts.skipAgentDirs ? [...(opts.secured ?? [])] : undefined;
  return outOf(await sendJob(host, { job: "probe", path, timeout_ms: Math.min(Math.max(1, Math.round(timeoutMs)), 600_000), ...(secured ? { secured } : {}), ...(opts?.skipAgentDirs ? { skip_agent_dirs: true } : {}) }, o), host, "probe");
}

/** Where a rescued file from a side host would be written under `dest`, or why it is refused (relProblem, then
 *  a folder on the way that is a symlink or not a folder, or a target that is not a regular file). */
export function rescueTarget(dest: string, rel: unknown): { at: string } | { why: string } {
  const p = relProblem(rel);
  if (p) return { why: p };
  const at = resolve(dest, rel as string);
  if (!at.startsWith(dest + sep) || relative(dest, at).split(sep).includes("..")) return { why: "it resolves outside the rescue folder" };
  // Every existing step from the state root's rescue folder down must be a real folder, and the target a regular file or nothing.
  const steps: string[] = [];
  for (let d = dirname(at); d.startsWith(dest + sep) || d === dest; d = dirname(d)) { steps.unshift(d); if (d === dest) break; }
  for (const d of steps) {
    let st;
    try { st = lstatSync(d); } catch { break; }   // not made yet: nothing below it exists either
    if (st.isSymbolicLink() || !st.isDirectory()) return { why: `${relative(dest, d) || "the rescue folder"} is not a folder` };
  }
  try { if (!lstatSync(at).isFile()) return { why: "it is not a regular file here" }; } catch { /* nothing there yet */ }
  return { at };
}

/** Copy the pages and notes of the tree at `path` on `host` into `<state root>/<project>/pages/<squad>/rescued/<label>/`.
 *  Local: io/rescue.ts rescuePages, as before. A side host: the files it uploads are written here after each path is
 *  checked (rescueTarget; one bad path refuses the whole answer, nothing written); those over its upload cap stay in
 *  its own rescue folder (`host_dest`, `host_files`) and count as secured, since their bytes are kept there. */
export async function rescueOn(store: Store, host: string, project: string, squad: string, label: string, path: string, o: JobOpts = {}): Promise<Rescued> {
  if (host === LOCAL_HOST) return rescuePages(store, project, squad, label, path);
  const dest = rescueDest(store.root, project, squad, label);
  const out: Rescued = { ok: true, dest, count: 0, bytes: 0, same: 0, capped: 0, listed: true, files: [], secured: [] };
  let got: Collected;
  try { got = collectedOf(await sendJob(host, { job: "rescue", path, project, squad, label }, { root: store.root, ...o }), host); }
  catch (e) { return { ...out, ok: false, why: (e as Error).message.slice(0, 200) }; }
  out.capped = got.capped;
  out.listed = got.listed;
  const todo: { rel: string; at: string; body: Buffer }[] = [];
  for (const f of got.files) {
    const t = rescueTarget(dest, f.rel);
    if ("why" in t) return { ...out, ok: false, why: `refused rescued path ${JSON.stringify(f.rel).slice(0, 120)} from ${host}: ${t.why}` };
    const body = Buffer.from(f.data, "base64");
    if (body.length !== f.size) return { ...out, ok: false, why: `refused rescued file ${f.rel} from ${host}: ${body.length} bytes, not the ${f.size} it named` };
    todo.push({ rel: f.rel, at: t.at, body });
  }
  for (const k of got.kept) { const p = relProblem(k); if (p) return { ...out, ok: false, why: `refused kept path from ${host}: ${p}` }; }
  for (const { rel, at, body } of todo) {
    try {
      if (await placeBody(body, at) === "same") { out.same++; if (securable(rel)) out.secured.push(rel); continue; }
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      return { ...out, ok: false, why: `${err.code ?? "error"} on ${rel}: ${String(err.message ?? e).split("\n")[0]}`.slice(0, 200) };
    }
    out.count++; out.bytes += body.length; out.files.push(rel);
    if (securable(rel)) out.secured.push(rel);
  }
  if (got.kept.length) {
    out.host_dest = got.kept_dest ?? undefined;
    out.host_files = got.kept;
    for (const k of got.kept) if (securable(k)) out.secured.push(k);
  }
  return out;
}

/** `git rev-parse <ref>` in the tree at `path` on `host`; `missing` when the folder is not there. */
export async function readRefOn(host: string, path: string, ref: string, o: JobOpts = {}): Promise<RefRead> {
  if (host === LOCAL_HOST) return refRead(path, refName(ref));
  const v = await sendJob(host, { job: "ref.read", path, ref }, o);
  const out = outOf(v, host, "ref.read");
  if (typeof (v as Record<string, unknown>).missing !== "boolean") wrong(host, "ref.read", "no missing flag");
  return { ...out, missing: (v as Record<string, unknown>).missing as boolean };
}

/** Set a ref back: `git update-ref [--no-deref] <ref> <sha>` in the tree at `path` on `host`. */
export async function setRefOn(host: string, path: string, ref: string, sha: string, noDeref = false, o: JobOpts = {}): Promise<Out> {
  const j = checkJob({ job: "ref.set", path, ref, sha, no_deref: noDeref }) as Extract<HostJob, { job: "ref.set" }>;
  if (host === LOCAL_HOST) return refSet(j.path, j.ref, j.sha, !!j.no_deref);
  return outOf(await sendJob(host, j, o), host, "ref.set");
}

/** Push `branch` of the tree at `path` on `host` to its remote (default origin), never forced. */
export async function pushOn(host: string, path: string, branch: string, remote?: string, o: JobOpts = {}): Promise<Out> {
  const j = checkJob({ job: "push", path, branch, ...(remote ? { remote } : {}) }) as Extract<HostJob, { job: "push" }>;
  if (host === LOCAL_HOST) return pushHere(j.path, j.branch, j.remote);
  return outOf(await sendJob(host, j, o), host, "push");
}
