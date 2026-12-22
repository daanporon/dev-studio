// reconcilers/studio.ts — U261: one `studio.adopt` card while the project's running Studio has no
// adopted terminal (bin/loop/squad/studio.ts adopts it in the Orca observer). The Studio's worktree is live
// but no single terminal there runs the Studio's agent outside a `ds-loop …` pane: none, or several
// alike. The loop then reads and types into none of them; the card names the terminals so the
// operator can close the extra one (or start the Studio). One card per Studio worktree however the
// terminals change while it stands; adopted (or the worktree gone), the card is cleared.
//
// elsewhere-no-other-work U1: the Studio's reload (reloadStudio below). decide.ts skips role studio, so
// a reload wish on the `_studio` member (update-squads writes one after an update that needs reload or
// restart) is typed here, the way compaction.ts types the Studio's /compact: through wake() into the
// adopted handle only, and only while studioReady() holds. A session adopted after reload_at satisfies
// the wish without an ack, as decide.ts's fresh process start does for a member.
//
// board-actions-as-wishes U3: the Studio's skills after an update (reloadStudioSkills below). A Claude Studio is not
// restarted by an update, so once an `update` request ends done with `skills` among its classes the loop types
// `/reload-skills` into the adopted handle through wake() once studioReady() holds: one episode per request
// (`reload-skills:<request id>`), never while paused (wake's own rule), nothing for another agent or for a
// Studio session adopted after the request finished.
//
// studio-hung-agent-broken U2: the operator's Restart Studio (restartStudio below). The broken Studio's card
// (liveness.ts) answered "Restart Studio" leaves an open studio:restart-approved (fulfil/studio.ts dismiss); it
// becomes exactly one studio-move, why "restart", on the Studio's own agent, account, model and effort, which
// skips studioReady() (fulfil/studio.ts move). The move ends the approval whatever comes of it; one that no
// longer fits (no adopted handle, or not the terminal the card named) is ended with no move. The loop files
// this move only on that answer, never on its own.
// Studio menu U2: the board's Restart Studio (squad/studio.ts boardRestart) files the same wish with a mode. `now`
// is the card's restart; `idle` files a move only while studioReady() holds, one try per idle moment, and a try
// move() finds busy again right before the close keeps the wish for the next one.
import type { Action, Reconciler, TickCtx } from "../core/plugins.ts";
import { ROOT, type Row, type Store } from "../core/store.ts";
import { quote } from "../pause/pause.ts";
import { wake } from "../pause/wake.ts";
import { BACKEND_WANTED, MOVE, RESTART_APPROVED, restartEpisode, restartTry, restartWish, START_CARD, START_CARD_TITLE, START_LATER, START_STUDIO, START_WANTED, STUDIO_SQUAD, studioFolder, studioFolderThere, studioMoving,
  studioReady, studioUnlisted, studioView, type BackendTarget, type StartPick, type StudioView } from "../squad/studio.ts";
import { openRemoval } from "../squad/project-removal.ts";
import { alertAction } from "./alerts.ts";
import { pickLoop, type Picker } from "./limits.ts";
import { projectRulesFiles, rulesList } from "../../lib/project-rules.ts";

const KEY = "studio.adopt";

