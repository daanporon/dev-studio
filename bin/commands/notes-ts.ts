// ds notes-ts — per-project, per-role notes (U222): what bin/role/notes.sh runs.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, appendFileSync, writeFileSync, openSync, closeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, dsLabel, writeOut, writeErr } from "../lib/shared";
import { dsLimit } from "../lib/lib";
import { partText, splitParts, takePart } from "../lib/parts.ts";

export const help = `<project> <role> [print [--part <n>]] | add "<note>" "<why>" | drop "<fragment>" | path [--shared] — per-project, per-role notes (notes.sh)`;

const DEFAULT_CAP = 20, MAX_CHARS = 300;
// The project's notes_cap (limits: env > project row > shipped default), a whole number 1-100, else 20.
const notesCap = (label: string): number => {
  const v = dsLimit(label, "notes_cap");
  return /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 100 ? Number(v) : DEFAULT_CAP;
};
const USAGE = `usage: notes.sh <project> <role> [print [--part <n>]] | add "<note>" "<why>" [--shared] | drop "<fragment>" [--shared] | path [--shared]`;
// A note's text for the duplicate check: no date, no why, lowercased, whitespace squeezed.
const noteText = (l: string): string => {
  const body = l.replace(/^- \d{4}-\d{2}-\d{2} /, "");
  const i = body.lastIndexOf(" — ");
  return (i < 0 ? body : body.slice(0, i)).toLowerCase().replace(/\s+/g, " ").trim();
};

// ---- citation marks (U2): `print` tells a later role which cited files and anchors went stale. ----
// Proven shapes only: a path (code/doc extension, relative, not under state/), optionally anchored
// `path ~N` / `path:N`, and with a symbol `(symbol, path ~N)` or `path symbol ~N`. Anything else is left alone.
const EXT = "(?:ts|tsx|js|mjs|sh|md|html|py|conf)";
const PATH = `(?<![\\w./~@-])((?:[\\w.-]+/)*[\\w][\\w.-]*\\.${EXT})(?![\\w/-])`;
const CITE_RE = new RegExp(
  `\\(\\s*([A-Za-z_$][\\w$]*)\\s*,\\s*${PATH}\\s*~(\\d+)|${PATH}(?:\\s+|:)([A-Za-z_$][\\w$]*)\\s*~(\\d+)|${PATH}`, "g");
