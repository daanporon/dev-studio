// afk-hours.ts — AFK outside the operator's working hours (automatic-afk-working-hours U1). One `[host]` key of
// conventions/limits.conf, `afk_working_hours`: `off`, or `<days>@HH:MM-HH:MM` (`mon-fri@09:00-18:00`), one value
// for every project on main's clock. The `afk` reconciler (reconcilers/afk.ts), after it closed a spell past its end,
// opens one with `started_by = 'schedule'` and no note, until the next start of working time, when all of these hold:
//   1. hours are set and valid, and it is not working time;
//   2. no spell is open;
//   3. the setting was written (`host_config.set_at`) at or before the last end of working time (set by env: always);
//   4. the project's latest spell was not ended by I'm back (`ended_by = 'off'`) at or after that last end.
// A person's switch on that spell makes it theirs (afk.ts afkOn). Everything that asks "is this project AFK" reads the
// open spell as before; only the lines a person or a role reads say why it is on.
import { limitValueProblem } from "../../lib/operator.ts";
import { hostLine, SELF } from "../../lib/host-settings.ts";
import type { Store } from "../core/store.ts";
import { parseDays, parseTime, slotOf } from "../reconcilers/briefing.ts";
import { limitEnv } from "../settings/limits.ts";
import { AfkError, afkOn, afkSpell, SCHEDULE, when } from "./afk.ts";

export const HOURS_KEY = "afk_working_hours";

/** Working days (0 = Sunday, as Date.getDay) and the start and end of working time, minutes after midnight. */
export type Hours = { days: Set<number>; start: number; end: number };

/** A value of `afk_working_hours`: null for `off`, `{ bad }` with the reason for a value the writer refuses. */
export function parseHours(v: string): Hours | null | { bad: string } {
  const why = limitValueProblem(HOURS_KEY, v);
  if (why) return { bad: why };
  if (v === "off") return null;
  const [days, times] = v.split("@"), [a, b] = times.split("-");
  return { days: parseDays(days)!, start: parseTime(a)!, end: parseTime(b)! };
}

/** At `at`: is it working time, the last end of working time at or before `at` (null: none in the past week), and the
 *  next start and end after it. Slots are built from calendar dates (briefing.ts slotOf), so a clock change keeps them. */
export function hoursAt(h: Hours, at: number): { working: boolean; lastEnd: number | null; nextStart: number; nextEnd: number } {
  let working = false, lastEnd: number | null = null, nextStart: number | null = null, nextEnd: number | null = null;
  for (let i = -7; i <= 7; i++) {
    const d = new Date(at * 1000);
    d.setDate(d.getDate() + i);
    if (!h.days.has(d.getDay())) continue;
    const s = slotOf(d, h.start), e = slotOf(d, h.end);
    if (s <= at && at < e) working = true;
    if (e <= at) lastEnd = e;
    if (s > at && nextStart === null) nextStart = s;
    if (e > at && nextEnd === null) nextEnd = e;
  }
  return { working, lastEnd, nextStart: nextStart!, nextEnd: nextEnd! };   // a set day comes again within the week
}

export type HoursSetting = { value: string; hours: Hours | null; bad: string | null; setAt: number | null; env: string | null };

/** Main's `afk_working_hours`: the env var, main's override, the default. `setAt` is the override's write time (null when
 *  the env or the default holds it: rule 3 then always passes). A bad value is off, with its reason in `bad`. */
export function workingHours(s: Store): HoursSetting {
  const env = limitEnv(HOURS_KEY), line = hostLine(s.db, SELF, HOURS_KEY, env);
  const value = !line.value || line.value === "-" ? "off" : line.value;
  const p = parseHours(value);
  const row = line.source === "host"
    ? s.db.query("SELECT set_at FROM host_config WHERE host = ? AND key = ?").get(SELF, HOURS_KEY) as { set_at: number | null } | null : null;
  return { value, hours: p && "bad" in p ? null : p, bad: p && "bad" in p ? p.bad : null, setAt: row?.set_at ?? null, env: line.source === "env" ? env : null };
}

/** When the project's latest spell was ended by I'm back, else null (rule 4). */
function backAt(s: Store, project: string): number | null {
  const r = s.db.query("SELECT ended_at, ended_by FROM afk_spells WHERE project = ? ORDER BY id DESC LIMIT 1").get(project) as { ended_at: number | null; ended_by: string | null } | null;
  return r?.ended_by === "off" ? r.ended_at : null;
}

/** Rules 1, 3 and 4 at `t`, for a project with no open spell then. */
function opensAt(w: HoursSetting, t: number, back: number | null): boolean {
  if (!w.hours) return false;
  const { working, lastEnd } = hoursAt(w.hours, t);
  if (working || lastEnd === null) return false;
  if (w.setAt !== null && w.setAt > lastEnd) return false;
  return !(back !== null && back >= lastEnd);
}

/** The reconciler's step, after afkExpire in the same tick: open the schedule's spell when the rules hold. A spell that
 *  ended at its time outside working hours is followed by a new one, never stretched. */
export function afkSchedule(s: Store, project: string, at: number): void {
  if (!project) return;   // a host-wide pass
  const w = workingHours(s);
  if (!w.hours) return;
  s.tx(() => {
    if (afkSpell(s, project, at) || !opensAt(w, at, backAt(s, project))) return;
    try { afkOn(s, project, { until: hoursAt(w.hours!, at).nextStart, by: SCHEDULE }, at); }
    catch (e) { if (!(e instanceof AfkError)) throw e; }   // a label with no project row: nothing to switch
  });
}

/** When the working hours next switch AFK on for `project`: `at` itself when they would now, null when no hours are
 *  set or the open spell has no end (the schedule never ends it). */
export function nextOn(s: Store, project: string, at: number): number | null {
  const w = workingHours(s);
  if (!w.hours) return null;
  const sp = afkSpell(s, project, at);
  if (sp && sp.until_at === null) return null;
  const t = sp ? sp.until_at! : at;   // an open spell ends at its time, so I'm back does not count after it
  return opensAt(w, t, sp ? null : backAt(s, project)) ? t : hoursAt(w.hours, t).nextEnd;
}

/** The line `ds afk <project>` adds while hours are set or a set value is bad; "" when they are off. */
export function hoursLine(s: Store, project: string, at: number): string {
  const w = workingHours(s);
  if (w.bad) return `Working hours: not used, AFK does not follow them — ${w.bad}${w.env ? ` (set by env ${w.env})` : ""}`;
  if (!w.hours) return "";
  const head = `Working hours: ${w.value} (every project, on this host's clock${w.env ? `, set by env ${w.env}` : ""})`;
  if (project === "") return head;
  const sp = afkSpell(s, project, at), next = nextOn(s, project, at);
  if (next === null) return `${head} — this spell has no end time: the working hours never end it`;
  if (next <= at) return `${head} — outside them now: AFK comes on at the loop's next tick`;
  return `${head} — AFK next comes on ${when(next)}${sp && next === sp.until_at ? " (when this spell ends)" : ""}`;
}
