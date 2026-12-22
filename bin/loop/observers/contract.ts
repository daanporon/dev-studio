// observers/contract.ts — what the members of the squads off Orca are doing (U12, orca-backend-alternatives).
// The Orca observer (observers/orca.ts) reads only squads on Orca and the Studio; this one fills the same
// rows for every other squad, from its backend's contract (squad/contracts.ts) and the host's process walk:
//   observed_terminals  each member's terminal: the newest one `terminal.list` shows in its folder, one of
//                       the member's own generation first (handle = the backend's terminal id)
//   observed_workers    per member worktree: state, last_output_at (`terminal.last_output`), the screen tail
//                       (`terminal.read`), and from the walk (orca.sh agent-accounts, at most every
//                       DS_LOOP_LIVE_ACCOUNT_S) walk, agent, account, pid, started_at, rss_kb and presence;
//                       a failed walk reads walk unknown, as on Orca
//   observed_worktrees  path, parent from the loop's `worktrees` row, and the branch the worktree is on now (its HEAD; the row's when unreadable), and doc.agents (1 while the
//                       walk sees the agent process, else 0), which liveness's "exited" cause reads
// A backend that answers `terminal.observe` (herdr) is asked once per run, before its first squad, and every squad on it
// reads its terminals from that answer; one that answers `unsupported` is listed and read squad by squad, and is not
// asked again. A squad that throws gets a `plugin_error` event with its name and the others go on.
// The state: idle when the walk sees no agent process (a backend may still call a dead agent's pane
// busy); else `agent.state` on a backend with `state: native`; on one with `state: none` (tmux), or when
// the backend answers unknown, or herdr answers idle (its guess from the screen: kept only when nothing below
// says otherwise, strays too), the loop reads it: working while the agent's transcript or the terminal's output
// moved within `chat_quiet_s`, or the screen says `esc to interrupt`; idle once the screen shows an empty
// prompt and the agent process is alive; otherwise unknown. U43: `done` once the agent's transcript ends on an
// assistant message (no tool call after it) and the walk sees the agent alive, unless the screen says it is
// working; `said` is that last message and `tokens` the member's output tokens, as on Orca, and
// `last_output_at` is the transcript's newest entry (window activity only when no transcript is found:
// Claude's status line keeps the window fresh long after the last word). A shell left open after
// its agent died is never the agent: presence and the decider read the walk alone (decide.ts walkReality).
// A member whose terminal is not listed is gone (a stamp, not a delete); a failed list stamps nothing.
// U32: a terminal the backend lists `at_shell` (its foreground is a shell: the exec'd agent exited, or the
// launch never reached it) reads as the walk finding no agent, whatever runs elsewhere in its folder, once it is
// SHELL_GRACE_S old (a fresh terminal is a shell until its launch line runs): the decider restarts it as after a crash.
// Only rows of members of these squads are written or marked gone here. A member wanted gone is still read
// until its status is gone: its close needs the closed terminal seen gone (decide.ts walkReality none). One
// gone but still wanted running is read too, and a worker row is written for a member whose terminal was never
// seen, as on Orca: a pause (fulfil/pause.ts) needs this tick's worker row to finish (U17d).
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Observer, TickCtx } from "../core/plugins.ts";
import type { Row, Store } from "../core/store.ts";
import { envInt } from "../core/tick.ts";
import { redact } from "../core/redact.ts";
import { fail, okAnswer, type Answer, type Backend, type Terminal } from "../../backend/contract.ts";
import { contracts, sharedContracts, type MakeContract, type Contracted } from "../squad/contracts.ts";
import { localPath } from "../drivers/contract.ts";
import { inFolder, terminalFor } from "../squad/member-send.ts";
import { herdrIdle } from "../squad/contract-terminal.ts";
import { promptDraft, workingOnScreen } from "../squad/member-ready.ts";
import { limitInt } from "../settings/limits.ts";
import { mainAgents, subAgents, liveModel, mangle, shellAdapter, type LiveAccount, type SubAgent, type Walk } from "./orca.ts";
import { sideBackend, studioContract } from "../squad/backend.ts";
import { adoptStudio, contractCandidates, STUDIO_SQUAD, studioAgent, studioHeld, studioMember } from "../squad/studio.ts";

