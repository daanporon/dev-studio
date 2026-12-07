// screen.ts — a terminal screen read with its styles, as the plain text the backends that read one answer
// (tmux's `capture-pane -e`, herdr's `pane.read` in `ansi` format), and the input box on such a screen.

// U20b: a read without styles keeps Claude's grey prompt suggestion (`❯ mark the unit done`, drawn faint
// with SGR 2), which then reads as typed text. Text drawn faint is dropped (a suggestion is not a draft)
// and every other escape is stripped, so the answer is plain text again.
export function plainScreen(raw: string): string {
  let faint = false, out = "";
  const re = /\x1b\[([0-9;:?<>=]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|([^\x1b]+)/g;
  for (let m: RegExpExecArray | null; (m = re.exec(raw)); ) {
    if (m[3] !== undefined) { if (!faint) out += m[3]; continue; }
    if (m[2] !== "m") continue;
    // A ":" group (a 4:2 double underline, a 38:2::r:g:b colour) is whole in itself and never turns faint on or off.
    const ps = m[1]!.split(";").filter((x) => !x.includes(":")).map(Number);
    for (let i = 0; i < ps.length; i++) {
      const c = ps[i]!;
      if (c === 38 || c === 48 || c === 58) i += ps[i + 1] === 5 ? 2 : ps[i + 1] === 2 ? 4 : 0; // a colour's own numbers
      else if (c === 0 || c === 22) faint = false;
      else if (c === 2) faint = true;
    }
  }
  return out;
}

// Claude's working marker: `esc to interrupt` in the status row under its prompt box (or on the
// spinner row just above it). Only the screen's last rows are read, so a reply quoting the words
// higher up does not read as working.
const MARKER_ROWS = 6;
export function workingOnScreen(tail: string): boolean {
  return tail.replace(/\s+$/, "").split("\n").slice(-MARKER_ROWS).some((l) => /esc to interrupt/i.test(l));
}

const RULE = /^\s*[─━═-]{8,}\s*$/;
const ruleRows = (lines: string[]): number[] => lines.flatMap((l, i) => (RULE.test(l) ? [i] : []));
// U45b: whether the screen shows a program's input box (two rule lines); a shell does not.
export const hasInputBox = (screen: string): boolean => ruleRows(screen.split("\n")).length >= 2;
export function inputBoxHolds(screen: string, text: string): boolean {
  const lines = screen.split("\n"), rules = ruleRows(lines);
  if (rules.length < 2) return false;
  const box = lines.slice(rules[rules.length - 2]! + 1, rules[rules.length - 1]!).join("\n");
  if (/\[Pasted text #?\d*/.test(box)) return true;
  const last = text.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
  return last !== "" && box.replace(/\s+/g, " ").includes(last.replace(/\s+/g, " ").slice(0, 60));
}

// U32: the commands that are a shell when they are a pane's foreground (a login shell shows as "-bash").
const SHELLS = new Set(["bash", "zsh", "sh", "dash", "ash", "fish", "ksh", "mksh", "tcsh", "csh", "nu", "elvish", "xonsh"]);
export const isShell = (cmd: string): boolean => SHELLS.has(cmd.trim().replace(/^-/, "").replace(/^.*\//, ""));
