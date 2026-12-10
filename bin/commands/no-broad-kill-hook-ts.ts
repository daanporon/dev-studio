// no-broad-kill-hook-ts.ts — bin/hooks/no-broad-kill-hook.sh, ported (U274): the PreToolUse guard (matcher
// Bash) that blocks, from a role terminal, host-wide process kills and skipping git hooks (--no-verify,
// commit -n, a core.hooksPath override), and moving the host's dev-studio checkout (the real path of
// ~/.dev-studio: pull, reset, checkout, …). The shell hook runs it (U193: the only body).
// Same stdin, same block/allow result, reason text and exit codes (2 to block, 0 to allow),
// and it fails open: input it does not understand exits 0.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { writeErr } from "../lib/shared";

export const help = "no-broad-kill-hook-ts — the kill, git-hook-skip and host-checkout guard PreToolUse hook (bin/hooks/no-broad-kill-hook.sh); hook JSON on stdin";

const reason = (name: string): string =>
  `Blocked: host-wide process kill (${name}) — every squad shares this host, so pkill/killall (or kill fed by pgrep/pidof) can take down other Builders' work. Stop only processes you started: ds stop-mine <pattern> [--dry-run] (scope: your worktree), or kill <PID> for a PID you recorded.`;

const skipReason = (what: string): string =>
  `Blocked: skipping git hooks (${what}) — the hooks are this project's checks. Fix what the hook reports, or ask your Lead; the operator can run the command themselves.`;

const moveReason = (verb: string): string =>
  `Blocked: moving the host's dev-studio checkout (${verb}) — it is shared by every squad. Only /ds-update moves it; to read newer code use git -C ~/.dev-studio fetch -q and git -C ~/.dev-studio show origin/main:<path>.`;

/** `jq -r '<path> // empty'` over one value: a string as is, null/false/missing as "", anything else as jq prints it. */
function jqRawOrEmpty(v: unknown): string {
  if (v === undefined || v === null || v === false) return "";
  if (typeof v === "string") return v;
  return JSON.stringify(v, null, 2);
}

/** The shell body's split_segments: quote-aware shell segments, one per line. Single-quoted text is
 *  dropped, double quotes become blanks, $(…) and backticks stay inline as " $( ". */
function splitSegments(cmd: string, keepQuoted = false): string[] {
  const out: string[] = [];
  let inS = false, inD = false, seg = "", depth = 0;
  const line = cmd + "\n";
  for (let i = 0; i < line.length; i++) {
    const c = line[i], nxt = line[i + 1] ?? "";
    if (keepQuoted) { // a quoted word stays one word with its quotes removed: "--no-verify" is --no-verify
      if (inS) { if (c === "'") inS = false; else seg += c === " " || c === "\t" ? "\u0001" : c; continue; }
      if (c === "'" && !inD) { inS = true; if (nxt === "'") seg += "\u0002"; continue; }
      if (c === '"') { inD = !inD; if (inD && nxt === '"') seg += "\u0002"; continue; }
      if (inD && c !== "$" && c !== "`") { seg += c === " " || c === "\t" ? "\u0001" : c; continue; }
    }
    if (inS) { if (c === "'") inS = false; continue; }
    if (c === "'" && !inD) { inS = true; continue; }
    if (c === '"') { inD = !inD; seg += " "; continue; }
    if (c === "$" && nxt === "(") { depth++; seg += " $( "; i++; continue; }
    if (c === "`") { if (depth > 0) depth--; else depth++; seg += " $( "; continue; }
    if (depth > 0) {
      if (c === "(") depth++;
      else if (c === ")") depth--;
      seg += c;
      continue;
    }
    if (!inD && ";&|(){}\n".includes(c)) {
      out.push(seg); seg = "";
      if (keepQuoted && (c === "(" || c === ")")) out.push(c); // a subshell's bounds: its cd ends with it
      continue;
    }
    seg += c;
  }
  out.push(seg);
  // The shell reads the printed segments back line by line.
  return out.join("\n").split("\n");
}