export type ContractObserverOpts = {
  backends?: MakeContract;                 // a test's fake; the shared resolver by default
  walk?: () => Promise<LiveAccount[]>;      // the host's process walk; orca.sh agent-accounts by default
};

type Seen = { m: Row; path: string; t: Terminal | null; others: Terminal[] };
export const SHELL_GRACE_S = 30;
// U32: the member's terminal is back at its shell, and has been past its launch.
export const backAtShell = (t: Terminal, now: number): boolean => t.at_shell === true && now - t.created_at >= SHELL_GRACE_S;
type Group = { topic: string; backend: string; members: Row[]; studio?: boolean };
type Walk2 = { main: Map<string, Walk>; subs: Map<string, SubAgent[]> };
// A backend's terminals and what each one's reads say, whether they come from one answer or from the single ops.
type Look = {
  terminals: Terminal[];
  out(id: string): Promise<number | null>;
  screen(id: string): Promise<Answer<"terminal.read">>;
  state(id: string): Promise<string | null>;   // null: the backend tells no state
};
// One run's look at a backend, with the Studio's handle from before it was asked. `look` is null when the ask failed;
// a `shared` one serves every squad on the backend.
type Asked = { look: Look | null; held: string | null; shared: boolean };

// U51: the project's Studio when it runs off Orca (studio_backend) in a `local::` folder, as one group of
// squad `_studio`: its member row once adopted, else a stand-in, so its folder is read before the first adoption.
export function studioGroup(store: Store, project: string): Group | null {
  const sc = studioContract(store, project);
  const wt = String(store.get("projects", { label: project })?.studio_wt ?? "");
  if (!sc || !localPath(wt)) return null;
  const m = studioMember(store, project, wt) ?? { project, squad: STUDIO_SQUAD, role: "studio", suffix: "", wt, gen: null, handle: null };
  return { topic: STUDIO_SQUAD, backend: sc.backend, members: [m], studio: true };
}

// The Studio's terminal: the one adoptStudio holds or would hold (squad/studio.ts contractCandidates, by DS_GEN),
// else the newest in its folder, so a folder with no single candidate is still read and its terminals listed.
export function studioTerminal(ts: Terminal[], path: string, m: Row): Terminal | null {
  const here = inFolder(ts, path);
  const cands = contractCandidates(here.map((t) => ({ handle: t.id, title: t.label, identity: null, gen: t.gen })), m.gen);
  const held = cands.find((t) => t.handle === m.handle) ?? (cands.length === 1 ? cands[0] : undefined);
  return (held && here.find((t) => t.id === held.handle)) || terminalFor(ts, path, m.gen);
}

// The state the loop reads for a terminal (see the header).
export function readState(o: { native: string | null; out: number | null; transcript: number | null; tail: string; walk: string; now: number; quiet: number; ended?: boolean; backend?: string }): string {
  if (o.walk === "none") return "idle";
  // herdr reads its state off the screen and says idle for a screen it does not know: check that one.
  const guess = o.backend === "herdr" && o.native === "idle";
  if (o.native && o.native !== "unknown" && !guess) return o.native;
  if (workingOnScreen(o.tail)) return "working";
  if (o.ended && o.walk === "running") return "done";
  const moved = Math.max(o.out ?? 0, o.transcript ?? 0);
  if (moved > 0 && o.now - moved < o.quiet) return "working";
  if (guess || (o.walk === "running" && promptDraft(o.tail) === "")) return "idle";
  return "unknown";
}

