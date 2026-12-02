// drivers/contract.ts — an agent on a contract backend (orca-backend-alternatives U11, U29): a squad whose
// backend is not `orca` (bin/backend/contract.ts). The member's worktree comes from the squad's
// provider (io/worktrees.ts) and its `wt` is `local::<path>`; the terminal is made in it with the
// member's env (DS_GEN, DS_BACKEND, DS_MEMBER, DS_WT: the actuator's contract seat adds them) and the
// agent's launch line (Claude: claude-launch.ts; Codex, Muse: agent-launch.ts) is typed in it. A member on a side
// host (side-loop-host U10) has the id `<host>::<path>`: its worktree and terminal are made there, over the link
// (core/actuator.ts contractSeat). An agent whose driver does not resume (Codex, Muse) starts fresh on a restart.
import { basename, join } from "node:path";
import { existsSync, statSync } from "node:fs";
import { ROOT, stateRoot } from "../core/store.ts";
import { folderOf, folderOn } from "../../lib/account-dirs.ts";
import { answerMenu, resumeSpec } from "./claude.ts";
import { claudeLine, claudeModelArgs, claudeResumeArgs, systemJsonDir, utf8Locale, type ClaudeConfig } from "./claude-launch.ts";
import { agentLine, needsTrust, trustFolder } from "./agent-launch.ts";
import { findKind } from "../../lib/account-kinds/index.ts";
import { driverModule } from "./index.ts";
import type { ContractSeat, Driver, DriverModule, Keyed, Member, Poked, Seat, StartMeta, Started } from "./types.ts";

export const LOCAL = "local::";
export const localPath = (wt: string | null | undefined): string | null => (wt?.startsWith(LOCAL) ? wt.slice(LOCAL.length) : null);
// The folder of a worktree id in either form: `local::<path>` or Orca's `<id>::<path>` (a Studio that runs on Orca).
export const wtFolder = (wt: string | null | undefined): string | null => {
  const i = wt ? wt.indexOf("::") : -1;
  return wt && i >= 0 && wt.charAt(i + 2) === "/" ? wt.slice(i + 2) : null;
};
// side-loop-host U6 (KTD9): on main a side member's worktree id is `<host>::<path>` and its terminal handle
// `<host>:<handle>`; on the side host they are `local::<path>` and `<handle>`. The link rewrites them at the
// boundary (bin/link/replica.ts), so the side's observers run unchanged. Each returns null for an id of another form.
export const hostWt = (host: string, path: string): string => `${host}::${path}`;
/** `local::<path>` (the side's view) → `<host>::<path>` (main's view). */
export const wtUp = (host: string, wt: string | null | undefined): string | null => {
  const p = localPath(wt);
  return p === null ? null : hostWt(host, p);
};
/** `<host>::<path>` (main's view) → `local::<path>` (the side's view). */
export const wtDown = (host: string, wt: string | null | undefined): string | null =>
  wt?.startsWith(`${host}::`) ? `${LOCAL}${wt.slice(host.length + 2)}` : null;
export const handleUp = (host: string, handle: string): string => `${host}:${handle}`;
export const handleDown = (host: string, handle: string | null | undefined): string | null =>
  handle?.startsWith(`${host}:`) ? handle.slice(host.length + 1) : null;
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

// The account's config for the launch line and the folder its .claude.json is in: none or `-` is
// the default login, `system` the system login without CLAUDE_CONFIG_DIR, any other the folder the
// accounts table names for it (bin/lib/account-dirs.ts).
function account(acct: string | null): { config: ClaudeConfig; dir: string } | { error: string } {
  const env = process.env;
  if (!acct || acct === "-") return { config: null, dir: systemJsonDir(env) };
  if (acct === "system") return { config: { system: true }, dir: systemJsonDir(env) };
  const home = folderOf(stateRoot(), "claude", acct, env);
  return isDir(home) ? { config: { home }, dir: home } : { error: `no Claude home for account ${acct} (${home})` };
}

