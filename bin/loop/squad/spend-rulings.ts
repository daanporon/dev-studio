// spend-rulings.ts — a squad's Thinker rules on a unit that spends a lot, before the operator hears of it: the
// question the loop sends it (`askThinker`, from reconcilers/alerts.ts) and `ds spend rule` (`rule`). A ruling is
// written on the unit's mark (spend-card.ts) with its `spend_ruled` event, in one transaction; the loop raises or
// clears the operator's card on its next tick. At or over `unit_spend_max` the operator decides and the Thinker only
// gives advice (`operator --recommend`). `ds spend resume` (`resumeSpend`) starts a Builder again that the loop or the
// Thinker paused for spend, never one whose pause the operator decided.
import { now, type Row, type Store } from "../core/store.ts";
import { redact } from "../core/redact.ts";
import { memberLabel } from "../core/whoami.ts";
import { roleName, sendMessage } from "../messages/messages.ts";
import { appendJournal, journalFile } from "../../commands/journal-ts.ts";
import { intents, paused, resume } from "../pause/pause.ts";
import { limit, limitInt } from "../settings/limits.ts";
import { prNumber } from "./cancel.ts";
import { builderOf, builderTarget, markKey, markRow, pauseForSpend, rulingText, runawayCard, runawayMark, spendPause, stateOf, type RunawayMark, type SpendRuling } from "./spend-card.ts";
import { prRow, thinkerAt } from "./thread-rulings.ts";
import { builderStart, lastStep, mega, span, stepLine, unitSpend, weightedSpend } from "./unit-spend.ts";

export const RULINGS = ["keep", "pause", "operator"] as const;
export type Ruling = (typeof RULINGS)[number];
const RECOMMENDS = ["keep", "pause"] as const;
export type RuleInput = { unit: string; ruling: Ruling; why: string; recommend?: string | null; project?: string | null };
export type Ruled = { ok: true; unit: string; ruling: SpendRuling; journaled: boolean } | { ok: false; why: string };

export const spendMax = (store: Store, project: string) => limitInt(store, project, "unit_spend_max", 60_000_000);
/** Does the squad's Thinker rule on spend in this project? Off: the operator alone decides. */
export const thinkerSpend = (store: Store, project: string) => (limit(store, project, "thinker_spend") ?? "on") !== "off";
export const capText = (max: number) => `the ${Math.floor(max / 1_000_000)}M cap`;

const RULE_OF_THUMB = "Rule of thumb: keep when its journal, commits or PR moved since the last question; pause when the same step repeats or it only polls. "
  + "A unit that is simply too big keeps going: talk to your Lead about splitting what is left. No reply to this message is needed: the ruling is the answer.";

const CI: Record<string, string> = { red: ", checks failing", pending: ", checks running", green: ", checks passed" };
function prLine(store: Store, project: string, squad: string, u: Row): string {
  const n = prNumber(u.pr);
  return n ? `#${n}${CI[String(prRow(store, project, squad, String(u.slug), n).row?.ci ?? "")] ?? ""}` : "no PR yet";
}

// How the last question ended, for the next one.
function lastTime(m: RunawayMark | null): string[] {
  if (!m) return [];
  const how = m.ruling ? `you ${rulingText(m.ruling)}` : m.from === m.raised ? "its Builder runs again after a spend pause" : "the operator kept it going";
  return [`- Last time: at ${mega(m.raised)}, ${how}`];
}

/** The loop's question to the squad's Thinker about a unit at `spent`, over `basis`. Sent once per unit and figure. */
export function askThinker(store: Store, a: { project: string; squad: string; u: Row; suffix: string; spent: number; basis: string; last: RunawayMark | null }, at: number): void {
  const { project, squad, u, spent } = a, slug = String(u.slug), start = builderStart(store, project, String(u.builder_wt));
  const max = spendMax(store, project), builder = builderOf(store, project, squad, String(u.builder_wt));
  const cmd = `~/.dev-studio/bin/ds spend rule ${slug}`;
  const body = [
    `Unit ${slug} has spent ${mega(spent)} weighted tokens, over ${a.basis}. Is its Builder moving or looping?`,
    "",
    `- Builder has run ${start === null ? "an unknown time" : span(at - start)}`,
    `- PR: ${prLine(store, project, squad, u)}`,
    `- Last journal step: ${builder === null ? "no Builder" : stepLine(lastStep(store, project, squad, builder), at).text}`,
    ...(u.plan ? [`- Plan: ${u.plan}${u.plan_unit ? ` (${u.plan_unit})` : ""}`] : []),
    ...lastTime(a.last),
    "",
    ...(spent >= max
      ? [`It is at or over ${capText(max)} (unit_spend_max), so the operator decides and has a card for it. Put your advice on that card:`]
      : [`   ${cmd} keep|pause "<why>"`]),
    `   ${cmd} operator "<why>" --recommend keep|pause`,
    "",
    RULE_OF_THUMB,
    ...(spent >= max ? [] : [`Rule within ${limitInt(store, project, "thinker_rule_min", 60)} minutes (thinker_rule_min): after that the operator gets a card.`]),
  ].join("\n");
  sendMessage(store, { to: { project, squad, role: "thinker", suffix: a.suffix }, from: { project, squad, role: "loop", suffix: "", member: null },
    subject: `Unit spending a lot: rule on ${slug}`, body, kind: "spend", key: `unit-spend:${squad}/${slug}:${spent}` }, at);
}