export function contractObserver(opts: ContractObserverOpts = {}): Observer {
  const resolve = opts.backends ? contracts(opts.backends) : sharedContracts;
  const walk = opts.walk ?? (() => shellAdapter().agentAccounts!());
  let walkedAt = -Infinity, walkTick = -1, walkRead: Promise<LiveAccount[] | "failed" | null> = Promise.resolve(null);
  // The walk is host-wide: read once per tick whichever project asks first, and only on its cadence.
  const host = (tick: number, now: number) => {
    if (walkTick !== tick) {
      walkTick = tick;
      const due = now - walkedAt >= envInt("DS_LOOP_LIVE_ACCOUNT_S", 30);
      if (due) walkedAt = now;
      walkRead = due ? walk().catch(() => "failed" as const) : Promise.resolve(null);
    }
    return walkRead;
  };

  const opByOp = new WeakSet<Backend>();   // the backends that answered `terminal.observe` with unsupported
  async function ask(c: Contracted, held: string | null): Promise<Asked> {
    if (!opByOp.has(c.backend)) {
      const a = await c.backend.call("terminal.observe", {});
      if (a.ok) return { look: sharedLook(c, a), held, shared: true };
      if (a.error.code !== "unsupported") return { look: null, held, shared: true };
      opByOp.add(c.backend);
    }
    const l = await c.backend.call("terminal.list", {});
    return { look: l.ok ? singleLook(c, l.terminals) : null, held, shared: false };
  }

  return {
    name: "contract",
    async run(ctx: TickCtx) {
      const { store, project, now } = ctx;
      // side-loop-host U10: a side host runs every member it holds on its own backend (tmux for a squad on Orca),
      // so there it reads each squad, as sideBackend names it.
      const side = ctx.role === "side";
      const squads = store.db.query(`SELECT topic, backend FROM squads WHERE project = ? AND ${side ? "1" : "COALESCE(backend, 'orca') != 'orca'"}
          AND COALESCE(status, '') NOT IN ('closed', 'gone') ORDER BY topic`).all(project) as Row[];
      const groups: Group[] = squads.map((sq) => ({ topic: String(sq.topic), backend: side ? sideBackend(store, project, String(sq.topic)) : String(sq.backend), members: (store.db.query(`SELECT * FROM members WHERE project = ? AND squad = ? AND wt LIKE 'local::%' AND COALESCE(host, '') NOT IN (SELECT name FROM hosts)
            AND (COALESCE(status, '') != 'gone' OR want = 'running') ORDER BY id`).all(project, String(sq.topic)) as Row[]).filter((m) => localPath(String(m.wt))) }));
      // U51: a Studio off Orca, read whether or not the project has a squad off Orca.
      // A side host runs no Studio: its copy of the projects row names main's.
      const studio = side ? null : studioGroup(store, project);
      if (studio) groups.push(studio);
      const live = groups.filter((g) => g.members.length);
      const asked = new Map<string, Asked>();   // this run's only: every project has its own server behind a backend name
      const procs = live.length ? await host(ctx.tick, now) : null;
      const quiet = limitInt(store, project, "chat_quiet_s", 10);
      const readGroup = async (g: Group) => {
        const { topic, members } = g;
        const c = resolve(store, g.backend, project);
        let a = asked.get(g.backend);
        if (!a?.shared) {
          const held = studio ? studioHeld(store, project) : null;   // before the terminals are listed (adoptStudio)
          // A throw is this squad's error; the next squad on the backend does not ask it again.
          asked.set(g.backend, { look: null, held, shared: true });
          asked.set(g.backend, a = await ask(c, held));
        }
        const { look, held } = a;
        if (!look) return; // no evidence: nothing written, nothing marked gone
        const seen: Seen[] = members.map((m) => {
          const path = localPath(String(m.wt))!.replace(/\/+$/, "");
          const t = g.studio ? studioTerminal(look.terminals, path, m) : terminalFor(look.terminals, path, m.gen);
          return { m, path, t, others: t ? inFolder(look.terminals, path).filter((o) => o.id !== t.id) : [] };
        });
        const ps = seen.map((s) => ({ worktreeId: String(s.m.wt), path: s.path }));
        // The Studio's walk counts only its own agent, as on Orca (its folder may hold other agents).
        const pin = new Map(g.studio ? [[String(members[0]!.wt), studioAgent(store.get("projects", { label: project }))]] : []);
        const walks: Walk2 | null = Array.isArray(procs) ? { main: mainAgents(ps, procs, pin), subs: subAgents(ps, procs) } : null;
        // The reads per live terminal, outside the write.
        const reads = await Promise.all(seen.map(async (s) => {
          if (!s.t) return null;
          const id = s.t.id;
          const [out, screen, native] = await Promise.all([look.out(id), look.screen(id), look.state(id)]);
          // U12b: the other terminals in its folder, for the stray and duplicate checks (reconcilers/members.ts).
          // U17e: and each one's native state, so a stray that goes idle is a new episode (busy is carded, idle closed).
          const others = await Promise.all(s.others.map(async (o) => {
            const [at, st] = await Promise.all([look.out(o.id), look.state(o.id)]);
            return { out: at, state: g.backend === "herdr" && st === "idle" ? herdrIdle(await look.screen(o.id), at, now, quiet) : st };
          }));
          return { out, tail: screen.ok ? redact(screen.text).trimEnd() : null, native, others };
        }));
        // U21f: a backend whose worktrees are Orca's (`parents native`) keeps the tree in Orca: read the parent it shows.
        const trees = await Promise.all(seen.map(async (s) => {
          if (c.caps.parents !== "native") return undefined;
          const r = await c.backend.call("worktree.parent", { cwd: s.path });
          return r.ok ? r.parent : undefined;   // no answer: the loop's own record stands
        }));
        store.tx(() => {
          seen.forEach((s, i) => write(store, project, topic, g.backend, s, reads[i], walks, procs === "failed", now, quiet, trees[i]));
          // U51: after a list that succeeded, as the Orca observer adopts an Orca Studio (observers/orca.ts).
          if (g.studio) adoptStudio(store, project, now, held);
        });
      };
      for (const g of live) {
        try { await readGroup(g); } catch (e) {
          store.event("plugin_error", { project, squad: g.topic, payload: { plugin: "observer:contract", error: (e as Error)?.message ?? String(e) } });
        }
      }
      if (!side) await leftBehind(store, project, now, new Set(live.flatMap((g) => g.members.map((m) => String(m.wt)))), asked, resolve);
    },
  };
}

