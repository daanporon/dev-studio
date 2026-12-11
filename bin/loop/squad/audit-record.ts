// audit-record.ts — when a dev-studio self-review round runs Anthropic's prompt-audit and harness-audit.
// The record state/<label>/notes/audits/last-run.json (written only by `ds review audited`) says what the
// last audit saw; `auditFacts` compares it with now by fixed rules and `ds review-input` prints the result.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { rosterLines } from "../../lib/operator";
import { ownText } from "../../lib/settings-rows.ts";
import { spawn } from "../io/orca.ts";
import { targetRef } from "../io/tidy.ts";
import type { Store } from "../core/store.ts";

export const AUDITS = ["prompt-audit", "harness-audit"] as const;
export type Audit = (typeof AUDITS)[number];
export const CHURN_PCT = 25;
// The instruction text churn is counted over.
const TEXT = ["AGENTS.md", "roles", "studio", "conventions"];
const CHECKOUT = join(import.meta.dir, "../../..");

export type AuditRecord = { at: number; commit: string; findings: string; models: Record<string, string>; upstream: Record<string, string> };
export type AuditFacts = {
  last: { at: number; commit: string; findings: string } | null;
  fired: string[];
  churn_pct: number | null;
  unavailable: string[];
};
export type AuditDeps = {
  checkout: string;
  /** The newest upstream commit on that checklist; throws with the reason. */
  upstream: (audit: Audit) => Promise<string>;
  models: (s: Store, label: string) => Record<string, string>;
};

/** Every role and fallback model of a project, from the rows `ds roles list <label>` prints. */
export function roleModels(s: Store, label: string): Record<string, string> {
  const dflt = readFileSync(join(CHECKOUT, "conventions", "roles.conf"), "utf8");
  const out: Record<string, string> = {};
  const named = (agent: string, model: string) => (agent === "claude" ? model : `${agent}:${model}`);
  for (const line of rosterLines(ownText(label, "roles.conf", s.root), dflt)) {
    const [role, agent = "", model = "", , , fallbacks = ""] = line.split(/[ \t]+/).filter(Boolean);
    out[role] = named(agent, model);
    if (fallbacks && fallbacks !== "-") out[`${role} fallbacks`] = fallbacks;
  }
  return out;
}

async function upstreamCommit(audit: Audit): Promise<string> {
  const path = `skills/claude-api/shared/${audit}.md`;
  const r = await spawn([process.env.DS_GH || "gh", "api", `repos/anthropics/skills/commits?path=${path}&per_page=1`, "--jq", ".[0].sha"], {}, 10_000);
  const sha = r.out.trim();
  if (r.code !== 0) throw new Error(r.err.trim().split("\n")[0] || `gh exited ${r.code}`);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`GitHub listed no commit for ${path}`);
  return sha;
}

export const auditDeps: AuditDeps = { checkout: CHECKOUT, upstream: upstreamCommit, models: roleModels };

export const recordPath = (s: Store, label: string): string => join(s.root, label, "notes", "audits", "last-run.json");

const reason = (e: unknown): string => String((e as Error).message ?? e).replace(/\s+/g, " ").trim().slice(0, 200);
const day = (e: number) => new Date(e * 1000).toISOString().slice(0, 10);
const gitOf = (checkout: string) => (...args: string[]) => spawn(["git", "-C", checkout, "-c", "core.quotePath=false", ...args], {}, 60_000);

// null: no record. A record that cannot be read throws.
function readRecord(path: string): AuditRecord | null {
  if (!existsSync(path)) return null;
  const r = JSON.parse(readFileSync(path, "utf8")) as AuditRecord;
  if (!r || typeof r.at !== "number" || typeof r.commit !== "string" || typeof r.findings !== "string" || !r.models || !r.upstream)
    throw new Error("a field is missing");
  return r;
}

// Added plus deleted lines since `commit`, over twice the lines there were at `commit`, rounded down.
async function churnSince(checkout: string, commit: string): Promise<number> {
  const git = gitOf(checkout);
  const known = await git("rev-parse", "--verify", "-q", `${commit}^{commit}`);
  if (known.code !== 0) throw new Error(`git cannot find commit ${commit}`);
  const ref = await targetRef(checkout) ?? "HEAD";
  const diff = await git("diff", "--numstat", `${commit}..${ref}`, "--", ...TEXT);
  const lines = await git("grep", "-c", "", commit, "--", ...TEXT);
  if (diff.code !== 0 || lines.code !== 0) throw new Error("git could not compare the instruction files");
  const changed = diff.out.split("\n").reduce((n, l) => {
    const [add, del] = l.split("\t");
    return n + (Number(add) || 0) + (Number(del) || 0);
  }, 0);
  const total = lines.out.split("\n").reduce((n, l) => n + (Number(l.slice(l.lastIndexOf(":") + 1)) || 0), 0);
  if (!total) throw new Error(`no instruction text at ${commit}`);
  return Math.floor((changed * 100) / (2 * total));
}

