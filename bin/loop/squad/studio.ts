// studio.ts — U261: the project's running Studio as a loop member (squad `_studio`, role `studio`).
//
// The operator starts the Studio; the loop only adopts it. Every Orca observer tick looks at the
// terminals Orca lists in the project's Studio worktree (observed_terminals) and records ONE of them
// on the member row (members.handle): a recorded handle that is still listed wins; otherwise the one
// terminal whose agent is the Studio's (the projects doc's `studio_agent`, default claude) and whose
// title is not a `ds-loop …` pane. None or several: nothing is adopted and reconcilers/studio.ts shows
// one `studio.adopt` card naming the terminals. A handle Orca no longer lists is cleared, and the
// next tick searches again. U51: a Studio off Orca (studio_backend) is read and adopted by the contract
// observer instead (observers/contract.ts), its terminal found by DS_GEN (contractCandidates).
//
// The recorded handle is the only Studio terminal the loop may read or type into (R14): no other
// terminal in that worktree, and never by worktree id (agent_terminal would pick any of them).
// studioReady() is the guard every typing path into the Studio must pass first.
import { memberReady, type Ready } from "./member-ready.ts";
import { now as clock, type Row, type Store } from "../core/store.ts";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { effectiveRoster } from "../settings/roster.ts";
import { backendInDoc } from "../../backend/registry.ts";
import { projectRulesNote } from "../../lib/project-rules.ts";
import { startsFresh } from "../settings/ship-mode.ts";
import type { Spec } from "../io/worktrees.ts";
import { openRemoval } from "./project-removal.ts";

export const STUDIO_SQUAD = "_studio";

/** The worktree `ds up` makes for a project's Studio off Orca: like a squad role's, a fresh start at origin's default
 *  branch (squad/host-requeue.ts startSpec), the checkout's HEAD for a local-only project. */
export const studioSpec = (store: Store, project: string, repo: string, name: string): Spec =>
  ({ repo, name, branch: name, base: "HEAD", ...(startsFresh(store, project, repo) ? { fresh: true } : {}), parent: null, project, squad: STUDIO_SQUAD, role: "studio" });

// U264: the subject of a Studio move's episodes and cards (reconcilers/limits.ts, fulfil/studio.ts).
export const MOVE = "studio.move";
// studio-hung-agent-broken U2: the broken Studio's card (reconcilers/liveness.ts) and its answers. "Restart Studio"
// records RESTART_APPROVED (fulfil/studio.ts dismiss), which reconcilers/studio.ts turns into one studio-move, why "restart".
export const STUDIO_CARD_TITLE = "Studio not responding";
export const RESTART_STUDIO = "Restart Studio";
export const STUDIO_FINE = "It's fine";
export const RESTART_APPROVED = "studio:restart-approved";
// U53 (project-start): `ds up`'s wish for the Studio's first start, an open episode on MOVE whose result holds the
// pick ({account, model, effort}). reconcilers/studio.ts turns it into one studio-move, why "start", and
// fulfil/studio.ts ends it whatever comes of it.
export const START_WANTED = "studio:start-wanted";
export type StartPick = { account?: string; model?: string; effort?: string };

/** File the Studio's start for the loop (`ds up`, or the board's Start Studio with source `board`): one open
 *  START_WANTED episode, keyed `start@<at>`. */
export function wantStudioStart(store: Store, project: string, pick: StartPick, at: number, source: "up" | "board" = "up"): string {
  const episode = `start@${at}`;
  store.upsert("episodes", { project, subject: MOVE, kind: START_WANTED }, { episode_key: episode, state: "wanted", started_at: at, ended_at: null,
    result: JSON.stringify(pick), source, observed_at: at });
  return episode;
}

// post-reboot-system-check U3: the card for a project whose Studio is not running (reconcilers/studio.ts startCard).
// Answered Start Studio (fulfil/studio.ts dismiss), it files START_WANTED with source `board`; startStudio does the rest.
export const START_CARD = "studio.start";
export const START_CARD_TITLE = "Studio not running";
export const START_STUDIO = "Start Studio";
export const START_LATER = "Not now";

// How long a handle no listing has seen yet still counts as moving. The next successful listing adopts or releases it
// (adoptStudio), within a tick; this bounds the case where none comes (listings that keep failing).
export const UNLISTED_S = 600;

