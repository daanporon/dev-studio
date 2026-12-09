// accounts-provider.ts — what the loop and the accounts refresh ask an account's provider: the account
// folders and env, Claude/Codex/Muse usage (fetched and cached), the free resets and usage limits it reports,
// the account list and the use of one free reset (`account-reset-use`). It talks to Anthropic, OpenAI and
// local files only, never to the Orca CLI, so it works on a host without Orca. It was the account section of
// bin/backend/orca.ts (the adapter keeps its `account-*` verbs as one-line delegates to it). It imports
// nothing from bin/backend/: its context is `Ctx` below, a subset of the adapter's.
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemJsonDir } from "../loop/drivers/claude-launch.ts";
import { defaultAccount, folderOf, knownFolders, listAccounts, type AccountRow } from "./account-dirs.ts";
import { claudeCredentials, jsonField } from "./account-kinds/claude.ts";
import { alt, chomp, docs, each, idx, interp, isObj, jq, jqr, pretty, raw, truthy } from "./jq-compat.ts";
import { findKind, KINDS, kindEnv, kindOf } from "./account-kinds/index.ts";

type Env = Record<string, string | undefined>;
type Sink = (b: string | Uint8Array) => void;
/** One call: its environment, where its stdout/stderr go, whether children read our stdin and a signal that
 *  stops its children. The adapter's own `Ctx` has all of these, so it passes its ctx as is. */
export type Ctx = { env: Env; out: Sink; err: Sink; stdin?: "inherit" | "ignore"; signal?: AbortSignal };

const HERE = import.meta.dir;
const root = (env: Env): string => env.DS_ROOT || join(HERE, "..", "..");
export function readTabs(line: string, n: number): string[] {
  let s = line.replace(/^\t+/, "");
  const out: string[] = [];
  for (let i = 0; i < n - 1; i++) {
    const m = s.match(/^([^\t]*)\t*/)!;
    out.push(m[1]);
    s = s.slice(m[0].length);
  }
  out.push(s.replace(/\t+$/, ""));
  return out;
}
const isNum = (s: string | undefined): s is string => !!s && /^[0-9]+$/.test(s);
const nowS = (env: Env): number => env.DS_NOW ? Number(env.DS_NOW) : Math.floor(Date.now() / 1000);
const claudeSys = (env: Env): string => env.DS_CLAUDE_HOME || `${env.HOME}/.claude`;

type Ran = { code: number; out: Uint8Array; err: Uint8Array };
/** Run a program to completion; a program that cannot start is 127 (the shell's "not found"), one the
 *  ctx's signal stops is 143 (SIGTERM). */
async function spawn(ctx: Ctx, argv: string[], opts: { stdin?: string; env?: Env; cwd?: string } = {}): Promise<Ran> {
  if (ctx.signal?.aborted) return { code: 143, out: new Uint8Array(), err: new Uint8Array() };
  try {
    const p = Bun.spawn(argv, {
      stdin: opts.stdin !== undefined ? new TextEncoder().encode(opts.stdin) : ctx.stdin ?? "ignore",
      stdout: "pipe", stderr: "pipe",
      env: { ...(opts.env ?? ctx.env) } as Record<string, string>,
      signal: ctx.signal, ...(opts.cwd ? { cwd: opts.cwd } : {}),
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).bytes(), new Response(p.stderr).bytes(), p.exited]);
    return { code, out, err };
  } catch {
    return { code: 127, out: new Uint8Array(), err: new TextEncoder().encode(`${argv[0]}: command not found\n`) };
  }
}
function spawnSync(argv: string[], env: Env): { code: number; out: string } {
  try {
    const p = Bun.spawnSync(argv, { stdout: "pipe", stderr: "ignore", stdin: "ignore", env: env as Record<string, string> });
    return { code: p.exitCode ?? 1, out: p.stdout.toString() };
  } catch { return { code: 127, out: "" }; }
}

// --- accounts -------------------------------------------------------------------------------------
/** The state root: loop.db and its accounts table, the locks and the loop's caches. */
export const stateRootOf = (env: Env): string => env.DS_STATE_ROOT || `${root(env)}/state`;
const accountLabel = (r: AccountRow, env: Env): string => {
  if (r.label) return r.label.replace(/[\t\n]/g, " ");
  if (r.account !== findKind(r.agent)?.systemId) return r.account;
  if (r.agent !== "claude") return "default";
  // The logged-in system login names its address, as the account list always has.
  const email = jsonField(join(systemJsonDir(env), ".claude.json"), ["oauthAccount", "emailAddress"]);
  return email ? `system login (${email.replace(/[\t\n]/g, " ")})` : "system login";
};
export const accountRows = (env: Env, agent: string): string[] =>
  listAccounts(stateRootOf(env), agent, env).map((r) => `${r.account}\t${accountLabel(r, env)}`);

// account-usage: per Claude account, the (undocumented, rate-limited) endpoint Orca's own credits poll
// uses, with the account's OAuth token from <home>/.credentials.json (claudeAiOauth.accessToken). Never
// refreshes a token (that rotates the login). One call per account per DS_USAGE_TTL_S (a host-wide cache
// shared by every project's sweep); a failure (no token, expired, 429, network) is cached too and prints
// `-`, never "exhausted".
/** An account's login folder (KTD3). Claude's system login is claudeSys, which tests move. */
export const accountDir = (env: Env, agent: string, id: string): string =>
  agent === "claude" && id === "system" ? claudeSys(env) : folderOf(stateRootOf(env), agent, id, env);
export const accountHome = (env: Env, id: string): string => accountDir(env, "claude", id);
/** The env that points `agent` at account `id` ({} for its system row), or null when the agent has no
 *  folder variable to reach another account with. */