// The reads out of one `terminal.observe` answer. A pane it could not read is a failed read, as `terminal.read` answers it.
function sharedLook(c: Contracted, a: Extract<Answer<"terminal.observe">, { ok: true }>): Look {
  const by = new Map(a.terminals.map((t) => [t.id, t]));
  return {
    terminals: a.terminals,
    out: async (id) => by.get(id)?.at ?? null,
    screen: async (id) => { const text = by.get(id)?.text; return text == null ? fail("failed", `${id}: not read`) : okAnswer("terminal.read", { text }); },
    state: async (id) => (c.caps.state === "native" ? by.get(id)?.state ?? null : null),
  };
}

// The reads op by op, each asked when it is needed.
function singleLook(c: Contracted, terminals: Terminal[]): Look {
  return {
    terminals,
    out: async (id) => { const r = await c.backend.call("terminal.last_output", { id }); return r.ok ? r.at : null; },
    screen: (id) => c.backend.call("terminal.read", { id, screen: true }),
    state: async (id) => {
      if (c.caps.state !== "native") return null;
      const r = await c.backend.call("agent.state", { id });
      return r.ok ? r.state : null;
    },
  };
}

// U43: what the member's transcript says, from the rows the chat and state observers already wrote on this host:
// its newest entry time, whether it ends on an assistant message, and that message cut as the Orca observer cuts `said`.
// `ended` needs the chat row to have read the whole newest transcript (same path and size), else the turn may go on.
export function transcriptRead(store: Store, project: string, wt: string): { at: number | null; ended: boolean; said: string | null } {
  const t = store.db.query("SELECT path, mtime, size FROM observed_transcripts WHERE project = ? AND wt = ? ORDER BY mtime DESC LIMIT 1").get(project, wt) as Row | null;
  if (!t) return { at: null, ended: false, said: null };
  const chat = store.get("observed_chat", { project, wt });
  let last: { role?: string; text?: string; tool?: string } | undefined;
  try { const a = JSON.parse(String(chat?.turns ?? "[]")); last = Array.isArray(a) ? a[a.length - 1] : undefined; } catch { last = undefined; }
  const whole = chat != null && chat.gone_at == null && chat.source === "transcript" && chat.path === t.path && chat.size === t.size;
  const text = last?.role === "assistant" && !last.tool ? String(last.text ?? "") : "";
  const said = redact(text).replace(/[\t\r\n]+/g, " ").slice(-200) || null;
  return { at: Number(t.mtime) || null, ended: whole && !!said, said };
}