/** Has a move recorded the Studio's new terminal that no listing has seen yet: the member holds a handle with no
 *  observed_terminals row, or only the row of an earlier terminal (tmux counts its pane ids from %0 again once its
 *  server restarts)? The row is an earlier one's when it names another generation than the member's, or, where either
 *  names none, when it went gone before the move recorded the handle. The Studio's own row stamped gone_at is not this:
 *  that Studio is gone. */
export function studioUnlisted(store: Store, project: string, at: number = clock()): boolean {
  const proj = store.get("projects", { label: project }), wt = (proj?.studio_wt as string | null) || "";
  const m = wt ? studioMember(store, project, wt) : null, handle = (m?.handle as string | null) || null;
  if (!m || !handle || at - Number(m.updated_at ?? 0) >= UNLISTED_S) return false;
  const seen = store.get("observed_terminals", { project, handle });
  if (!seen) return true;
  const gen = parse(seen.doc).gen;
  if (gen && m.gen) return gen !== m.gen;
  return seen.gone_at != null && Number(seen.gone_at) <= Number(m.updated_at ?? 0);
}

/** Is a start or a move of the project's Studio under way: a start, restart or backend wish open, a studio-move
 *  claimed, or a move's new terminal not listed yet (studioUnlisted)? In the middle of a move no Studio terminal is
 *  listed, so "no candidate" alone does not mean it is down. */
export function studioMoving(store: Store, project: string, at: number = clock()): boolean {
  if (studioUnlisted(store, project, at)) return true;
  for (const kind of [START_WANTED, RESTART_APPROVED, BACKEND_WANTED]) {
    const w = store.get("episodes", { project, subject: MOVE, kind });
    if (w && w.ended_at == null) return true;
  }
  const claim = store.get("episodes", { project, subject: MOVE, kind: "action:studio-move" });
  return !!claim && claim.ended_at == null && ["pending", "acted", "running"].includes(String(claim.state));
}

export type StartOutcome = "wanted" | "already" | "no worktree" | "moved" | "removing";
/** Where a Start Studio was pressed: a Needs you card, the board's header or full-screen chat, or Settings › Doctor. */
export type StartSource = "alert" | "header" | "doctor";

/** Start Studio, from a card's answer (fulfil/studio.ts dismiss, `wt` the card's worktree) or the board (`studio-start`):
 *  files the start `ds up` would (START_WANTED, source `board`, the studio roster row's model and effort; the account is
 *  the loop's pick), and startStudio runs it. The worktree is checked here: one gone files nothing and records
 *  studio_start_refused (startCard then raises the card again, without its button). A start or move under way, a Studio
 *  running, or a project being removed files nothing either. */
export function boardStart(store: Store, project: string, at: number, from: { source: StartSource; alert?: string; wt?: string }): StartOutcome {
  if (openRemoval(store, project) != null) return "removing";
  const v = studioView(store, project);
  if (!v || (from.wt !== undefined && v.wt !== from.wt)) return "moved";
  if (!studioFolderThere(v.wt)) {
    store.fact("studio_start_refused", [], { project, squad: STUDIO_SQUAD, member: v.wt, payload: { why: "the Studio worktree is gone", path: studioFolder(v.wt) } });
    return "no worktree";
  }
  if (studioMoving(store, project, at) || v.candidates.length > 0) return "already";
  const episode = wantStudioStart(store, project, studioRosterPick(store, project, v.agent), at, "board");
  store.fact("studio_start_wanted", [], { project, squad: STUDIO_SQUAD, member: v.wt,
    payload: { source: from.source, ...(from.alert ? { alert: from.alert } : {}), episode, wt: v.wt } });
  return "wanted";
}

/** The operator's restart wish (RESTART_APPROVED) as read back. Its `result` is a plain handle, or null, when the
 *  "Studio not responding" card filed it (a restart now, source `alert`); the board's Studio menu files JSON
 *  ({handle, mode, source}). `mode` `idle` waits for studioReady(), `now` does not. */
export type RestartMode = "idle" | "now";
export type RestartWish = { handle: string | null; mode: RestartMode; source: string; key: string; at: number };
export function restartWish(store: Store, project: string): RestartWish | null {
  const w = store.get("episodes", { project, subject: MOVE, kind: RESTART_APPROVED });
  if (!w || w.ended_at != null) return null;
  const raw = (w.result as string | null) ?? null, o = raw && raw.startsWith("{") ? parse(raw) : null;
  const handle = o ? (typeof o.handle === "string" && o.handle ? o.handle : null) : raw || null;
  return { handle, mode: o?.mode === "idle" ? "idle" : "now", source: String(o?.source ?? "alert"), key: String(w.episode_key ?? ""), at: Number(w.started_at ?? 0) };
}