function accountEnv(env: Env, agent: string, id: string): Record<string, string> | null {
  const kind = kindOf(agent);
  if (id === kind.systemId) return {};
  return kind.envVar ? kindEnv(kind, accountDir(env, agent, id)) : null;
}
/** iso_epoch: an ISO string or epoch s/ms as epoch s, "-" when unknown. */
function isoEpoch(env: Env, v: string): string {
  if (v === "" || v === "-" || v === "null") return "-";
  if (/[^0-9.]/.test(v)) { const d = spawnSync(["date", "-d", v, "+%s"], env); return d.code === 0 ? chomp(d.out) : "-"; }
  let n = v.split(".")[0];
  if (n.length > 11) n = String(Math.trunc(Number(n) / 1000));
  return n;
}
const pct = (v: unknown): string => typeof v === "number" ? String(Math.round(Math.min(Math.max(v, 0), 100))) : "-";
export const tsv = (fs: string[]): string => fs.map((f) => f.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r")).join("\t");
/** The User-Agent the usage call presents. The free-reset grants come back only to Claude Code's own CLI
 *  User-Agent; an older or foreign one answers `ineligible_reason: "surface"`, which reads as unknown (a
 *  stale pin shows `?`, never 0). Pinned here; DS_CLAUDE_CLI_UA replaces the whole string. */
const CLAUDE_CLI_UA = "claude-cli/2.1.326 (external, cli)";
/** A provider's window names -> the generic words a grant refills (anything else is kept as its own word). */
const CLAUDE_REFILLS: Record<string, string> = {
  five_hour: "session", seven_day: "weekly",
  seven_day_overage_included: "weekly_model", seven_day_opus: "weekly_model", seven_day_sonnet: "weekly_model",
};
/** One entry of the generic usage limits. */
type Limit = { id: string; label: string; window: string; used_pct: number | null; resets_at: number | null };
const word = (v: unknown): v is string => typeof v === "string" && v !== "";
const numOrNone = (v: unknown): boolean => v == null || (typeof v === "number" && Number.isFinite(v));
const usedPct = (v: unknown): number | null => typeof v === "number" ? Math.round(Math.min(Math.max(v, 0), 100)) : null;
/** Claude's named windows, read when an answer has no `limits` list: key, id, label, window. */
const CLAUDE_WINDOWS: [string, string, string, string][] = [
  ["five_hour", "session", "5-hour", "session"],
  ["seven_day", "weekly_all", "7-day · all models", "weekly"],
  ["seven_day_opus", "weekly_scoped:opus", "7-day · Opus", "weekly"],
  ["seven_day_sonnet", "weekly_scoped:sonnet", "7-day · Sonnet", "weekly"],
  ["seven_day_overage_included", "weekly_scoped:fable", "7-day · Fable", "weekly"],
];
/** An ISO time or epoch s/ms as epoch s; null when absent or unreadable. */
function epochOf(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return Math.floor(v > 1e11 ? v / 1000 : v);
  if (typeof v !== "string" || v === "") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
}
/** A free-resets or usage-limits answer that could not be read. */
const unknownReport = (now: number, reason?: string): Record<string, unknown> =>
  reason ? { state: "unknown", reason, at: now } : { state: "unknown", at: now };
/** The generic free-resets shape (conventions/backend.md `account-resets`) from a Claude usage answer's
 *  `cedar_ember`. No `cedar_ember`, `eligible:false` or a malformed one is `unknown` (with a reason when
 *  there is one), never `reported` with 0. Throws nothing. */
export function claudeResets(d: unknown, now: number): Record<string, unknown> {
  const unknown = (reason?: string) => unknownReport(now, reason);
  const c = isObj(d) ? d.cedar_ember : undefined;
  if (!isObj(c)) return unknown();
  if (c.eligible !== true) return unknown(typeof c.ineligible_reason === "string" && c.ineligible_reason ? c.ineligible_reason : "ineligible");
  if (!Array.isArray(c.grants)) return unknown("malformed");
  const grants: Record<string, unknown>[] = [];
  for (const g of c.grants) {
    if (!isObj(g) || typeof g.id !== "string" || g.id === "") return unknown("malformed");
    const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
    const refills = [...new Set((Array.isArray(g.clears) ? g.clears : []).filter((x: unknown) => typeof x === "string").map((x: string) => CLAUDE_REFILLS[x] ?? x))];
    grants.push({
      id: g.id, label: typeof g.label === "string" && g.label ? g.label : g.id,
      left: num(g.resets_left), total: num(g.resets_total), use_by: epochOf(g.ends_at),
      refills, usable_now: g.usable_now === true && g.paused !== true,
    });
  }
  const count = grants.reduce((n, g) => n + (typeof g.left === "number" ? g.left : 0), 0);
  return { state: "reported", count, grants, at: now };
}
/** The generic usage-limits shape (conventions/backend.md `account-limits`) from a Claude usage answer:
 *  its `limits` list, or, without one, the named windows that are there. An entry of another shape makes
 *  the whole answer `unknown`/`malformed`; an answer with neither is `unknown`. Throws nothing. */
export function claudeLimits(d: unknown, now: number): Record<string, unknown> {
  const unknown = (reason?: string) => unknownReport(now, reason);
  if (!isObj(d)) return unknown();
  const limits: Limit[] = [];
  if (Array.isArray(d.limits)) {
    for (const e of d.limits) {
      if (!isObj(e) || !word(e.kind) || !(e.group == null || word(e.group)) || !numOrNone(e.percent)) return unknown("malformed");
      let model = "";
      if (e.scope != null) {
        const m = isObj(e.scope) ? e.scope.model : undefined;
        if (!isObj(m) || !word(m.display_name)) return unknown("malformed");
        model = m.display_name;
      }
      const window = word(e.group) ? e.group : e.kind;
      const label = e.kind === "session" ? "5-hour" : e.kind === "weekly_all" ? "7-day · all models"
        : e.kind === "weekly_scoped" && model ? `7-day · ${model}` : model ? `${window} · ${model}` : window;
      limits.push({ id: model ? `${e.kind}:${model.toLowerCase()}` : e.kind, label, window, used_pct: usedPct(e.percent), resets_at: epochOf(e.resets_at) });
    }
  } else {
    for (const [key, id, label, window] of CLAUDE_WINDOWS) {
      const w = d[key];
      if (w == null) continue;
      if (!isObj(w)) return unknown("malformed");
      const used = w.utilization ?? w.used_percentage;
      if (!numOrNone(used)) return unknown("malformed");
      limits.push({ id, label, window, used_pct: usedPct(used), resets_at: epochOf(w.resets_at) });
    }
    if (!limits.length) return unknown();
  }
  return { state: "reported", limits, at: now };
}
/** usage_fetch: `row` is "<session_pct>\t<session_reset>\t<weekly_pct>\t<weekly_reset>[\t<note>]". `expired`
 *  = the token's own expiresAt has passed (or a 401 on a file with no expiresAt): WHY usage is unknown;
 *  nothing is done about it — the token refreshes the next time Claude runs on that account. A 401 on a
 *  token that has not expired by its own expiresAt is `refused` (the endpoint said no; the login is fine).
 *  `resets` and `limits` are the account's free-resets and usage-limits JSON from the same answer, or null
 *  when there was no readable answer (the last one read stays). */
/** An account's OAuth access token and its expiresAt (ms, "" when absent) from `<home>/.credentials.json`, or on
 *  macOS its Keychain entry (claudeCredentials); `tok` is "" when there is none. `ended` is true when Claude Code ended the login: `claudeAiOauth.loginEnded`
 *  is a non-empty string, or `claudeAiOauth` is there with an empty access token and an empty refresh token.
 *  Only those three fields are read; the refresh token's value is never kept or printed. */
export function claudeToken(home: string, env: Env): { tok: string; exp: string; ended: boolean } {
  let cred: any;
  const c = claudeCredentials(home, env);
  try { cred = c.state === "yes" ? docs(c.json)[0] : undefined; } catch { cred = undefined; }
  let tok = "", exp = "", ended = false;
  try { const t = idx(idx(cred, "claudeAiOauth"), "accessToken"); tok = truthy(t) ? raw(t) : ""; } catch { tok = ""; }
  try { const x = idx(idx(cred, "claudeAiOauth"), "expiresAt"); exp = truthy(x) ? raw(x) : ""; } catch { exp = ""; }
  try {
    const oa = idx(cred, "claudeAiOauth");
    if (isObj(oa)) {
      const le = oa.loginEnded, rt = oa.refreshToken;
      ended = (typeof le === "string" && le !== "") || (!tok && !(typeof rt === "string" && rt !== ""));
    }
  } catch { ended = false; }
  return { tok, exp, ended };
}
const tokenExpired = (exp: string, now: number): boolean => isNum(exp) && !(Math.floor(Number(exp) / 1000) > now);
/** One Claude API call with an account's token: curl with the token on stdin (`-K -`, never in argv where
 *  `ps` shows it), the oauth beta header and the CLI User-Agent. `code` is the HTTP status, "000" when
 *  no answer came (curl could not connect, timed out, or did not run). */
async function claudeCurl(ctx: Ctx, tok: string, url: string, extra: string[], secs: number): Promise<{ code: string; body: string }> {
  const r = await spawn(ctx, ["curl", "-sS", "--max-time", String(secs), "-K", "-", "-H", "anthropic-beta: oauth-2025-04-20",
    "-H", `User-Agent: ${ctx.env.DS_CLAUDE_CLI_UA || CLAUDE_CLI_UA}`, ...extra, "-w", "\n%{http_code}", url], { stdin: `header = "Authorization: Bearer ${tok}"\n` });
  const out = chomp(new TextDecoder().decode(r.out));
  const nl = out.lastIndexOf("\n");
  const code = nl < 0 ? out : out.slice(nl + 1), body = nl < 0 ? out : out.slice(0, nl);
  return { code: /^[1-5][0-9][0-9]$/.test(code) ? code : "000", body };
}
async function usageFetch(ctx: Ctx, home: string): Promise<{ row: string; resets: string | null; limits: string | null }> {
  const unknown = "-\t-\t-\t-", expired = "-\t-\t-\t-\texpired", refused = "-\t-\t-\t-\trefused", now = nowS(ctx.env);
  const only = (row: string) => ({ row, resets: null, limits: null });
  const { tok, exp } = claudeToken(home, ctx.env);
  if (!tok) return only(unknown);
  if (tokenExpired(exp, now)) return only(expired);
  // `cedar_ember=1` adds the free-reset grants to the same answer (`skip_spend=1`: no spend figures); the
  // five_hour/seven_day figures are the same either way.
  const base = ctx.env.DS_USAGE_URL || "https://api.anthropic.com/api/oauth/usage";
  const url = `${base}${base.includes("?") ? "&" : "?"}cedar_ember=1&skip_spend=1`;
  const { code, body } = await claudeCurl(ctx, tok, url, [], 10);
  if (code === "401") return only(isNum(exp) ? refused : expired);
  if (code !== "200") return only(unknown);
  let fields: string[], first: unknown;
  try {
    const ds = docs(body);
    first = ds[0];
    const rows = ds.map((d) => {
      const p = (w: unknown) => isObj(w) ? pct(alt(idx(w, "utilization"), idx(w, "used_percentage"))) : "-";
      const rs = (w: unknown) => isObj(w) && idx(w, "resets_at") !== null ? interp(idx(w, "resets_at")) : "-";
      const fh = idx(d, "five_hour"), sd = idx(d, "seven_day");
      return tsv([p(fh), rs(fh), p(sd), rs(sd)]);
    });
    if (!rows.length) return only(unknown);
    fields = readTabs(rows[0], 4);
  } catch { return only(unknown); }
  const [s, sr, w, wr] = fields.map((f) => f || "-");
  return { row: `${s}\t${isoEpoch(ctx.env, sr)}\t${w}\t${isoEpoch(ctx.env, wr)}`, resets: JSON.stringify(claudeResets(first, now)), limits: JSON.stringify(claudeLimits(first, now)) };
}
/** A cached row is fresh when younger than the TTL and no window in its first line has reset since (a
 *  pre-reset 97% must not keep an account blocked for the rest of the TTL). */
function cached(f: string, ttl: number, now: number, failTtl?: number): string | null {
  try {
    const age = now - Math.floor(statSync(f).mtimeMs / 1000);
    if (age >= ttl) return null;
    const text = readFileSync(f, "latin1");
    const first = text === "" ? null : text.split("\n")[0].split("\t");
    // A failed check (a note, or no figures at all) is retried sooner than a good answer is refreshed.
    if (failTtl !== undefined && age >= failTtl && first && (/^(refused|stale)/.test(first[4] ?? "") || first.slice(0, 4).every((x) => x === "-"))) return null;
    const past = (x: string | undefined) => isNum(x) && Number(x) <= now;
    if (first && (past(first[1]) || past(first[3]))) return null;
    return chomp(text);
  } catch { return null; }
}
/** A refused or failed check keeps the last good figures from the cache file (whatever its age), marked
 *  `<note>@<epoch of those figures>`; a window that has reset since is blanked. No good figures: the row as is. */
function keepStale(f: string, row: string, now: number): string {
  const fields = row.split("\t");
  const note = fields[4] ?? "stale";
  if (fields[4] !== "refused" && !(fields.length === 4 && fields.every((x) => x === "-"))) return row;
  let prev: string[];
  let at: number;
  try { prev = readFileSync(f, "latin1").split("\n")[0].split("\t"); at = Math.floor(statSync(f).mtimeMs / 1000); } catch { return row; }
  if (prev.length < 4) return row;
  const m = /^(?:refused|stale)@(\d+)$/.exec(prev[4] ?? "");
  if (m) at = Number(m[1]);
  else if (prev[4]) return row;
  const win = (p: string, r: string): [string, string] => isNum(r) && Number(r) <= now ? ["-", "-"] : [p, r];
  const [s, sr] = win(prev[0], prev[1]), [w, wr] = win(prev[2], prev[3]);
  if (![s, w].some((x) => isNum(x))) return row;
  return `${s}\t${sr}\t${w}\t${wr}\t${note}@${at}`;
}
function cache(f: string, row: string, enc: BufferEncoding = "latin1"): void {
  const tmp = `${f}.${process.pid}`;
  try { writeFileSync(tmp, row, enc); renameSync(tmp, f); } catch { rmSync(tmp, { force: true }); }
}
/** muse_usage: the Muse row, from `muse usage --json` (no model turn, no quota), same cache and TTL.
 *  `reason == "server_sent_no_usage"` is a normal state (a new window, before first use): `-` numbers plus
 *  the note "no usage yet in this window", never 0% used. `reason == "no_allowance"` (billing not set up
 *  or failed) is `-` numbers plus the generic note "out of credits", which the loop holds the account on
 *  (bin/loop/capacity/credits.ts; provider words stay here). Any other failure prints NO row (usage stays
 *  unknown, never exhausted) plus one stderr line, and the miss is cached (an empty file). */
async function museUsage(ctx: Ctx, dir: string, ttl: number, now: number, id: string): Promise<string> {
  if (!Bun.which("muse", { PATH: ctx.env.PATH ?? "" })) return "";
  const f = `${dir}/muse-${id}.tsv`;
  let row = cached(f, ttl, now);
  if (row === null) {
    row = "";
    const r = await spawn(ctx, ["muse", "usage", "--json"], { cwd: dir });
    if (r.code === 0) {
      try {
        const rows: string[] = [];
        for (const d of docs(new TextDecoder().decode(r.out))) {
          const rst = (v: unknown) => typeof v === "number" ? String(Math.floor(v / 1000)) : "-";
          if (idx(d, "schemaVersion") === 1 && idx(d, "reason") === "server_sent_no_usage") rows.push(tsv(["-", "-", "-", "-", "no usage yet in this window"]));
          if (idx(d, "schemaVersion") === 1 && idx(d, "reason") === "no_allowance") rows.push(tsv(["-", "-", "-", "-", "out of credits"]));
          if (idx(d, "schemaVersion") === 1 && idx(d, "reason") === null && isObj(idx(d, "allowance"))) {
            const a = idx(d, "allowance");
            rows.push(tsv([pct(idx(idx(a, "window"), "usedPercent")), rst(idx(idx(a, "window"), "resetsAtMs")),
              pct(idx(idx(a, "weekly"), "usedPercent")), rst(idx(idx(a, "weekly"), "resetsAtMs"))]));
          }
        }
        row = rows.join("\n");
      } catch { row = ""; }
    }
    if (!row) ctx.err("orca adapter: muse usage unavailable (no login, error, or unexpected output); no muse row\n");
    cache(f, row);
  }
  return row ? `muse\t${id}\t${row}\n` : "";
}
/** The free-resets shape (conventions/backend.md `account-resets`) from codex app-server's
 *  `rateLimitResetCredits`. `credits: null` is a count with no detail rows (an empty list); the count is
 *  `availableCount` (the backend may cap the list). Absent or malformed is `unknown`. Throws nothing. */
export function codexResets(s: unknown, now: number): Record<string, unknown> {
  const unknown = (reason?: string) => unknownReport(now, reason);
  if (!isObj(s)) return unknown();
  if (typeof s.availableCount !== "number" || !Number.isFinite(s.availableCount)) return unknown("malformed");
  if (s.credits !== null && s.credits !== undefined && !Array.isArray(s.credits)) return unknown("malformed");
  const grants: Record<string, unknown>[] = [];
  for (const c of Array.isArray(s.credits) ? s.credits : []) {
    if (!isObj(c) || typeof c.id !== "string" || c.id === "") return unknown("malformed");
    const label = [c.title, c.description].find((x) => typeof x === "string" && x !== "");
    const kind = typeof c.resetType === "string" ? c.resetType : "unknown";
    const avail = c.status === "available";
    grants.push({
      id: c.id, label: label ?? c.id, left: avail ? 1 : 0, total: 1, use_by: epochOf(c.expiresAt),
      refills: kind === "codexRateLimits" ? ["session", "weekly"] : [kind], usable_now: avail,
    });
  }
  return { state: "reported", count: Math.max(0, Math.floor(s.availableCount)), grants, at: now };
}
/** The usage-limits shape (conventions/backend.md `account-limits`) from codex app-server's rate-limits
 *  read: each window of each `rateLimitsByLimitId` bucket, or of `rateLimits` when there is no such map.
 *  A window's length picks session or weekly as codexUsage's columns do. Throws nothing. */
export function codexLimits(res: unknown, now: number): Record<string, unknown> {
  const unknown = (reason?: string) => unknownReport(now, reason);
  if (!isObj(res)) return unknown();
  const map = res.rateLimitsByLimitId ?? (res.rateLimits == null ? null : { codex: res.rateLimits });
  if (map === null) return unknown();
  if (!isObj(map)) return unknown("malformed");
  const limits: Limit[] = [];
  for (const [limitId, snap] of Object.entries(map)) {
    if (!isObj(snap)) return unknown("malformed");
    const name = word(snap.limitName) ? snap.limitName : limitId;
    for (const [k, dflt] of [["primary", "session"], ["secondary", "weekly"]] as const) {
      const w = snap[k];
      if (w == null) continue;
      if (!isObj(w) || !numOrNone(w.usedPercent) || !numOrNone(w.windowDurationMins)) return unknown("malformed");
      const mins = typeof w.windowDurationMins === "number" ? w.windowDurationMins : null;
      limits.push({
        id: `${limitId}:${k}`, label: mins === null ? name : `${name} · ${windowLength(mins)}`,
        window: mins === null ? dflt : codexSlot(mins), used_pct: usedPct(w.usedPercent), resets_at: epochOf(w.resetsAt),
      });
    }
  }
  return { state: "reported", limits, at: now };
}
/** Up to 300 minutes is the session window, longer the weekly one. */
const codexSlot = (mins: number): "session" | "weekly" => mins <= 300 ? "session" : "weekly";
/** A window length in words: whole days as `N-day`, anything else as `N-hour` (one decimal at most). */
const windowLength = (mins: number): string => mins % 1440 === 0 ? `${mins / 1440}-day` : `${Math.round(mins / 6) / 10}-hour`;
/** The rate-limits read (codexCall's `account/rateLimits/read`): its result, or null on any failure. */
async function codexRead(ctx: Ctx, cwd: string): Promise<unknown> {
  const r = await codexCall(ctx, cwd, "account/rateLimits/read");
  return r && "result" in r ? r.result ?? null : null;
}
/** One JSON-RPC exchange with `codex app-server` (stdio, one JSON object per line): initialize, the
 *  initialized notification, then `method` (with `params` when given). `{result}` or, for a JSON-RPC error,
 *  `{error: <its message>}`; null when no answer came (cannot start, exits, no answer within
 *  DS_CODEX_USAGE_TIMEOUT_S, default 15). stdin stays open until the answer (app-server exits on EOF
 *  without answering); the process is killed after. Its cwd is the usage cache dir, so the process walk
 *  never pins it on a role worktree (U152). */
type CodexAnswer = { result: unknown } | { error: string } | null;
async function codexCall(ctx: Ctx, cwd: string, method: string, params?: Record<string, unknown>): Promise<CodexAnswer> {
  if (ctx.signal?.aborted) return null;
  let p: ReturnType<typeof Bun.spawn>;
  try {
    p = Bun.spawn(["codex", "app-server"], { cwd, stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...ctx.env } as Record<string, string> });
  } catch { return null; }
  const secs = Number(ctx.env.DS_CODEX_USAGE_TIMEOUT_S || "15");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sink = p.stdin as import("bun").FileSink;
  // EOF first (app-server's own way out), then SIGTERM; SIGKILL only if it is still there 2 s later.
  const stop = () => {
    try { sink.end(); } catch { /* closed */ }
    try { p.kill("SIGTERM"); } catch { return; }
    const t = setTimeout(() => { try { p.kill("SIGKILL"); } catch { /* gone */ } }, 2000);
    t.unref?.();
    void p.exited.then(() => clearTimeout(t));
  };
  ctx.signal?.addEventListener("abort", stop, { once: true });
  const read = (async (): Promise<CodexAnswer> => {
    sink.write([
      { id: 1, method: "initialize", params: { clientInfo: { name: "dev-studio", version: "1" } } },
      { method: "initialized" },
      params ? { id: 2, method, params } : { id: 2, method },
    ].map((m) => `${JSON.stringify(m)}\n`).join(""));
    await sink.flush();
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of p.stdout as ReadableStream<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        let m: unknown;
        try { m = JSON.parse(line); } catch { continue; }
        if (!isObj(m) || (m.id !== 1 && m.id !== 2)) continue;   // notifications (configWarning, account/updated, …)
        if (m.error !== undefined) {
          const e = m.error, msg = isObj(e) && typeof e.message === "string" ? e.message : JSON.stringify(e);
          return { error: m.id === 1 ? `initialize: ${msg}` : msg };
        }
        if (m.id === 2) return { result: m.result };
      }
    }
    return null;   // exited without the answer
  })().catch(() => null);
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), secs * 1000); });
  const got = await Promise.race([read, late]);
  clearTimeout(timer);
  ctx.signal?.removeEventListener("abort", stop);
  stop();
  return got;
}
/** codex_usage: one Codex account's row from one `codex app-server` rate-limits read (`ctx` carries the
 *  account's folder env), with the muse row's cache file
 *  naming and the Claude rows' TTL, fail TTL and keepStale. Each window maps by its length: up to 300
 *  minutes is the session column, longer the weekly one (the free plan's 30-day window reads as weekly).
 *  The same answer writes `codex-<id>.resets.json` and `codex-<id>.limits.json` (read by `account-resets`
 *  and `account-limits`); a failure leaves them. No
 *  figures at all prints no row (unknown, never exhausted) plus one stderr line. */
