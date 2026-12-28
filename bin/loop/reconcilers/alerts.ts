// alerts.ts — sweep steps 5 and 8 as one reconciler (U10, R17). Ported from the removed sweep on main
// at 0fbb8be654cda578a94410017c6a1d8c63f2e3e8 (runaway_units, reap_pickers, alert).
//
//   5. runaway unit: a dispatched unit whose Builder's weighted spend (tokens.ts `spentOf` over its
//      observed_tokens rows, the board's mangled worktree path, never <synthetic>) is over
//      unit_token_x x the median of the project's done units of its tier (untagged = hard; needs 3
//      with spend), else over unit_spend_max, gets ONE question, and a new one each time its spend doubles
//      from the answer. Below unit_spend_max the squad's live Thinker gets it as one message (thinker_spend,
//      squad/spend-rulings.ts) and no card goes up. The operator gets the card (key
//      unit-tokens.<topic>.<unit>) at or over unit_spend_max, with no live Thinker or thinker_spend off, with
//      no ruling within thinker_rule_min or before unit_spend_stop_x x the figure asked at, and when the
//      Thinker ruled `operator`. Where a question stands is the unit's mark (squad/spend-card.ts). The
//      `episodes` kinds unit-spend and runaway and the episode unit-tokens held cache_write figures (the
//      retired unit_token_max): not read.
//      While that card is unanswered and the spend reaches unit_spend_stop_x x the figure it was raised
//      at (0 = off), the unit's Builder gets one manual member pause (by `runaway`), one card
//      (runaway_pause) and one message each to the Lead and the squad's Thinkers; a Thinker's `pause` raises
//      the same card. A question only the Thinker has never pauses. A resume restarts the mark from the spend
//      at resume.
//   8. picker entries: a source:"picker" entry (observed_pickers) whose picker is gone gets ONE
//      `picker` request {op: resolve, id, squad, reason}, which the actuator (U11) carries out as
//      `squad-state.sh resolve-question`. Gone: its picker closed (a tool_result in the transcript,
//      or the picker-done tombstone); its worktree (card_wt, else the asker's member row) has no
//      worker state; it has no live terminal; or it is not `waiting` and the entry is over 2 min
//      old. A missing transcript is no signal; with no worktree known only the transcript reaps.
//   permission-prompt-needs-you U3, a permission prompt the hook missed: a squad member whose screen
//      (observed_workers.tail) shows a permission menu (chat/menu.ts) with no open picker entry on its
//      worktree for PERMISSION_STUCK_S (120) gets ONE card (kind permission_prompt) naming the role, with the
//      prompt and options from the screen, and one `permission_asked` event (via screen). The card only opens
//      the member's chat: a wrapped screen is no safe source for a Yes or No. The `episodes` row (kind
//      permission-screen, subject the worktree) holds when this menu was first seen.
// An alert is an `alert` action {target: squad|project, id, text, option, why}: the tick's claim
// keeps it to one per (subject, episode), and an episode the sweep already alerted (its
// <key>.alerted marker, imported as an `alerted` episodes row) is not alerted again.
//
// U56, what is no longer true leaves the board:
//   usage-limit questions  an open sweep question on a squad (`sweep-<topic>.<who>-<n>`, "usage limit")
//            whose member is gone or no longer limited is answered by `reality`; of several for one
//            member only the newest stays open.
//   Studio alerts          a sweep alert in alerts.json (asker sweep) whose condition is gone gets an
//            `alert-clear` of its exact id: the Studio runs again, its context is under context_compact,
//            the member it names is gone or recovered, a refusal card's row (U150) no longer stands.
//            A kind this cannot judge goes once it is over a day old without a repeat (alerts.sh add
//            of the same id restamps `since`). `ext_dep_missing` and `plan_unapproved` never go this
//            way: reconcilers/ready.ts raises each once and clears it itself.
//   Archive                a card naming a squad (`squad`) whose newest row reads `closed` (or wants `gone` with a
//            `done…` result) is gone, "its squad was archived"; not the `sweep-debrief-<topic>-…` card, a
//            `questions_dropped` card or a `Stop command failed` card.
//   Work left after retire (kind `work_left`, ds-feedback-triage-plan U5, fulfil/close.ts) is gone once its worktree
//            (`wt`) is no longer among the squad doc's leftovers.
//   Leftover cannot be removed (kind `leftover_stuck`, ds-feedback-triage-plan U15, fulfil/worktree.ts) is gone once its
//            worktree left the squad doc's leftovers, its squad is not archived (fix-recurring-loop-notes U2: a live
//            squad's leftover raises none), or its `leftover-refused` row no longer holds its `sig`.
//   Lifecycle failed       (squad form, "The loop could not make the <want> squad <topic>: …") is gone once the
//            squad row is gone, its `want` is no longer the one named, or its `status` equals it.
//   U67, Restart failed    one card per member (fulfil/request.ts giveUp, kind restart_failed, its member's
//            worktree and episode): gone once the member is gone, its limit episode closed, or it runs on
//            a listed account; a card from before U67 is matched by its text "<who> of <squad> (…".
//   permission-prompt-needs-you U3, a permission card goes once the member's screen no longer shows that menu,
//            the member's worker is gone, or a picker entry is open on its worktree.
//   U199, Reviews stopped   (`review-stopped:<branch>`, kind review_stopped, from bin/review/review-unit.sh): gone once its
//            unit is done or cancelled, its squad closed, its worktree removed, or the worktree's
//            ds-review-stop file is missing or under 2 (the stop was lifted); an older card with no kind
//            finds its unit by the branch and goes with "no unit has this branch" when none is found.
//            The board shows one for a squad's unit on the squad's row first and in Needs-you after refusal_needs_min.
//   account-skills U3, a broken account   (`sweep-account-skills.<account>-<n>`, reconcilers/account-skills.ts):
//            gone once the account's skills read `ok` or `warn:`, or its row is gone; skills NULL (a
//            10-column accounts.tsv) cannot be judged, so the day-old rule applies.
//   loop-tick-8s U4, slow ticks   (`sweep-tick-alarm.slow-<n>`, reconcilers/tick-alarm.ts):
//            gone once the spell closed (newest tick_slow avg_ms at or under tick_alarm_ms, no tick_slow row for 2 x DS_LOOP_SLOW_EVERY_S, or the limit 0).
//   disk-pressure U3, a low disk   (`sweep-disk-pressure.<path>-<n>`, reconcilers/disk-pressure.ts):
//            gone once the disk's spell closed (free space above disk_card_free_pct + 5 points, the limit 0, or the disk unlisted).
//   ds-feedback-github-issues U2, no leak word list   (`sweep-feedback.words-<n>`, reconcilers/feedback.ts):
//            gone once the spell closed (the list holds a word, Feedback is off, or no note is due).
//   Main is red   (kind main_red, reconcilers/main-red.ts): gone once a run of its workflow passed on the default branch,
//            or its red spell was answered; until then it stays however old.
//   A failed start or a crash   (kinds start_failed and agent_broken with a member_id): gone once the member's agent runs
//            (after a stop or switch that was given up: an agent that started after the card), its row is closed or it got a newer start (memberCardGone); until then it stays however old.
//   A pause not finished, a wait for an account   (kinds pause_stuck and account_wait, reconcilers/stalls.ts): gone once
//            that pause is no longer pausing, or that wait ended.
//   A failing loop step   (kind step_failing, core/step-alarm.ts, which also clears it): gone once the step works again.
//   A plan that started by itself   (kinds plan_self_started and plan_stopped, reconcilers/self-start.ts): gone once it was
//            answered or released, or a newer card says how it stands; until then it stays however old.
import { existsSync, readFileSync } from "node:fs";
import type { Action, Reconciler, TickCtx } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { limitInt } from "../settings/limits.ts";
import { accountList } from "../capacity/pick.ts";
import { cardGone, cardGrant, RESET_KIND } from "../capacity/reset-card.ts";
import { answer } from "../messages/questions.ts";
import { liveCtx } from "./compaction.ts";
import { CHASE_REASON } from "./messages.ts";
import { skillsOf } from "./account-skills.ts";
import { STRAY_KIND } from "./members.ts";
import { REFUSAL_KIND } from "../io/refusals.ts";
import { intents, pause, paused } from "../pause/pause.ts";
import { sendMessage } from "../messages/messages.ts";
import { headOf, liveThinker } from "../squad/pr-ready.ts";
import { approvalHolds } from "../squad/approval.ts";
import { approvalsWait } from "../squad/approvals-wait.ts";
import { autoOn, reasonsOf } from "./lifecycle.ts";
import { envInt } from "../core/tick.ts";
import { allDone } from "../pause/wake.ts";
import { retestDue } from "../squad/retest.ts";
import { gitDir } from "../io/git-dir.ts";
import { cardStays, debriefTopic, movesAt, waitsOnLead } from "../../board/card-place.ts";
import { squadSeat, squadListed } from "../../board/needs-rules.ts";
import { permissionMenu } from "../chat/menu.ts";
import { cancellationReality, cancellationRepository, sharedBuilder, sharedPr, prNumber } from "../squad/cancel.ts";
import { reviewOn } from "../squad/review-window.ts";
import { mainCardOf, mainCardOver } from "../squad/main-health.ts";
import { selfStartCardOf, selfStartCardOver } from "../squad/self-start.ts";
import { dialogOpen } from "../squad/member-ready.ts";
import { DIALOG_KIND } from "./liveness.ts";
import { openPauses, waitOpen } from "./stalls.ts";
import { stepFailing } from "../core/step-alarm.ts";
import { lastStart } from "../squad/member-state.ts";
import { reality, UNKNOWN_KIND } from "../core/reality.ts";
import { beforePause, builderOf, KEEP_GOING, KEEP_PAUSED, markKey, PAUSE_IT, pauseForSpend, RESUME, RUNAWAY_KIND, RUNAWAY_PAUSE_KIND, runawayCard, runawayMark, saveMark, stateOf, type SpendState } from "../squad/spend-card.ts";
import { askThinker, capText, spendMax, thinkerSpend } from "../squad/spend-rulings.ts";
import { builderStart, mega, span, unitSpend, weightedSpend } from "../squad/unit-spend.ts";
import { staleState } from "../squad/stale-rounds.ts";

