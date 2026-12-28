// fulfil/studio.ts — the board's two Studio requests (U15):
//   studio   {action, topic?, line}  a request file for the Studio, as the board wrote it before:
//            <state root>/<label>/requests/_studio/board-<action>[-<topic>]-<request id>.txt holding
//            "board: the operator asks you to run: /ds-…"; watch.sh shows it and the Studio runs it.
//            The loop's morning brief (reconcilers/briefing.ts, action "briefing") is written as
//            requests/_studio/briefing-<request id>.txt, its first line "briefing: …".
//   dismiss  {id, answer?}           a Studio alert answered on the board: bin/lib/alerts.sh resolve <id>;
//            a card filed with `move: true` (limits.ts, studio_move ask) answered "move it" records the approval
//            (episode studio.move / studio:approved), and limits.ts then moves the Studio as in auto; the
//            move-up card (configurable-role-elevation U3, `move_up: true`) records studio:up-approved instead
//            studio-hung-agent-broken U2: the broken Studio's card (liveness.ts, `restart: true`) answered "Restart Studio"
//            records studio:restart-approved, which reconcilers/studio.ts turns into one studio-move (why "restart");
//            "It's fine" or any other answer only clears it
//            U4: a card filed with `credits: {agent, account}` (credits-card.ts) answered "Fixed" ends the
//            account's credits hold (accounts.ts setAccountEnabled true, which clears it), "Switch it off"
//            switches the account off (setAccountEnabled false); by "board" either way
//            a red-main card (`main`, squad/main-health.ts) records its answer in the red spell, and Start a fix
//            files its one squad start in that same write; Dismiss counts as "Someone else has it"
//            a self-started plan's card (`self_start`, squad/self-start.ts) records its answer first: Stop it then takes
//            the plan's approval back (plan-revoke.ts), Dismiss counts as OK, and a Stopped card stays while a PR is held
//   studio-move {handle, agent, account, model, effort, from, why}  U264, from limits.ts: move the Studio to the
//            picked account. Right before it closes anything the handle must still be the Studio's and
//            studioReady() must still hold (not for a limit move with `menu: true`: Claude's limit menu is on its screen, nothing is typed into it), else nothing happens (limits.ts asks again after its settle
//            window). Then `terminal-close <handle>` (that tab only, never the worktree's), `studio-start`
//            in the Studio worktree on the pick, briefed from studio.md plus the journal, and the new
//            handle on the member with one `studio_moved` event (its `why`: `limit`, or `back-up` for U3's move
//            back up, which also stamps studio:up for the fallback_return_min window; `restart` for the operator's Restart
//            Studio, which skips studioReady() — a Studio that does not respond is never ready — and keeps its account and model). Its steps are kept in the studio:move
//            episode, so a replay after a crash never closes twice, and one that finds "starting" records the
//            terminal that start opened (or waits DS_LOOP_STUDIO_MOVE_START_S, 300) instead of starting again. A start that fails after the close
//            posts a card (subject studio.move, so limits.ts's studio.limit sweep never drops it) with the
//            manual command; the close is never retried. U52a (project-start): a Studio off Orca (studio_backend)
//            is closed by its terminal id in its folder and started through the contract driver (startOff), its
//            new terminal kept only once Claude's prompt shows (DS_LOOP_STUDIO_PROMPT_S, 60). U53: why `start` is
//            `ds up`'s first start (reconcilers/studio.ts startStudio): no handle, no close, no studioReady(); the same
//            replayable start, and a failed one cards "Studio start failed" with the manual command.
// The file is named by the request, so a crash between the write and the claim's settle writes it
// again in place, never twice. Its requests row (the one the state observer would import, key
// file:<label>/_studio/<name>) is written at once, so the board refuses a second click meanwhile.
import { withReadNote } from "../../lib/read-note.ts";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { writeStartFraming } from "../squad/start-framing.ts";
import { alert, failRequest, finishRequest, requestActions, type Exec, type Fulfiller, type Result } from "../core/actuator.ts";
import type { Action } from "../core/plugins.ts";
import { errOf, spawn, type Out } from "../io/orca.ts";
import { ROOT, type Row, type Store } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { CARD_ID, CARD_KIND, CARD_TITLE, CARD_WHY, reviewCard, START } from "../reconcilers/self-review.ts";
import { reviewBlock, reviewStart } from "../squad/self-review.ts";
import { setAccountEnabled } from "../capacity/accounts.ts";
import { FIXED, SWITCH_OFF } from "../capacity/credits-card.ts";
import { LOGGED_IN } from "../capacity/login-card.ts";
import { answerSpend, spendCard, type SpendCard } from "../squad/spend-card.ts";
import { answerReset, cardGrant, unreadable, USE_NOW, type CardGrant } from "../capacity/reset-card.ts";
import { clearLogin } from "../capacity/login.ts";
import { answerMain, mainCardOf, type MainCard } from "../squad/main-health.ts";
import { answerSelfStart, selfStartCardOf, STOP_WHY, type SelfStartCard } from "../squad/self-start.ts";
import { revokePlan } from "./plan-revoke.ts";
import { BACKEND_WANTED, boardStart, MOVE, openSquads, RESTART_APPROVED, RESTART_STUDIO, restartEpisode, restartTry, restartWish, START_STUDIO, START_WANTED, STUDIO_SQUAD, studioBackend, studioFolder, studioFolderThere, studioCandidates, studioMember, studioPrompt, studioReady, studioTerms,
  studioRestartCmd, studioView } from "../squad/studio.ts";