async function codexUsage(ctx: Ctx, dir: string, ttl: number, failTtl: number, now: number, id: string): Promise<string> {
  if (!Bun.which("codex", { PATH: ctx.env.PATH ?? "" })) return "";
  const f = `${dir}/codex-${id}.tsv`;
  let row = cached(f, ttl, now, failTtl);
  if (row === null) {
    const res = await codexRead(ctx, dir);
    let fresh = "-\t-\t-\t-";
    const rl = isObj(res) ? res.rateLimits : undefined;
    if (isObj(rl)) {
      const cols: Record<"session" | "weekly", [string, string] | undefined> = { session: undefined, weekly: undefined };
      for (const [k, dflt] of [["primary", "session"], ["secondary", "weekly"]] as const) {
        const w = rl[k];
        if (!isObj(w)) continue;
        const mins = w.windowDurationMins;
        const slot = typeof mins === "number" ? codexSlot(mins) : dflt;
        const at = epochOf(w.resetsAt);
        cols[slot] ??= [pct(w.usedPercent), at === null ? "-" : String(at)];
      }
      const [s, sr] = cols.session ?? ["-", "-"], [w, wr] = cols.weekly ?? ["-", "-"];
      fresh = `${s}\t${sr}\t${w}\t${wr}`;
      cache(`${dir}/codex-${id}.resets.json`, JSON.stringify(codexResets((res as Record<string, unknown>).rateLimitResetCredits, now)), "utf8");
      cache(`${dir}/codex-${id}.limits.json`, JSON.stringify(codexLimits(res, now)), "utf8");
    }
    row = keepStale(f, fresh, now); cache(f, row);
    if (!isObj(rl)) ctx.err("orca adapter: codex usage unavailable (no login, error, timeout, or unexpected output)\n");
  }
  return row && !/^-\t-\t-\t-$/.test(row) ? `codex\t${id}\t${row}\n` : "";
}
/** The host-wide usage cache dir (shared by every project's loop). */
const usageDir = (env: Env): string => env.DS_USAGE_CACHE || `${env.XDG_CACHE_HOME || `${env.HOME}/.cache`}/dev-studio/account-usage`;
/** Writes each row as it is known, so a stderr line (muse's, codex's) lands after the rows before it. A fetched
 *  Claude answer also writes that account's free resets to `claude-<id>.resets.json` and its usage limits to
 *  `claude-<id>.limits.json` beside the row (read by `account-resets` and `account-limits`); a cached row or a
 *  failed fetch leaves those files as they are. A Codex row (and its two files) comes from one cached
 *  `codex app-server` read (codexUsage). */