// side-loop-host U19: the account's config on side host `host`: its login folder there (account_folders, never main's
// folder: a login folder is not copied), or an error when that host has none. The folder is not read here (it is on
// the other host); the side's `contract` channel marks the worktree trusted in it (CLAUDE_CONFIG_DIR in the
// terminal's env). That host's own folder (`~/.claude`, the claude kind's system folder) is its system login: no
// CLAUDE_CONFIG_DIR, as on main. None or `-` is that host's default login (a member started before U19).
export function sideAccount(host: string, acct: string | null): { config: ClaudeConfig; env: Record<string, string> } | { error: string } {
  if (!acct || acct === "-") return { config: null, env: {} };
  const home = folderOn(stateRoot(), host, "claude", acct);
  if (!home) return { error: `account ${acct} has no login on host ${host}` };
  return basename(home) === ".claude" ? { config: { system: true }, env: {} } : { config: { home }, env: { CLAUDE_CONFIG_DIR: home } };
}

// U29: the login of a Codex or Muse (any kind with a launch command), as Orca's startWorker picks it: none, `-` or
// the kind's system row is the agent's own login (no variable, its own folder); any other account is the folder
// the accounts table names, set in the kind's variable, and refused for a kind with none (Muse keeps one login).
// `dir` is the folder its trust step writes in, null on a side host. On a side host only the agent's own login
// there starts, and only an agent with no trust step: Codex's (config.toml) runs on this host's files, and the
// side's contract channel trusts a folder for Claude only.
type Login = { folder: string | null; dir: string | null };
export function agentLogin(agent: string, acct: string | null, host: string | null): Login | { error: string } {
  const kind = findKind(agent), env = process.env;
  if (!kind?.command) return { error: `agent ${agent} has no launch line` };
  const own = !acct || acct === "-" || acct === kind.systemId;
  if (host) {
    if (needsTrust(agent)) return { error: `agent ${agent} cannot start on host ${host}: its folder-trust step runs on this host only` };
    return own ? { folder: null, dir: null } : { error: `account ${acct} of ${agent} cannot start on host ${host}: only ${agent}'s own login there` };
  }
  if (own) return { folder: null, dir: kind.systemDir(env) };
  if (!kind.envVar) return { error: `${agent} has no folder variable, so only its own login can be launched, not account ${acct}` };
  const home = folderOf(stateRoot(), agent, acct, env);
  return isDir(home) ? { folder: home, dir: home } : { error: `no ${agent} home for account ${acct} (${home})` };
}

// side-loop-host U10: whether the seat's terminals are on a side host, and the folder of member id `wt` on the
// seat's host: `local::<path>` here, `<host>::<path>` on a side host.
const onSideHost = (c: ContractSeat): boolean => !!c.host && c.host !== "local";
const pathOn = (c: ContractSeat, wt: string | null | undefined): string | null =>
  onSideHost(c) ? localPath(wtDown(c.host!, wt)) : localPath(wt);

// The terminal the member's agent runs in: the newest one in its folder.
async function terminalOf(c: ContractSeat, path: string): Promise<string | null> {
  const l = await c.ask("terminal.list", {});
  if (!l.ok) return null;
  return l.terminals.filter((t) => t.cwd === path).sort((a, b) => b.created_at - a.created_at)[0]?.id ?? null;
}

/** U42: a side host runs the path gates of its own dev-studio tree (`~/.dev-studio` links to its checkout), not main's. */
export const SIDE_GATES = "~/.dev-studio/bin/hooks/path-gates";