import { defaultProvider, isBackend } from "../../backend/registry.ts";
import { localPath } from "../drivers/contract.ts";
import type { ContractSeat, Member, Seat } from "../drivers/types.ts";
import { memberLabel, startIdentity } from "../core/whoami.ts";

type P = { action?: string; topic?: string; line?: string; framing?: string; files?: string[]; id?: string; answer?: string; request?: number };

type Move = { handle?: string; agent?: string; account?: string; model?: string; effort?: string; from?: string; why?: string; backend?: string; provider?: string; wt?: string; by?: string; mode?: string; menu?: boolean };

// How long a replay that finds the "starting" step waits for that start's terminal before starting again:
// above the background timeout and studio-start's own wait for the new tab to settle.
const moveStartS = () => envInt("DS_LOOP_STUDIO_MOVE_START_S", 300);
// U52a: how long a Studio start off Orca waits for Claude's prompt on its screen (below the background timeout).
const promptS = () => envInt("DS_LOOP_STUDIO_PROMPT_S", 60);

// U52a (project-start): the Studio's own terminal closed, on Orca its tab, off Orca its terminal by id in its
// folder: never another terminal there (a shell the operator opened beside it stays).
async function closeStudio(seat: Seat, wt: string, handle: string): Promise<Out> {
  if (!seat.contract) return seat.send("terminal-close", [handle]);
  const path = localPath(wt);
  if (!path) return { code: 2, out: "", err: `the Studio's worktree ${wt} is not a local folder` };
  const c = await seat.contract.close(path, handle);
  return c.ok ? { code: 0, out: "", err: "" } : { code: 1, out: "", err: c.error ?? "close failed" };
}

// Claude's input row: `❯`, or a prompt inside its box; a shell's bare `> ` continuation is not one.
export const claudePrompt = (screen: string): boolean => screen.split("\n").some((l) => /^\s*(?:[│┃]\s*[>❯›]|❯)(?:\s|$)/.test(l));

// Null once Claude's prompt shows on the terminal's screen, else why it did not within promptS().
async function promptShown(c: ContractSeat, id: string): Promise<string | null> {
  const until = Date.now() + promptS() * 1000;
  for (;;) {
    const r = await c.ask("terminal.read", { id, screen: true });
    if (r.ok && claudePrompt(r.text)) return null;
    if (!r.ok && r.error.code === "not_found") return "its terminal closed before Claude's prompt showed";
    if (Date.now() >= until) return `Claude's prompt did not show on its terminal within ${promptS()}s`;
    await Bun.sleep(Math.min(1000, Math.max(0, until - Date.now())));
  }
}

// U52a: a Studio start off Orca, through the contract driver (the launch line studio-start builds on Orca:
// the pick's model and effort, the Studio's settings with its compact window and skills, the folder trusted
// on the account) and the seat's one ledgered start (DS_GEN its retry id, a replay finds that terminal
// again). The contract has no wait for the TUI, so the screen is read until Claude's prompt shows; a terminal
// that never shows it is closed and the start fails, which cards it. Out: the new terminal's id.
async function startOff(x: Exec, seat: Seat, wt: string, p: Move, prompt: string): Promise<Out> {
  const c = seat.contract!, path = localPath(wt), no = (err: string): Out => ({ code: 1, out: "", err });
  if (!path) return no(`the Studio's worktree ${wt} is not a local folder`);
  const account = p.account === "-" ? null : p.account ?? null;
  const m: Member = { id: 0, project: seat.squad.project, squad: STUDIO_SQUAD, wt, role: "studio", suffix: "", agent: p.agent ?? null,
    model: p.model ?? null, effort: p.effort ?? null, account };
  const r = await x.act.driver(seat, p.agent ?? null).start(m, p.model || "-", account, prompt);
  if (!r.ok) return no(r.error);
  const gen = seat.gen?.() ?? null, l = await c.ask("terminal.list", {});
  if (!l.ok) return no(`terminal.list: ${l.error.message}`);
  const t = l.terminals.find((y) => y.gen === gen);
  if (!t) return no(`no terminal of generation ${gen} in ${path}`);
  const why = await promptShown(c, t.id);
  if (why === null) return { code: 0, out: `${t.id}\n`, err: "" };
  const closed = await c.close(path, t.id);
  return no(closed.ok ? why : `${why}; closing it failed too: ${closed.error}`);
}