/** Record the caller's ruling on its squad's unit. A refusal writes nothing. A second ruling replaces the first
 *  while the question is open. */
export function rule(s: Store, top: string | null, input: RuleInput, env: Record<string, string | undefined> = process.env, at = now()): Ruled {
  const no = (why: string): Ruled => ({ ok: false, why });
  const why = redact(input.why.replace(/\s+/g, " ").trim()), what = input.ruling;
  if (!why) return no("the why is empty");
  const recommend = RECOMMENDS.find((r) => r === input.recommend);
  if (input.recommend && !recommend) return no(`--recommend is keep or pause, not '${input.recommend}'`);
  if (what === "operator" && !recommend) return no("an operator ruling needs --recommend keep|pause");
  if (what !== "operator" && recommend) return no("--recommend goes with an operator ruling only");
  const who = thinkerAt(s, top, env);
  if ("error" in who) return no(who.error);
  const { project, squad, member } = who, slug = input.unit;
  if (input.project && input.project !== project) return no(`this Thinker is in project ${project}, not ${input.project}`);
  let done: Ruled;
  try {
    // One immediate transaction, so neither the loop nor the operator's answer moves the question in between.
    done = s.tx((): Ruled => {
      if (!thinkerSpend(s, project)) return no("thinker_spend is off in this project: the operator decides");
      const u = s.get("units", { project, squad, slug });
      if (!u) return no(`squad ${squad} has no unit '${slug}'`);
      const wt = String(u.builder_wt ?? ""), suffix = wt ? builderOf(s, project, squad, wt) : null;
      if (u.status !== "dispatched" || suffix === null) return no(`unit ${slug} has no running Builder`);
      if (paused(s, { project, squad, member: wt })) return no(`the Builder of ${slug} is already paused: there is nothing to rule on`);
      const seen = runawayMark(s.get("episodes", markKey(project, squad, slug)));
      const state = seen && stateOf(seen, runawayCard(s, project, squad, slug, seen));
      if (!seen || state === "paused") return no(`the loop has not asked about ${slug}`);
      if (state === "held") return no(`the question about ${slug} is already answered: the loop asks again when its spend doubles`);
      const spent = Math.max(seen.now, unitSpend(s, project, u, at, false) ?? weightedSpend(s)(wt)), max = spendMax(s, project);
      if (what !== "operator" && spent >= max)
        return no(`${slug} has spent ${mega(spent)}, at or over ${capText(max)} (unit_spend_max), so the operator decides: give your advice with operator "<why>" --recommend keep|pause`);
      const ruling: SpendRuling = { what, why, ...(recommend ? { recommend } : {}), who: memberLabel({ project, squad, role: who.role, suffix: who.suffix }), spent };
      if (what === "pause") pauseForSpend(s, { project, squad, slug, suffix, raised: seen.raised, reason: `its Thinker ruled pause, "${why}"` }, at);
      const mark = what === "keep" ? { ...seen, state: "held" as const, raised: spent, now: spent }
        : { ...seen, state: what === "pause" ? "paused" as const : state!, now: spent };
      s.fact("spend_ruled", [markRow(s, project, squad, slug, { ...mark, ruling }, at)], { project, squad, unit: slug, member,
        payload: { ruling: what, ...(recommend ? { recommend } : {}), why, spent, raised: seen.raised, ...(seen.ruling ? { replaced: seen.ruling.what } : {}) } });
      return { ok: true, unit: slug, ruling, journaled: false };
    });
  } catch (e) {
    return no(e instanceof Error ? e.message.replace(/^pause: /, "") : String(e));
  }
  if (!done.ok) return done;
  // The ruling stands even when its journal line cannot be written; the caller is told.
  try {
    appendJournal(journalFile(s.root, project, squad, roleName(who.role, who.suffix)), "decision",
      `spend of ${slug} at ${mega(done.ruling.spent)}: ${what}${recommend ? ` (recommends ${recommend})` : ""}`, why);
    return { ...done, journaled: true };
  } catch { return done; }
}

