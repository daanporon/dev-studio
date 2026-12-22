// review-findings.ts — the file that keeps what each code review found: <git-dir>/ds-review-findings, one JSON
// line per complete review, a review with no findings included (its `findings` is []). review-unit.ts appends to it
// before it drops its pointer to the review tool's run folder, which a reboot or a cleanup empties; the reviews
// observer (bin/loop/observers/reviews.ts) copies each line into loop.db's review_findings once, by `run`.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const FINDINGS_FILE = "ds-review-findings";

export type Finding = { title: string; severity: string | null; file: string | null; line: number | null; pre_existing: boolean; reviewers: string[] };
/** `run` is the run folder's name; `reviewers` are the ones that ran, a finding's are the ones that reported it. */
export type ReviewRecord = { run: string; at: number; head: string; reviewers: string[]; findings: Finding[] };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const objs = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

const finding = (f: Obj, preExisting = false): Finding => ({
  title: str(f.title) ?? "", severity: str(f.severity), file: str(f.file), line: Number.isInteger(f.line) ? f.line as number : null,
  pre_existing: preExisting || f.pre_existing === true, reviewers: strs(f.reviewers),
});

/** The record of one report (the run folder's review.json). `findings` is normally the whole list and the other two
 *  are parts of it, so a finding in more than one list is kept once. */
export function reviewRecord(report: unknown, run: string, head: string, at: number): ReviewRecord {
  const r = isObj(report) ? report : {};
  const all = [...objs(r.pre_existing_findings).map((f) => finding(f, true)), ...objs(r.findings).map((f) => finding(f)), ...objs(r.actionable_findings).map((f) => finding(f))];
  const seen = new Set<string>();
  const findings = all.filter((f) => { const k = JSON.stringify([f.title, f.file, f.line]); return !seen.has(k) && Boolean(seen.add(k)); });
  return { run, at, head, reviewers: strs(r.reviewers), findings };
}

const read = (gdir: string): string => { try { return readFileSync(join(gdir, FINDINGS_FILE), "utf8"); } catch { return ""; } };

/** Append one review. A line an earlier write left torn is closed first, so it cannot swallow this one. */
export function appendReview(gdir: string, r: ReviewRecord): void {
  const was = read(gdir);
  appendFileSync(join(gdir, FINDINGS_FILE), `${was && !was.endsWith("\n") ? "\n" : ""}${JSON.stringify(r)}\n`);
}

/** Every whole line of the file; a torn or foreign line is skipped. */
export function readReviews(gdir: string): ReviewRecord[] {
  const out: ReviewRecord[] = [];
  for (const line of read(gdir).split("\n")) {
    if (!line) continue;
    let v: unknown;
    try { v = JSON.parse(line); } catch { continue; }
    if (!isObj(v) || !str(v.run) || !Number.isInteger(v.at) || !Array.isArray(v.findings)) continue;
    out.push({ run: v.run as string, at: v.at as number, head: str(v.head) ?? "", reviewers: strs(v.reviewers), findings: objs(v.findings).map((f) => finding(f)) });
  }
  return out;
}