async function move(a: Action, x: Exec): Promise<Result> {
  if ((a.payload as Move | undefined)?.why === "backend") return moveBackend(a, x);
  const p = (a.payload ?? {}) as Move, { store, now: at } = x, P = a.project, up = p.why === "back-up", restart = p.why === "restart", start = p.why === "start";
  if (!P || (!p.handle && !start) || !p.agent || !p.account) return { failed: "a Studio move needs a project, the Studio's handle and a pick" };
  const key = { project: P, subject: MOVE, kind: "studio:move" };
  const step = (state: string, ended = false) => store.upsert("episodes", key, { episode_key: a.episode, state, source: "loop", observed_at: at,
    ...(state === "closing" ? { started_at: at, ended_at: null } : {}), ...(ended ? { ended_at: at } : {}) });
  // A restart's approval ends with its move, however it went: the operator answers once, the loop tries once.
  // U53: so does `ds up`'s start wish: one try, whatever comes of it.
  const endRestart = () => { if (restart) endApproval(x, P, RESTART_APPROVED); if (start) endApproval(x, P, START_WANTED); };
  const row = store.get("episodes", key), was = row?.episode_key === a.episode ? String(row.state) : null;
  if (was === "started" || was === "failed" || was === "not moved") return { done: true, result: `already ${was}` };
  const v = studioView(store, P);
  if (!v) { endRestart(); return { failed: "the project has no Studio worktree" }; }
  // U52a: off Orca (U51's v.contract) the seat is the contract one, and the start carries the Studio's DS_MEMBER.
  const ident = v.contract ? memberLabel({ project: P, squad: STUDIO_SQUAD, role: "studio" }) : null;
  const to = `${p.agent}:${p.account}`, seat = x.act.seat(store, P, null, `${a.subject}:${a.episode}`, v.wt, at, ident);
  // A closing step a crash cut short: a tab Orca no longer lists was closed, so start the new one;
  // one still listed is checked again from the start.
  const closedBefore = was === "closing" && !v.terms.some((t) => t.handle === p.handle);
  // U53: a first start (why "start") has no tab to close and no guard: it goes straight to the start.
  if (!start && was !== "closed" && was !== "starting" && !closedBefore) {
    // Studio menu U2: a try of a restart that waits for idle (payload mode `idle`) closes nothing once its wish is
    // gone (a late Cancel restart, or a wish since filed anew), and checks studioReady() again here unless the wish
    // was upgraded to now: busy keeps the tab and the wish open, so the next idle moment files another try
    // (reconcilers/studio.ts restartStudio).
    const idle = restart && p.mode === "idle", w = idle ? restartWish(store, P) : null;
    const gone = idle && (!w || !restartTry(a.episode, restartEpisode(p.handle ?? null, w)));
    const ready = (restart && (!idle || gone || w!.mode === "now")) || p.menu ? null : studioReady(store, P, at);
    const why = v.member?.handle !== p.handle ? `${p.handle} is no longer the Studio's terminal` : gone ? "the restart was cancelled" : ready && !ready.ready ? ready.why : null;
    if (why) {
      const busy = idle && !gone && v.member?.handle === p.handle;
      store.upsert("episodes", key, { episode_key: a.episode, state: "not moved", started_at: at, ended_at: at, source: "loop", observed_at: at, result: busy ? "busy" : null });
      if (!busy && !gone) endRestart();
      return { done: true, result: `not moved: ${why}` };
    }
    step("closing");
    const c = await closeStudio(seat, v.wt, p.handle ?? "");   // not a start, so the move names the Studio's handle
    if (c.code !== 0) {
      step("not moved", true);
      store.event("studio_move_failed", { project: P, squad: "_studio", member: v.wt, payload: { handle: p.handle, to, step: "close", error: errOf(c, "terminal-close") } });
      // The operator asked for this restart, so a close that fails is theirs to see; a limit move is asked again.
      if (restart) {
        endRestart();
        const cmd = studioRestartCmd(v.wt, p.model, p.account);
        await alert(store, P, MOVE, `failed|${a.episode}`, `The loop could not close the Studio's tab ${p.handle} to restart it (${errOf(c, "terminal-close")}) — close it and start the Studio yourself: ${cmd}`,
          { title: "Studio move failed", option: "done — restarted it", why: cmd, fields: { kind: "restart_failed" } });
      }
      return { done: true, result: `not moved: ${errOf(c, "terminal-close")}` };
    }
    // The tab is closed: no handle until the new one is recorded, and gone for the coordinator (a Run the
    // Studio's tab held is bound again from a fresh pane, coordinator.ts gone()) and for adoption.
    store.db.transaction(() => {
      store.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = ? AND handle = ? AND gone_at IS NULL", [at, P, p.handle!]);
      if (v.member) store.upsert("members", { id: v.member.id }, { handle: null, updated_at: at });
      step("closed");
    })();
  }
  // A replay after "starting" (a crash, or the background call timing out while studio-start still runs):
  // a new Studio terminal in the worktree is that start's, so it is recorded instead of opening another;
  // with none yet, wait out the start window before starting again. Off Orca the start is ledgered (startOff),
  // so a replay runs it again and gets that terminal back.
  let handle = "", s: Out | null = null;
  if (was === "starting" && !seat.contract) {
    handle = (v.member?.handle && v.member.handle !== p.handle ? String(v.member.handle) : v.candidates.find((c) => !p.handle || c.handle !== p.handle)?.handle) ?? "";
    const since = Number(row?.observed_at ?? 0);
    if (!handle && at - since < moveStartS()) return { wait: "the Studio's studio-start may still be running", at: since + moveStartS() };
  }
  // U4: the new Studio terminal's generation (DS_GEN), kept on the step so a start again after a replay reuses it.
  const kept = was === "starting" && row?.result ? String(row.result) : "", gen = kept || crypto.randomUUID();
  if (!handle) {
    store.upsert("episodes", key, { episode_key: a.episode, state: "starting", source: "loop", observed_at: at, result: gen });
    const proj = store.get("projects", { label: P });
    const reason = start ? (p.by === "board" ? `the operator started it from the board (it was not running), on ${to}` : `the operator started the project with \`ds up\`, on ${to}`) : restart ? (p.by === "command" ? `the operator restarted it with \`ds restart\`, on ${to}` : p.by && p.by !== "alert" ? `the operator restarted it from the board, on ${to}` : `the operator restarted it from the board (it was not responding), on ${to}`) : up ? `moved back up from ${p.from ?? "a fallback"} to ${to}` : `${p.from ?? "its account"} hit its limit, now on ${to}`;
    const prompt = studioPrompt(ROOT, P, String(proj?.home_repo ?? ""), join(store.root, P), reason);
    s = seat.contract ? await startOff(x, seat, v.wt, p, prompt)
      : await seat.send("studio-start", [v.wt, p.account, p.model || "-", p.effort || "-", seat.window("studio") || "-", withReadNote("claude", prompt)],
        startIdentity(memberLabel({ project: P, squad: "_studio", role: "studio" }), gen));
    handle = s.code === 0 ? s.out.trim().split("\n").pop()!.trim() : "";
  }
  if (!handle) {
    step("failed", true);
    endRestart();
    const err = errOf(s!, "studio-start");
    store.event("studio_move_failed", { project: P, squad: "_studio", member: v.wt, payload: { handle: p.handle ?? null, to, step: "start", error: err } });
    const cmd = studioRestartCmd(v.wt, p.model, p.account);
    await alert(store, P, MOVE, `failed|${a.episode}`, start
      ? `The loop could not start the Studio on ${to} (${err}) — start it yourself: ${cmd}`
      : `The loop closed the Studio's tab to ${restart ? "restart it on" : "move it to"} ${to}, but could not start it there (${err}) — start it yourself: ${cmd}`,
    { title: start ? "Studio start failed" : "Studio move failed", option: "done — restarted it", why: cmd, fields: { kind: start ? "start_failed" : "out_of_credits" } });
    return { done: true, result: `closed, not started: ${err}` };
  }
  const set: Row = { handle, agent: p.agent, account: p.account === "-" ? null : p.account, limited_until: null,
    gen: seat.contract ? seat.gen?.() ?? null : s || kept ? gen : null, observed_at: at, updated_at: at };
  if (p.model && p.model !== "-") set.model = p.model;
  const moved = { project: P, squad: "_studio", member: v.wt, payload: { handle, previous: p.handle ?? null, from: p.from ?? null, to, model: p.model ?? null, why: start ? "start" : restart ? "restart" : up ? "back-up" : "limit" } };
  store.db.transaction(() => {
    if (v.member) store.fact("studio_moved", [{ table: "members", key: { id: v.member.id }, set }], moved);
    else store.event("studio_moved", moved);
    step("started", true);
    // The started move ends the approval its why names (a restart's studio:restart-approved, a move-up's
    // studio:up-approved, else studio:approved),
    // and a move-up stamps studio:up, which starts limits.ts's fallback_return_min window.
    endApproval(x, P, start ? START_WANTED : restart ? RESTART_APPROVED : up ? "studio:up-approved" : "studio:approved");
    if (up) store.upsert("episodes", { project: P, subject: MOVE, kind: "studio:up" }, { episode_key: a.episode, state: "started", started_at: at, ended_at: at, source: "loop", observed_at: at });
  })();
  return { done: true, result: `moved to ${to}: ${handle}` };
}