// U17e: the terminals of folders no longer read (a squad closed, a member gone) are marked gone once their backend
// stops listing them, as Orca's live list does, so a stray card on one clears (reconcilers/members.ts). A list that
// fails marks nothing. A backend a squad was read from in this run (`asked`) is not listed again.
async function leftBehind(store: Store, project: string, now: number, read: Set<string>, asked: Map<string, Asked>, resolve: (store: Store, backend: string, project: string) => Contracted) {
  const rows = (store.db.query(`SELECT DISTINCT t.handle, t.wt, s.backend FROM observed_terminals t
      JOIN members m ON m.project = t.project AND m.wt = t.wt JOIN squads s ON s.project = m.project AND s.topic = m.squad
      WHERE t.project = ? AND t.gone_at IS NULL AND t.wt LIKE 'local::%' AND COALESCE(s.backend, 'orca') != 'orca'`).all(project) as Row[])
    .filter((r) => !read.has(String(r.wt)));
  for (const backend of new Set(rows.map((r) => String(r.backend)))) {
    let terminals = asked.get(backend)?.look?.terminals;
    if (!terminals && !asked.has(backend)) {
      try {
        const l = await resolve(store, backend, project).backend.call("terminal.list", {});
        if (l.ok) terminals = l.terminals;
      } catch { /* nothing marked */ }
    }
    if (!terminals) continue;
    const live = new Set(terminals.map((t) => t.id));
    for (const r of rows) if (r.backend === backend && !live.has(String(r.handle)))
      store.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = ? AND handle = ?", [now, project, String(r.handle)]);
  }
}

// The branch a worktree is on now (its HEAD), which is not the one the loop created when a Builder switched to a branch
// of its own; null on a detached HEAD or a folder that is not a worktree. Read from the files: no process per member per tick.
export function liveBranch(path: string): string | null {
  try {
    const dot = join(path, ".git");
    let dir = dot;
    if (statSync(dot).isFile()) {   // a linked worktree: `.git` names its own folder
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf8"));
      if (!m) return null;
      dir = isAbsolute(m[1]) ? m[1] : join(path, m[1]);
    }
    const head = /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(readFileSync(join(dir, "HEAD"), "utf8"));
    return head ? head[1] : null;
  } catch { return null; }
}

const docOf = (w: Row | null): Row => { try { return JSON.parse(String(w?.doc ?? "{}")) ?? {}; } catch { return {}; } };