export async function accountUsage(ctx: Ctx): Promise<void> {
  const env = ctx.env, dir = usageDir(env);
  const ttl = Number(env.DS_USAGE_TTL_S || "300"), failTtl = Number(env.DS_USAGE_FAIL_TTL_S || "60"), now = nowS(env);
  try { mkdirSync(dir, { recursive: true }); } catch { /* cache is best effort */ }
  const rows = (await accountList(ctx)).map((l) => readTabs(l, 3));
  // Another account of an agent is read with its kind's folder env; without one, it has no usage read.
  const others = (agent: string): [Ctx, string][] => rows.flatMap(([a, id]): [Ctx, string][] => {
    const extra = a === agent && id ? accountEnv(env, agent, id) : null;
    return extra ? [[{ ...ctx, env: { ...env, ...extra } }, id]] : [];
  });
  for (const [agent, id] of rows) {
    if (agent !== "claude" || !id) continue;
    const f = `${dir}/claude-${id}.tsv`;
    const home = accountHome(env, id);
    // An ended login is read from the credentials file before the cache: it needs no usage call, replaces any
    // old figures, and a cached `login ended` row is dropped once the file has a token again.
    if (claudeToken(home, env).ended) {
      const ended = `-\t-\t-\t-\tlogin ended · ${id === "system" ? "default config" : `CLAUDE_CONFIG_DIR=${home}`}`;
      cache(f, ended);
      ctx.out(`claude\t${id}\t${ended}\n`);
      continue;
    }
    let row = cached(f, ttl, now, failTtl);
    if (row !== null && row.split("\t")[4]?.startsWith("login ended")) row = null;
    if (row === null) {
      const got = await usageFetch(ctx, home);
      row = keepStale(f, got.row, now); cache(f, row);
      if (got.resets !== null) cache(`${dir}/claude-${id}.resets.json`, got.resets, "utf8");
      if (got.limits !== null) cache(`${dir}/claude-${id}.limits.json`, got.limits, "utf8");
    }
    ctx.out(`claude\t${id}\t${row}\n`);
  }
  for (const [c, id] of others("muse")) ctx.out(await museUsage(c, dir, ttl, now, id));
  for (const [c, id] of others("codex")) ctx.out(await codexUsage(c, dir, ttl, failTtl, now, id));
}
/** REPORT_STATES: the generic report states; anything else read from a sidecar is `unknown`. */
const REPORT_STATES = new Set(["reported", "not_reported", "unknown"]);
/** "<agent>\t<account>\t<json>" per `account-list` account, from the `<agent>-<id>.<ext>` sidecars the usage
 *  fetch writes; it calls no provider. Muse has nothing of either kind to report (`not_reported`); a missing
 *  or unreadable sidecar (an account not fetched yet, a Codex whose read never worked) is `unknown`. */