// U54 (project-start): the move a backend move keeps on its studio:move row (`result`), written before it acts, so a
// replay after a crash goes on from its last step: the target backend, tool and worktree (`ds up` made it), where the
// Studio ran (backend, worktree, terminal), the new Studio's generation, and once started its terminal.
type BackendPlan = { to: string; provider: string; wt: string; from: string; fromWt: string; handle: string | null; gen: string; newHandle?: string; newGen?: string | null };

// U54: the Studio moved to another backend (`ds up <label> --backend <x>`, why "backend"). Refused, changing nothing,
// while any squad of the project is open (a paused one too) or when the Studio already runs there. Steps, each kept
// on the episode: planned (the plan written), starting (the new Studio in the new worktree, through the target's seat),
// begun (its terminal recorded), closing / closed (the old Studio's terminal, through the old backend), then the
// switch: dispatcher.json's studio_backend and studio_wt, the projects row, the
// `_studio` member row carried to the new worktree (its id, account history and limit stamp kept), one studio_moved
// event, started. The old worktree is left for cleanup. A start that fails closes nothing and cards it; a close that
// fails still switches (the new Studio is the project's) and cards the old terminal for the operator to close.
async function moveBackend(a: Action, x: Exec): Promise<Result> {
  const p = (a.payload ?? {}) as Move, { store, now: at } = x, P = a.project;
  if (!P || !p.agent || !p.account || !p.backend || !isBackend(p.backend) || !p.wt) {
    if (P) endApproval(x, P, BACKEND_WANTED);
    return { failed: "a backend move needs a project, a pick, a known target backend and its worktree" };
  }
  const key = { project: P, subject: MOVE, kind: "studio:move" };
  const row = store.get("episodes", key), mine = row?.episode_key === a.episode, was = mine ? String(row!.state) : null;
  if (was === "started" || was === "failed" || was === "not moved") return { done: true, result: `already ${was}` };
  let plan: BackendPlan | null = null;
  if (mine) try { const o = JSON.parse(String(row!.result ?? "")); if (o && typeof o === "object" && o.to) plan = o; } catch { /* not planned yet */ }
  const save = (state: string, extra: Row = {}) => store.upsert("episodes", key, { episode_key: a.episode, state, result: JSON.stringify(plan), source: "loop", observed_at: at, ...extra });
  const endWish = () => endApproval(x, P, BACKEND_WANTED);
  const v = studioView(store, P);
  if (!plan) {
    const from = studioBackend(store.get("projects", { label: P })), open = openSquads(store, P);
    const why = !v ? "the project has no Studio worktree"
      : from === p.backend ? `the Studio already runs on ${p.backend}`
      : open.length ? `squad${open.length === 1 ? "" : "s"} ${open.join(", ")} ${open.length === 1 ? "is" : "are"} still open on ${from} (a paused squad counts): close ${open.length === 1 ? "it" : "them"} first`
      : null;
    if (why || !v) {
      store.upsert("episodes", key, { episode_key: a.episode, state: "not moved", result: why, started_at: at, ended_at: at, source: "loop", observed_at: at });
      endWish();
      return { done: true, result: `not moved: ${why}` };
    }
    plan = { to: p.backend, provider: p.provider || defaultProvider(p.backend), wt: p.wt, from, fromWt: v.wt,
      handle: (v.member?.handle as string | null) ?? null, gen: crypto.randomUUID() };
    save("planned", { started_at: at, ended_at: null });
  }
  const to = `${p.agent}:${p.account}`, ident = memberLabel({ project: P, squad: STUDIO_SQUAD, role: "studio" });
  // 1. The new Studio, in the new worktree on the target backend; the old one still runs (and is still the project's).
  if (!plan.newHandle) {
    const seat = x.act.studioSeatOn(store, P, plan.to, plan.provider, `${a.subject}:${a.episode}:new`, plan.wt, at, plan.to === "orca" ? null : ident);
    let handle = "", s: Out | null = null;
    // On Orca a replay after "starting" takes a Studio terminal already in the new worktree, or waits out the start
    // window; off Orca the start is ledgered (startOff), so starting again gets that terminal back.
    if (was === "starting" && !seat.contract) {
      handle = studioCandidates(studioTerms(store, P, plan.wt), p.agent)[0]?.handle ?? "";
      const since = Number(row?.observed_at ?? 0);
      if (!handle && at - since < moveStartS()) return { wait: "the new Studio's studio-start may still be running", at: since + moveStartS() };
    }
    if (!handle) {
      save("starting");
      const proj = store.get("projects", { label: P });
      const prompt = studioPrompt(ROOT, P, String(proj?.home_repo ?? ""), join(store.root, P), `the operator moved the project from ${plan.from} to ${plan.to} with \`ds up\`, on ${to}`);
      s = seat.contract ? await startOff(x, seat, plan.wt, p, prompt)
        : await seat.send("studio-start", [plan.wt, p.account, p.model || "-", p.effort || "-", seat.window?.("studio") || "-", withReadNote("claude", prompt)], startIdentity(ident, plan.gen));
      handle = s.code === 0 ? s.out.trim().split("\n").pop()!.trim() : "";
    }
    if (!handle) {
      const err = errOf(s!, "studio-start");
      save("failed", { ended_at: at });
      endWish();
      store.event("studio_move_failed", { project: P, squad: STUDIO_SQUAD, member: plan.fromWt, payload: { handle: plan.handle, to, backend: plan.to, step: "start", error: err } });
      await alert(store, P, MOVE, `failed|${a.episode}`, `The loop could not start the Studio on ${plan.to} in ${plan.wt} (${err}). Nothing was closed: the project stays on ${plan.from}. Fix it and re-run: ds up ${P} --backend ${plan.to}`,
        { title: "Studio move failed", option: "done — looked at it", why: `ds up ${P} --backend ${plan.to}`, fields: { kind: "studio_move_backend" } });
      return { done: true, result: `not moved: ${err}` };
    }
    plan.newHandle = handle;
    plan.newGen = seat.contract ? seat.gen?.() ?? null : s ? plan.gen : null;
    save("begun");
  }
  // 2. The old Studio's terminal, through the old backend (the project still names it). A closing step a crash cut
  // short whose terminal is no longer listed was closed.
  if (plan.handle && was !== "closed") {
    const listed = !!v?.terms.some((t) => t.handle === plan!.handle);
    if (!(was === "closing" && !listed)) {
      save("closing");
      const old = x.act.seat(store, P, null, `${a.subject}:${a.episode}`, plan.fromWt, at);
      const c = await closeStudio(old, plan.fromWt, plan.handle);
      if (c.code !== 0) {
        const err = errOf(c, "terminal-close");
        store.event("studio_move_failed", { project: P, squad: STUDIO_SQUAD, member: plan.fromWt, payload: { handle: plan.handle, to, backend: plan.to, step: "close", error: err } });
        await alert(store, P, MOVE, `close|${a.episode}`, `The Studio now runs on ${plan.to} (${plan.newHandle}), but the loop could not close the old one, ${plan.handle} on ${plan.from} in ${plan.fromWt} (${err}) — close it yourself, so only one Studio runs`,
          { title: "Old Studio still open", option: "done — closed it", why: `close ${plan.handle} on ${plan.from}`, fields: { kind: "studio_move_backend" } });
      }
    }
    store.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = ? AND handle = ? AND gone_at IS NULL", [at, P, plan.handle]);
    save("closed");
  }
  // 3. The switch. dispatcher.json first (tmp+rename; written again on a replay), then the rows in one transaction.
  const disp = join(store.root, P, "dispatcher.json");
  let doc: Row = {};
  try { const o = JSON.parse(readFileSync(disp, "utf8")); if (o && typeof o === "object") doc = o; } catch { /* none yet */ }
  doc.studio_wt = plan.wt;
  if (plan.to === "orca") delete doc.studio_backend; else doc.studio_backend = plan.to;
  delete doc.studio_handle;
  mkdirSync(join(store.root, P), { recursive: true });
  writeFileSync(`${disp}.tmp`, JSON.stringify(doc, null, 2) + "\n");
  renameSync(`${disp}.tmp`, disp);
  store.upsert("projects", { label: P }, { studio_wt: plan.wt, doc: JSON.stringify(doc), observed_at: at });
  const m = studioMember(store, P, plan.fromWt);
  const set: Row = { wt: plan.wt, handle: plan.newHandle, agent: p.agent, account: p.account === "-" ? null : p.account, gen: plan.newGen ?? null, status: "running", observed_at: at, updated_at: at };
  if (p.model && p.model !== "-") set.model = p.model;
  const moved = { project: P, squad: STUDIO_SQUAD, member: plan.wt, payload: { handle: plan.newHandle, previous: plan.handle, from: p.from ?? null, to, model: p.model ?? null, why: "backend",
    backend: plan.to, was: plan.from, wt: plan.wt, old_wt: plan.fromWt } };
  store.db.transaction(() => {
    if (m) {
      // Any other `_studio` row at the new worktree (a Studio that ran there before) gives way to the carried one.
      if (plan!.wt !== plan!.fromWt) store.db.run("DELETE FROM members WHERE project = ? AND squad = ? AND wt = ? AND id != ?", [P, STUDIO_SQUAD, plan!.wt, m.id as number]);
      store.fact("studio_moved", [{ table: "members", key: { id: m.id }, set }], moved);
    } else store.event("studio_moved", moved);
    save("started", { ended_at: at });
    endWish();
  })();
  return { done: true, result: `moved to ${plan.to}: ${plan.newHandle}` };
}