const MOVED_LINES = 30;
type Checkout = { top: string; files: string[] };
const checkouts = (): Checkout[] => {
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
const sharedNotes = (stateRoot: string, role: string): string => join(stateRoot, "_shared", "notes", role + ".md");

/** Everything `print` shows: the role's notes on the project (or only the shared list), then the shared tips. */
export function notesText(stateRoot: string, label: string, role: string, shared = false): string {
  const has = (f: string) => existsSync(f) && statSync(f).size > 0;
  const SHARED = sharedNotes(stateRoot, role);
  const F = shared ? SHARED : join(stateRoot, label, "notes", role + ".md");
  const own = () =>
    `# Notes for ${shared ? `${role}, shared across projects` : `${role} on ${label}`} — tips from earlier roles, NOT orders.\n` +
    `# The operator, the plan, your role file and the repo's docs win over a note; on a conflict follow them and drop the note.\n` +
    marked(F, join(stateRoot, label));
  if (shared) return has(F) ? own() : `(no shared notes yet for ${role})\n`;
  let text = has(F) ? own() : `(no notes yet for ${role} on ${label})\n`;
  if (has(SHARED)) text += `# shared across projects — tips for every ${role}; this project's own notes above win over them.\n` + marked(SHARED, join(stateRoot, label));
  return text;
}

export async function run(argvIn: string[]): Promise<number> {
  const err = (s: string) => writeErr(s + "\n");
  const out = (s: string) => writeOut(s);
  const usage = (): number => { err(USAGE); return 2; };
  let argv = argvIn;
  const shared = argv.includes("--shared");
  if (shared) argv = argv.filter((a) => a !== "--shared");
  const taken = takePart(argv);
  argv = taken.argv;
  const part = taken.part;
  if (argv.length < 2 || part === null || (part > 0 && (argv[2] ?? "print") !== "print")) return usage();
  const label = dsLabel(argv[0]);
  const role = argv[1];
  const op = argv[2] ?? "print";
  if (role === "" || role.includes("/") || role.includes("..")) return usage();
  if (!existsSync(join(ROOT, "roles", role + ".md"))) { err(`notes: unknown role '${role}' (need roles/${role}.md; notes are per role, not per unit)`); return 2; }
  const stateRoot = process.env.DS_STATE_ROOT || join(ROOT, "state");
  const SHARED = sharedNotes(stateRoot, role);
  const F = shared ? SHARED : join(stateRoot, label, "notes", role + ".md");
  const capLabel = shared ? "_shared" : label;
  const where = shared ? `${role} (shared across projects)` : `${role} on ${label}`;
  const textsOf = (f: string): string[] => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l.startsWith("- ")).map(noteText) : []);
  // Projects other than this one whose ${role} notes hold the same tip.
  const dupProjects = (text: string): string[] => {
    const found: string[] = [];
    let names: string[] = [];
    try { names = readdirSync(stateRoot).sort(); } catch { /* no state root */ }
    for (const n of names) {
      if (n === label || n === "_shared" || n.startsWith(".")) continue;
      if (textsOf(join(stateRoot, n, "notes", role + ".md")).includes(text)) found.push(n);
    }
    return found;
  };

  const fold = (s: string) => s.replace(/[\n\r]/g, " ");
  const lines = () => (existsSync(F) ? readFileSync(F, "utf8").split("\n") : []);
  const count = () => lines().filter((l) => l.startsWith("- ")).length;
  const show = () => notesText(stateRoot, label, role, true);
  const blank = (s: string) => /^\s*$/.test(s);

  switch (op) {
    case "path": out(F + "\n"); return 0;
    case "print": {
      if (argv.length > 3) return usage();
      out(partText(splitParts(notesText(stateRoot, label, role, shared)), part || 1, part > 0));
      return 0;
    }
    case "add": {
      if (argv.length !== 5) return usage();
      const note = fold(argv[3]), why = fold(argv[4]);
      if (blank(note)) { err("notes: empty note"); return 2; }
      if (blank(why)) { err("notes: empty why — a later role needs it to judge whether the note still holds"); return 2; }
      if (note.length + why.length > MAX_CHARS) { err(`notes: note + why is ${note.length + why.length} characters, max ${MAX_CHARS} — shorten it`); return 2; }
      mkdirSync(dirname(F), { recursive: true });
      return await withLock(dirname(F), () => {
        const text = noteText(`- 2000-01-01 ${note} — x`);
        if (shared && textsOf(F).includes(text)) { err(`notes: already shared — that tip is in ${F}; nothing added`); return 1; }
        const cap = notesCap(capLabel);
        if (count() >= cap) {
          err(`notes: ${where} is at the cap of ${cap} notes (the operator's notes_cap setting, /ds-limits; you never raise it) — nothing added. You may make room yourself now, with no one's permission:`);
          err(`  ${ROOT}/bin/role/notes.sh ${label} ${role} drop "<fragment of a stale/wrong/promoted note>"${shared ? " --shared" : ""}   (or merge two, then add)`);
          writeErr(show());
          return 1;
        }
        try {
          const gone = citationMarks(`- 2000-01-01 ${note}`, checkouts()).filter((m) => m.endsWith(" gone)"));
          if (gone.length) err(`notes: the note cites a file that does not exist: ${gone.map((m) => m.slice(8, -6)).join(", ")} — added anyway`);
        } catch { /* best effort */ }
        if (!shared) {
          const same = dupProjects(text);
          if (same.length) err(`notes: the same tip is in ${same.join(", ")} — consider --shared`);
        }
        appendFileSync(F, `- ${new Date().toISOString().slice(0, 10)} ${note} — ${why}\n`);
        out(`notes: added to ${F}\n`);
        return 0;
      });
    }
    case "drop": {
      if (argv.length !== 4) return usage();
      const frag = argv[3];
      if (frag === "") { err("notes: empty fragment"); return 2; }
      if (!existsSync(F)) { err(`notes: no notes yet for ${where} — nothing to drop`); return 1; }
      return await withLock(dirname(F), () => {
        const all = readFileSync(F, "utf8").split("\n");
        if (all[all.length - 1] === "") all.pop();
        const hit = all.filter((l) => l.includes(frag));
        if (hit.length !== 1) {
          err(`notes: '${frag}' matches ${hit.length} notes, need exactly 1 — nothing dropped`);
          if (hit.length) for (const l of hit) err(l);
          return 1;
        }
        const tmp = join(dirname(F), `.drop.${Math.random().toString(36).slice(2, 8)}`);
        const rest = all.filter((l) => !l.includes(frag));
        writeFileSync(tmp, rest.map((l) => l + "\n").join(""));
        renameSync(tmp, F);
        out(`notes: dropped 1 note from ${F}\n`);
        return 0;
      });
    }
    default: return usage();
  }
}

// Serialize add/drop on one notes file: flock(1) on <dir>/.lock when present, as the shell did.
async function withLock<T>(dir: string, fn: () => T): Promise<T> {
  const lock = join(dir, ".lock");
  const hasFlock = Bun.which("flock") !== null;
  if (!hasFlock) return fn();
  closeSync(openSync(lock, "a"));
  const p = Bun.spawn(["flock", lock, "sh", "-c", "echo held; read _"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const reader = p.stdout.getReader();
  await reader.read(); // "held": the lock is ours
  try { return fn(); }
  finally { try { p.stdin.write("\n"); p.stdin.end(); } catch { /* gone */ } await p.exited; }
}