/** A restart wish's studio-move episode on `handle`: `restart|<handle>@<wish start>`, plus `|<try time>` for each
 *  try of an idle one (restartTry tells a try of it). */
export const restartEpisode = (handle: string | null, w: RestartWish): string => `restart|${handle}@${w.at}`;
export const restartTry = (episode: string, base: string): boolean => episode === base || episode.startsWith(`${base}|`);

/** The claim of a studio-move this restart wish filed, while it is pending, acted or running. */
export function restartClaimed(store: Store, project: string, w: RestartWish): boolean {
  const claim = store.get("episodes", { project, subject: MOVE, kind: "action:studio-move" });
  const ep = String(claim?.episode_key ?? ""), at = `@${w.at}`;
  return !!claim && claim.ended_at == null && ["pending", "acted", "running"].includes(String(claim.state))
    && ep.startsWith("restart|") && (ep.endsWith(at) || ep.includes(`${at}|`));
}

export type RestartOutcome = "wanted" | "upgraded" | "waiting" | "restarting" | "not running" | "busy" | "removing";
/** Restart Studio from the board's Studio menu (the header or the full-screen chat) or `ds restart` (source `command`, mode `now`): the restart the "Studio not
 *  responding" card approves, on the adopted handle, with its `mode`. A second press while one is open: `now`
 *  upgrades a waiting `idle` one (`upgraded`); else `waiting` (idle) or `restarting` (now, or a move claimed). A
 *  Studio with no adopted terminal is `not running`; a start or another move under way is `busy`. */
export function boardRestart(store: Store, project: string, at: number, mode: RestartMode, source = "header"): RestartOutcome {
  if (openRemoval(store, project) != null) return "removing";
  const v = studioView(store, project), handle = v ? pickHandle(v) : null;
  const w = restartWish(store, project);
  if (w) {
    if (restartClaimed(store, project, w) || w.mode === "now") return "restarting";
    if (mode === "idle") return "waiting";
    store.fact("studio_restart_upgraded", [{ table: "episodes", key: { project, subject: MOVE, kind: RESTART_APPROVED },
      set: { result: JSON.stringify({ handle: w.handle, mode: "now", source }), observed_at: at } }],
    { project, squad: STUDIO_SQUAD, member: v?.wt ?? null, payload: { handle: w.handle, source } });
    return "upgraded";
  }
  if (studioUnlisted(store, project, at)) return "busy";
  if (!v || !handle || v.member?.handle !== handle) return "not running";
  if (studioMoving(store, project, at)) return "busy";
  store.fact("studio_move_approved", [{ table: "episodes", key: { project, subject: MOVE, kind: RESTART_APPROVED },
    set: { episode_key: `board@${at}`, state: "approved", started_at: at, ended_at: null, result: JSON.stringify({ handle, mode, source }), source: "board", observed_at: at } }],
  { project, squad: STUDIO_SQUAD, member: v.wt, payload: { why: "restart", handle, mode, source } });
  return "wanted";
}

/** Cancel restart: ends a waiting `idle` wish no move has claimed. `none`: nothing waits; `claimed`: a move is on it
 *  (or the wish is a restart now), so it runs. */
export function cancelRestart(store: Store, project: string, at: number): "cancelled" | "none" | "claimed" {
  const w = restartWish(store, project);
  if (!w) return "none";
  if (w.mode !== "idle" || restartClaimed(store, project, w)) return "claimed";
  store.fact("studio_restart_cancelled", [{ table: "episodes", key: { project, subject: MOVE, kind: RESTART_APPROVED },
    set: { ended_at: at, state: "cancelled", observed_at: at } }], { project, squad: STUDIO_SQUAD, payload: { handle: w.handle, episode: w.key } });
  return "cancelled";
}

/** A Studio as the board shows it. `running`: a terminal the loop can tell is the Studio. `starting`: none yet, and a
 *  start or move is under way. `down`: none, and one can be started. `no-folder`: none, and its worktree is gone or was
 *  never made. `unclear`: several terminals could be it. `others`: the terminals open in a down Studio's folder, named,
 *  for the question Start Studio asks first (one could be a Studio the loop does not recognise). */