export async function auditFacts(s: Store, label: string, deps: AuditDeps = auditDeps): Promise<AuditFacts> {
  const none = (unavailable: string[] = []): AuditFacts => ({ last: null, fired: ["no audit recorded"], churn_pct: null, unavailable });
  let rec: AuditRecord | null;
  try { rec = readRecord(recordPath(s, label)); } catch (e) { return none([`record: not read: ${reason(e)}`]); }
  if (!rec) return none();
  const fired: string[] = [], unavailable: string[] = [];

  const now = deps.models(s, label);
  for (const role of [...new Set([...Object.keys(rec.models), ...Object.keys(now)])].sort()) {
    const was = rec.models[role], is = now[role];
    if (was !== is) fired.push(`model ${role} ${was ?? "(none)"} → ${is ?? "(none)"}`);
  }

  const looked = await Promise.all(AUDITS.map(async (audit) => {
    try { return { audit, sha: await deps.upstream(audit) }; } catch (e) { return { audit, why: reason(e) }; }
  }));
  for (const l of looked) {
    if ("why" in l) { unavailable.push(`upstream: not checked: ${l.why}`); continue; }
    const was = String(rec.upstream[l.audit] ?? "");
    // A record may hold a short sha.
    if (!was || !(l.sha.startsWith(was) || was.startsWith(l.sha))) fired.push(`upstream ${l.audit} ${was.slice(0, 10) || "(none)"} → ${l.sha.slice(0, 10)}`);
  }

  let churn: number | null = null;
  try {
    churn = await churnSince(deps.checkout, rec.commit);
    if (churn >= CHURN_PCT) fired.push(`instruction churn ${churn}%`);
  } catch (e) { unavailable.push(`churn: not counted: ${reason(e)}`); }

  return { last: { at: rec.at, commit: rec.commit, findings: rec.findings }, fired, churn_pct: churn, unavailable: [...new Set(unavailable)] };
}

export function auditLines(a: AuditFacts): string[] {
  const L = ["## Audit triggers"];
  const short = a.last?.commit.slice(0, 8);
  if (a.last) L.push(`- last audit: ${day(a.last.at)} on ${short} — findings ${a.last.findings}`);
  L.push(...a.fired.map((f) => `- fired: ${f}`), ...a.unavailable.map((u) => `- ${u}`));
  if (a.churn_pct !== null) L.push(`- instruction churn since ${short}: ${a.churn_pct}% (${a.churn_pct < CHURN_PCT ? "under" : "at or over"} ${CHURN_PCT}%)`);
  if (!a.fired.length) L.push("- none fired");
  L.push("");
  return L;
}

/** Writes the record of an audit just run. Throws, naming what it refuses. */
export async function recordAudit(s: Store, label: string, run: { commit: string; findings: string; at: number }, deps: AuditDeps = auditDeps): Promise<{ path: string; record: AuditRecord }> {
  const found = await gitOf(deps.checkout)("rev-parse", "--verify", "-q", `${run.commit}^{commit}`);
  const commit = found.out.trim();
  if (found.code !== 0 || (await gitOf(deps.checkout)("merge-base", "--is-ancestor", commit, "HEAD")).code !== 0)
    throw new Error(`commit '${run.commit}' is not in the history of ${deps.checkout}`);
  // A relative path is read from here, else from beside the state root (`state/<label>/…`).
  const base = dirname(s.root);
  const file = (isAbsolute(run.findings) ? [run.findings] : [resolve(run.findings), join(base, run.findings)]).find((f) => existsSync(f));
  if (!file) throw new Error(`no findings file at '${run.findings}'`);
  const under = relative(base, file);
  const upstream: Record<string, string> = {};
  for (const audit of AUDITS) {
    try { upstream[audit] = await deps.upstream(audit); } catch (e) { throw new Error(`the upstream commit of ${audit}.md was not looked up: ${reason(e)}`); }
  }
  const record: AuditRecord = { at: run.at, commit, findings: under.startsWith("..") ? file : under, models: deps.models(s, label), upstream };
  const path = recordPath(s, label);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(record, null, 2) + "\n");
  renameSync(`${path}.tmp`, path);
  return { path, record };
}
