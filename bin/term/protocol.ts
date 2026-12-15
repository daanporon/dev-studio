// protocol.ts — what the web terminal's page and its session holder (bin/term/holder.ts) say to each other,
// and where the holder lives. The board relays the frames untouched and reads none (KTD6); it imports this file
// only for the paths and the liveness probe. Binary frames are terminal bytes both ways; text frames are the small JSON controls below.
//
// page → holder  hello {v, cols, rows, resume?}  attach: a take-over, or with `resume` (the attach id the page last
//                                                held) a resume, accepted only when no other attach came since (KTD9)
//                resize {cols, rows}             the attached page's new size
//                end                             end the session (any connection may send it, attached or not)
//                ping                            answered with pong
// holder → page  hello {v, id, cols, rows}       the attach is accepted; the ring and then live output follow
//                kicked                          another attach took over (or a resume came too late); then closed
//                exit {code}                     the shell exited (or the session ended); then the holder exits
//                pong
//
// The holder outlives updates, so a newer page can meet an older holder: the page reads `v` in the hello and,
// when it does not know it, offers only End. `end` stays as it is in every version.
import { join } from "node:path";

export const PROTOCOL_VERSION = 1;

/** The folder the holder's files live in (mode 0700), under the state root. */
export const termDir = (stateRoot: string) => join(stateRoot, "term");
/** The holder's unix socket (mode 0600). The one session of the host is found by this path alone (KTD3). */
export const sessionSocket = (stateRoot: string) => join(termDir(stateRoot), "session.sock");
/** The lock a starting holder takes while it claims the socket. */
export const sessionLock = (stateRoot: string) => join(termDir(stateRoot), "session.lock");
/** The holder's own log: start, end and error lines only, never typed or printed text (KTD17). */
export const sessionLog = (stateRoot: string) => join(termDir(stateRoot), "holder.log");
/** How long the session lives with nobody attached: `DS_TERM_IDLE_S` seconds, else 12 h. The holder ends on it and the
 *  board's status call reports it (`idle_s`), so both read it here and can never differ. */
export const IDLE_DEFAULT_S = 12 * 60 * 60;
export const idleSeconds = (env: Record<string, string | undefined> = process.env) => (Number(env.DS_TERM_IDLE_S) > 0 ? Number(env.DS_TERM_IDLE_S) : IDLE_DEFAULT_S);

export type ToHolder =
  | { t: "hello"; v: number; cols: number; rows: number; resume?: string }
  | { t: "resize"; cols: number; rows: number }
  | { t: "end" }
  | { t: "ping" };

export type FromHolder =
  | { t: "hello"; v: number; id: string; cols: number; rows: number }
  | { t: "kicked" }
  | { t: "exit"; code: number }
  | { t: "pong" };

const size = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 1000;

/** Parse a text frame from a page; null for anything that is not a known, well-formed control. */
export function parseToHolder(text: string): ToHolder | null {
  let m: Record<string, unknown>;
  try { m = JSON.parse(text); } catch { return null; }
  if (!m || typeof m !== "object") return null;
  switch (m.t) {
    case "hello":
      if (!Number.isInteger(m.v) || !size(m.cols) || !size(m.rows)) return null;
      if (m.resume !== undefined && (typeof m.resume !== "string" || !m.resume)) return null;
      return { t: "hello", v: m.v as number, cols: m.cols, rows: m.rows, ...(m.resume ? { resume: m.resume as string } : {}) };
    case "resize": return size(m.cols) && size(m.rows) ? { t: "resize", cols: m.cols, rows: m.rows } : null;
    case "end": return { t: "end" };
    case "ping": return { t: "ping" };
    default: return null;
  }
}

/** Whether something answers on the unix socket at `path` (a missing file, a refused or a failed connect is no). */
export async function answers(path: string): Promise<boolean> {
  try {
    const s = await Promise.race([
      Bun.connect({ unix: path, socket: { data() {}, error() {} } }),
      Bun.sleep(1000).then(() => { throw new Error("timeout"); }),
    ]);
    s.end();
    return true;
  } catch { return false; }
}