function write(store: Store, project: string, topic: string, backend: string, s: Seen, r: { out: number | null; tail: string | null; native: string | null; others: { out: number | null; state: string | null }[] } | null,
  walks: Walk2 | null, failed: boolean, now: number, quiet: number, shown?: string | null): void {
  const wt = String(s.m.wt), prev = store.get("observed_workers", { project, wt });
  const wtRow = store.db.query("SELECT branch, parent_path FROM worktrees WHERE host = 'local' AND path = ?").get(s.path) as Row | null;
  const tree = (agents: number | null) => store.upsert("observed_worktrees", { project, wt }, { path: s.path, branch: liveBranch(s.path) ?? wtRow?.branch ?? null,
    parent: shown !== undefined ? (shown ? `local::${shown}` : null) : wtRow?.parent_path ? `local::${wtRow.parent_path}` : null, doc: { agents, backend: "contract" }, observed_at: now, gone_at: null });
  if (!s.t || !r) {
    // Its terminal is gone: the worker with it. The walk's last verdict stays for the decider. Stamped each
    // tick, as on Orca, with no terminal seen this tick, so a pause (fulfil/pause.ts) can finish after its close,
    // or for a member whose terminal was never seen (U17d: its pause found no worker row and waited forever).
    // gone_at is the first tick it was gone, never moved: a terminal still opening would else read as a new death.
    // no_agent_at is the last tick with no terminal here whose walk found no agent in the folder either (one that
    // found an agent clears it, a failed or skipped walk keeps it): it proves a restart that died unseen (core/reality.ts).
    const none = walks ? ((walks.main.get(wt)?.walk ?? "none") === "none" ? now : null) : docOf(prev).no_agent_at ?? null;
    store.upsert("observed_workers", { project, wt }, { gone_at: prev?.gone_at ?? now, observed_at: now, presence: "none",
      doc: { squad: topic, role: s.m.role, suffix: s.m.suffix ?? "", backend: "contract", terminal: null, agent_states: [], terminals_seen_at: now, no_agent_at: none } });
    store.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = ? AND wt = ? AND gone_at IS NULL", [now, project, wt]);
    tree(0);
    return;
  }
  let ran: Row = failed ? { walk: "unknown" } : {};
  if (walks) {
    const { walk, main } = walks.main.get(wt) ?? { walk: "none" as const, main: null };
    const live = main ? liveModel(store, project, wt, main) : { model: null, effort: null };
    // Its sub-agents as on Orca: NULL once none are live (a pause closes only with none).
    const sub = JSON.stringify(walks.subs.get(wt) ?? []);
    ran = { walk, agent: main?.agent ?? null, account: main?.account ?? null, account_at: now, pid: main?.pid ?? null,
      started_at: main?.start ?? null, rss_kb: main?.rss ?? null, live_model: live.model, live_effort: live.effort, sub_agents: sub !== "[]" ? sub : null };
  }
  if (backAtShell(s.t, now)) ran = { ...ran, walk: "none", agent: null, pid: null, started_at: null, rss_kb: null, account_at: now };
  const walk = String(ran.walk ?? prev?.walk ?? "unknown");
  const tail = r.tail ?? String(prev?.tail ?? "");
  const tr = transcriptRead(store, project, wt);
  const lastOut = tr.at ?? r.out;   // U43: the transcript's newest entry; the window's activity only when none is found
  const state = readState({ native: r.native, out: lastOut, transcript: tr.at, tail, walk, now, quiet, ended: tr.ended, backend });
  const tokens = (store.db.query("SELECT SUM(output) AS n FROM observed_tokens WHERE worker = ?").get(mangle(s.path)) as { n: number | null }).n ?? null;
  store.upsert("observed_terminals", { project, handle: s.t.id }, { wt, title: `${topic}/${s.t.label}`,
    // A walk with no verdict leaves the flag unknown, not false: a pause (fulfil/pause.ts) then waits instead of
    // finding the agent absent and leaving it running (U17d).
    doc: { agent: walk === "unknown" ? null : walk === "running", squad: topic, role: s.m.role, suffix: s.m.suffix ?? "", newest: true, gen: s.t.gen, last_output_at: lastOut, state, unread: 0 },
    ...(r.tail != null ? { tail: r.tail, tail_at: now } : {}), observed_at: now, gone_at: null });
  // Every other terminal in the folder, as Orca lists them: one the loop started (a generation) counts
  // as an agent, one with none is a plain shell. `extra` marks it as not the member's own.
  s.others.forEach((o, i) => store.upsert("observed_terminals", { project, handle: o.id }, { wt, title: `${topic}/${o.label}`,
    doc: { agent: o.gen != null, squad: topic, role: s.m.role, suffix: s.m.suffix ?? "", newest: false, gen: o.gen, last_output_at: r.others[i].out, state: r.others[i].state, unread: 0, extra: true },
    observed_at: now, gone_at: null }));
  store.db.run("UPDATE observed_terminals SET gone_at = ? WHERE project = ? AND wt = ? AND gone_at IS NULL AND handle NOT IN (SELECT value FROM json_each(?))",
    [now, project, wt, JSON.stringify([s.t.id, ...s.others.map((o) => o.id)])]);
  store.upsert("observed_workers", { project, wt }, { state, unread: 0, last_output_at: lastOut, said: tr.said, tokens, name: s.t.label,
    since: prev?.state === state && prev?.gone_at == null ? prev.since ?? now : now,
    doc: { squad: topic, role: s.m.role, suffix: s.m.suffix ?? "", backend: "contract", terminal: s.t.id, agent_states: [state], terminals_seen_at: now },
    ...(r.tail != null ? { tail: r.tail, tail_at: now, suspect: 0 } : { suspect: 1 }),
    ...ran, presence: walk === "running" ? "running" : walk === "none" ? "none" : "unknown", observed_at: now, gone_at: null });
  tree(walk === "running" ? 1 : walk === "none" ? 0 : null);
}

export default contractObserver();