const PICKER_STALE_S = 120;

// POSIX cksum of a string: the sweep's alert ids end in it (`sweep-<key>-<cksum of the episode>`).
export function cksum(s: string): number {
  let crc = 0;
  const step = (byte: number) => {
    crc = (crc ^ (byte << 24)) >>> 0;
    for (let i = 0; i < 8; i++) crc = crc & 0x80000000 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
  };
  const b = Buffer.from(s, "utf8");
  for (const x of b) step(x);
  for (let n = b.length; n > 0; n = Math.floor(n / 256)) step(n & 0xff);
  return ~crc >>> 0;
}

// The sweep's alert(): one per episode, on the squad (enqueue-question) or on the project (alerts.json).
// `idEpisode` names the alert id when the claim's episode carries more than the sweep's (a Studio rise
// after a clear), so the loop and the sweep file one alert id for one condition.
export function alertAction(store: Store, a: { project: string; squad: string | null; key: string; episode: string; idEpisode?: string; text: string; option: string; why: string;
  title?: string; unit?: string; card?: string; fields?: Record<string, unknown> }): Action[] {
  if (sweepAlerted(store, a.project, a.key, a.episode)) return [];
  return [{ project: a.project, squad: a.squad, subject: a.key, kind: "alert", episode: a.episode,
    payload: { target: a.squad ? "squad" : "project", id: `sweep-${a.key}-${cksum(a.idEpisode ?? a.episode)}`, title: a.title ?? a.key, text: a.text,
      option: a.option, why: a.why, reason: a.key, episode: a.episode, ...(a.unit ? { unit: a.unit } : {}), ...(a.card ? { card: a.card } : {}), ...(a.fields ? { fields: a.fields } : {}) } }];
}

// Did the sweep's <key>.alerted marker already record this episode?
export function sweepAlerted(store: Store, project: string, key: string, episode: string): boolean {
  const r = store.get("episodes", { project, subject: key, kind: "alerted" });
  if (!r) return false;
  try { return (JSON.parse(String(r.state)) as string[]).includes(episode); } catch { return r.episode_key === episode; }
}

export const MERGE_CARD = "merge_card";

// The card of a spend pause: once per figure the question was raised at.
function pauseCard(ctx: TickCtx, u: Row, suffix: string, raised: number, spent: number, did: string): Action[] {
  const squad = String(u.squad), slug = String(u.slug);
  return alertAction(ctx.store, { project: ctx.project, squad, key: `unit-stop.${squad}.${slug}`, episode: `unit-stop@${raised}`, title: "Builder paused for spend", unit: slug, card: RUNAWAY_PAUSE_KIND,
    text: `The loop paused ${suffix ? `builder-${suffix}` : "builder"} of ${squad} (unit ${slug}): ${did}. Its journal checkpoint is taken first; the worktree and branch stay. ` +
      `What you can do: check its terminal or journal, then answer ${RESUME}, or ${KEEP_PAUSED} to leave it paused.`,
    option: "", why: "the Builder stays paused until you resume it", fields: { suffix, spend: spent, options: [RESUME, KEEP_PAUSED] } });
}

// An unanswered card on a unit that kept spending: pause its Builder once, say so on a card, tell the Lead and
// the Thinkers. Null when there is no Builder member to pause.
function stopRunaway(ctx: TickCtx, u: Row, raised: number, spent: number, x: number): Action[] | null {
  const { store, project, now } = ctx, squad = String(u.squad);
  const suffix = builderOf(store, project, squad, String(u.builder_wt));
  if (suffix === null) return null;
  const figures = `it has spent ${mega(spent)} weighted tokens, ${x}x or more of the ${mega(raised)} its spend card was raised at`;
  try {
    pauseForSpend(store, { project, squad, slug: String(u.slug), suffix, raised, reason: `${figures}, and the card was not answered` }, now);
  } catch { return null; }                          // a suspended squad: nothing to pause
  return pauseCard(ctx, u, suffix, raised, spent, `${figures}, and that card was not answered`);
}