async function sidecarReport(ctx: Ctx, ext: "resets.json" | "limits.json"): Promise<void> {
  const dir = usageDir(ctx.env);
  for (const l of await accountList(ctx)) {
    const [agent, id] = readTabs(l, 3);
    if (!agent || !id) continue;
    let doc: unknown = { state: "unknown" };
    if (agent === "muse") doc = { state: "not_reported" };
    else {
      try {
        const d: unknown = JSON.parse(readFileSync(`${dir}/${agent}-${id}.${ext}`, "utf8"));
        if (isObj(d) && typeof d.state === "string" && REPORT_STATES.has(d.state)) doc = d;
      } catch { /* no sidecar: unknown */ }
    }
    ctx.out(`${agent}\t${id}\t${JSON.stringify(doc)}\n`);
  }
}
/** account-resets: each account's free limit resets. */
export const accountResets = (ctx: Ctx): Promise<void> => sidecarReport(ctx, "resets.json");
/** account-limits: every usage limit each account's provider reported. */
export const accountLimits = (ctx: Ctx): Promise<void> => sidecarReport(ctx, "limits.json");
/** account-list lines: each agent's accounts, its default first. */
export async function accountList(ctx: Ctx): Promise<string[]> {
  return ["claude", "muse", "codex"].flatMap((agent) => accountRows(ctx.env, agent).map((l) => `${agent}\t${l}`));
}

