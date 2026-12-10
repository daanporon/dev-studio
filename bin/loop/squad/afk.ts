// afk.ts — the operator's AFK switch per project, the `afk_spells` table. The one place that reads and
// writes it: `ds afk`, the `afk` request (fulfil/afk.ts), the expiry reconciler and the watch tick all come
// here. A spell is on while it is open and its end time (if it has one) is still ahead, checked on read.
import type { Store } from "../core/store.ts";
import { limitInt } from "../settings/limits.ts";

export type Spell = { id: number; project: string; started_at: number; until_at: number | null; note: string | null };
export type Until = number | null;   // epoch seconds; null = until the operator is back
export class AfkError extends Error {}

const openSpell = (s: Store, project: string): Spell | null =>
  s.db.query("SELECT id, project, started_at, until_at, note FROM afk_spells WHERE project = ? AND ended_at IS NULL").get(project) as Spell | null;
const over = (sp: Spell, at: number): boolean => sp.until_at != null && sp.until_at <= at;

/** Refuses a label no project has: a mistyped `off` must not read as done. */
export function knownProject(s: Store, project: string): void {
  if (!s.db.query("SELECT 1 FROM projects WHERE label = ?").get(project)) throw new AfkError(`no project '${project}'`);
}

/** The spell the project is in now; null when AFK is off. */
export function afkSpell(s: Store, project: string, at: number): Spell | null {
  const sp = openSpell(s, project);
  return sp && !over(sp, at) ? sp : null;
}

/** The end time `--for` / `--until` mean at `at`, in the host's local time; neither given means
 *  `afk_hours` from now. A clock time is its next occurrence, a date is the start of that day. */
export function afkUntil(s: Store, project: string, o: { for?: string; until?: string }, at: number): Until {
  if (o.for != null && o.until != null) throw new AfkError("give --for or --until, not both");
  if (o.until != null) {
    if (o.until === "back") return null;
    if (o.until === "keep") {   // the board's note-only save: the end the open spell already has
      const sp = afkSpell(s, project, at);
      if (!sp) throw new AfkError("AFK is off: there is no end to keep");
      return sp.until_at;
    }
    if (o.until === "tomorrow") {
      const d = new Date(at * 1000);
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return Math.floor(d.getTime() / 1000);
    }
    const clock = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/.exec(o.until);
    if (clock) {
      const d = new Date(at * 1000);
      d.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
      if (d.getTime() / 1000 <= at) d.setDate(d.getDate() + 1);
      return Math.floor(d.getTime() / 1000);
    }
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(o.until);
    const d = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : null;
    if (!day || !d || d.getMonth() !== Number(day[2]) - 1 || d.getDate() !== Number(day[3]))
      throw new AfkError(`--until takes HH:MM, YYYY-MM-DD, tomorrow or back (got '${o.until}')`);
    const end = Math.floor(d.getTime() / 1000);
    if (end <= at) throw new AfkError(`--until ${o.until} is in the past (a date means the start of that day)`);
    return end;
  }
  if (o.for != null) {
    const m = /^([1-9][0-9]{0,5})([hd])$/.exec(o.for);
    if (!m) throw new AfkError(`--for takes whole hours or days, like 8h or 3d (got '${o.for}')`);
    return at + Number(m[1]) * (m[2] === "h" ? 3600 : 86400);
  }
  return at + limitInt(s, project, "afk_hours", 12) * 3600;
}

const end = (s: Store, sp: Spell, how: "off" | "time", by: string, at: number): void => {
  s.db.run("UPDATE afk_spells SET ended_at = ?, ended_by = ? WHERE id = ?", [at, how, sp.id]);
  s.event("afk_off", { project: sp.project, payload: { id: sp.id, how, by } });
};

/** Close the open spell when its time has passed (the reconciler, and a switch that finds it so). */
export function afkExpire(s: Store, project: string, at: number): void {
  s.tx(() => {
    const sp = openSpell(s, project);
    if (sp && over(sp, at)) end(s, sp, "time", "loop", sp.until_at!);
  });
}

/** AFK on until `until`. Already on: the same spell gets the new end time, and the new note when one is
 *  given (an empty one clears it). */
export function afkOn(s: Store, project: string, o: { until: Until; note?: string; by: string }, at: number): void {
  s.tx(() => {
    knownProject(s, project);
    afkExpire(s, project, at);
    const note = o.note == null ? undefined : o.note.trim() || null;
    const sp = openSpell(s, project);
    let id = sp?.id;
    if (sp) s.db.run("UPDATE afk_spells SET until_at = ?, note = ? WHERE id = ?", [o.until, note === undefined ? sp.note : note, sp.id]);
    else id = Number(s.db.run("INSERT INTO afk_spells (project, started_at, until_at, note, started_by) VALUES (?, ?, ?, ?, ?)",
      [project, at, o.until, note ?? null, o.by]).lastInsertRowid);
    s.event("afk_on", { project, payload: { id: id!, by: o.by, ...(o.until == null ? {} : { until: o.until }) } });
  });
}

/** AFK off; false when it was not on. */
export function afkOff(s: Store, project: string, by: string, at: number): boolean {
  return s.tx(() => {
    knownProject(s, project);
    afkExpire(s, project, at);
    const sp = openSpell(s, project);
    if (sp) end(s, sp, "off", by, at);
    return !!sp;
  });
}

const when = (sec: number): string => {
  const d = new Date(sec * 1000), p = (n: number) => String(n).padStart(2, "0");
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** The one `AFK:` line of a Lead's and Thinker's tick; "" when off. The note keeps its words on one line. */
export function afkLine(s: Store, project: string, at: number): string {
  const sp = afkSpell(s, project, at);
  if (!sp) return "";
  const till = sp.until_at == null ? `with no end time (since ${when(sp.started_at)})` : `until ${when(sp.until_at)}`;
  return `AFK: the operator is away ${till}${sp.note ? ` — note: ${sp.note.replace(/\s*[\r\n]+\s*/g, " ")}` : ""}`;
}
