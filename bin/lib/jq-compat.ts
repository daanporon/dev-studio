// jq-compat.ts — the parts of jq the Orca adapter and the accounts provider used, as functions: where the shell
// read JSON with jq, these do what jq did, errors included, so a malformed answer fails the same way.
// Only bun/node built-ins.

/** `$(…)`: the text without its trailing newlines. */
export const chomp = (s: string): string => s.replace(/\n+$/, "");
export class JqError extends Error {}
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const jqType = (v: unknown): string => v === null || v === undefined ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : typeof v;
/** `.k`: null on null, the field (or null) on an object, an error on anything else. */
export function idx(v: unknown, k: string): any {
  if (v === null || v === undefined) return null;
  if (isObj(v)) return Object.prototype.hasOwnProperty.call(v, k) ? v[k] : null;
  throw new JqError(`Cannot index ${jqType(v)} with "${k}"`);
}
/** `.[]?`: an array's items, an object's values, nothing for anything else. */
export function each(v: unknown): any[] {
  if (Array.isArray(v)) return v;
  if (isObj(v)) return Object.values(v);
  return [];
}
export const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false;
/** `a // b // …` over values already computed. */
export function alt(...vs: unknown[]): any {
  for (const v of vs) if (truthy(v)) return v;
  return vs.length ? vs[vs.length - 1] ?? null : null;
}
/** jq's JSON text: JSON.stringify, plus the one escape jq adds (DEL). */
export function pretty(v: unknown, indent = 2): string {
  return (JSON.stringify(v, null, indent) ?? "null").replace(/\x7f/g, "\\u007f");
}
/** `jq -r` of one value: a string as is, anything else as (indented) JSON. */
export const raw = (v: unknown): string => typeof v === "string" ? v : pretty(v);
/** `"\(v)"`: a string as is, anything else as compact JSON. */
export const interp = (v: unknown): string => typeof v === "string" ? v : pretty(v, 0);
/** Every JSON value in a text (jq reads a stream); throws JqError on a parse error. "" is none. */
export function docs(text: string): any[] {
  const s = scan(text);
  if (s.bad) throw new JqError("parse error: invalid JSON text");
  return s.vals;
}
/** The values jq reads from a text before its first parse error (`bad`): jq handles each one before it
 *  reaches the bad part, so a valid answer followed by stray text still gives its output. */
export function scan(text: string): { vals: any[]; bad: boolean } {
  const t = text.trim();
  if (t === "") return { vals: [], bad: false };
  try { return { vals: [JSON.parse(t)], bad: false }; } catch { /* a stream of several, or not JSON */ }
  const out: any[] = [];
  const n = t.length;
  const num = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  let i = 0;
  while (i < n) {
    while (i < n && /\s/.test(t[i])) i++;
    if (i >= n) break;
    const c = t[i];
    let end = -1;
    if (c === "{" || c === "[") {
      // one forward walk to where this top-level value closes: depth, strings and escapes
      let depth = 0, inStr = false;
      for (let j = i; j < n; j++) {
        const ch = t[j];
        if (inStr) { if (ch === "\\") j++; else if (ch === '"') inStr = false; }
        else if (ch === '"') inStr = true;
        else if (ch === "{" || ch === "[") depth++;
        else if (ch === "}" || ch === "]") { if (--depth === 0) { end = j + 1; break; } }
      }
    } else if (c === '"') {
      for (let j = i + 1; j < n; j++) {
        if (t[j] === "\\") j++;
        else if (t[j] === '"') { end = j + 1; break; }
      }
    } else {
      for (const lit of ["true", "false", "null"]) if (t.startsWith(lit, i)) { end = i + lit.length; break; }
      if (end < 0) { num.lastIndex = i; const m = num.exec(t); if (m) end = i + m[0].length; }
    }
    if (end < 0) return { vals: out, bad: true };
    try { out.push(JSON.parse(t.slice(i, end))); } catch { return { vals: out, bad: true }; }
    i = end;
  }
  return { vals: out, bad: false };
}
/** `.[n]`: null on null, the item (or null) of an array, an error on anything else. */
export function at(v: unknown, n: number): any {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v[n] ?? null;
  throw new JqError(`Cannot index ${jqType(v)} with number`);
}
export type Jq = { vals: unknown[]; code: number; errs: string[] };
/** `jq <filter>` over a text, fn being the filter for one input (emit = one output). As jq 1.7 does: a
 *  runtime error ends that input, keeping what it emitted, and jq goes on with the next; a parse error ends
 *  the stream; the exit is 5 when the stream ended on a parse error or its last input failed, else 0. */
export function jq(text: string, fn: (d: any, emit: (v: unknown) => void) => void): Jq {
  const { vals: ins, bad } = scan(text);
  const vals: unknown[] = [], errs: string[] = [];
  let failed = false;
  for (const d of ins) {
    try { fn(d, (v) => vals.push(v)); failed = false; }
    catch (e) { if (!(e instanceof JqError)) throw e; errs.push(e.message); failed = true; }
  }
  if (bad) errs.push("parse error: invalid JSON text");
  return { vals, code: bad || failed ? 5 : 0, errs };
}
/** jq -e: 4 with no output, 1 when the last output is false or null, else jq's own code. */
export const jqE = (r: Jq): number => r.code !== 0 ? r.code : r.vals.length === 0 ? 4 : truthy(r.vals[r.vals.length - 1]) ? 0 : 1;
/** What `jq -r` prints for these outputs. */
export const rawLines = (vals: unknown[]): string => vals.map((v) => raw(v) + "\n").join("");
/** `$(jq -r … 2>/dev/null || true)`: the outputs, errors dropped, trailing newlines gone. */
export const jqr = (text: string, fn: (d: any, emit: (v: unknown) => void) => void): string => chomp(rawLines(jq(text, fn).vals));