// --- account-reset-use (account-free-resets U4) -----------------------------------------------------
// Uses one free reset grant. Only the loop's account-reset fulfiller calls it, for an operator's press on
// the board or the loop's own use before a grant expires; nothing else may (tests/loop/fulfil-account-reset.test.ts greps for callers).
type ResetOutcome = "used" | "nothing_to_reset" | "no_grant" | "already_used" | "failed";
/** Claude's redeem `result` -> the generic outcome (the CLI's own words, read from claude 2.1.326). */
const CLAUDE_RESET: Record<string, ResetOutcome> = { reset: "used", already_used: "already_used", not_limited: "nothing_to_reset", unavailable: "no_grant" };
/** codex app-server's ConsumeAccountRateLimitResetCreditOutcome -> the generic outcome. */
const CODEX_RESET: Record<string, ResetOutcome> = { reset: "used", nothingToReset: "nothing_to_reset", noCredit: "no_grant", alreadyRedeemed: "already_used" };
/** Outcomes after which the cached figures and grants are known to be stale: they are dropped, so the
 *  refresh that follows reads the provider again. */
const RESET_STALE = new Set<ResetOutcome>(["used", "already_used", "no_grant"]);
const oneLine = (s: string): string => s.replace(/[\t\r\n]+/g, " ").trim().slice(0, 200);
/** The account's organization uuid from its `.claude.json` (the system login's may sit in `$HOME`). */
function claudeOrg(env: Env, id: string, home: string): string {
  for (const f of [`${home}/.claude.json`, ...(id === "system" ? [`${env.HOME}/.claude.json`] : [])]) {
    try {
      const o: unknown = JSON.parse(readFileSync(f, "utf8"));
      const org = isObj(o) && isObj(o.oauthAccount) ? o.oauthAccount.organizationUuid : undefined;
      if (typeof org === "string" && /^[A-Za-z0-9-]{1,64}$/.test(org)) return org;
    } catch { /* next */ }
  }
  return "";
}
/** Claude: `POST /api/organizations/<org>/reset_rate_limits {program:"cedar_ember", grant_id, request_id}`
 *  with the usage call's token and User-Agent. request_id is the press's key, so a retry is the same claim.
 *  null = no answer (in doubt). */