// Ends the open approval of this kind on the Studio's move subject.
function endApproval(x: Exec, P: string, kind: string): void {
  x.store.db.run("UPDATE episodes SET ended_at = ?, state = 'ended', observed_at = ? WHERE project = ? AND subject = ? AND kind = ? AND ended_at IS NULL",
    [x.now, x.now, P, MOVE, kind]);
}

// A round may be refused by now (one opened since the card was raised): the card comes back in its
// refused form with the reason, under its own id so an answered card never hides it. Before a start the
// old card is resolved, so a replay after a failed resolve starts nothing twice.
async function startFromCard(a: Action, x: Exec, id: string, date: string) {
  const { store, now: at } = x, project = a.project!;
  const resolve = (card: string) => spawn([join(ROOT, "bin", "lib", "alerts.sh"), join(store.root, project, "alerts.json"), "resolve", card], {}, 30_000);
  const forget = () => store.db.run("DELETE FROM observed_alerts WHERE project = ? AND id = ?", [project, id]);
  let why = reviewBlock(store, project);
  if (why === null) {
    const o = await resolve(id);
    if (o.code !== 0) return { retry: errOf(o, "alerts.sh") };
    const out = store.tx(() => {
      const r = reviewStart(store, project, "board", at);
      if (r.ok) finishRequest(store, a, { ok: true, dismissed: id, review: r.topic, squad_start: r.request }, at);
      return r;
    });
    if (out.ok) { forget(); return { done: true as const }; }
    why = out.why;
  }
  const subject = `review-${date}`, refusedId = `sweep-${subject}-refused`, card = reviewCard(store, project, date, at, why);
  const added = await alert(store, project, subject, subject, card.text,
    { id: refusedId, title: CARD_TITLE, who: {}, why: CARD_WHY, fields: { ...card.fields, kind: CARD_KIND, reason: subject } });
  if (added.code !== 0) return { retry: errOf(added, "alerts.sh") };
  if (id !== refusedId) {
    const o = await resolve(id);
    if (o.code !== 0) return { retry: errOf(o, "alerts.sh") };
    forget();
  }
  finishRequest(store, a, { ok: true, dismissed: id, review: "refused", why }, at);
  return { done: true as const };
}