/** The first word of a segment, skipping sudo/command/builtin and VAR= assignments (awk's fields). */
function firstWord(seg: string): string {
  for (const f of seg.split(/[ \t\n]+/)) {
    if (f === "" || f === "sudo" || f === "command" || f === "builtin") continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(f)) continue;
    return f;
  }
  return "";
}

const FEEDER = /(^|[^A-Za-z0-9_-])(pgrep|pidof|pkill|killall)([^A-Za-z0-9_-]|$)/;
const FINDER = /(^|[;&|(){}!`$ ])(pgrep|pidof)( |$|[;&|()])/m;

/** The first word that makes `cmd` a host-wide kill, or null when it is allowed. */
function blockedName(cmd: string): string | null {
  // A finder (pgrep/pidof) anywhere outside quotes (sed per line) — only the xargs shape uses it.
  const dequoted = cmd.split("\n").map((l) => l.replace(/'[^']*'/g, "").replace(/"[^"]*"/g, "")).join("\n");
  const hasFinder = FINDER.test(dequoted);
  for (const seg of splitSegments(cmd)) {
    if (seg.replace(/[ \t]/g, "") === "") continue;
    const fw = firstWord(seg);
    if (!fw) continue;
    const base = fw.slice(fw.lastIndexOf("/") + 1);
    if (base === "pkill" || base === "killall") return fw;
    if (base === "kill") {
      const rest = seg.replace(/^[^ ]* /, "");
      if (/\$\(|`/.test(rest) && FEEDER.test(rest)) return fw;
    } else if (base === "xargs") {
      if (/(^|[ ])(kill|pkill|killall)( |$)/.test(seg) && hasFinder) return fw;
    }
  }
  return null;
}

const GIT_HOOKED = new Set(["commit", "push", "merge", "rebase", "am", "cherry-pick", "revert"]);

/** What makes `cmd` skip git hooks (outside quotes), or null when it is allowed. */
function blockedHookSkip(cmd: string): string | null {
  for (const seg of splitSegments(cmd, true)) {
    const t = seg.split(/[ \t\n]+/).filter((f) => f !== "");
    while (t.length && (t[0] === "sudo" || t[0] === "command" || t[0] === "builtin" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0]))) t.shift();
    if (!t.length || t[0].slice(t[0].lastIndexOf("/") + 1) !== "git") continue;
    let i = 1;
    for (; i < t.length && t[i].startsWith("-"); i++) { // git options before the subcommand
      if (t[i] === "-C" || t[i] === "--git-dir" || t[i] === "--work-tree" || t[i] === "--namespace") i++;
      else if (t[i] === "-c") {
        const kv = t[++i] ?? "";
        if (/^core\.hookspath(=|$)/i.test(kv)) return "git -c core.hooksPath";
      } else if (/^-c.+/.test(t[i]) && /^-ccore\.hookspath/i.test(t[i])) return "git -c core.hooksPath";
    }
    const sub = t[i];
    if (!sub) continue;
    const args = t.slice(i + 1);
    if (GIT_HOOKED.has(sub)) {
      if (args.includes("--no-verify")) return `git ${sub} --no-verify`;
      if (sub === "commit") {
        for (let j = 0; j < args.length; j++) {
          const a = args[j];
          if (a === "--") break;
          if (a === "-m" || a === "-F" || a === "-C" || a === "-c" || a === "--message") { j++; continue; }
          if (!/^-[A-Za-z]+$/.test(a)) continue;
          for (const ch of a.slice(1)) {
            if (ch === "n") return "git commit -n";
            if ("mFCctSu".includes(ch)) break; // the rest of the cluster is that option's value
          }
        }
      }
    } else if (sub === "config") {
      const k = args.findIndex((a) => a.toLowerCase() === "core.hookspath");
      if (k >= 0 && args[k + 1] !== undefined && !args[k + 1].startsWith("-")) return "git config core.hooksPath";
    }
  }
  return null;
}