async function claudeResetUse(ctx: Ctx, id: string, grant: string, key: string): Promise<[ResetOutcome, string] | null> {
  const home = accountHome(ctx.env, id);
  const { tok, exp } = claudeToken(home, ctx.env);
  if (!tok) return ["failed", "no login token"];
  if (tokenExpired(exp, nowS(ctx.env))) return ["failed", "login expired"];
  const org = claudeOrg(ctx.env, id, home);
  if (!org) return ["failed", "no organization in .claude.json"];
  let api = "https://api.anthropic.com";
  try { if (ctx.env.DS_USAGE_URL) api = new URL(ctx.env.DS_USAGE_URL).origin; } catch { /* the default */ }
  const body = JSON.stringify({ program: "cedar_ember", grant_id: grant, request_id: key });
  const { code, body: out } = await claudeCurl(ctx, tok, `${api}/api/organizations/${org}/reset_rate_limits`,
    ["-X", "POST", "-H", "Content-Type: application/json", "--data-raw", body], 30);
  if (code === "000") return null;
  if (!code.startsWith("2")) return ["failed", oneLine(`HTTP ${code}${out ? `: ${out}` : ""}`)];
  let parsed: unknown;
  try { parsed = JSON.parse(out); } catch { return ["failed", oneLine(`unreadable answer: ${out}`)]; }
  const d: Record<string, unknown> = isObj(parsed) ? parsed : {};
  const res = d.result, reason = typeof d.reason === "string" ? d.reason : "";
  const left = typeof d.resets_left === "number" ? `resets left ${d.resets_left}` : "";
  const o = typeof res === "string" ? CLAUDE_RESET[res] : undefined;
  if (o) return [o, oneLine([reason, left].filter(Boolean).join(" · "))];
  return ["failed", oneLine([typeof res === "string" ? res : `unexpected answer ${out}`, reason].filter(Boolean).join(": "))];
}
/** Codex: `account/rateLimitResetCredit/consume {creditId, idempotencyKey}` over one app-server exchange. */
async function codexResetUse(ctx: Ctx, dir: string, grant: string, key: string): Promise<[ResetOutcome, string] | null> {
  if (!Bun.which("codex", { PATH: ctx.env.PATH ?? "" })) return ["failed", "codex is not installed"];
  const r = await codexCall(ctx, dir, "account/rateLimitResetCredit/consume", { creditId: grant, idempotencyKey: key });
  if (r === null) return null;
  if ("error" in r) return ["failed", oneLine(r.error)];
  const o = isObj(r.result) ? r.result.outcome : undefined;
  return typeof o === "string" && CODEX_RESET[o] ? [CODEX_RESET[o], ""] : ["failed", oneLine(`unexpected outcome ${JSON.stringify(o ?? null)}`)];
}
/** account-reset-use <agent> <account> <grant> <key>: "<outcome>\t<detail>" and exit 0 once the provider
 *  answered (or the call is refused before it: a bad id, no login). No answer at all is exit 1 with a
 *  stderr line and no outcome: the claim is in doubt, so the caller retries with the same key. After an
 *  outcome that makes the cached figures stale, that account's usage and resets caches are dropped. */