export function adoptCard(ctx: TickCtx): Action[] {
  const { store, project } = ctx;
  const v = studioView(store, project);
  const sent = store.get("episodes", { project, subject: KEY, kind: "action:alert" });
  const done = store.get("episodes", { project, subject: KEY, kind: "action:alert-clear" });
  const standing = typeof sent?.episode_key === "string" && done?.episode_key !== `cleared@${sent.episode_key}`;
  // A worker row with no terminal at all (an Orca leftover after a reboot) is not live here: startCard owns that case.
  const live = !!v && v.terms.length > 0 && !!store.db.query("SELECT 1 FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, v.wt);
  const held = !!v?.member?.handle && v.candidates.some((t) => t.handle === v.member!.handle);
  if (!v || !live || held) {
    if (!standing) return [];
    return [{ project, squad: null, member: v?.wt ?? null, subject: KEY, kind: "alert-clear", episode: `cleared@${sent!.episode_key}`,
      payload: { target: "project", prefix: `sweep-${KEY}-` } }];
  }
  // With no terminal that could be the Studio, the card offers Start Studio, as startCard's does; with some, it does not.
  // The episode names that form, so a card of the other form (or one raised before there were two) is cleared and raised
  // again on the next tick.
  const start = v.candidates.length === 0 && studioFolderThere(v.wt);
  const form = `adopt|${start ? "start" : "plain"}|${v.wt}|`;
  if (standing) return String(sent!.episode_key).startsWith(form) ? [] : [{ project, squad: null, member: v.wt, subject: KEY, kind: "alert-clear", episode: `cleared@${sent!.episode_key}`,
    payload: { target: "project", prefix: `sweep-${KEY}-` } }];
  // A cleared episode is over: losing the Studio again is a new one.
  const episode = `${form}${done?.started_at ?? 0}`;
  const name = (t: { handle: string; title: string | null; identity: string | null }) => `${t.handle} (${t.title ?? "untitled"}${t.identity ? `, ${t.identity}` : ""})`;
  const text = v.candidates.length > 1
    ? `The Studio worktree runs ${v.candidates.length} ${v.agent} terminals: ${v.candidates.map(name).join(", ")} — the loop adopts none of them and types into none; close the extra one`
    : `No ${v.agent} terminal outside a ds-loop pane in the Studio worktree${v.terms.length ? ` (terminals: ${v.terms.map(name).join(", ")})` : " (no terminals)"} — the loop has no Studio terminal to track; ${start ? "Start Studio has the loop start one there" : "start the Studio there"}`;
  return alertAction(store, { project, squad: null, key: KEY, episode, title: "Studio terminal not adopted", text,
    option: start ? "" : "done — one Studio terminal runs", why: "the loop only tracks the one Studio terminal it can tell apart",
    card: "studio_adopt", ...(start ? { card: "studio_start", fields: { start: true, wt: v.wt, options: [START_STUDIO, START_LATER] } } : {}) });
}

// post-reboot-system-check U3: a project whose Studio is not running gets one "Studio not running" card (START_CARD)
// on Needs you once that has held for START_WAIT_S. Not running: no candidate terminal in the Studio worktree (with
// none, adoptStudio holds no handle either) and no live worker there (that is adoptCard's). Nothing is raised while a
// start, restart or backend move is wished or a Studio move is claimed, or while the project is being removed. The down spell is an episode (subject START_CARD,
// kind `studio-down`) that starts on the first tick it holds and ends on the first it does not, so the card comes
// once per spell (a dismissed one stays dismissed); a spell broken by a start that did not bring the Studio back is
// a new one. With the worktree's folder on disk the card offers Start Studio (fulfil/studio.ts files START_WANTED);
// with it gone it offers nothing and names `ds up <label>`, which makes the worktree again. A Studio adopted again
// clears the card.
export const START_WAIT_S = 120;
const DOWN = "studio-down";

function studioDown(store: Store, project: string, v: StudioView, now: number): boolean {
  if (v.candidates.length > 0) return false;
  // A live worker with terminals we cannot tell apart is adoptCard's "Studio terminal not adopted"; one with no
  // terminals at all (an Orca leftover row after a reboot) is down.
  if (v.terms.length > 0 && store.db.query("SELECT 1 FROM observed_workers WHERE project = ? AND wt = ? AND gone_at IS NULL").get(project, v.wt)) return false;
  if (studioMoving(store, project, now)) return false;
  return openRemoval(store, project) == null;
}

// When the loop last saw the Studio: its release (studio_released) or its worktree's worker going, the later one.
function lastSeen(store: Store, project: string, wt: string): number | null {
  const rel = store.db.query("SELECT MAX(at) AS at FROM events WHERE kind = 'studio_released' AND project = ? AND squad = ?").get(project, STUDIO_SQUAD) as { at: number | null } | null;
  const ow = store.db.query("SELECT gone_at FROM observed_workers WHERE project = ? AND wt = ?").get(project, wt) as { gone_at: number | null } | null;
  const t = Math.max(Number(rel?.at ?? 0), Number(ow?.gone_at ?? 0));
  return t > 0 ? t : null;
}

const stamp = (t: number) => { const d = new Date(t * 1000), p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

export function startCard(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx;
  const v = studioView(store, project);
  const dk = { project, subject: START_CARD, kind: DOWN }, spell = store.get("episodes", dk);
  const open = !!spell && spell.ended_at == null;
  const sent = store.get("episodes", { project, subject: START_CARD, kind: "action:alert" });
  const done = store.get("episodes", { project, subject: START_CARD, kind: "action:alert-clear" });
  const standing = typeof sent?.episode_key === "string" && done?.episode_key !== `cleared@${sent.episode_key}`;
  const clear = (): Action[] => [{ project, squad: null, member: v?.wt ?? null, subject: START_CARD, kind: "alert-clear", episode: `cleared@${sent!.episode_key}`,
    payload: { target: "project", prefix: `sweep-${START_CARD}-` } }];
  if (!v || !studioDown(store, project, v, now)) {
    if (open) store.upsert("episodes", dk, { ended_at: now, state: "up", observed_at: now });
    // Only a Studio that runs again clears the card: a start in flight leaves it to its own answer.
    return !standing || (v && v.candidates.length === 0) ? [] : clear();
  }
  if (!open) { store.upsert("episodes", dk, { episode_key: `down@${now}`, state: "down", started_at: now, ended_at: null, source: "loop", observed_at: now }); return []; }
  const since = Number(spell!.started_at);
  if (now - since < START_WAIT_S) return [];
  const there = studioFolderThere(v.wt), episode = `${there ? "start" : "nowt"}|${v.wt}|${since}`;
  if (standing && sent!.episode_key === episode) return [];
  // Another card of ours still stands (an earlier spell, or the worktree came or went): it goes first, this one next tick.
  if (standing) return clear();
  const seen = lastSeen(store, project, v.wt), when = seen ? `last seen ${stamp(seen)}` : "not seen by the loop";
  const text = there
    ? `The ${project} Studio is not running (${when}): no ${v.agent} terminal in its worktree. Start Studio has the loop start it there, as ds up would.`
    : `The ${project} Studio is not running (${when}) and its worktree ${studioFolder(v.wt) ?? v.wt} is gone. Run ds up ${project} on the host: it makes the worktree and starts the Studio.`;
  return alertAction(store, { project, squad: null, key: START_CARD, episode, title: START_CARD_TITLE, text, option: "",
    why: "the loop never starts the Studio on its own", card: "studio_start",
    ...(there ? { fields: { start: true, wt: v.wt, options: [START_STUDIO, START_LATER] } } : { fields: { wt: v.wt } }) });
}

// The reload line typed into the Studio: its own two instruction files (no roles/studio.md, no role
// children), ending with the ack command that names the Studio member, as reloadText (decide.ts) does.
export function studioReloadText(store: Store, project: string): string {
  const cmd = `DS_STATE_ROOT=${quote(store.root)} ${[`${ROOT}/bin/ds`, "reload", "ack", project, STUDIO_SQUAD, "studio", "-"].map(quote).join(" ")}`;
  const rules = projectRulesFiles(project, "studio", store.root);
  return `dev-studio reload: re-read ${ROOT}/AGENTS.md and ${ROOT}/studio/studio.md${rules.length ? ` and your project's rules (${rulesList(rules)})` : ""}, then continue. This is not worker_done. ` +
    `Confirm ONLY from this terminal with: ${cmd}`;
}

// When the Studio session in `handle` was adopted: the newest studio_adopted or studio_moved event that
// gave the member this handle (a Studio that quits to a shell is let go, so a re-adoption is a new session).
export function adoptedAt(store: Store, project: string, handle: string): number {
  const r = store.db.query(`SELECT MAX(at) AS at FROM events WHERE kind IN ('studio_adopted', 'studio_moved') AND project = ? AND squad = ?
    AND json_extract(payload, '$.handle') = ?`).get(project, STUDIO_SQUAD, handle) as { at: number | null } | null;
  return Number(r?.at ?? 0);
}

export function reloadStudio(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx;
  const v = studioView(store, project), m = v?.member as Row | null | undefined;
  if (!v || !m || m.status === "gone") return [];
  const at = Number(m.reload_at ?? 0);
  if (!at || Number(m.reloaded_at ?? 0) >= at) return [];
  const handle = (m.handle as string | null) || null;
  if (!handle) return [];
  const adopted = adoptedAt(store, project, handle);
  if (adopted > at) { store.setIf("members", Number(m.id), "reloaded_at", adopted, m.reloaded_at ?? null); return []; }
  if (!studioReady(store, project, now).ready) return [];
  return wake(ctx, v.wt, studioReloadText(store, project), "reload", `reload:${at}`, { handle }).actions;
}

const SKILLS_WINDOW_S = 86_400;   // an update older than this is history, not a pending refresh

export function reloadStudioSkills(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx;
  const v = studioView(store, project), m = v?.member as Row | null | undefined;
  if (!v || !m || m.status === "gone" || v.agent !== "claude") return [];
  const handle = (m.handle as string | null) || null;
  if (!handle) return [];
  // The newest finished update of this project that carried skills (not the newest update: a later one without
  // skills has nothing to refresh, but it does not undo an earlier one still pending).
  const rows = store.db.query("SELECT id, done_at, result FROM requests WHERE kind = 'update' AND project = ? AND done_at IS NOT NULL AND done_at >= ? ORDER BY id DESC")
    .all(project, now - SKILLS_WINDOW_S) as Row[];
  for (const r of rows) {
    let res: { ok?: boolean; classes?: unknown } = {};
    try { res = JSON.parse(String(r.result ?? "{}")) ?? {}; } catch { continue; }
    if (res.ok !== true || !Array.isArray(res.classes) || !res.classes.includes("skills")) continue;
    if (adoptedAt(store, project, handle) > Number(r.done_at)) return [];
    if (!studioReady(store, project, now).ready) return [];
    // A slash command has no ack to wait for: once its poke was made the request is served. One held back
    // (`unsent`) was not made, so it is asked again, up to wake()'s cap.
    const ep = store.get("episodes", { project, subject: v.wt, kind: "wake:reload-skills" });
    if (ep?.episode_key === `reload-skills:${r.id}` && ep.state !== "unsent") return [];
    return wake(ctx, v.wt, "/reload-skills", "reload-skills", `reload-skills:${r.id}`, { handle }).actions;
  }
  return [];
}

export function restartStudio(ctx: TickCtx, pick: Picker = pickLoop): Action[] {
  const { store, project, now } = ctx;
  const w = restartWish(store, project);
  if (!w) return [];
  // A move already claimed (a limit move, or this restart) settles first.
  const claim = store.get("episodes", { project, subject: MOVE, kind: "action:studio-move" });
  if (claim && claim.ended_at == null && ["pending", "acted", "running"].includes(String(claim.state))) return [];
  const v = studioView(store, project), m = v?.member as Row | null | undefined, handle = (m?.handle as string | null) || null;
  const base = restartEpisode(handle, w), last = String(claim?.episode_key ?? "");
  const end = () => store.upsert("episodes", { project, subject: MOVE, kind: RESTART_APPROVED }, { ended_at: now, state: "ended", observed_at: now });
  if (!v || !m || m.status === "gone" || !handle || (w.handle && w.handle !== handle)) { end(); return []; }
  // This wish's own claim already ended (a move the actuator gave up on ends without move()'s own end): try once.
  // Studio menu U2: only a try that waited for idle and found the Studio busy right before the close keeps the wish
  // (move()'s step "not moved", result busy), for the next idle moment.
  if (claim?.ended_at != null && restartTry(last, base)) {
    const step = store.get("episodes", { project, subject: MOVE, kind: "studio:move" });
    if (last === base || step?.episode_key !== last || step.state !== "not moved" || step.result !== "busy") { end(); return []; }
  }
  if (w.mode === "idle" && !studioReady(store, project, now).ready) return [];
  // Each idle try has its own key (its time), so a busy try is not the end of the wish; a restart now has one.
  const episode = w.mode === "idle" ? `${base}|${now}` : base;
  const agent = String(m.agent || v.agent), account = String(m.account || "-");
  let to = { agent, account, model: String(m.model || "-"), effort: String(m.effort || "-") };
  // A Studio at a usage limit restarts where the limit path would put it (limit-reached U4): the same pick, so a
  // restart is not a new conversation on the full account. Every account out: no move; the wish ends, and the
  // studio.limit card says until when.
  const lim = store.get("episodes", { project, subject: v.wt, kind: "limited" });
  const until = Number(lim?.ended_at ?? 0);
  if (lim && !["closed", "expired", "cleared"].includes(String(lim.state)) && until > now) {
    const p = pick({ project, squad: "", role: "studio", suffix: "", limited: { agent, account, until } }, ctx);
    if (p && "wait" in p) { end(); return []; }
    if (p && "agent" in p) to = { agent: p.agent, account: p.account, model: p.model, effort: p.effort };
  }
  return [{ project, squad: null, member: v.wt, subject: MOVE, kind: "studio-move", episode,
    payload: { handle, ...to, from: `${agent}:${account}`, why: "restart", by: w.source, mode: w.mode } }];
}

// U53 (project-start): `ds up`'s first start of the Studio (START_WANTED, squad/studio.ts wantStudioStart) becomes
// exactly one studio-move, why "start", on the pick the wish holds: no tab to close, no studioReady() guard. It
// waits while the project's Studio worktree is not known yet or another move is claimed; a Studio already running
// there (a held handle, or a candidate terminal), or this start's own claim ended, ends the wish with no move.
export function startStudio(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx;
  const key = { project, subject: MOVE, kind: START_WANTED };
  const w = store.get("episodes", key);
  if (!w || w.ended_at != null) return [];
  const claim = store.get("episodes", { project, subject: MOVE, kind: "action:studio-move" });
  if (claim && claim.ended_at == null && ["pending", "acted", "running"].includes(String(claim.state))) return [];
  // A move's new terminal no listing has seen yet: the wish waits for that listing, which adopts it (the wish then
  // ends as running) or releases it (the start then runs). Starting now could open a second Studio.
  if (studioUnlisted(store, project, now)) return [];
  const v = studioView(store, project);
  if (!v) return [];
  const episode = String(w.episode_key ?? `start@${w.started_at}`);
  const tried = claim?.episode_key === episode && claim.ended_at != null;
  const running = (!!v.member?.handle && v.candidates.some((t) => t.handle === v.member!.handle)) || v.candidates.length > 0;
  if (tried || running) {
    store.upsert("episodes", key, { ended_at: now, state: running ? "running" : "ended", observed_at: now });
    return [];
  }
  // post-reboot-system-check U3: the board's start (source `board`) needs the worktree `ds up` made; one gone since the
  // card was answered ends the wish here, and startCard raises the card again without its button.
  const board = w.source === "board";
  if (board && !studioFolderThere(v.wt)) {
    store.fact("studio_start_refused", [{ table: "episodes", key, set: { ended_at: now, state: "no worktree", observed_at: now } }],
      { project, squad: STUDIO_SQUAD, member: v.wt, payload: { episode, why: "the Studio worktree is gone", path: studioFolder(v.wt) } });
    return [];
  }
  let pick: StartPick = {};
  try { const o = JSON.parse(String(w.result ?? "{}")); if (o && typeof o === "object") pick = o; } catch { /* no pick: the defaults */ }
  const agent = v.agent, account = pick.account || "-";
  return [{ project, squad: null, member: v.wt, subject: MOVE, kind: "studio-move", episode,
    payload: { agent, account, model: pick.model || "-", effort: pick.effort || "-", from: `${agent}:${account}`, why: "start", ...(board ? { by: "board" } : {}) } }];
}

// U54 (project-start): `ds up <label> --backend <x>`'s move (BACKEND_WANTED, squad/studio.ts wantStudioBackend) becomes
// exactly one studio-move, why "backend", on the Studio's own agent, account, model and effort, naming the target the
// wish holds and the Studio's handle (none when no Studio runs: then nothing is closed). It waits while another move is
// claimed; this move's own claim ended, or a wish with no target, ends the wish with no move. Open squads are checked
// by the move itself, right before it acts.
export function backendStudio(ctx: TickCtx): Action[] {
  const { store, project, now } = ctx;
  const key = { project, subject: MOVE, kind: BACKEND_WANTED };
  const w = store.get("episodes", key);
  if (!w || w.ended_at != null) return [];
  const claim = store.get("episodes", { project, subject: MOVE, kind: "action:studio-move" });
  if (claim && claim.ended_at == null && ["pending", "acted", "running"].includes(String(claim.state))) return [];
  const v = studioView(store, project);
  const episode = String(w.episode_key ?? `backend@${w.started_at}`);
  let t: Partial<BackendTarget> = {};
  try { const o = JSON.parse(String(w.result ?? "{}")); if (o && typeof o === "object") t = o; } catch { /* no target: ended below */ }
  const tried = claim?.episode_key === episode && claim.ended_at != null;
  if (tried || !v || !t.backend || !t.wt) {
    store.upsert("episodes", key, { ended_at: now, state: "ended", observed_at: now });
    return [];
  }
  const m = v.member, agent = String(m?.agent || v.agent), account = String(m?.account || "-");
  return [{ project, squad: null, member: v.wt, subject: MOVE, kind: "studio-move", episode,
    payload: { ...(m?.handle ? { handle: String(m.handle) } : {}), agent, account, model: String(m?.model || "-"), effort: String(m?.effort || "-"),
      from: `${agent}:${account}`, why: "backend", backend: t.backend, provider: t.provider ?? "", wt: t.wt } }];
}

export const makeStudio = (opts: { pick?: Picker } = {}): Reconciler => ({ name: "studio", run: (ctx: TickCtx) => [...adoptCard(ctx), ...startCard(ctx), ...reloadStudio(ctx), ...reloadStudioSkills(ctx), ...restartStudio(ctx, opts.pick), ...startStudio(ctx), ...backendStudio(ctx)] });
export default makeStudio();
