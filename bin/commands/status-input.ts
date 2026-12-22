// ds status-input — the facts behind the Studio's "is everything OK?" answer (studio/studio.md). Read-only:
// it reads the board (buildBoard), so "stalled" is the board's stuck plus two rules of its own, both "no sign
// of work for QUIET_S": a building or open-PR unit, and a squad with no unit in flight or queued. It never
// writes a request or a message; the Studio only phrases what this prints.
//   ds status-input <label> [--json]
import { existsSync, readFileSync } from "node:fs";
import { buildBoard } from "../board/board-data.ts";
import { blockers } from "../board/flow.ts";
import { parse } from "../loop/core/cli.ts";
import { now, openReadOnly, stateRoot, type Store } from "../loop/core/store.ts";
import { dsLabel } from "../lib/shared.ts";
import { mask } from "./briefing-input.ts";
import { journalFile } from "./journal-ts.ts";

export const help = "<label> [--json] — the facts for the Studio's \"is everything OK?\" answer (read-only)";

export const MAX_LINES = 60;
const QUIET_S = 3600;
const CAP = { stalledUnits: 6, stalledSquads: 5, waits: 8, onHold: 6, moving: 8, waiting: 6, next: 5 } as const;
const LINE = 240;

export type StalledUnit = {
  squad: string; unit: string; title: string; minutes: number | null; why: string;
  pr: { num: string; blockers: string } | null; behind: number; builder_note: string | null;
};
export type StalledSquad = { squad: string; minutes: number | null; why: string };
export type Status = {
  label: string; verdict: "yes" | "mostly" | "no" | "nothing is moving" | "nothing is running"; reason: string | null;
  loop_down: boolean; orca_silent: boolean; machine: string | null;
  stalled_units: StalledUnit[]; stalled_squads: StalledSquad[];
  waits_for_you: { who: string; title: string; minutes: number | null }[];
  /** `since`: epoch seconds the pause began, null when none is on record. */
  on_hold: { squad: string; title: string | null; note: string; since: number | null }[];
  moving: { squad: string; units: string[] }[];
  /** One row per squad; `reasons` counts its queued units by why they wait. */
  waiting: { squad: string; units: number; reasons: { why: string; units: number }[] }[];
  /** Agents at a prompt that nothing has queued for the operator yet (the board's `live_waiting`). */
  asking: string[];
  /** The board's standing line (what, since when, who has to act) for each squad with stalled or waiting work. */
  next_steps: { squad: string; line: string }[];
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fold = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const clip = (s: string, max = LINE) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// " since 14:05" today, " since 7 Dec" before; nothing when no time is on record.
function sinceText(at: number | null): string {
  if (at == null) return "";
  const d = new Date(at * 1000);
  return d.toDateString() === new Date(now() * 1000).toDateString()
    ? ` since ${d.toTimeString().slice(0, 5)}` : ` since ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

// A squad's pause in the board's words (only the operator pauses a whole squad or project), each source once.
function pausedBy(sources: any[]): { words: string; since: number | null } {
  const found = new Map<string, number | null>();
  for (const x of sources) {
    const by = x.source !== "manual" ? "paused" : x.scope === "project" ? "the whole project is paused by you" : "paused by you";
    const at = Number(x.requested_at) || null, had = found.get(by);
    found.set(by, had != null && (at == null || had < at) ? had : at);
  }
  const times = [...found.values()].filter((n): n is number => n != null);
  return { words: [...found].map(([by, at]) => `${by}${sinceText(at)}`).join(", "), since: times.length ? Math.min(...times) : null };
}

// Minutes for a reader: hours from two hours on, days from two days on.
const long = (min: number) => (min >= 2880 ? `${Math.floor(min / 1440)} days` : min >= 120 ? `${Math.floor(min / 60)} h` : `${min} min`);
const quietWhy = (min: string) => `no sign of work for ${min}`;

// The newest entry of the unit's Builder journal, without its timestamp.
function builderNote(root: string, label: string, squad: string, slug: string): string | null {
  const file = journalFile(root, label, squad, `builder-${slug}`);
  if (!existsSync(file)) return null;
  const last = readFileSync(file, "utf8").split("\n").filter((l) => l.startsWith("- ")).pop();
  return last ? clip(last.replace(/^- (\S+Z )?/, ""), 180) : null;
}

// Seconds since the squad's newest sign of work: the Lead's activity as the board reads it, or a member's last output.
function quietFor(s: Store, label: string, squad: any): number | null {
  const ages: number[] = squad.lead?.active_age_s == null ? [] : [Number(squad.lead.active_age_s)];
  for (const m of squad.members ?? []) {
    const at = m.wt ? (s.db.query("SELECT last_output_at FROM observed_workers WHERE project = ? AND wt = ?").get(label, String(m.wt)) as any)?.last_output_at : null;
    if (at) ages.push(Math.max(0, now() - Number(at)));
  }
  return ages.length ? Math.min(...ages) : null;
}

function machineLine(machine: any, hostWaits: number): string | null {
  const m = machine?.worst ?? machine;
  const hot = ([["load", m?.load], ["memory", m?.mem], ["disk", m?.disk]] as [string, any][])
    .filter(([, x]) => x?.level && x.level !== "ok")
    .map(([name, x]) => { const pct = x.pct ?? x.used_pct; return `${name}${pct == null ? "" : ` ${pct}%`} (${x.level})`; });
  if (hostWaits) hot.push(`${plural(hostWaits, "unit")} ${hostWaits === 1 ? "waits" : "wait"} for the host`);
  return hot.length ? hot.join(", ") : null;
}

export function collect(label: string, root = stateRoot()): Status {
  const board = buildBoard(label, "", root) as any;
  const s = openReadOnly(root);
  try {
    if (!s.get("projects", { label }) && !(board.squads ?? []).length) throw new Error(`no project ${label}`);
    const out: Status = {
      label, verdict: "nothing is running", reason: null, loop_down: !!board.loop?.down, orca_silent: !!board.orca_warning, machine: null,
      stalled_units: [], stalled_squads: [], waits_for_you: [], on_hold: [], moving: [], waiting: [],
      asking: board.live_waiting ?? [], next_steps: [],
    };
    const cards = new Map<string, any>((board.flow?.cards ?? []).map((c: any) => [c.key, c]));
    const asked = new Set<string>();
    for (const n of board.needs_you ?? []) {
      if (n.label !== label) continue;
      if (n.id) asked.add(`${label}/${n.squad}/${n.id}`);
      const who = n.kind === "studio" ? n.card_squad || "Studio" : n.squad === "_studio" || !n.squad ? "Studio" : n.squad;
      out.waits_for_you.push({ who, title: fold(n.title || n.text), minutes: n.age_min ?? null });
    }
    // The board hides the Lead's merge question behind the Studio's merge card, so its id is not listed above.
    const carded = new Set((board.studio_alerts ?? []).filter((a: any) => a.project === label && a.card === "merge_card" && a.pr).map((a: any) => String(a.pr.num)));
    const movingBy = new Map<string, string[]>();
    // squad → queued group → each unit's full reason
    const waitingBy = new Map<string, Map<string, string[]>>();
    let hostWaits = 0, heldOrAsking = 0;

    for (const q of board.squads ?? []) {
      const squad = String(q.topic), units = (q.units ?? []) as any[];
      const open = units.filter((u) => u.state !== "done" && u.state !== "cancelled");
      const busy = (q.live?.working ?? 0) > 0 || (q.members ?? []).some((m: any) => m.state === "working");
      const quiet = quietFor(s, label, q), quietMin = quiet == null ? null : Math.floor(quiet / 60);
      const held = q.status === "on-hold" || ["pausing", "paused"].includes(q.pause?.state);

      // A squad the board marks stuck or whose Lead is silent comes first: one stuck while resuming still reads suspended.
      const broken = q.status === "broken" ? "the board cannot read this squad" : q.status === "failed" ? "the squad is marked failed"
        : q.phase_stuck ? fold(q.phase_note) || "the board marks it stuck" : q.lead?.silent ? "its Lead does not respond" : null;
      if (broken) out.stalled_squads.push({ squad, minutes: quietMin, why: broken });
      if (["done", "suspended", "closed", "gone", "failed", "broken"].includes(q.status)) continue;

      if (held) {
        if (open.length) {
          const { words, since } = pausedBy(q.pause?.sources ?? []);
          // No field records why a squad was put on hold: a pause on record is all there is to say.
          const note = q.status === "on-hold" ? `the squad is on hold: ${words || "no reason on record"}` : words || "paused";
          out.on_hold.push({ squad, title: null, note: `${note} (${plural(open.length, "open unit")})`, since }); heldOrAsking++;
        }
        continue;
      }
      if (!open.length) {
        const ended = !units.length ? "no unit yet" : units.every((u) => u.state === "done") ? "all its units are done"
          : units.every((u) => u.state === "cancelled") ? "all its units are cancelled" : "no open unit left";
        if (busy) movingBy.set(squad, [`${ended} (an agent is working)`]);
        else if (!broken && !q.questions?.length && quiet != null && quiet > QUIET_S) {
          out.stalled_squads.push({ squad, minutes: quietMin, why: "no sign of work, and no unit in flight or queued" });
        }
        continue;
      }
      for (const u of open) {
        const c = cards.get(`${label}/${squad}/${u.slug}`);
        if (!c) continue;
        const title = fold(u.title) || String(u.slug);
        if (c.needs_you) {
          heldOrAsking++;
          if ((!c.ask || !asked.has(c.ask)) && !(c.pr && carded.has(String(c.pr.num)))) { out.waits_for_you.push({ who: squad, title, minutes: c.in_stage_s == null ? null : Math.floor(c.in_stage_s / 60) }); if (c.ask) asked.add(c.ask); }
          continue;
        }
        if (c.stage === "queued") {
          if (c.group === "waiting for the host") hostWaits++;
          const group = String(c.group ?? "queued");
          const why = group === "held" ? (u.hold_reason ? `held: ${fold(u.hold_reason)}` : "held until the plan is approved or the Lead lifts it")
            : `${group}${c.note ? ` (${fold(c.note)})` : ""}`;
          // Held units are counted by their reason, the others by their group.
          const groups = waitingBy.get(squad) ?? new Map<string, string[]>(), key = group === "held" ? why : group;
          groups.set(key, [...(groups.get(key) ?? []), why]);
          waitingBy.set(squad, groups);
          continue;
        }
        if (c.paused) {
          heldOrAsking++;
          const at = c.paused_s == null ? null : now() - c.paused_s;
          out.on_hold.push({ squad, title, note: [`${fold(c.note) || "paused"}${sinceText(at)}`, fold(u.hold_reason)].filter(Boolean).join(": "), since: at });
          continue;
        }
        const since = c.active_at ?? c.since;
        const age = since == null ? null : Math.max(0, now() - since);
        const silent = (c.stage === "building" || c.stage === "pr_open") && age != null && age > QUIET_S;
        if (c.stuck || silent) {
          const minutes = age == null ? null : Math.floor(age / 60);
          out.stalled_units.push({
            squad, unit: String(u.slug), title, minutes,
            // A ready PR is stuck however busy it was: its note says who it waits on.
            why: c.why ?? (c.stage === "merging" && c.note ? fold(c.note) : minutes != null ? quietWhy(`${minutes} min`) : fold(c.note) || "the board marks it stuck"),
            pr: c.pr ? { num: String(c.pr.num), blockers: blockers(u.reasons) } : null,
            behind: (u.dependents ?? []).length, builder_note: builderNote(root, label, squad, String(u.slug)),
          });
          continue;
        }
        // The Builder codes on after a review that did not finish: nothing is stopped.
        const working = (q.members ?? []).some((m: any) => m.role === "builder" && m.suffix === u.slug && m.state === "working");
        const stage = c.group === "review stopped" ? `its last review did not finish${working ? ", its Builder is working" : ""}`
          : c.stage === "pr_open" ? "PR open" : c.stage === "merging" ? "merging" : String(c.group ?? "building");
        movingBy.set(squad, [...(movingBy.get(squad) ?? []), `${title} (${stage}${c.slow ? ", slower than usual" : ""})`]);
      }
    }
    const oldest = (a: { minutes: number | null }, b: { minutes: number | null }) => (b.minutes ?? 0) - (a.minutes ?? 0);
    out.stalled_units.sort(oldest);
    out.stalled_squads.sort(oldest);
    out.moving = [...movingBy].map(([squad, units]) => ({ squad, units }));
    out.waiting = [...waitingBy].map(([squad, groups]) => {
      // A group whose units differ in their note is named without one.
      const reasons = [...groups].map(([group, whys]) => ({ why: new Set(whys).size === 1 ? whys[0]! : group, units: whys.length }))
        .sort((a, b) => b.units - a.units);
      return { squad, units: reasons.reduce((n, x) => n + x.units, 0), reasons };
    });
    out.machine = machineLine(board.machine, hostWaits);
    const behind = new Set([...out.stalled_units, ...out.stalled_squads, ...out.waiting].map((r) => r.squad));
    out.next_steps = (board.squads ?? []).filter((q: any) => q.why && behind.has(String(q.topic))).map((q: any) => ({ squad: String(q.topic), line: fold(q.why) }));

    const stalled = out.stalled_units.length + out.stalled_squads.length > 0, moving = out.moving.length > 0;
    const queued = out.waiting.reduce((n, w) => n + w.units, 0);
    if (out.loop_down || out.orca_silent || (stalled && !moving)) out.verdict = "no";
    else if (stalled) out.verdict = "mostly";
    else if (moving) out.verdict = out.asking.length ? "mostly" : "yes";
    else if (heldOrAsking || queued) {
      out.verdict = "nothing is moving";
      out.reason = [out.on_hold.length ? "work is on hold" : "", queued ? `${plural(queued, "unit")} queued` : "", out.waits_for_you.length ? "work waits for you" : ""].filter(Boolean).join(", ") || null;
    }
    return out;
  } finally { s.close(); }
}

// At most `cap` of the rows, then how many were left out.
function section<T>(title: string, rows: T[], cap: number, line: (r: T) => string[], count = rows.length): string[] {
  if (!rows.length) return [];
  return ["", `## ${title} (${count})`, ...rows.slice(0, cap).flatMap(line).map((l) => clip(l)), ...(rows.length > cap ? [`- and ${rows.length - cap} more`] : [])];
}

// Three reasons at most, each short enough that every count stays on the line. Masked before the cut, so a
// cut never leaves part of an address behind.
function countsOf(reasons: { why: string; units: number }[]): string {
  const rest = reasons.slice(3).reduce((n, x) => n + x.units, 0);
  return [...reasons.slice(0, 3).map((x) => `${x.units} ${clip(mask(x.why), 55)}`), ...(rest ? [`${rest} for other reasons`] : [])].join(", ");
}

export function render(f: Status): string[] {
  const n = f.waits_for_you.length;
  const stalled = [
    ...f.stalled_units.slice(0, CAP.stalledUnits).flatMap((u) => [
      [`- ${u.squad} · ${u.title}`, u.minutes == null ? "" : long(u.minutes),
        u.why === quietWhy(`${u.minutes} min`) ? quietWhy(long(u.minutes!)) : u.why,
        u.pr ? `PR #${u.pr.num}${u.pr.blockers ? ` (${u.pr.blockers})` : ""}` : "",
        u.behind ? `${plural(u.behind, "unit")} ${u.behind === 1 ? "waits" : "wait"} behind it` : ""].filter(Boolean).join(" — "),
      ...(u.builder_note ? [`  Builder's last note: ${u.builder_note}`] : []),
    ]),
    ...(f.stalled_units.length > CAP.stalledUnits ? [`- and ${f.stalled_units.length - CAP.stalledUnits} more units`] : []),
    ...f.stalled_squads.slice(0, CAP.stalledSquads).map((q) => `- squad ${q.squad}${q.minutes == null ? "" : ` — ${long(q.minutes)} since its last activity`} — ${q.why}`),
    ...(f.stalled_squads.length > CAP.stalledSquads ? [`- and ${f.stalled_squads.length - CAP.stalledSquads} more squads`] : []),
  ].map((l) => clip(l));
  const out = [
    `# Status check: ${f.label}`,
    `Verdict: ${f.verdict}${f.reason ? ` (${f.reason})` : ""}${n ? ` · ${plural(n, "thing")} ${n === 1 ? "waits" : "wait"} for you` : ""}`,
    ...(f.loop_down ? ["Loop: down, so these facts may be old"] : []),
    ...(f.orca_silent ? ["Orca: not answering"] : []),
    ...(f.machine ? [`Machine: ${f.machine}`] : []),
    ...(f.asking.length ? [clip(`Waiting for input (poke the Lead): ${f.asking.join(", ")}`)] : []),
    ...(stalled.length ? ["", `## Stalled (${f.stalled_units.length + f.stalled_squads.length})`, ...stalled] : []),
    ...section("Waits for you", f.waits_for_you, CAP.waits, (w) => [`- ${w.who}: ${w.title}${w.minutes == null ? "" : ` (${long(w.minutes)})`}`]),
    ...section("On hold", f.on_hold, CAP.onHold, (h) => [`- ${h.squad}${h.title ? ` · ${h.title}` : ""} — ${h.note}`]),
    ...section("Moving", f.moving, CAP.moving, (m) => [`- ${m.squad}: ${m.units.slice(0, 4).join(", ")}${m.units.length > 4 ? `, and ${m.units.length - 4} more` : ""}`]),
    ...section("Waiting", f.waiting, CAP.waiting, (w) => [`- ${w.squad}: ${plural(w.units, "unit")}${w.reasons.length === 1
      ? ` — ${w.reasons[0]!.why}` : `: ${countsOf(w.reasons)}`}`], f.waiting.reduce((a, w) => a + w.units, 0)),
    ...section("Next step, from the board", f.next_steps, CAP.next, (x) => [`- ${x.squad}: ${x.line}`]),
  ].map(mask);
  return out.length > MAX_LINES ? [...out.slice(0, MAX_LINES - 1), `… and ${out.length - MAX_LINES + 1} more lines`] : out;
}

export async function run(args: string[]): Promise<number> {
  const usage = `usage: ds status-input ${help}`;
  let label: string, json: boolean;
  try {
    const { pos, flag } = parse(args, [], ["json"]);
    if (pos.length !== 1) throw new Error("one <label>");
    label = dsLabel(pos[0]);
    json = flag.has("json");
  } catch (e) { console.error(`ds status-input: ${(e as Error).message}\n${usage}`); return 2; }
  try {
    const facts = collect(label);
    console.log(json ? mask(JSON.stringify(facts, null, 2)) : render(facts).join("\n"));
    return 0;
  } catch (e) { console.error(`ds status-input: ${(e as Error).message}`); return 1; }
}