export function runawayUnits(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx, out: Action[] = [];
  const x = limitInt(store, project, "unit_token_x", 3), max = spendMax(store, project);
  const stopX = limitInt(store, project, "unit_spend_stop_x", 2), ruleMin = limitInt(store, project, "thinker_rule_min", 60);
  const ruled = thinkerSpend(store, project);
  // Live squads only, as the sweep reads squads/*.json and never the archive.
  const units = store.db.query(`SELECT u.squad, u.slug, COALESCE(u.tier, 'hard') AS tier, u.builder_wt, u.status, u.pr, u.plan, u.plan_unit FROM units u
    JOIN squads s ON s.project = u.project AND s.topic = u.squad
    WHERE u.project = ? AND s.doc IS NOT NULL AND COALESCE(s.status, '') NOT IN ('closed', 'gone') AND u.builder_wt IS NOT NULL AND u.builder_wt != ''
    ORDER BY u.squad, u.ord, u.slug`).all(project) as Row[];
  const running = units.filter((u) => u.status === "dispatched");
  if (!running.length) return out;
  const spends = weightedSpend(store); // one read of observed_tokens for the whole sweep (U242)
  for (const u of running) {
    const squad = String(u.squad), slug = String(u.slug), wt = String(u.builder_wt);
    const mark = markKey(project, squad, slug), key = mark.subject;
    const mk = store.get("episodes", mark);
    let seen = runawayMark(mk);
    // `ds spend rule` and the board's answer write this mark from other processes: when it moved since it was read
    // above, write nothing and decide from the new mark on the next tick.
    const decide = (f: () => void) => store.tx(() => { if (store.get("episodes", mark)?.state === mk?.state) f(); });
    if (paused(store, { project, squad, member: wt })) {
      // `ds spend rule … pause` paused it: the card is the loop's to raise. The claim keeps it to one per pause.
      const suffix = seen?.state === "paused" && seen.ruling?.what === "pause" ? builderOf(store, project, squad, wt) : null;
      if (seen && suffix !== null) out.push(...pauseCard(ctx, u, suffix, seen.raised, seen.now, `it has spent ${mega(seen.now)} weighted tokens, and the squad's Thinker ruled pause`));
      // No ruling is accepted while the Builder is paused: the Thinker's time starts again when it runs.
      if (seen?.state === "asked") { const s = seen; decide(() => saveMark(store, project, squad, slug, { ...s, state: "asked", asked_at: now }, now)); }
      continue;
    }
    const spent = unitSpend(store, project, u, now, true, spends) ?? spends(wt);
    if (spent <= 0) continue;
    // Only a done unit with a full figure counts toward the basis.
    const done = units.filter((d) => d.status === "done" && d.tier === u.tier).map((d) => unitSpend(store, project, d, now, false, spends) ?? 0).filter((n) => n > 0).sort((a, b) => a - b);
    let lim = max, basis = capText(max);
    if (done.length >= 3) {
      const n = done.length, med = n % 2 ? done[(n - 1) / 2] : Math.floor((done[n / 2 - 1] + done[n / 2]) / 2);
      lim = med * x;
      basis = `${x}x the median ${mega(med)} of ${n} done ${u.tier} units`;
    }
    const open = runawayCard(store, project, squad, slug, seen);
    if (open) seen ??= { raised: spent, now: spent };  // a card whose mark is lost counts from now
    const state = seen && stateOf(seen, open);
    // The Builder runs again after a spend pause, however it was resumed: the mark restarts from the spend now.
    if (seen && state === "paused") {
      seen = { state: "held", raised: spent, now: spent, from: spent };
      const held = seen;
      decide(() => saveMark(store, project, squad, slug, { ...held, state: "held" }, now));
      continue;                                     // nothing to ask before it doubles from here
    }
    const raiseCard = (reason: string): Action[] => {
      const start = builderStart(store, project, wt);
      const text = `${slug} in ${squad} has spent ${mega(spent)} weighted tokens, over ${basis}; its Builder has run ${start === null ? "an unknown time" : span(now - start)}${u.pr ? `, PR ${u.pr}` : ", no PR yet"}. ` +
        `${reason ? `${reason} ` : ""}What you can do: open the Builder's terminal and check it is not looping, then answer ${KEEP_GOING} or ${PAUSE_IT}.` +
        (stopX > 0 ? ` If nobody answers, the loop pauses the Builder at ${mega(stopX * spent)}.` : "");
      // An action is claimed once per episode: every card after the first names its own figure.
      return alertAction(store, { project, squad, key, episode: mk ? `unit-spent@${spent}` : "unit-spent", title: "Unit spending a lot", unit: slug, card: RUNAWAY_KIND, text,
        option: "", why: "a Builder may be looping; check its terminal", fields: { spend: spent, options: [KEEP_GOING, PAUSE_IT] } });
    };
    const thinker = ruled ? liveThinker(store, project, squad) : null;
    const noThinker = thinker || !ruled ? "" : "The squad has no live Thinker to rule on it.";
    const overCap = `It is at or over ${capText(max)} (unit_spend_max), so you decide.`;

    if (seen && state === "asked") {                // the Thinker has the question: what hands it to the operator?
      const { raised, asked_at = now, ruling } = seen;
      const reason = ruling?.what === "operator" ? `The squad's Thinker asks you and recommends ${ruling.recommend}.`
        : spent >= max ? overCap
        : !thinker ? noThinker
        : now - asked_at >= ruleMin * 60 ? `The squad's Thinker was asked at ${mega(raised)} and did not rule within ${ruleMin} minutes.`
        : stopX > 0 && spent >= stopX * raised ? `The squad's Thinker was asked at ${mega(raised)} and has not ruled.`
        : null;
      decide(() => {
        saveMark(store, project, squad, slug, { ...seen!, now: spent, state: reason === null ? "asked" : "card", raised: reason === null ? raised : spent }, now);
        if (reason !== null) out.push(...raiseCard(reason));
      });
      continue;
    }
    if (seen && state === "card" && open) {         // the card is up: remember the spend it was last seen at
      const { raised } = seen;
      decide(() => {
        const acts = stopX > 0 && spent >= stopX * raised ? stopRunaway(ctx, u, raised, spent, stopX) : null;
        saveMark(store, project, squad, slug, { ...seen!, now: spent, state: acts ? "paused" : "card" }, now);
        out.push(...(acts ?? []));
      });
      continue;
    }
    // "looked at it" holds until the spend doubles from where it was answered, or passes the cap on a Thinker's word.
    // A card that went away without an answer counts from the spend it was last seen at, and so does an old mark.
    if (seen) {
      const base = (seen.state === "held" ? seen.raised : seen.now || seen.raised) || spent;
      if (spent < 2 * base && !(seen.ruling?.what === "keep" && spent >= max)) continue;
    } else if (spent <= lim || sweepAlerted(store, project, key, "unit-spent")) continue;
    decide(() => {
      if (thinker) askThinker(store, { project, squad, u, suffix: String(thinker.suffix ?? ""), spent, basis, last: seen }, now);
      const next: SpendState = thinker && spent < max ? "asked" : "card";
      saveMark(store, project, squad, slug, { state: next, raised: spent, now: spent, ...(thinker ? { asked_at: now } : {}), ...(seen?.from != null ? { from: seen.from } : {}) }, now,
        { episode_key: mk ? `unit-spent@${spent}` : "unit-spent", count: Number(mk?.count ?? 0) + 1, started_at: now });
      if (next === "card") out.push(...raiseCard(spent >= max ? overCap : noThinker));
    });
  }
  return out;
}

// The worktree a picker entry sits on: its card_wt, else the asker's member row; "" when neither names one.
function pickerWt(store: Store, project: string, squad: string, q: Row): string {
  if (typeof q.card_wt === "string" && q.card_wt) return q.card_wt;
  if (!q.asker) return "";
  const m = store.db.query("SELECT wt FROM members WHERE project = ? AND squad = ? AND wt IS NOT NULL AND (role || CASE WHEN suffix != '' THEN '-' || suffix ELSE '' END) = ? ORDER BY ord DESC, id DESC")
    .get(project, squad, String(q.asker)) as { wt: string } | null;
  return m?.wt ?? "";
}

// --- permission-prompt-needs-you U3: a permission prompt the hook missed ---------------------------

export const PERMISSION_KIND = "permission_prompt";
const PERMISSION_STUCK_S = 120;

// The worktrees an open picker entry sits on: that prompt already reaches the operator as a question.
function pickerWts(store: Store, project: string): Set<string> {
  const rows = store.db.query("SELECT squad, doc FROM observed_pickers WHERE project = ?").all(project) as { squad: string; doc: string }[];
  const out = new Set<string>();
  for (const r of rows) {
    let q: Row;
    try { q = JSON.parse(r.doc) as Row; } catch { continue; }
    if (q.closed !== true) out.add(pickerWt(store, project, r.squad, q));
  }
  return out;
}

// What the screen asks, and an id that stays the same for as long as the same menu is up.
function shownPrompt(tail: unknown): { prompt: string[]; options: string[]; sig: string } | null {
  const m = permissionMenu(String(tail ?? ""));
  return m && { ...m, sig: String(cksum([...m.prompt, ...m.options].join("\n"))) };
}