const studio: Fulfiller = {
  name: "studio",
  scope: "host",
  kinds: ["studio", "dismiss", "studio-move"],
  run: (ctx) => requestActions(ctx, ["studio", "dismiss"]),
  async exec(a, x) {
    const p = (a.payload ?? {}) as P, { store, now: at } = x;
    if (a.kind === "studio-move") return move(a, x);
    if (a.kind === "dismiss") {
      if (!a.project || !p.id) return { failed: "a dismiss needs a project and an alert id" };
      const card = store.db.query("SELECT doc FROM observed_alerts WHERE project = ? AND id = ?").get(a.project, p.id) as Row | null;
      // A move card (studio_move ask) approves the move only when answered with its own suggestion
      // ("move it"); Dismiss (an empty answer) or any other text, e.g. after restarting it by hand, only clears it.
      let askMove = false, moveUp = false, restart: string | null = null, start: string | null = null, credits: { agent: string; account: string; enabled: boolean } | null = null, loggedIn: { agent: string; account: string } | null = null, reset: CardGrant | null = null, spend: SpendCard | null = null, main: MainCard | null = null, selfStart: SelfStartCard | null = null;
      const said = (p.answer ?? "").trim().toLowerCase();
      // Self-review U4: the weekly card answered Start review. Any other answer (Skip) only clears it.
      const reviewDate = CARD_ID.exec(p.id)?.[1];
      if (reviewDate && said === START.toLowerCase()) return startFromCard(a, x, p.id, reviewDate);
      try {
        const doc = JSON.parse(String(card?.doc ?? "{}"));
        askMove = doc?.move === true && !!p.answer && said === String(doc.suggestion ?? "move it").trim().toLowerCase();
        moveUp = doc?.move_up === true;
        // U2: the broken Studio's card answered Restart Studio approves a restart of the terminal it named.
        if (doc?.restart === true && said === RESTART_STUDIO.toLowerCase()) restart = typeof doc.handle === "string" ? doc.handle : "";
        // post-reboot-system-check U3: the Studio not running card (reconcilers/studio.ts startCard) answered Start Studio.
        if (doc?.start === true && said === START_STUDIO.toLowerCase() && typeof doc.wt === "string") start = doc.wt;
        // U4: an account out of credits (credits-card.ts) answered Fixed ends the hold, Switch it off disables it.
        const c = doc?.credits, fixed = said === FIXED.toLowerCase();
        if (c && typeof c.agent === "string" && typeof c.account === "string" && (fixed || said === SWITCH_OFF.toLowerCase()))
          credits = { agent: c.agent, account: c.account, enabled: fixed };
        reset = cardGrant(doc);
        spend = spendCard(doc);
        main = mainCardOf(doc);
        selfStart = selfStartCardOf(doc);
        // claude-login-ended U3: a login-ended card (login-card.ts) answered Logged in ends the hold, Switch it off disables the account.
        const l = doc?.login;
        if (l && typeof l.agent === "string" && typeof l.account === "string") {
          if (said === LOGGED_IN.toLowerCase()) loggedIn = { agent: l.agent, account: l.account };
          else if (said === SWITCH_OFF.toLowerCase()) credits = { agent: l.agent, account: l.account, enabled: false };
        }
      } catch { /* not a move card */ }
      // A Use now that cannot be checked leaves the card up, to answer again.
      const blind = reset && said === USE_NOW.toLowerCase() ? unreadable(store, reset, at) : null;
      if (blind) {
        finishRequest(store, a, { ok: true, reset_refused: blind, kept: p.id }, at);
        return { done: true };
      }
      // A spend card answered Resume or Pause it acts first: one that cannot run leaves the card up.
      const spendDone = spend ? answerSpend(store, a.project, spend, said, at) : {};
      if ("refused" in spendDone) {
        finishRequest(store, a, { ok: true, spend_refused: spendDone.refused, kept: p.id }, at);
        return { done: true };
      }
      // Before the resolve: a replay finds the spell answered, so it never starts a second fix and never loses the answer.
      const mainDone = main ? store.tx(() => answerMain(store, a.project!, main!, said, at, "board")) : {};
      // Recorded before the take-back, so the PRs are held from here on; one that fails is taken back by reconcilers/self-start.ts.
      const own = selfStart ? store.tx(() => answerSelfStart(store, a.project!, selfStart!, said, at, "board")) : {};
      if (own.refused) {
        finishRequest(store, a, { ok: true, spend_refused: own.refused, kept: p.id }, at);
        return { done: true };
      }
      if (own.stop) await revokePlan(store.root, a.project, own.stop.squad, own.stop.plan, STOP_WHY);
      const o = await spawn([join(ROOT, "bin", "lib", "alerts.sh"), join(store.root, a.project, "alerts.json"), "resolve", p.id], {}, 30_000);
      if (o.code !== 0) return { retry: errOf(o, "alerts.sh") };
      store.db.run("DELETE FROM observed_alerts WHERE project = ? AND id = ?", [a.project, p.id]);
      const acct = credits ? setAccountEnabled(store, { ...credits, by: "board" }, at) : null;
      if (loggedIn) clearLogin(store, loggedIn.agent, loggedIn.account, "board", at);
      // expiring-reset-auto-use U2: a reset card answered Use now or Skip (reset-card.ts).
      const answeredBy = reset ? String(store.get("requests", { id: p.request })?.requested_by || "board") : "board";
      const resetDone = reset ? answerReset(store, a.project, reset, said, answeredBy, at) : {};
      // U3: the move-up card (fields.move_up, limits.ts backUp) records its own approval, so neither path clears the other's.
      if (askMove) store.fact("studio_move_approved", [{ table: "episodes", key: { project: a.project, subject: MOVE, kind: moveUp ? "studio:up-approved" : "studio:approved" },
        set: { episode_key: p.id, state: "approved", started_at: at, ended_at: null, source: "board", observed_at: at } }], { project: a.project, squad: "_studio", payload: { alert: p.id, ...(moveUp ? { why: "back-up" } : {}) } });
      const started = start !== null ? boardStart(store, a.project, at, { source: "alert", alert: p.id, wt: start }) : null;
      // Studio menu U2: a restart already waiting for idle is upgraded to a restart now, its wish (and any try under
      // way) kept; the plain handle in `result` is a restart now from this card.
      const waiting = restart !== null ? restartWish(store, a.project) : null;
      if (restart !== null) store.fact("studio_move_approved", [{ table: "episodes", key: { project: a.project, subject: MOVE, kind: RESTART_APPROVED },
        set: waiting ? { result: restart || waiting.handle, observed_at: at }
          : { episode_key: p.id, state: "approved", started_at: at, ended_at: null, result: restart || null, source: "board", observed_at: at } }],
        { project: a.project, squad: "_studio", payload: { alert: p.id, why: "restart", ...(restart ? { handle: restart } : {}) } });
      finishRequest(store, a, { ok: true, dismissed: p.id, ...resetDone, ...spendDone, ...mainDone, ...(askMove ? { move: "approved" } : {}), ...(restart !== null ? { restart: "approved" } : {}),
        ...(started ? { start: started } : {}),
        ...(credits && acct ? { account: `${credits.agent}/${credits.account}`, enabled: credits.enabled, cleared: acct.cleared === true } : {}) }, at);
      return { done: true };
    }
    if (!a.project || !p.action || !p.line || p.request == null) return { failed: "a Studio request needs a project, an action and its line" };
    const dir = join(store.root, a.project, "requests", "_studio");
    const file = join(dir, p.action === "briefing" ? `briefing-${p.request}.txt` : `board-${p.action}${p.topic ? `-${p.topic}` : ""}-${p.request}.txt`);
    mkdirSync(dir, { recursive: true });
    // tmp+rename: a watch.sh peek in the same instant never sees a half-written first line.
    // A start with a brief (the board's dialog): the brief goes to a file named by the request, exactly the
    // bytes received, and the line names it. Not under requests/_studio/: watch.sh lists every .txt there.
    let line = p.line;
    if (p.action === "start" && typeof p.framing === "string")
      line = `${line} --framing-file ${writeStartFraming(store.root, a.project, p.request, p.framing, p.files)}`;
    writeFileSync(`${file}.tmp`, `${line}\n`);
    renameSync(`${file}.tmp`, file);
    store.request("board", { file: relative(store.root, file), text: line },
      { key: `file:${a.project}/_studio/${basename(file)}`, project: a.project, by: "board" });
    finishRequest(store, a, { ok: true, file }, at);
    return { done: true, result: file };
  },
  giveUp: failRequest,
};
export default studio;