export type StudioLive = { state: "running" | "starting" | "down" | "no-folder" | "unclear"; others: string[] };
export function studioLive(store: Store, project: string, at: number = clock()): StudioLive {
  const v = studioView(store, project);
  if (v && pickHandle(v)) return { state: "running", others: [] };
  if (studioMoving(store, project, at)) return { state: "starting", others: [] };
  if (v?.candidates.length) return { state: "unclear", others: [] };
  if (!v || !studioFolderThere(v.wt)) return { state: "no-folder", others: [] };
  return { state: "down", others: v.terms.map((t) => t.title || t.identity || t.handle) };
}

/** The Studio worktree's folder on this host (`<uuid>::<path>`, `local::<path>`), or null when the id names none. */
export function studioFolder(wt: string): string | null {
  const i = wt.indexOf("::"), p = i >= 0 ? wt.slice(i + 2) : "";
  return p.startsWith("/") ? p : null;
}

/** Is the Studio worktree's folder on disk? */
export function studioFolderThere(wt: string): boolean {
  const p = studioFolder(wt);
  return !!p && existsSync(p);
}

/** The Studio's model and effort from the project's effective `studio` roster row, as `ds up` picks them; the
 *  account is left to the loop. A row naming another agent than the Studio's gives none. */
export function studioRosterPick(store: Store, project: string, agent: string): StartPick {
  const [a, model, , effort] = String(effectiveRoster(store, project).get("studio") ?? "").trim().split(/\s+/);
  if (a !== agent) return {};
  return { ...(model && model !== "-" ? { model } : {}), ...(effort && effort !== "-" ? { effort } : {}) };
}

export type StudioTerm = { handle: string; title: string | null; identity: string | null; gen?: string | null };
// `contract`: the Studio runs off Orca (U51), so its candidates come from contractCandidates.
export type StudioView = { wt: string; agent: string; member: Row | null; terms: StudioTerm[]; candidates: StudioTerm[]; recorded: string | null; contract: boolean };

const parse = (s: unknown): Row => { try { const o = JSON.parse(String(s ?? "")); return o && typeof o === "object" ? o : {}; } catch { return {}; } };

// The Studio's agent: what /ds-up launched it as (dispatcher.json's studio_agent), else claude.
export function studioAgent(proj: Row | null): string {
  const doc = parse(proj?.doc);
  return String(doc.studio_agent || doc.agent || "claude");
}

// U50 (project-start): the Studio's backend: dispatcher.json's studio_backend, empty meaning orca.
export function studioBackend(proj: Row | null): string {
  return backendInDoc(proj?.doc);
}

// U54: the project's squads that are not closed, a paused one included (it would reopen its panes on the old
// backend, an Orca one's Run in the Studio's worktree): a backend move is refused while any is open.
export function openSquads(store: Store, project: string): string[] {
  return (store.db.query("SELECT topic FROM squads WHERE project = ? AND COALESCE(status, 'running') NOT IN ('done', 'failed', 'closed', 'gone') ORDER BY topic")
    .all(project) as { topic: string }[]).map((r) => r.topic);
}

// U54: `ds up <label> --backend <x>`'s wish to move the project's Studio, an open episode on MOVE whose result holds
// the target ({backend, provider, wt}: the new Studio's worktree, which `ds up` made). reconcilers/studio.ts turns
// it into one studio-move, why "backend"; fulfil/studio.ts ends it whatever comes of it.
export const BACKEND_WANTED = "studio:backend-wanted";
export type BackendTarget = { backend: string; provider: string; wt: string };
export function wantStudioBackend(store: Store, project: string, target: BackendTarget, at: number): string {
  const episode = `backend@${at}`;
  store.upsert("episodes", { project, subject: MOVE, kind: BACKEND_WANTED }, { episode_key: episode, state: "wanted", started_at: at, ended_at: null,
    result: JSON.stringify(target), source: "up", observed_at: at });
  return episode;
}

// The Studio's terminals: the agent's own kind, not a `ds-loop …` pane (a codex morning briefing, a
// loop restart), however many shells sit beside it.
export function studioCandidates(terms: StudioTerm[], agent: string): StudioTerm[] {
  return terms.filter((t) => t.identity === agent && !/^ds-loop\b/.test(t.title ?? ""));
}

// U51: a Studio off Orca. A contract terminal carries no agent identity (bin/backend/contract.ts), so the
// Studio is told apart by its DS_GEN: a terminal the loop started has one, a shell the operator opened
// beside it has none. The one of the member's own generation wins; otherwise every started one is a candidate.
export function contractCandidates(terms: StudioTerm[], gen: unknown): StudioTerm[] {
  const started = terms.filter((t) => t.gen != null && t.gen !== "");
  const own = gen != null && gen !== "" ? started.filter((t) => t.gen === String(gen)) : [];
  return own.length ? own : started;
}