export function permissionScreens(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx, out: Action[] = [];
  const after = envInt("PERMISSION_STUCK_S", PERMISSION_STUCK_S), asked = pickerWts(store, project);
  const members = store.db.query(`SELECT MAX(m.id) AS id, m.squad, m.role, m.suffix, m.wt, w.tail FROM members m
    JOIN squads s ON s.project = m.project AND s.topic = m.squad
    JOIN observed_workers w ON w.project = m.project AND w.wt = m.wt AND w.gone_at IS NULL
    WHERE m.project = ? AND COALESCE(m.status, '') != 'gone' AND COALESCE(s.status, '') NOT IN ('closed', 'gone')
    GROUP BY m.wt`).all(project) as Row[];
  const up = new Set<string>();
  for (const m of members) {
    const wt = String(m.wt), menu = asked.has(wt) ? null : shownPrompt(m.tail);
    if (!menu) continue;
    up.add(wt);
    const mark = { project, subject: wt, kind: "permission-screen" };
    let ep = store.get("episodes", mark);
    if (ep?.episode_key !== menu.sig) {
      store.upsert("episodes", mark, { squad: String(m.squad), episode_key: menu.sig, state: "seen", source: "loop", started_at: now, observed_at: now });
      ep = store.get("episodes", mark)!;
    }
    if (now - Number(ep.started_at) < after || paused(store, { project, squad: String(m.squad), member: wt })) continue;
    const squad = String(m.squad), role = String(m.role) + (m.suffix ? `-${m.suffix}` : "");
    const shown = [...menu.prompt, ...menu.options.map((o, i) => `${i + 1}. ${o}`)].join("\n");
    // Fenced: the card renders markdown, and a command's * _ # must show as typed.
    const acts = alertAction(store, { project, squad, key: `${squad}.${role}`, episode: `permission-${menu.sig}@${ep.started_at}`,
      title: `${role} is waiting on a permission prompt`, card: PERMISSION_KIND,
      text: `${role} is waiting on a permission prompt. Its screen shows:\n\`\`\`\n${shown.replaceAll("```", "'''")}\n\`\`\``,
      option: "pressed the key in its chat", why: "the role stays stuck until someone presses a key there",
      fields: { member: wt, prompt: menu.sig, chat_wt: wt, chat_label: role } });
    if (acts.length && ep.state === "seen") {
      store.tx(() => {
        store.upsert("episodes", mark, { state: "carded", observed_at: now });
        store.fact("permission_asked", [], { project, squad, member: wt, payload: { role, via: "screen", text: shown.slice(0, 200) } });
      });
    }
    out.push(...acts);
  }
  // A menu that left the screen (or got its picker entry) starts the wait again the next time it shows.
  for (const r of store.db.query("SELECT subject FROM episodes WHERE project = ? AND kind = 'permission-screen'").all(project) as { subject: string }[]) {
    if (!up.has(r.subject)) store.db.run("DELETE FROM episodes WHERE project = ? AND subject = ? AND kind = 'permission-screen'", [project, r.subject]);
  }
  return out;
}

// Why a permission card is no longer true, or false while its menu is still on the screen.
function permissionGone(store: Store, project: string, a: Row): string | false {
  const wt = String(a.member ?? "");
  const w = store.db.query("SELECT tail FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, wt) as { tail: string | null } | null;
  if (!w) return "its agent's worktree is gone";
  if (shownPrompt(w.tail)?.sig !== a.prompt) return "the screen no longer shows the prompt";
  return pickerWts(store, project).has(wt) ? "the prompt reached the operator as a question" : false;
}

// Why a picker entry is stale, or null while it may still be open.
export function pickerStale(store: Store, project: string, squad: string, q: Row, now: number): string | null {
  if (q.closed === true) return q.tombstone ? "its picker closed (picker-done tombstone)" : "its picker closed (tool_result in the transcript)";
  const wt = pickerWt(store, project, squad, q);
  if (!wt) return null;
  if (paused(store, { project, squad, member: wt })) return null;
  const w = store.db.query("SELECT state FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, wt) as { state: string | null } | null;
  if (!w?.state) return "its agent's worktree is gone";
  // The sweep's HAVE_AT: with no terminal list at all there is no telling, so no reap on it.
  const terms = store.db.query("SELECT COUNT(*) AS n, SUM(wt = ?) AS mine FROM observed_terminals WHERE project = ? AND gone_at IS NULL").get(wt, project) as { n: number; mine: number | null };
  if (terms.n > 0 && !terms.mine) return "its agent has no live terminal";
  const since = typeof q.since === "string" ? Date.parse(q.since) : NaN;
  if (w.state !== "waiting" && Number.isFinite(since) && now - Math.floor(since / 1000) > PICKER_STALE_S) return `its agent is ${w.state} and the entry is over 2 min old`;
  return null;
}

export function reapPickers(ctx: TickCtx): void {
  const { store, project, now } = ctx;
  const rows = store.db.query("SELECT squad, id, doc FROM observed_pickers WHERE project = ? ORDER BY squad, id").all(project) as { squad: string; id: string; doc: string }[];
  for (const r of rows) {
    let q: Row;
    try { q = JSON.parse(r.doc) as Row; } catch { continue; }
    const reason = pickerStale(store, project, r.squad, q, now);
    if (!reason) continue;
    store.request("picker", { op: "resolve", id: r.id, squad: r.squad, reason }, { key: `picker:${project}/${r.squad}/${r.id}`, project, squad: r.squad, by: "loop:alerts" });
  }
}

// --- U56: settle what is no longer true -----------------------------------------------------------

const DAY_S = 86_400;
const isoS = (v: unknown): number | null => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? Math.floor(t / 1000) : null; };
const lit = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "\\$&");

// The member a sweep label names in a squad (`<role>[-<suffix>]`), newest first, one with a worktree
// before one only wanted; null when no such member is left (none, or retired).
export function memberByLabel(store: Store, project: string, squad: string, who: string): Row | null {
  return store.db.query(`SELECT * FROM members WHERE project = ? AND squad = ? AND COALESCE(status, '') != 'gone'
    AND (role || CASE WHEN suffix != '' THEN '-' || suffix ELSE '' END) = ? ORDER BY wt IS NULL, id DESC`).get(project, squad, who) as Row | null;
}

// Is the member limited now: its limited_until ahead, a limit on its worker, or its open `limited` episode.
export function isLimited(store: Store, project: string, m: Row, now: number): boolean {
  if (Number(m.limited_until ?? 0) > now) return true;
  if (!m.wt) return false;
  const w = store.db.query("SELECT limited FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, String(m.wt)) as { limited: string | null } | null;
  if (w?.limited) return true;
  const ep = store.get("episodes", { project, subject: String(m.wt), kind: "limited" });
  // An `expired` episode still has its dialog on screen (limits.ts): the member is stuck, not free.
  return !!ep && ep.state !== "closed";
}

// Does a worktree run an agent: a live worker row, and its worktree not reporting zero agents.
export function alive(store: Store, project: string, wt: string | null): boolean {
  if (!wt) return false;
  if (!store.db.query("SELECT 1 FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, wt)) return false;
  const r = store.db.query("SELECT doc FROM observed_worktrees WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, wt) as { doc: string | null } | null;
  try { return JSON.parse(r?.doc ?? "null")?.agents !== 0; } catch { return true; }
}

// Has the member recovered from `cause` reported at `at`: an exited or dead agent runs again; any
// other cause (hung, not responding, a failed restart) also needs output or a state change after `at`.
// members.since is not a restart signal: a restart keeps it (squad-state add-member).
export function recovered(store: Store, project: string, wt: string | null, cause: string, at: number): boolean {
  if (!alive(store, project, wt)) return false;
  if (cause === "exited" || cause === "dead") return true;
  const w = store.db.query("SELECT since, last_output_at FROM observed_workers WHERE project = ? AND wt = ?").get(project, wt!) as { since: number | null; last_output_at: number | null } | null;
  return Number(w?.last_output_at ?? 0) > at || Number(w?.since ?? 0) > at;
}

// Open usage-limit questions the sweep filed on a squad, closed once their member is not limited.
export function settleLimitQuestions(ctx: TickCtx): number {
  const { store, project, now } = ctx;
  const rows = store.db.query(`SELECT squad, id, question FROM questions WHERE project = ? AND status = 'open' AND asker = 'sweep'
    AND id LIKE 'sweep-%' ORDER BY COALESCE(asked_at, 0) DESC, seq DESC`).all(project) as { squad: string; id: string; question: string | null }[];
  const kept = new Set<string>();
  let n = 0;
  for (const r of rows) {
    if (!/usage limit/.test(String(r.question ?? ""))) continue;
    const who = r.id.match(new RegExp(`^sweep-${lit(r.squad)}\\.(.+?)(\\|recheck)?-[0-9]+$`))?.[1];
    if (!who) continue;
    const key = `${r.squad}.${who}`, m = memberByLabel(store, project, r.squad, who);
    if (paused(store, { project, squad: r.squad, member: (m?.wt as string | null) ?? null })) continue;
    const why = !m ? "its member no longer exists" : !isLimited(store, project, m, now) ? "its member is no longer limited"
      : kept.has(key) ? "a newer question about the same limit is open" : null;
    if (!why) { kept.add(key); continue; }
    if (answer(store, project, r.squad, r.id, `resolved: ${why}`, "reality")) n++;
  }
  return n;
}

// Why a Studio alert is no longer true; false while a kind this knows is still true; null for a kind
// it cannot judge (only those fall back to the day-old rule, so a still-true alert is never dropped).
// U199: a "Reviews stopped" card (bin/review/review-unit.sh rev_stop_alert) is gone once its unit needs no
// review: done/cancelled, its squad closed, its worktree removed, or the worktree's ds-review-stop
// file missing or under 2. An older card (id review-stopped:<branch>, no kind) finds its unit by the
// branch of an observed worktree; with none, no unit has the branch.
function stopCount(wt: string): number | null {
  const dir = gitDir(wt);
  if (dir === null) return null;
  try { return parseInt(readFileSync(`${dir}/ds-review-stop`, "utf8").split("\t")[0], 10) || 0; } catch { return 0; }
}
function reviewStopGone(store: Store, project: string, a: Row): string | false {
  let wt = typeof a.wt === "string" ? a.wt : "", squad = typeof a.squad === "string" ? a.squad : "", slug = typeof a.slug === "string" ? a.slug : "";
  if (!a.kind) {                                                    // older card: only the id carries the branch
    const branch = String(a.id ?? "").replace(/^review-stopped:/, "");
    const w = store.db.query("SELECT path FROM observed_worktrees WHERE project = ? AND branch IN (?, ?) AND gone_at IS NULL").get(project, branch, `refs/heads/${branch}`) as { path: string | null } | null;
    if (!w?.path) return "no unit has this branch";
    wt = w.path;
  }
  if (squad) {
    const sq = store.get("squads", { project, topic: squad });
    if (sq && (sq.status === "gone" || sq.status === "done")) return "its squad is closed";
    const u = slug ? store.get("units", { project, squad, slug }) : null;
    if (u?.status === "done") return "the unit is done";
    if (u?.status === "cancelled") return "the unit is cancelled";
  } else if (!a.kind) {
    const u = store.db.query("SELECT status FROM units WHERE project = ? AND builder_wt LIKE ?").get(project, `%::${wt}`) as { status: string } | null;
    if (u?.status === "done") return "the unit is done";
    if (u?.status === "cancelled") return "the unit is cancelled";
  }
  if (!wt || !existsSync(wt)) return "the worktree is removed";
  const w = store.db.query("SELECT 1 FROM observed_worktrees WHERE project = ? AND path = ? AND gone_at IS NOT NULL").get(project, wt);
  if (w) return "the worktree is removed";
  const n = stopCount(wt);
  return n === null ? "the worktree is removed" : n < 2 ? "the stop was lifted" : false;
}
// U9: a one-off request's refusal (subject `req:<id>`) never runs again, so nothing would end its row.
// It is moot once the request's squad is done, closed or gone, or the unit it names (finish-unit,
// merge) is done. Other subjects keep the rule that the row stands until the action succeeds.
function requestMoot(store: Store, project: string, subject: string): string | null {
  const id = /^req:(\d+)$/.exec(subject)?.[1];
  if (!id) return null;
  const r = store.db.query("SELECT squad, kind, key, payload FROM requests WHERE id = ?").get(Number(id)) as Row | null;
  if (!r) return null;
  const squad = typeof r.squad === "string" ? r.squad : "";
  if (squad) {
    const sq = store.get("squads", { project, topic: squad });
    if (!sq || sq.status === "gone" || sq.status === "closed" || sq.status === "done") return "its squad is done or closed";
  }
  if (r.kind === "finish-unit" || r.kind === "merge") {
    const fromKey = /^[^:]+:[^/]+\/([^/]+)\/([^@/]+)(?:@|$)/.exec(String(r.key ?? ""));
    let argv: unknown[] = [];
    try { argv = (JSON.parse(String(r.payload ?? "{}")) as { argv?: unknown[] }).argv ?? []; } catch { /* no payload */ }
    const sq = fromKey?.[1] ?? squad, slug = fromKey?.[2] ?? (typeof argv[2] === "string" ? argv[2] : "");
    if (sq && slug && store.get("units", { project, squad: sq, slug })?.status === "done") return "its unit is done";
  }
  return null;
}
function retestOver(store: Store, project: string, squad: string): boolean {
  const due = retestDue(store.db, project, squad);
  return !due || due.deferred !== undefined;
}
// A refused poke is never sent again, so nothing else ends its row. It is moot once its member is gone or got a newer
// terminal, or what it was about is handled: a message or chase wake's messages are read, a resent delivery was taken,
// the ask of an all-done, retest-due or reload wake is met, or another wake moved on to a new episode.
function pokeMoot(store: Store, project: string, r: Row): string | null {
  if (r.kind !== "poke") return null;
  const subject = String(r.subject), wt = typeof r.member === "string" ? r.member : "";
  let m: Row | null = null;
  if (wt) {
    m = store.db.query(`SELECT * FROM members WHERE project = ? AND wt = ? AND COALESCE(status, '') NOT IN ('gone', 'closed')
      AND COALESCE(want, '') != 'gone' ORDER BY id DESC`).get(project, wt) as Row | null;
    if (!m) return "its member is gone";
    // The Studio has no worker start to compare: its refusal text names the terminal the poke was typed into.
    const typed = /^poke-terminal (\S+?):/.exec(String(r.text ?? ""))?.[1];
    if (typed && m.handle && m.handle !== typed) return "its member has a newer terminal";
    const w = store.db.query("SELECT started_at FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, wt) as { started_at: number | null } | null;
    if (alive(store, project, wt) && Math.max(Number(w?.started_at ?? 0), lastStart(m)) > Number(r.last_at)) return "its member has a newer terminal";
  }
  const delivery = /^deliver:(\d+)$/.exec(subject)?.[1];
  if (delivery) {
    const d = store.get("deliveries", { id: Number(delivery) });
    return !d || d.state === "verified" ? "the poke was taken" : null;
  }
  const at = subject.indexOf("|wake:");
  if (at < 0) return null;
  const member = subject.slice(0, at), reason = subject.slice(at + "|wake:".length);
  // The wake episode the refused attempt belonged to, from its claim row (`<reason>:<episode>#<n>`).
  const tried = String(store.get("episodes", { project, subject, kind: "action:poke" })?.episode_key ?? "");
  if (!tried.startsWith(`${reason}:`)) return null;
  const episode = tried.slice(reason.length + 1).replace(/#\d+$/, "");
  if (reason === "msg" || reason === CHASE_REASON) {
    const last = Number(/:(\d+)$/.exec(episode)?.[1]);
    if (!last) return null;
    const msg = store.get("messages", { id: last });
    // A msg wake names its batch's newest message; a chase names its oldest, and covers what had reached the member.
    const covered = reason === "msg" ? "id <= ?" : "delivered_at <= ?";
    const unread = msg && store.db.query(`SELECT 1 FROM messages WHERE project = ? AND squad = ? AND to_role = ? AND to_suffix = ? AND read_at IS NULL AND ${covered}`)
      .get(project, String(msg.squad), String(msg.to_role), String(msg.to_suffix), reason === "msg" ? last : Number(r.last_at));
    return unread ? null : "its message was handled";
  }
  const squad = String(r.squad ?? m?.squad ?? "");
  const met = reason === "all-done" ? !allDone(store, project, squad) || store.get("squads", { project, topic: squad })?.status === "done"
    : reason === "retest-due" ? retestOver(store, project, squad)
    : reason === "reload" ? m?.reload_at != null && Number(m.reloaded_at ?? 0) >= Number(m.reload_at)
    : false;
  const wake = store.get("episodes", { project, subject: member, kind: `wake:${reason}` });
  return met || !wake || wake.episode_key !== episode ? "what it was about is handled" : null;
}
// A card of an archived squad: its newest squads row reads `closed`, or wants `gone` with a `done…` result.
// Exempt: the archive's own cards (the debrief and the dropped-questions card are meant to be read) and a
// failed late stop, which stays because something may still be listening. A refusal card keeps its own rule, which also ends its refusals row.
function archivedCard(store: Store, project: string, a: Row): boolean {
  const squad = typeof a.squad === "string" ? a.squad : "";
  if (!squad || a.kind === REFUSAL_KIND || a.kind === "questions_dropped" || a.kind === "leftover_stuck" || debriefTopic(a) !== null || /(^|[ :·])Stop command failed$/.test(String(a.title ?? ""))) return false;
  const sq = store.db.query("SELECT status, want, want_result FROM squads WHERE project = ? AND topic = ? ORDER BY id DESC").get(project, squad) as Row | null;
  return !!sq && (sq.status === "closed" || (sq.want === "gone" && String(sq.want_result ?? "").startsWith("done")));
}
// A "Start failed" (fulfil/member.ts) or crash card (liveness.ts) carries its member's id: it stays, however old, until
// that member is closed, an agent of its role runs, or a newer start was made. `start_episode` is the start that failed,
// `start_was` the last start before the crash. Another row of the same role counts as running too: a start that failed
// on a duplicate row leaves the first row's agent up. Where the given-up action was a stop or a switch (its episode is
// not `start:…`), the old agent is still up, so only an agent that started after the card counts.
function memberCardGone(store: Store, project: string, a: Row, since: number): string | false {
  const over = (m: Row | null) => !m || ["gone", "closed"].includes(String(m.status)) || m.want === "gone";
  const m = store.get("members", { id: Number(a.member_id) });
  if (over(m)) return "its member no longer exists";
  const rows = store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND role = ? AND suffix = ? AND wt IS NOT NULL")
    .all(project, String(m!.squad), String(m!.role), String(m!.suffix ?? "")) as Row[];
  const oldAgentUp = a.start_episode != null && !String(a.start_episode).startsWith("start:");
  const worker = (r: Row) => store.get("observed_workers", { project, wt: r.wt });
  const runs = (r: Row) => !over(r) && worker(r)?.walk !== "none" && (!oldAgentUp || Number(worker(r)?.started_at ?? 0) > since)
    && recovered(store, project, String(r.wt), a.cause === "settled" ? "settled" : "exited", since);
  if (rows.some(runs)) return "its member runs again";
  // The member's claim row also holds its stops; only a start's episode is `start:…` (member-state.ts startEpisode).
  const last = String(store.get("episodes", { project, subject: `member:${m!.id}`, kind: "action:member" })?.episode_key ?? "");
  const newer = a.start_episode != null ? (last.startsWith("start:") && last !== a.start_episode) || lastStart(m!) > since : lastStart(m!) > Number(a.start_was ?? 0);
  return newer ? "its member got a newer start" : false;
}
export function alertGone(store: Store, project: string, a: Row, now = Math.floor(Date.now() / 1000)): string | false | null {
  if (archivedCard(store, project, a)) return "its squad was archived";
  // ready.ts raises these once per episode and clears them itself: one dropped here would never come back.
  if (a.kind === "ext_dep_missing" || a.kind === "plan_unapproved") return false;
  // Self-review U4: the weekly card waits for its answer or the next slot; only the switch going off ends it.
  if (a.kind === "self-review") return reviewOn(store, project) ? false : "self-review is switched off";
  const main = mainCardOf(a);
  if (main) return mainCardOver(store, main) ?? false;
  const selfStart = selfStartCardOf(a);
  if (selfStart) return selfStartCardOver(store, project, selfStart) ?? false;
  // expiring-reset-auto-use U2: a reset card stays, however old, until its grant is no longer worth asking about.
  if (a.kind === RESET_KIND) { const c = cardGrant(a); return c ? cardGone(store, c, now) ?? false : null; }
  if (a.kind === "cancel_failed") {
    const u = store.get("units", { project, squad: a.squad, slug: a.unit });
    if (u?.status !== "cancelled") return "the unit is no longer cancelled";
    if (a.step === "cancel.pr") {
      const repo = cancellationRepository(store, u);
      const pr = store.get("observed_prs", { project, ref: `${repo}#${prNumber(u.pr)}` });
      return !prNumber(u.pr) || sharedPr(store, u) || (pr && (pr.state !== "OPEN" || pr.gone_at != null)) ? "the PR no longer needs closing" : false;
    }
    if (sharedBuilder(store, u)) return "another unit owns the Builder";
    const r = cancellationReality(store, project, String(u.builder_wt ?? ""), u);
    if (a.step === "cancel.stop") return !r.live && !!r.tree ? "the Builder is stopped" : false;
    return !r.present && r.tree?.gone_at != null ? "the worktree is removed" : false;
  }
  const text = String(a.question ?? ""), id = String(a.id ?? ""), since = isoS(a.since) ?? 0;
  if (a.member_id != null && (a.kind === "start_failed" || a.kind === "agent_broken")) return memberCardGone(store, project, a, since);
  // The cards of a stall that lasts, each gone once its own row says the stall ended.
  if (a.kind === "pause_stuck") return openPauses(store, project).some((p) => p.generation === a.generation) ? false : "the pause is over";
  if (a.kind === "account_wait") return waitOpen(store, project, Number(a.member_id), Number(a.waits_since)) ? false : "it no longer waits for an account";
  if (a.kind === "step_failing") return stepFailing(store, String(a.step_project ?? ""), String(a.step), Number(a.failing_since)) ? false : "the step works again";
  // U240: the loop's merge cards go once their PR merged or closed, or moved to a newer head.
  const mergeCard = a.kind === MERGE_CARD || a.kind === "merge_waits_lead" || (!a.kind && /(Auto-merge not armed|Merge-ready PR left open)$/.test(String(a.title ?? "")));
  if (mergeCard) return mergeCardGone(store, project, a, text, now);
  if (a.kind === "pr_stale" || (!a.kind && /Red PR still blocked$/.test(String(a.title ?? "")))) return prStaleGone(store, project, a, text);
  // Claude dialog open clears once its member's screen shows no dialog, or its worker is gone.
  if (a.kind === DIALOG_KIND) {
    const wt = String(a.wt ?? "");
    const w = store.db.query("SELECT tail FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, wt) as { tail: string | null } | null;
    if (!w) return "its member's terminal is gone";
    const m = store.db.query("SELECT agent FROM members WHERE project = ? AND wt = ? AND COALESCE(status, '') != 'gone' ORDER BY id DESC").get(project, wt) as { agent: string | null } | null;
    return dialogOpen(m?.agent, String(w.tail ?? "")) ? false : "the dialog closed";
  }
  // U4: Agent broke again clears once its member runs again, like agent_broken.
  if (a.kind === "agent_rebroke") {
    const m = store.db.query("SELECT * FROM members WHERE project = ? AND wt = ? ORDER BY id DESC").get(project, String(a.member ?? "")) as Row | null;
    if (!m || ["gone", "closed"].includes(String(m.status ?? "")) || m.want === "gone") return "its member no longer exists";
    return recovered(store, project, String(a.member), "exited", since) ? "its member runs again" : false;
  }
  // Agent presence unknown clears on the first tick the loop can tell again (running, starting or gone).
  if (a.kind === UNKNOWN_KIND || (!a.kind && /Agent presence unknown$/.test(String(a.title ?? "")))) {
    const m = store.db.query("SELECT * FROM members WHERE project = ? AND wt = ? ORDER BY id DESC").get(project, String(a.member ?? "")) as Row | null;
    if (!m || ["gone", "closed"].includes(String(m.status ?? "")) || m.want === "gone") return "its member no longer exists";
    return reality(store, m, now) === "unknown" ? false : "the loop can tell again whether it runs";
  }
  // archive-stuck-worktrees U1: Archive slow clears once the member's worktree is removed or its squad is no longer closing.
  if (a.kind === "archive_slow") {
    const m = store.db.query("SELECT status, wt FROM members WHERE project = ? AND wt = ? ORDER BY id DESC").get(project, String(a.member ?? "")) as Row | null;
    if (!m || !m.wt || ["gone", "closed"].includes(String(m.status ?? ""))) return "its worktree is removed";
    const sq = store.db.query("SELECT want FROM squads WHERE project = ? AND topic = ? ORDER BY id DESC").get(project, String(a.squad ?? "")) as Row | null;
    return sq?.want === "gone" ? false : "its squad is no longer closing";
  }
  if (a.kind === PERMISSION_KIND) return permissionGone(store, project, a);
  // ds-feedback-triage-plan U5: Work left after retire (fulfil/close.ts) clears once its leftover left the squad doc.
  if (a.kind === "work_left" || a.kind === "leftover_stuck") {
    const doc = store.db.query("SELECT doc FROM squads WHERE project = ? AND topic = ? ORDER BY id DESC").get(project, String(a.squad ?? "")) as { doc: string | null } | null;
    let left: Row[] = [];
    try { left = JSON.parse(String(doc?.doc ?? "{}")).leftovers ?? []; } catch { /* unreadable: keep the card */ return false; }
    if (!Array.isArray(left) || !left.some((l) => l?.wt === a.wt)) return "the leftover worktree is gone";
    if (a.kind === "work_left") return false;
    // fix-recurring-loop-notes U2: a live squad's leftover raises no card; only an archived squad's failing removal does.
    const sq = store.db.query("SELECT status, want FROM squads WHERE project = ? AND topic = ? ORDER BY id DESC").get(project, String(a.squad ?? "")) as Row | null;
    if (!(sq?.status === "closed" && sq?.want === "gone")) return "its squad is live: the loop keeps its leftover without a card";
    return store.get("episodes", { project, subject: String(a.wt), kind: "leftover-refused" })?.state === a.sig ? false : "the leftover worktree changed";
  }
  // U4: the loop no longer raises Loop-stalled cards; the board's loop line shows restarts.
  if (/^loop-stall-\d+$/.test(id)) return "loop stalls are shown on the board's loop line now";
  // U232: a poke-capped card clears once the member did what the poke asked.
  if (a.kind === "poke_unanswered") return pokeSettled(store, project, a);
  // The card of a spend pause clears once that Builder runs again, or its unit is not running.
  if (a.kind === RUNAWAY_PAUSE_KIND) {
    if (store.get("units", { project, squad: String(a.squad ?? ""), slug: String(a.unit ?? "") })?.status !== "dispatched") return "the unit is no longer running";
    // A resumed Builder still reads as paused until it is placed again; no open pause is what ends the card.
    return intents(store, { project, squad: String(a.squad), role: "builder", suffix: String(a.suffix ?? "") }).length ? false : "the Builder was resumed";
  }
  // U232: a runaway card (or one from before it had a kind, by its text) clears once its unit is not running.
  const old = text.match(/^unit (\S+) of (\S+) has spent/);
  const runaway = a.kind === RUNAWAY_KIND ? [String(a.squad ?? ""), String(a.unit ?? "")] : old ? [old[2], old[1]] : null;
  if (runaway) {
    if (store.get("units", { project, squad: runaway[0], slug: runaway[1] })?.status !== "dispatched") return "the unit is no longer running";
    // One card per unit: a spend pause has its own card.
    const mark = runawayMark(store.get("episodes", markKey(project, runaway[0], runaway[1])));
    if (mark?.state === "held" && mark.ruling?.what === "keep") return "the Thinker ruled keep";
    return (mark && stateOf(mark, true) === "paused") || beforePause(a.spend, mark) ? "the Builder was paused" : false;
  }
  if (a.kind === "review_stopped" || (!a.kind && /^review-stopped:/.test(id))) return reviewStopGone(store, project, a);
  if (/^(sweep|loop)-studio\.early-/.test(id)) return "early switching removed";
  // U67: a failed restart (fulfil/request.ts giveUp) names its member; one from before names it in its text.
  if (a.kind === "restart_failed" && typeof a.member === "string" && a.member) {
    const m = store.db.query("SELECT * FROM members WHERE project = ? AND wt = ? ORDER BY id DESC").get(project, a.member) as Row | null;
    return restartSettled(store, project, m, typeof a.episode === "string" ? a.episode : null, now);
  }
  if (a.kind === STRAY_KIND) return false;                          // U79: members.ts clears it when its terminal goes
  // U150: a refusal card stays while its refusals row stands (the actuator resolves it when the row ends).
  if (a.kind === REFUSAL_KIND) {
    const subject = String(a.subject ?? ""), fingerprint = String(a.fingerprint ?? "");
    if (!store.get("refusals", { project, subject, fingerprint })) return "the refusal no longer stands";
    const row = store.get("refusals", { project, subject, fingerprint })!;
    const moot = requestMoot(store, project, subject) ?? pokeMoot(store, project, row);
    if (moot) store.db.run("DELETE FROM refusals WHERE project = ? AND subject = ?", [project, subject]);   // so ready() never cards it again
    return moot ?? false;
  }
  const failed = /(^|[ :·])Restart failed$/.test(String(a.title)) ? text.match(/^(\S+) of (\S+) \(.* — the loop could not restart it/) : null;
  if (failed) return restartSettled(store, project, memberByLabel(store, project, failed[2], failed[1]), null, now);
  if (/^sweep-debrief-/.test(id) || debriefTopic(a) !== null) return false;                    // R3: stays until Mark read or Dismiss
  const acct = id.match(/^sweep-account-skills\.(.+)-[0-9]+$/);
  if (acct) {
    const v = skillsOf(store, acct[1]);
    if (v === undefined) return "the account is no longer listed";
    if (v === null) return null;
    return v.startsWith("broken:") ? false : `the account's skills read ${v === "ok" ? "ok" : "warn (no longer broken)"}`;
  }
  // disk-pressure U3: a disk's card goes once its spell closed (free space above the limit plus 5 points, the limit off, the disk gone).
  const disk = id.match(/^sweep-disk-pressure\.(.+)-[0-9]+$/);
  if (disk) {
    const ep = store.get("episodes", { project, subject: `disk-pressure.${disk[1]}`, kind: "disk-pressure" });
    return ep && ep.ended_at == null ? false : "the disk has free space again";
  }
  // loop-tick-8s U4: a slow-ticks card goes once its spell closed (the newest tick_slow average at or under the limit, no tick_slow row for 2 windows, the limit off).
  if (/^sweep-tick-alarm\.slow-[0-9]+$/.test(id)) {
    const ep = store.get("episodes", { project, subject: "tick-alarm.slow", kind: "tick-alarm" });
    return ep && ep.ended_at == null ? false : "ticks are fast again";
  }
  // ds-feedback-github-issues U2: the drafter's word-list card goes once its spell closed (the list holds a word, the repo is `-`, no note is due).
  if (/^sweep-feedback\.words-[0-9]+$/.test(id)) {
    const ep = store.get("episodes", { project, subject: "feedback.words", kind: "feedback-words" });
    return ep && ep.ended_at == null ? false : "the leak word list is in place";
  }
  // studio-chat-queued-busy U2: a send-fail card goes once the member's streak ended (a send worked).
  const sf = id.match(/^sweep-send-fail\.(.+)-[0-9]+$/);
  if (sf) {
    const ep = store.get("episodes", { project, subject: `send-fail:${project}/${sf[1]}`, kind: "send-fail" });
    return ep && ep.ended_at == null ? false : "typing into the member works again";
  }
  const studio = (store.get("projects", { label: project })?.studio_wt as string | null) ?? null;
  if (/^(sweep|loop)-studio\.limit-/.test(id)) {
    const episode = studio ? store.get("episodes", { project, subject: studio, kind: "limited" }) : null;
    if (!episode || !store.db.query("SELECT 1 FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, studio)) return null;
    return episode.state === "closed" ? "the Studio is no longer limited" : false;
  }
  if (/^Studio context is [0-9]+/.test(text) || /^(sweep|loop)-studio\.ctx-/.test(id)) {
    const c = studio ? liveCtx(store, studio) : null;
    if (c === null) return null;
    return c < limitInt(store, project, "context_compact", 150_000) ? "the Studio's context is under the threshold" : false;
  }
  const studioCause = text.match(/^studio \(([^)]*?) since /);
  if (studioCause) return recovered(store, project, studio, studioCause[1], since) ? "the Studio is running again" : false;
  // Lifecycle failed, squad form (fulfil/squad.ts giveUp): gone once the squad's wish moved on.
  const lifecycle = text.match(/^The loop could not make the (\S+) squad (\S+): /);
  if (lifecycle) {
    const sq = store.db.query("SELECT status, want FROM squads WHERE project = ? AND topic = ? ORDER BY id DESC").get(project, lifecycle[2]) as Row | null;
    return !sq || sq.want !== lifecycle[1] || sq.status === lifecycle[1] ? "the squad's wish moved on" : false;
  }
  const named = text.match(/^(\S+) of (\S+) \((.*?) since /), made = text.match(/^The loop could not make the running (\S+)(?: (\S+))? of ([^\s:]+):/);
  const [who, squad, cause] = named ? [named[1], named[2], named[3]] : made ? [made[2] ? `${made[1]}-${made[2]}` : made[1], made[3], "failed"] : [null, null, null];
  if (!who || !squad) return null;
  const m = memberByLabel(store, project, squad, who);
  if (!m) return "its member no longer exists";
  return recovered(store, project, (m.wt as string | null) ?? null, cause!, since) ? "its member runs again" : false;
}

// Why a merge card ("Auto-merge not armed", "Merge-ready PR left open") is settled, or false while its
// PR is open on the head the card names. The card carries its PR `ref` and `head`; one from before names
// the PR number in its text ("PR #430 (topic/unit) is merge-ready"), found by number in the project's rows.
function prRowOf(store: Store, project: string, a: Row, text: string): Row | null {
  const row: Row | null = typeof a.ref === "string" && a.ref ? store.get("observed_prs", { project, ref: a.ref }) : null;
  if (row) return row;
  const n = text.match(/^PR #(\d+)\b/)?.[1];
  if (!n) return null;
  const rows = store.db.query("SELECT * FROM observed_prs WHERE project = ? AND pr = ? ORDER BY observed_at DESC").all(project, Number(n)) as Row[];
  return rows.find((r) => r.state === "OPEN") ?? rows[0] ?? null;
}
// A PR GitHub holds for missing approvals (squad/approvals-wait.ts) needs nobody here, so its card goes; not when
// auto-merge could not be armed (`arm_failed`, on a card from before: its title or text), as nothing merges that one
// later. A "left open" card of a failed arm that names missing approvals goes once they are in: the next one says so.
const ARM_FAILED = /could not (be armed|arm auto-merge)|direct merge failed/;
// An "Auto-merge still on" card (lifecycle.ts, `disarm` set) also goes once its PR is no longer armed or no longer held.
function mergeCardGone(store: Store, project: string, a: Row, text: string, now: number): string | false | null {
  const row = prRowOf(store, project, a, text);
  if (!row) return null;
  if (row.state === "MERGED") return "the PR merged";
  if (row.state === "CLOSED") return "the PR closed";
  const head = headOf(row);
  if (typeof a.head === "string" && a.head && head && head !== a.head) return "the PR has a newer head";
  if (a.disarm !== true) {
    const asks = approvalsWait(row.doc), failed = a.arm_failed === true || /Auto-merge not armed$/.test(String(a.title ?? "")) || ARM_FAILED.test(text);
    if (asks) return failed && !autoOn(row) ? false : "the PR waits for approvals";
    return a.lacks_approvals === true ? "the approvals are in" : false;
  }
  if (!autoOn(row)) return "auto-merge is off";
  return approvalHolds(store, project, row, now).length || reasonsOf(row).length ? false : "the PR is no longer held";
}

// U4: a "Red PR still blocked" card (lifecycle.ts) goes when its PR merged, closed or is gone, is no
// longer blocked, began a new blocked stretch (its `blocked_since` moved) or a new round of pokes (U4). One from before names the PR in its text.
function prStaleGone(store: Store, project: string, a: Row, text: string): string | false | null {
  const row = prRowOf(store, project, a, text);
  if (!row) return null;
  if (row.state === "MERGED") return "the PR merged";
  if (row.state === "CLOSED" || row.gone_at != null) return "the PR closed";
  if (row.verdict !== "blocked") return "the PR is no longer blocked";
  if (a.blocked_since != null && row.since != null && Number(row.since) !== Number(a.blocked_since)) return "a new blocked stretch began";
  const st = a.round != null && a.squad && a.unit ? staleState(store, project, `${a.squad}/${a.unit}`) : null;
  return st && st.since === String(a.blocked_since ?? "") && st.round + 1 > Number(a.round) ? "a new round of pokes began" : false;
}

// Why a poke-capped card is settled, or false while the member still owes the poke an answer: its member
// is gone; for an all-done poke the squad is no longer all done; for any other the poke episode was reset
// (a new one began or the row went) or the worker is working again.
export function pokeSettled(store: Store, project: string, a: Row): string | false {
  const wt = String(a.member ?? "");
  const m = store.db.query("SELECT * FROM members WHERE project = ? AND wt = ? ORDER BY id DESC").get(project, wt) as Row | null;
  if (!m || ["gone", "closed"].includes(String(m.status ?? "")) || m.want === "gone") return "its member no longer exists";
  const reason = String(a.reason ?? "");
  if (reason === "retest-due") {
    const due = retestDue(store.db, project, String(a.squad ?? m.squad));
    return !due ? "no retest is due any more" : due.deferred !== undefined ? "the retest was deferred" : false;
  }
  if (reason === "all-done") {
    if (!allDone(store, project, String(a.squad ?? m.squad))) return "the squad is no longer all done";
    const ep = store.get("episodes", { project, subject: wt, kind: "wake:all-done" });
    return !ep || ep.state !== "capped" || (typeof a.pokeEpisode === "string" && ep.episode_key !== a.pokeEpisode) ? "the Lead answered" : false;
  }
  const ep = store.get("episodes", { project, subject: wt, kind: `wake:${reason}` });
  if (!ep || ep.state !== "capped" || (typeof a.pokeEpisode === "string" && ep.episode_key !== a.pokeEpisode)) return "its poke episode was reset";
  const w = store.db.query("SELECT state FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, wt) as { state: string | null } | null;
  return w?.state === "working" ? "the worker is working again" : false;
}

// Why a failed restart's card is settled, or false while its member still needs the restart: the
// member is gone or closed, the limited episode it was raised for (`limit|<wt>|<episode_key>`) has
// closed, or the member runs on a listed account and is not limited.
export function restartSettled(store: Store, project: string, m: Row | null, episode: string | null, now: number): string | false {
  if (!m || ["gone", "closed"].includes(String(m.status ?? "")) || m.want === "gone") return "its member no longer exists";
  const sq = store.get("squads", { project, topic: String(m.squad) });
  if (!sq || ["closed", "gone", "done"].includes(String(sq.status ?? ""))) return "its squad is closed";
  const wt = (m.wt as string | null) ?? null;
  if (episode && wt) {
    const ep = store.get("episodes", { project, subject: wt, kind: "limited" });
    if (!ep || ep.state === "closed" || `limit|${wt}|${ep.episode_key}` !== episode) return "the limit it was raised for has closed";
  }
  const account = String(m.account ?? "-"), listed = account === "-" || account === "" || !!accountList(store, String(m.agent ?? ""), now)?.has(account);
  return alive(store, project, wt) && listed && !isLimited(store, project, m, now) ? "its member runs on a listed account" : false;
}

// Where the day of a card's age-out starts; null = it does not run. A `squad` card's day starts when it moves to
// Needs-you, and does not run while its squad is suspended or on hold (a `cards-held` episode keeps the last time
// it was, so the day starts again after a Restore).
function dayStart(store: Store, project: string, a: Row, since: number, now: number): number | null {
  if (waitsOnLead(a) !== "squad") return since;
  const squad = typeof a.squad === "string" ? a.squad : "";
  const sq = squad ? store.get("squads", { project, topic: squad }) : null;
  const seat = squadSeat(squad, new Map(sq && squadListed(sq.status) ? [[squad, sq.status]] : []));
  if (seat === "none") return since;
  const key = { project, subject: squad, kind: "cards-held" }, held = Number(store.get("episodes", key)?.observed_at ?? 0);
  if (seat === "held") {
    if (now - held >= 60) store.upsert("episodes", key, { squad, episode_key: "held", started_at: now, ended_at: null, state: "held", source: "loop", observed_at: now });
    return null;
  }
  return Math.max(since, movesAt(a, 0, limitInt(store, project, "lead_card_needs_h", 12)) ?? since, held);
}

// One `alert-clear` of the exact id per alert that went stale (the claim keys it by its `since`).
export function dropAlerts(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx, out: Action[] = [];
  const rows = store.db.query("SELECT id, doc FROM observed_alerts WHERE project = ? ORDER BY rowid").all(project) as { id: string; doc: string | null }[];
  for (const r of rows) {
    let a: Row;
    try { a = JSON.parse(String(r.doc)) as Row; } catch { continue; }
    if (a.asker !== "sweep") continue;
    const since = isoS(a.since), gone = alertGone(store, project, a, now);
    const from = gone != null || cardStays(a.kind) || since === null ? null : dayStart(store, project, a, since, now);
    const why = gone ?? (from !== null && now - from >= DAY_S ? "over a day old with no repeat" : null);
    if (!why) continue;
    out.push({ project, squad: null, subject: `drop:${r.id}`, kind: "alert-clear", episode: `drop@${String(a.since ?? "")}`,
      payload: { id: r.id, why } });
  }
  return out;
}

export default {
  name: "alerts",
  run(ctx: TickCtx) {
    reapPickers(ctx);
    settleLimitQuestions(ctx);
    return [...runawayUnits(ctx), ...permissionScreens(ctx), ...dropAlerts(ctx)];
  },
} satisfies Reconciler;
