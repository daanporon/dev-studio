// idle-seat.ts — a Builder that sat at its prompt for an hour, with no hold and no wait recorded, on a seat a ready
// unit waits for. A Builder that waits on something the Lead has not recorded (a broken main, a tool that is down)
// keeps its seat, so the loop tells the Lead once per idle spell which commands free it (lifecycle.ts, reason
// `idle-seat`). Nothing when a PR of its units has checks running or a merge armed: that wait ends by itself.
//
//   idleSeats     the squad's Builders this holds for now, each with the units that wait for a seat
//   idleSeatText  the Lead's message
import { queue, seats, seatTakers } from "../capacity/slot.ts";
import type { Row, Store } from "../core/store.ts";
import { runningHold } from "./running-hold.ts";

export const IDLE_SEAT = "lifecycle:idle-seat";
const IDLE_S = 3600;
const SHOWN = 5;
// `key`: the idle spell, the Builder's worktree and the moment it went idle.
export type IdleSeat = { slug: string; key: string; minutes: number; waiting: string[] };

export function idleSeats(store: Store, project: string, squad: string, units: Row[], t: number, onItsWay: (u: Row) => boolean): IdleSeat[] {
  const started = units.filter((u) => u.status === "dispatched");
  if (!started.length) return [];
  const out: IdleSeat[] = [];
  for (const h of seats(store, project, t).holders) {
    if (h.squad !== squad || h.why !== "idle") continue;
    const wt = String(store.get("members", { project, squad, role: "builder", suffix: h.suffix })?.wt ?? "");
    const w = store.get("observed_workers", { project, wt });
    if (!["idle", "done"].includes(String(w?.state)) || w?.since == null || t - Number(w.since) < IDLE_S) continue;
    // One Builder can build several started units: any of them held or on its way explains the wait.
    const mine = started.filter((u) => u.slug === h.suffix || u.builder_wt === wt);
    if (!mine.length || mine.some((u) => runningHold(u) || onItsWay(u))) continue;
    if (!seatTakers(store, project, t, squad, h.suffix).length) continue;
    out.push({ slug: String((mine.find((u) => u.slug === h.suffix) ?? mine[0]).slug), key: `${wt}@${w.since}`, minutes: Math.floor((t - Number(w.since)) / 60),
      waiting: queue(store, project, t).map((e) => `${e.squad}/${e.u?.slug ?? e.suffix}`) });
  }
  return out;
}

export function idleSeatText(i: IdleSeat, stateFile: string): string {
  const cmd = `~/.dev-studio/bin/role/squad-state.sh ${stateFile}`, more = i.waiting.length - SHOWN;
  return `dev-studio loop: the Builder of ${i.slug} has been idle for ${i.minutes} min on a Builder seat, with no hold or wait recorded, while ready units wait for a seat: `
    + `${i.waiting.slice(0, SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}. If ${i.slug} waits on something, record it; its Builder then gives up the seat and starts again when the wait ends. `
    + `For a unit: \`${cmd} wait-on ${i.slug} <unit> --why "<why>"\`; for a PR or ticket: \`${cmd} wait-on ${i.slug} --ext-dep <owner/repo#n or ticket> --why "<why>"\`; `
    + `for a red main: \`${cmd} wait-on ${i.slug} main --why "<why>"\` (it follows the workflows on main; for a break in checks that run only on pull requests, wait on the repair PR with \`--ext-dep\` instead); `
    + `for anything else, such as a tool that is down: \`${cmd} set-unit-hold ${i.slug} on --why "<why>"\` (while it is held the loop does not poke, ask about or merge its PR; \`set-unit-hold ${i.slug} off\` ends it). `
    + "If it waits on nothing, tell the Builder what to do. You get this once per idle spell.";
}