export function studioMember(store: Store, project: string, wt: string): Row | null {
  return store.db.query("SELECT * FROM members WHERE project = ? AND squad = ? AND wt = ? ORDER BY id DESC").get(project, STUDIO_SQUAD, wt) as Row | null;
}

// What the loop knows of the project's Studio: its worktree, agent, member row, the terminals Orca
// lists there and the ones that could be it. null when the project has no Studio worktree.
// The terminals the loop sees open in worktree `wt` of the project (U54: also the new worktree of a backend move).
export function studioTerms(store: Store, project: string, wt: string) {
  return (store.db.query("SELECT handle, title, doc FROM observed_terminals WHERE project = ? AND wt = ? AND gone_at IS NULL ORDER BY handle")
    .all(project, wt) as Row[]).map((r) => {
      const d = parse(r.doc);
      return { handle: String(r.handle), title: (r.title as string | null) ?? null, identity: (d.identity as string | null) ?? null, gen: d.gen == null ? null : String(d.gen) };
    });
}

export function studioView(store: Store, project: string): StudioView | null {
  const proj = store.get("projects", { label: project });
  const wt = (proj?.studio_wt as string | null) || "";
  if (!wt) return null;
  const agent = studioAgent(proj);
  const terms = studioTerms(store, project, wt);
  const member = studioMember(store, project, wt);
  // /ds-up may hand over the handle it started (dispatcher.json studio_handle, U262).
  const recorded = (member?.handle as string | null) || (parse(proj?.doc).studio_handle as string | null) || null;
  const contract = studioBackend(proj) !== "orca";
  return { wt, agent, member, terms, candidates: contract ? contractCandidates(terms, member?.gen) : studioCandidates(terms, agent), recorded, contract };
}

// The handle to hold this tick: the recorded one while it is still a candidate (listed, running the
// Studio's agent, no ds-loop pane: a tab whose Studio quit to a shell is let go), else the single candidate.
export function pickHandle(v: StudioView): string | null {
  if (v.recorded && v.candidates.some((t) => t.handle === v.recorded)) return v.recorded;
  return v.candidates.length === 1 ? v.candidates[0]!.handle : null;
}

/** The handle the project's Studio member holds. An observer reads it before it awaits its terminal listing and
 *  hands it to adoptStudio as `listedFor`. */
export function studioHeld(store: Store, project: string): string | null {
  const wt = (store.get("projects", { label: project })?.studio_wt as string | null) || "";
  return ((wt ? studioMember(store, project, wt)?.handle : null) as string | null) || null;
}

// Adopt (or re-adopt, or release) the project's Studio from this tick's terminal rows. The observer
// calls it only after a terminal listing that succeeded. No member row is made until a handle is
// found; once made the row stays (handle NULL while none is held), so its account history and
// limited stamp survive a restart of the Studio. Returns the handle held, or null.
// `listedFor` is studioHeld() from before the listing was asked for. A studio-move runs in the background and may
// have changed the handle since: the listing says nothing about that one, so it is kept as it is (nothing released,
// and no older tab adopted over it) and the next listing decides.
export function adoptStudio(store: Store, project: string, now: number, listedFor?: string | null): string | null {
  const v = studioView(store, project);
  if (!v) return null;
  const held = (v.member?.handle as string | null) || null;
  if (listedFor !== undefined && held !== listedFor) return held;
  const handle = pickHandle(v), m = v.member;
  if (!m && !handle) return null;
  const ow = store.db.query("SELECT gone_at, walk, agent, account, live_model FROM observed_workers WHERE project = ? AND wt = ?").get(project, v.wt) as Row | null;
  // The walk is filtered to the Studio's agent (observers/orca.ts), so its account and model are the Studio's.
  const ran = ow?.walk === "running" && ow.agent === v.agent;
  const want: Row = { agent: v.agent, handle, status: ow && ow.gone_at == null ? "running" : "gone",
    account: (ran && ow!.account) || m?.account || null, model: (ran && ow!.live_model) || m?.model || null };
  // U4: another terminal than the recorded one is not the start whose generation the row holds. U51: off
  // Orca the generation is how the Studio is found, so the row keeps the held terminal's (none held: as it was).
  if (v.contract) { const g = handle ? v.terms.find((t) => t.handle === handle)?.gen ?? null : undefined; if (g !== undefined) want.gen = g; }
  else if (m && handle !== ((m.handle as string | null) ?? null)) want.gen = null;
  const ctx = { project, squad: STUDIO_SQUAD, member: v.wt };
  if (!m) {
    store.fact("studio_adopted", [{ table: "members", key: { project, squad: STUDIO_SQUAD, wt: v.wt },
      set: { role: "studio", suffix: "", ...want, observed_at: now, updated_at: now } }], { ...ctx, payload: { handle, agent: v.agent, previous: null } });
    return handle;
  }
  const diff = Object.keys(want).filter((k) => (m[k] ?? null) !== (want[k] ?? null));
  if (!diff.length) return handle;
  const rows = [{ table: "members", key: { id: m.id }, set: { ...Object.fromEntries(diff.map((k) => [k, want[k]])), observed_at: now, updated_at: now } }];
  const previous = (m.handle as string | null) ?? null;
  if (handle !== previous && handle) store.fact("studio_adopted", rows, { ...ctx, payload: { handle, agent: v.agent, previous } });
  else if (handle !== previous) store.fact("studio_released", rows, { ...ctx, payload: { previous, candidates: v.candidates.map((t) => t.handle) } });
  else store.upsert("members", rows[0]!.key, rows[0]!.set);
  return handle;
}