const MOVES = new Set(["pull", "reset", "checkout", "switch", "merge", "rebase", "restore", "clean", "stash"]);

/** `word` as a directory seen from `from`, or null when the hook cannot know it (a variable, `cd -`). */
function dirOf(word: string, from: string | null, home: string): string | null {
  const w = word.replace(/\u0001/g, " ").replace(/\u0002/g, "").replace(/^(~|\$HOME)(?=\/|$)/, () => home);
  if (w === "-" || /[$`]/.test(w)) return null;
  if (w.startsWith("/")) return resolve(w);
  return from === null || w.startsWith("~") ? null : resolve(from, w);
}

/** The checkout `dir` is in: the nearest folder at or above its real path that holds `.git`. */
function checkoutOf(dir: string): string | null {
  let d: string;
  try { d = realpathSync(dir); } catch { return null; } // no such folder: git would not run there
  for (;;) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return null;
    d = dirname(d);
  }
}

/** The git subcommand in `cmd` that moves the host checkout, or null. `cwd` is where the command starts. */
function blockedHostMove(cmd: string, cwd: string | null): string | null {
  const home = process.env.HOME;
  if (!home) return null;
  let host: string;
  try { host = realpathSync(join(home, ".dev-studio")); } catch { return null; }
  let dir = cwd;
  const outer: (string | null)[] = []; // the folder around each open subshell
  // ${HOME} unquoted would split at its braces.
  for (const seg of splitSegments(cmd.replaceAll("${HOME}", "$HOME"), true)) {
    if (seg === "(") { outer.push(dir); continue; }
    if (seg === ")") { if (outer.length) dir = outer.pop()!; continue; }
    const t = seg.split(/[ \t\n]+/).filter((f) => f !== "");
    while (t.length && (["sudo", "command", "builtin", "if", "then", "else", "do", "!", "time"].includes(t[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0]))) t.shift();
    if (!t.length) continue;
    if (t[0] === "cd" || t[0] === "pushd") {
      const to = t.slice(1).find((a) => a === "-" || !a.startsWith("-"));
      dir = dirOf(to ?? home, dir, home);
      continue;
    }
    if (t[0].slice(t[0].lastIndexOf("/") + 1) !== "git") continue;
    let at = dir, i = 1;
    for (; i < t.length && t[i].startsWith("-"); i++) { // git options before the subcommand
      if (t[i] === "-C") at = dirOf(t[++i] ?? "", at, home);
      else if (t[i] === "-c" || t[i] === "--git-dir" || t[i] === "--work-tree" || t[i] === "--namespace") i++;
    }
    const verb = t[i];
    if (verb && MOVES.has(verb) && at !== null && checkoutOf(at) === host) return `git ${verb}`;
  }
  return null;
}

export async function run(_argv: string[]): Promise<number> {
  let payload = "";
  try { payload = await Bun.stdin.text(); } catch { return 0; }
  let doc: unknown;
  try { doc = JSON.parse(payload); } catch { return 0; } // unreadable input: never block what we can't see
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return 0;
  const d = doc as Record<string, unknown>;
  if (jqRawOrEmpty(d.tool_name) !== "Bash") return 0;
  const input = d.tool_input;
  if (input !== undefined && input !== null && (typeof input !== "object" || Array.isArray(input))) return 0;
  const cmd = jqRawOrEmpty((input as Record<string, unknown> | null | undefined)?.command).replace(/\n+$/, "");
  if (!cmd) return 0;
  const name = blockedName(cmd);
  if (name !== null) { writeErr(reason(name) + "\n"); return 2; }
  const skip = blockedHookSkip(cmd);
  if (skip !== null) { writeErr(skipReason(skip) + "\n"); return 2; }
  const move = blockedHostMove(cmd, jqRawOrEmpty(d.cwd) || null);
  if (move !== null) { writeErr(moveReason(move) + "\n"); return 2; }
  return 0;
}