export type ResumeInput = { unit: string; why: string; project?: string | null };
export type Resumed = { ok: true; unit: string; spent: number; journaled: boolean } | { ok: false; why: string };

/** Resume the Builder of a unit of the caller's squad that is paused for spend, and tell the Lead why. A refusal
 *  writes nothing. The next question comes at twice the spend at the resume. */
export function resumeSpend(s: Store, top: string | null, input: ResumeInput, env: Record<string, string | undefined> = process.env, at = now()): Resumed {
  const no = (why: string): Resumed => ({ ok: false, why });
  const why = redact(input.why.replace(/\s+/g, " ").trim());
  if (!why) return no("the why is empty");
  const who = thinkerAt(s, top, env);
  if ("error" in who) return no(who.error);
  const { project, squad, member } = who, slug = input.unit;
  if (input.project && input.project !== project) return no(`this Thinker is in project ${project}, not ${input.project}`);
  let done: Resumed;
  try {
    done = s.tx((): Resumed => {
      if (!thinkerSpend(s, project)) return no("thinker_spend is off in this project: the operator decides");
      const u = s.get("units", { project, squad, slug });
      if (!u) return no(`squad ${squad} has no unit '${slug}'`);
      const wt = String(u.builder_wt ?? ""), suffix = wt ? builderOf(s, project, squad, wt) : null;
      if (u.status !== "dispatched" || suffix === null) return no(`unit ${slug} has no Builder to resume`);
      if (paused(s, { project })) return no(`project ${project} is paused: the operator resumes it first`);
      if (paused(s, { project, squad })) return no(`squad ${squad} is paused: it is resumed first`);
      const t = builderTarget(project, squad, suffix), open = intents(s, t);
      if (!open.length) return no(`the Builder of ${slug} is not paused`);
      // A member resume clears every pause of the Builder, so a wait or a pause beside the spend pause refuses too.
      const p = spendPause(s, project, squad, suffix);
      if (!p || open.length > 1) return no(`the Builder of ${slug} is not paused for spend alone (${open.map((r) => r.source === "dependency" ? "it waits for other work" : r.requested_by === "runaway" ? "spend" : `paused by ${r.requested_by ?? "hand"}`).join(", ")}): this command ends a spend pause only`);
      const seen = runawayMark(s.get("episodes", markKey(project, squad, slug)));
      if (seen?.operator === String(p.generation)) return no(`the operator decided that the Builder of ${slug} stays paused (Pause it or Keep paused): only they resume it`);
      const spent = Math.max(seen?.now ?? 0, unitSpend(s, project, u, at, false) ?? weightedSpend(s)(wt)), max = spendMax(s, project);
      if (spent >= max) return no(`${slug} has spent ${mega(spent)}, at or over ${capText(max)} (unit_spend_max), so the operator decides whether it runs again`);
      resume(s, t, at);
      // On the mark a resume is the Thinker's keep, so passing the cap brings the operator's card before the doubling.
      const ruling: SpendRuling = { what: "keep", why, who: memberLabel({ project, squad, role: who.role, suffix: who.suffix }), spent };
      s.fact("spend_ruled", [markRow(s, project, squad, slug, { state: "held", raised: spent, now: spent, from: spent, ruling }, at)], { project, squad, unit: slug, member,
        payload: { ruling: "resume", why, spent, raised: seen?.raised ?? spent } });
      sendMessage(s, { to: { project, squad, role: "lead", suffix: "" }, from: { project, squad, role: "loop", suffix: "", member: null },
        subject: `Builder resumed after a spend pause: ${slug}`,
        body: `The squad's Thinker resumed ${roleName("builder", suffix)} (unit ${slug}) at ${mega(spent)}, "${why}". It starts again from its journal: do not replace it. The next spend question comes at ${mega(2 * spent)}, or when it passes ${capText(max)}.`,
        key: `unit-resume:${squad}/${slug}:${p.generation}` }, at);
      return { ok: true, unit: slug, spent, journaled: false };
    });
  } catch (e) {
    return no(e instanceof Error ? e.message.replace(/^pause: /, "") : String(e));
  }
  if (!done.ok) return done;
  try {
    appendJournal(journalFile(s.root, project, squad, roleName(who.role, who.suffix)), "decision", `resumed ${slug} after a spend pause, at ${mega(done.spent)}`, why);
    return { ...done, journaled: true };
  } catch { return done; }
}