// One module for every agent on a contract seat (core/actuator.ts driver): `agent` and `resumes` are Claude's, the
// roster's default; a member's own agent picks its line and, through its driver module, whether it resumes.
export const contract: DriverModule = {
  agent: "claude",
  resumes: true,
  make(seat: Seat): Driver {
    const c = seat.contract;
    if (!c) throw new Error("drivers/contract: a seat with no contract backend");
    const gates = join(ROOT, "bin", "hooks", "path-gates");
    // Into the folder (made through the provider on a first start), trusted on the account, then the
    // terminal and the agent's launch line through the seat's one ledgered start. `text` (the brief) goes
    // last, as the agent's one positional argument; Claude's --settings go before it.
    const launch = async (m: Member, acct: string | null, meta: Omit<StartMeta, "line">, text: string): Promise<Started> => {
      // side-loop-host U10: on a side host the folder is that host's, so nothing here reads or marks it: the side's
      // `contract` channel marks it trusted for its login when it makes the terminal. U19: the agent runs on the
      // account's own login folder on that host (sideAccount).
      const side = onSideHost(c), claude = meta.agent === "claude";
      const a = claude ? (side ? sideAccount(c.host!, acct) : account(acct)) : agentLogin(meta.agent, acct, side ? c.host! : null);
      if ("error" in a) return { ok: false, error: a.error };
      let path = pathOn(c, m.wt);
      if (!path) {
        const w = await c.worktree(m);
        if (!w.ok) return w;
        path = w.path;
      }
      if (!side && !existsSync(path)) return { ok: false, error: `worktree ${path} is gone` };
      if ("dir" in a && a.dir) trustFolder(meta.agent, a.dir, path);   // the agent stops at its folder-trust question otherwise
      const g = side ? SIDE_GATES : isDir(gates) ? gates : "", utf8 = utf8Locale(process.env), brief = text ? [text] : [];
      const line = "config" in a
        ? claudeLine({ config: a.config, gates: g, utf8, exec: true,
          args: [...(meta.launch === "continue" ? claudeResumeArgs(meta.model) : claudeModelArgs(meta.model, meta.effort)), ...c.settings(m.role, path), ...brief] })
        : agentLine({ kind: findKind(meta.agent)!, folder: a.folder, model: meta.model, effort: meta.effort ?? "", gates: g, args: brief, utf8, exec: true });
      const parent = side ? null : wtFolder(m.role === "lead" ? seat.squad.studio_wt : seat.squad.lead_wt);
      const r = await c.start({ cwd: path, label: `${m.role}${m.suffix ? `-${m.suffix}` : ""}`, ...("env" in a && Object.keys(a.env).length ? { env: a.env } : {}),
        ...(c.caps.parents === "groups" ? { group: m.squad } : {}), ...(c.caps.parents === "native" && parent ? { parent } : {}) }, { ...meta, line });
      return r.ok ? { ok: true, wt: side ? hostWt(c.host!, path) : `${LOCAL}${path}` } : { ok: false, error: r.error, ...(r.busy ? { busy: true } : {}) };
    };
    const drv: Driver = {
      // U52a: a Studio's pick may name no model or effort (`-`), as studio-start takes them on Orca: the line leaves the flag out.
      start: (m, model, acct, prompt) => launch(m, acct, { launch: "fresh", prompt, agent: m.agent || "claude", model, effort: m.effort, account: acct }, prompt),
      resume: (m) => {
        const agent = m.agent || "claude";
        // U29: Codex and Muse start fresh on a restart (their drivers' `resumes`); only a replay asks for a resume.
        if (!driverModule(agent).resumes) return Promise.resolve({ ok: false, error: `${agent} restarts start fresh from the squad state` });
        if (!m.wt || !m.model) return Promise.resolve({ ok: false, error: "resume needs a worktree and a model" });
        return launch(m, m.account, { launch: "continue", prompt: "", agent, model: m.model, effort: null, account: m.account }, resumeSpec(m.role, ""));
      },
      async poke(m, text): Promise<Poked> {
        const path = pathOn(c, m.wt), id = path ? await terminalOf(c, path) : null;
        delete drv.pokeError;
        if (!id) { drv.pokeError = "no terminal"; return "failed"; }
        // U32: agent_only, so a pane back at its shell gets nothing typed and the poke fails with why.
        const s = await c.ask("terminal.send", { id, text, submit: true, agent_only: true });
        if (!s.ok) { drv.pokeError = `${s.error.code}: ${s.error.message}`; return "failed"; }
        return s.delivery === "turn_started" ? "started" : "accepted";
      },
      async keys(m, keys): Promise<Keyed> {
        if (c.caps.keys === "none") return { ok: false, error: `backend ${c.backend} cannot press keys` };
        const path = pathOn(c, m.wt), id = path ? await terminalOf(c, path) : null;
        if (!id) return { ok: false, error: "no terminal" };
        const s = await c.ask("terminal.send", { id, keys, agent_only: true });
        return s.ok ? { ok: true } : { ok: false, error: s.error.message };
      },
      async stop(makeSeat, m) {
        const s = makeSeat("terminal.close").contract;
        const path = s ? pathOn(s, m.wt) : localPath(m.wt);
        if (!path) return { ok: false, error: `stop needs a worktree on the seat's host, not ${m.wt}` };
        return s ? s.close(path) : { ok: false, error: "stop: no contract seat" };
      },
      answerMenu,
    };
    return drv;
  },
};
export default contract;