// The Studio's first message, the same from /ds-up (U262) and a move (U264). A move (`moved`: why) adds
// the journal briefing, so the fresh tab picks up what the old one wrote down before it went idle.
export function studioPrompt(root: string, label: string, repo: string, stateDir: string, moved?: string): string {
  const rules = projectRulesNote(label, "studio", dirname(stateDir));
  const base = `You are the Studio for project '${label}'. Read ${root}/studio/studio.md and follow it. Your project repo is '${repo}' and your state is ${stateDir}.${rules ? ` ${rules}` : ""}`;
  return moved ? `${base} The loop moved you to a fresh terminal (${moved}): first read your journal with ${root}/bin/role/journal.sh ${label} studio studio briefing and carry on from it.` : base;
}

// The command a card gives for starting the Studio by hand on <model>@<account> ("-": the default).
export function studioRestartCmd(wt: string, model: string | null | undefined, account: string): string {
  let cmd = `cd ${wt.replace(/^[^:]*::/, "")} && claude${model && model !== "-" ? ` --model ${model}` : ""}`;
  if (account !== "-") cmd += `  # switch the terminal to account ${account} first`;
  return cmd;
}

export { promptDraft } from "./member-ready.ts";

// `mailOk`: the line typed carries mail (reconcilers/messages.ts), so unread mail does not hold it.
// KTD7: may the loop type into the Studio now? Only into the adopted handle, and only when
// memberReady() holds on it (member-ready.ts: quiet for `quietS`, an empty prompt read since the last
// output, no picker or menu, no unread mail, no typed action ahead of `before`), plus the Studio's own:
// no request filed for the Studio (requests/_studio/ or a queued board `studio` row) and no open
// question it asked. `screenNoise` and `endedTurn` are memberReady's (board chat only). Orca's worker state is not
// consulted: the worktree also holds ds-loop panes and shells.
export function studioReady(store: Store, project: string, now: number, quietS = 120, before: number | null = null, screenNoise?: "ignore", endedTurn?: boolean, mailOk?: boolean): Ready {
  const no = (why: string) => ({ ready: false, why });
  const v = studioView(store, project);
  if (!v) return no("no Studio worktree");
  const h = v.member?.handle as string | null;
  if (!h) return no("no Studio terminal adopted");
  const r = memberReady(store, project, v.wt, now, { quietS, handle: h, agent: v.agent, before, screenNoise, endedTurn, mailOk });
  if (!r.ready) return r;
  const req = `file:${project}/_studio/`;
  if (store.db.query("SELECT 1 FROM requests WHERE project = ? AND done_at IS NULL AND (substr(key, 1, ?) = ? OR kind = 'studio') LIMIT 1").get(project, req.length, req)) return no("a request waits for the Studio");
  if (store.db.query("SELECT 1 FROM questions WHERE project = ? AND status = 'open' AND (squad = ? OR asker IN (?, ?) OR card_wt = ?) LIMIT 1").get(project, STUDIO_SQUAD, v.wt, h, v.wt)) return no("an open question from the Studio");
  return { ready: true, why: "idle" };
}