export async function accountResetUse(ctx: Ctx, a: string[]): Promise<number> {
  if (a.length !== 4) { ctx.err("usage: account-reset-use <agent> <account> <grant> <key>\n"); return 2; }
  const [agent, id, grant, key] = a;
  const say = (o: ResetOutcome, detail: string) => { ctx.out(`${o}\t${detail}\n`); return 0; };
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) return say("failed", "bad account id");
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(grant)) return say("failed", "bad grant id");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) return say("failed", "bad key");
  const dir = usageDir(ctx.env);
  try { mkdirSync(dir, { recursive: true }); } catch { /* codex's cwd; the call says if it cannot start */ }
  let got: [ResetOutcome, string] | null;
  if (agent === "claude") got = await claudeResetUse(ctx, id, grant, key);
  else if (agent === "codex") got = await codexResetUse({ ...ctx, env: { ...ctx.env, ...accountEnv(ctx.env, "codex", id) } }, dir, grant, key);
  else return say("failed", `${agent} has no free resets`);
  if (got === null) { ctx.err(`account-reset-use: no answer from ${agent}; the claim is in doubt, retry with the same key\n`); return 1; }
  if (RESET_STALE.has(got[0])) for (const ext of ["tsv", "resets.json", "limits.json"]) rmSync(`${dir}/${agent}-${id}.${ext}`, { force: true });
  return say(got[0], got[1]);
}


// --- in-process calls ---------------------------------------------------------------------------------
/** One account verb as the loop and the accounts refresh call it, in process: the exit code and what it wrote
 *  to stdout and stderr, as `orca.sh <verb>` gave them (the adapter's `account-*` verbs delegate to the same
 *  functions). It reads and writes the host's usage cache and calls the providers; it never runs `orca`. */
export type AccountVerb = "account-list" | "account-usage" | "account-resets" | "account-limits" | "account-reset-use";
export async function runAccount(verb: AccountVerb, args: string[] = [], env: Env = process.env, signal?: AbortSignal): Promise<{ code: number; out: string; err: string }> {
  // Test seam: DS_ACCOUNTS_PROVIDER_CMD names a program that answers the verb in place of the providers
  // (tests/accounts-refresh.sh points it at the script that fakes the backend).
  if (env.DS_ACCOUNTS_PROVIDER_CMD) {
    const r = await spawn({ env, out: () => {}, err: () => {}, signal }, [env.DS_ACCOUNTS_PROVIDER_CMD, verb, ...args]);
    return { code: r.code, out: new TextDecoder().decode(r.out), err: new TextDecoder().decode(r.err) };
  }
  let out = "", err = "";
  const dec = (b: string | Uint8Array): string => typeof b === "string" ? b : new TextDecoder().decode(b);
  const ctx: Ctx = { env, out: (b) => { out += dec(b); }, err: (b) => { err += dec(b); }, stdin: "ignore", signal };
  let code = 0;
  if (verb === "account-list") out = (await accountList(ctx)).map((l) => l + "\n").join("");
  else if (verb === "account-usage") await accountUsage(ctx);
  else if (verb === "account-resets") await accountResets(ctx);
  else if (verb === "account-limits") await accountLimits(ctx);
  else code = await accountResetUse(ctx, args);
  return { code, out, err };
}
