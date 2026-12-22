// review-found.ts — "What reviews found" in `ds review-input`: what code review found in one project, from
// review_findings, for the round's window and the one before it (same length, ending where it starts). It only
// counts and lists; the round's Thinker groups the findings by kind.
import type { Row, Store } from "../core/store.ts";

export const FOUND_CAP = 100;   // findings listed per window

// `times`: the reviews of one unit that reported it (a finding left standing comes back in the next review).
export type Found = { title: string; severity: string | null; line: number | null; in: string; pre_existing: boolean; times: number };
export type FoundWindow = {
  reviews: number;
  findings: number;
  // Per kind of reviewer: in how many reviews it ran, and in how many it reported something.
  reviewers: { name: string; ran: number; found: number }[];
  files: { file: string; items: Found[] }[];
  // What the cap hides.
  left_out: { findings: number; files: number };
};
export type ReviewsFound = { now: FoundWindow; before: FoundWindow };

const names = (v: unknown): string[] => { try { const a = JSON.parse(String(v)); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
const clip = (s: unknown, max: number) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > max ? t.slice(0, max - 1) + "…" : t; };
const rank = (severity: string | null) => severity ?? "~";   // P0 first, none last

function windowFound(rows: Row[], where: (r: Row) => string): FoundWindow {
  const review = (r: Row) => `${r.host}\0${r.run}`;
  const ran = new Map<string, Set<string>>(), found = new Map<string, Set<string>>();
  const mark = (into: Map<string, Set<string>>, name: string, run: string) => { (into.get(name) ?? into.set(name, new Set()).get(name)!).add(run); };
  const byFinding = new Map<string, Found & { file: string; runs: Set<string> }>();
  let reviews = 0;
  for (const r of rows) {
    if (Number(r.n) === 0) {
      reviews++;
      for (const name of names(r.reviewers)) mark(ran, name, review(r));
      continue;
    }
    for (const name of names(r.reviewers)) mark(found, name, review(r));
    const file = String(r.file ?? "") || "(no file)", title = clip(r.title, 160);
    const key = JSON.stringify([r.squad, r.slug, file, title]);
    const have = byFinding.get(key);
    if (have) { have.times = have.runs.add(review(r)).size; have.line = r.line === null ? have.line : Number(r.line); continue; }
    byFinding.set(key, { file, title, severity: r.severity as string | null, line: r.line === null ? null : Number(r.line), in: where(r), pre_existing: !!r.pre_existing, times: 1, runs: new Set([review(r)]) });
  }
  const files = new Map<string, Found[]>();
  for (const { file, runs, ...f } of byFinding.values()) (files.get(file) ?? files.set(file, []).get(file)!).push(f);
  const ordered = [...files].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const shown: FoundWindow["files"] = [];
  let room = FOUND_CAP;
  for (const [file, items] of ordered) {
    if (room <= 0) break;
    const take = items.sort((a, b) => rank(a.severity).localeCompare(rank(b.severity))).slice(0, room);
    room -= take.length;
    shown.push({ file, items: take });
  }
  const listed = FOUND_CAP - room;
  return {
    reviews, findings: byFinding.size,
    reviewers: [...new Set([...ran.keys(), ...found.keys()])].map((name) => ({ name, ran: ran.get(name)?.size ?? 0, found: found.get(name)?.size ?? 0 }))
      .sort((a, b) => b.ran - a.ran || a.name.localeCompare(b.name)),
    files: shown,
    left_out: { findings: byFinding.size - listed, files: ordered.length - shown.length },
  };
}

// null: nothing was saved for this project in either window.
export function reviewsFound(s: Store, project: string, since: number, until: number): ReviewsFound | null {
  const start = since - (until - since);
  const rows = s.db.query("SELECT * FROM review_findings WHERE project = ? AND at >= ? AND at <= ? ORDER BY at, host, run, n").all(project, start, until) as Row[];
  if (!rows.length) return null;
  const prs = new Map((s.db.query("SELECT squad, slug, pr FROM units WHERE project = ?").all(project) as Row[])
    .map((u) => [`${u.squad}/${u.slug}`, String(u.pr ?? "")]));
  const where = (r: Row) => {
    const unit = `${r.squad}/${r.slug}`, pr = prs.get(unit);
    return pr ? (/^\d+$/.test(pr) ? `#${pr}` : pr) : unit;
  };
  return { now: windowFound(rows.filter((r) => Number(r.at) >= since), where), before: windowFound(rows.filter((r) => Number(r.at) < since), where) };
}

export function renderFound(x: ReviewsFound | null): string[] {
  const L = ["## What reviews found"];
  if (!x) return [...L, "- no code review was saved for this project in this window or the one before", ""];
  const part = (head: string, w: FoundWindow) => {
    if (!w.reviews && !w.findings) { L.push("", `### ${head}: no review saved`); return; }
    L.push("", `### ${head}: ${w.reviews} reviews, ${w.findings} findings`);
    if (w.reviewers.length) L.push(`- reviewers (reviews run / reviews it found something in): ${w.reviewers.map((r) => `${r.name} ${r.ran}/${r.found}`).join(", ")}`);
    for (const f of w.files) {
      L.push(`#### ${f.file}`, ...f.items.map((i) => `- ${i.severity ?? "-"}${i.line === null ? "" : ` line ${i.line}`}: ${i.title} (${i.in}${i.times > 1 ? `, in ${i.times} reviews` : ""}${i.pre_existing ? ", already there before the change" : ""})`));
    }
    if (w.left_out.findings) L.push(`- left out: ${w.left_out.findings} more findings, ${w.left_out.files} files not named at all`);
  };
  part("This window", x.now);
  part("The window before", x.before);
  return [...L, ""];
}
