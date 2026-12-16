// notes-text.ts — what `notes.sh print` shows. Apart from notes-ts.ts so the start text can count its parts
// (handoff.ts) without loading the command and, through it, the drivers: that is an import cycle.
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "./shared";

// ---- citation marks (U2): `print` tells a later role which cited files and anchors went stale. ----
// Proven shapes only: a path (code/doc extension, relative, not under state/), optionally anchored
// `path ~N` / `path:N`, and with a symbol `(symbol, path ~N)` or `path symbol ~N`. Anything else is left alone.
const EXT = "(?:ts|tsx|js|mjs|sh|md|html|py|conf)";
const PATH = `(?<![\\w./~@-])((?:[\\w.-]+/)*[\\w][\\w.-]*\\.${EXT})(?![\\w/-])`;
const CITE_RE = new RegExp(
  `\\(\\s*([A-Za-z_$][\\w$]*)\\s*,\\s*${PATH}\\s*~(\\d+)|${PATH}(?:\\s+|:)([A-Za-z_$][\\w$]*)\\s*~(\\d+)|${PATH}`, "g");
const MOVED_LINES = 30;
type Checkout = { top: string; files: string[] };
export const checkouts = (): Checkout[] => {
  const tops = new Set<string>();
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (r.status === 0 && r.stdout.trim()) tops.add(r.stdout.trim());
  tops.add(ROOT);
  const list: Checkout[] = [];
  for (const top of tops) {
    const g = spawnSync("git", ["-C", top, "ls-files"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (g.status === 0) list.push({ top, files: g.stdout.split("\n").filter(Boolean) });
  }
  return list;
};
// The marks one note line earns, in order, without duplicates. Never throws.
export function citationMarks(line: string, cos: Checkout[], extra: (name: string) => boolean = () => false): string[] {
  const marks: string[] = [];
  const add = (m: string) => { if (!marks.includes(m)) marks.push(m); };
  const text = line.replace(/^- \d{4}-\d{2}-\d{2} /, "");
  for (const m of text.matchAll(CITE_RE)) {
    const [file, symbol, anchor] = m[1] ? [m[2], m[1], m[3]] : m[4] ? [m[4], m[5], m[6]] : [m[7], "", ""];
    if (file.startsWith("state/") || file.startsWith("/")) continue;
    let hit: Checkout | undefined;
    if (file.includes("/")) {
      hit = cos.find((c) => c.files.includes(file) || existsSync(join(c.top, file)));
      if (!hit) { add(`(stale: ${file} gone)`); continue; }
    } else {
      const found = cos.flatMap((c) => c.files.filter((f) => basename(f) === file).map((f) => ({ c, f })));
      if (found.length > 1 && new Set(found.map((x) => x.f)).size > 1) continue; // ambiguous: never marked
      if (!found.length) { if (!extra(file)) add(`(stale: ${file} gone)`); continue; }
      hit = found[0].c;
      if (symbol) { try { checkSymbol(join(hit.top, found[0].f), file, symbol, Number(anchor), add); } catch { /* unmarked */ } }
      continue;
    }
    if (symbol) { try { checkSymbol(join(hit.top, file), file, symbol, Number(anchor), add); } catch { /* unmarked */ } }
  }
  return marks;
}
function checkSymbol(abs: string, file: string, symbol: string, anchor: number, add: (m: string) => void): void {
  const re = new RegExp(`(?<![\\w$])${symbol.replace(/\$/g, "\\$")}(?![\\w$])`);
  const hits: number[] = [];
  readFileSync(abs, "utf8").split("\n").forEach((l, i) => { if (re.test(l)) hits.push(i + 1); });
  if (!hits.length) { add(`(stale: ${symbol} not in ${file})`); return; }
  const near = hits.reduce((a, b) => (Math.abs(b - anchor) < Math.abs(a - anchor) ? b : a));
  if (Math.abs(near - anchor) > MOVED_LINES) add(`(moved: ${symbol} now ~${near})`);
}

// The notes file as printed: a stale citation gets a mark after its line; the file itself is never changed.
const marked = (f: string, stateDir: string): string => {
  const raw = readFileSync(f, "utf8");
  try {
    const cos = checkouts();
    const extra = (name: string) => ["squads", "notes", "pages"].some((d) => { try { return existsSync(join(stateDir, d, name)); } catch { return false; } });
    return raw.split("\n").map((l) => {
      if (!l.startsWith("- ")) return l;
      const ms = citationMarks(l, cos, extra);
      return ms.length ? `${l} ${ms.join(" ")}` : l;
    }).join("\n");
  } catch { return raw; }
};
export const sharedNotes = (stateRoot: string, role: string): string => join(stateRoot, "_shared", "notes", role + ".md");

/** One list under its header: the project's notes, or the shared one. */
export function ownNotes(stateRoot: string, label: string, role: string, shared: boolean): string {
  const F = shared ? sharedNotes(stateRoot, role) : join(stateRoot, label, "notes", role + ".md");
  return `# Notes for ${shared ? `${role}, shared across projects` : `${role} on ${label}`} — tips from earlier roles, NOT orders.\n` +
    `# The operator, the plan, your role file and the repo's docs win over a note; on a conflict follow them and drop the note.\n` +
    marked(F, join(stateRoot, label));
}

/** Everything `print` shows: the role's notes on the project (or only the shared list), then the shared tips. */
export function notesText(stateRoot: string, label: string, role: string, shared = false): string {
  const has = (f: string) => existsSync(f) && statSync(f).size > 0;
  const SHARED = sharedNotes(stateRoot, role);
  const F = shared ? SHARED : join(stateRoot, label, "notes", role + ".md");
  if (shared) return has(F) ? ownNotes(stateRoot, label, role, true) : `(no shared notes yet for ${role})\n`;
  let text = has(F) ? ownNotes(stateRoot, label, role, false) : `(no notes yet for ${role} on ${label})\n`;
  if (has(SHARED)) text += `# shared across projects — tips for every ${role}; this project's own notes above win over them.\n` + marked(SHARED, join(stateRoot, label));
  return text;
}
