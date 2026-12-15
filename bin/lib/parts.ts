// Output that must arrive whole: context-mode cuts a tool result past about 4 KB, so long text is
// printed in parts that each stay under it (notes-ts.ts, journal-ts.ts).
export const PRINT_MAX = 3999; // bytes, the newline after each line counted
const TRAILER_ROOM = 200;
export const bytes = (s: string): number => Buffer.byteLength(s);

/** The first `max` bytes of one line, never splitting a character. */
export function headBytes(s: string, max: number): string {
  let out = "", n = 0;
  for (const c of s) {
    n += bytes(c);
    if (n > max) break;
    out += c;
  }
  return out;
}

/** `text` when it fits, else whole lines grouped into parts that leave room for a trailer. A line
 *  longer than a part is cut into pieces, so nothing is lost. */
export function splitParts(text: string): string[] {
  if (bytes(text) <= PRINT_MAX) return [text];
  const max = PRINT_MAX - TRAILER_ROOM;
  const parts: string[] = [];
  let part = "";
  for (let line of text.replace(/\n$/, "").split("\n")) {
    while (bytes(line) + 1 > max) {
      const head = headBytes(line, max - 1);
      if (part) parts.push(part);
      parts.push(head + "\n");
      part = "";
      line = line.slice(head.length);
    }
    if (part && bytes(part) + bytes(line) + 1 > max) { parts.push(part); part = ""; }
    part += line + "\n";
  }
  if (part) parts.push(part);
  return parts;
}

/** Part `n` (1-based) with its trailer, which says whether another part follows. `asked` is false for
 *  a plain call: text that fits then prints as it is. */
export function partText(parts: string[], n: number, asked: boolean): string {
  if (n > parts.length) return `(no part ${n}: there ${parts.length === 1 ? "is 1 part" : `are ${parts.length} parts`})\n`;
  if (!asked && parts.length === 1) return parts[0];
  const next = n < parts.length ? `another part follows: run the same command with --part ${n + 1}` : "no part follows";
  return `${parts[n - 1]}(part ${n} of ${parts.length}; ${next})\n`;
}

/** The `--part <n>` at the end of an argument list: 0 when absent, null when it is not a part number. */
export function takePart(argv: string[]): { argv: string[]; part: number | null } {
  const i = argv.indexOf("--part");
  if (i < 0) return { argv, part: 0 };
  const v = argv[i + 1] ?? "";
  return { argv: [...argv.slice(0, i), ...argv.slice(i + 2)], part: /^[1-9]\d*$/.test(v) ? Number(v) : null };
}
