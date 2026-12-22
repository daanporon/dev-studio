// herdr.ts — the herdr backend for the contract v2 (orca-backend-alternatives U15; bin/backend/contract.ts,
// conventions/backend.md "The herdr backend"). herdr (github.com/herdrdev/herdr) is a
// terminal multiplexer for agents: a server owns workspaces > tabs > panes, and each pane is a real PTY
// whose agent herdr recognises. Pinned to one release (HERDR_VERSION, protocol HERDR_PROTOCOL); a server
// that answers another protocol is refused.
//
//   const s = await startHerdr({ bin, dir, name: "herdr-myproj" });   // through server-unit.ts, never our child
//   const b = herdrBackend(s.socket);
//   await b.call("terminal.create", { cwd: wt, env: { DS_GEN: gen }, label: "builder", group: "squad" });
//
// Layout B: one herdr workspace per group (a squad) and one tab per terminal (a member), each tab started
// with its own cwd and env. The first terminal of a group makes the workspace and takes its first tab;
// closing a group's last tab closes the workspace (herdr does). A terminal made without a group goes to
// one shared ungrouped workspace.
//
// Everything the contract asks back lives in herdr itself, so any client (a new loop process, the
// survive case of the conformance suite) reads the same answers:
//   - The terminal id is ours (`h-<random>`), kept as the pane token `ds_id`. herdr's own pane ids
//     (`w1:p2`) are positions that are not stable over a server's life, so every op finds its pane by
//     that token (`pane.list`). A pane without one is not ours and is never listed.
//   - cwd, label, group, gen and created_at go in the pane's tokens as base64url JSON cut in 80-character
//     pieces (`ds_n`, `ds_m0`…): herdr caps a token at 80 characters and trims spaces.
//   - A group's workspace carries the token `ds_g` (a hash of the group name; the label shows the name).
//   - `terminal.last_output` hashes the visible screen and keeps the hash and the time it last changed in
//     `ds_oh`/`ds_oa`: the time is when a read first saw the change, not when the bytes arrived.
//   - `terminal.observe` answers every terminal from one `pane.list` and one visible `pane.read` per pane, and
//     keeps the same hash and time (changedAt).
// Tokens are not restored after a herdr server restart; the restored panes are new shells anyway
// (`resume_agents_on_restore = false`), so they are not listed and the loop starts its members again.
// projectHerdr closes them right after it starts a server (clearRestored), so a reboot leaves none behind.
//
// Capabilities: parents groups, state native (`agent_status`: working → working, blocked → waiting,
// idle and done → idle, else unknown), keys native, turn_confirm none (herdr's turn signal,
// `agent.prompt --wait`, needs an agent it already recognises; a submit checks the input box instead).
//
// Typing, on 0.9.5: `pane.send_text` writes raw bytes, so a newline in the text submits it early;
// `pane.send_input` without `keys` sends it as a bracketed paste when the program asked for that. A submit
// types with send_input; a send without submit does for multi-line text.
//
// `herdr integration install` is never run: state comes from herdr's own screen and process detection.
//
//   bun bin/backend/herdr.ts caller <bin> <dir> <name> [home]   start a server through startHerdr, create one
//        terminal (label and DS_GEN `survivor`), print `ready <server pid> <via> <terminal id>`, wait forever.
//   bun bin/backend/herdr.ts install   download the pinned release into herdrPinnedDir() (herdr-bin.ts),
//        where the loop finds it; nothing else is touched (no `herdr integration install`, no PATH entry).
//
// projectHerdr() is the loop's backend for a project (U16c): the server started on the first create.
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentState, type Answer, type Backend, type Capabilities, type ErrorCode, type Key, type Observed, type Op, type Request, type Terminal,
  fail, okAnswer,
} from "./contract.ts";
import { type ServerHandle, defaultEnv, serverAlive, startServer, stopServer, unitName } from "./server-unit.ts";
import { HERDR_VERSION, herdrBin, herdrPinnedDir } from "./herdr-bin.ts";
import { hasInputBox, inputBoxHolds, isShell, plainScreen } from "./screen.ts";

export { HERDR_VERSION, herdrBin, herdrPinnedDir };
export const HERDR_PROTOCOL = 22;
export const HERDR_CAPS: Capabilities = { parents: "groups", state: "native", turn_confirm: "none", keys: "native" };

// The pinned release's Linux and macOS binaries and their sha256 (GitHub's asset digests for v0.9.5).
const RELEASE = `https://github.com/herdrdev/herdr/releases/download/v${HERDR_VERSION}`;
const ASSETS: Record<string, { asset: string; sha256: string }> = {
  "darwin-arm64": { asset: "herdr-macos-aarch64", sha256: "fb77c2232a05a8035421382c894392f4174e4e38a18e48af3dd0290157c3a7e2" },
  "darwin-x64": { asset: "herdr-macos-x86_64", sha256: "5fb0a908ec7f6745e3e245738b06bfad56c46391c391ab3c0955fbead01f1369" },
  "linux-x64": { asset: "herdr-linux-x86_64", sha256: "14d9e8bc8b4a9e0118d77c32266f76d461f09b40342eb23752960bd89f59929d" },
  "linux-arm64": { asset: "herdr-linux-aarch64", sha256: "17d7536f2da50859523680ef279dffcac8e4a235f4e46fe8da6c2ec44141897c" },
};

const SOURCE = "ds:loop";          // the metadata source our token reports carry
const TOKEN_MAX = 80;              // herdr's cap on a token value
const META_PIECES = 13;            // ds_m0..ds_m12, + ds_id, ds_n and ds_oh: herdr takes at most 16 keys per report

// ---- the socket ------------------------------------------------------------------------------------

type HerdrError = { code: string; message: string };
type Reply = { result?: Record<string, unknown>; error?: HerdrError };

let seq = 0;
// One request over herdr's socket (newline-delimited JSON, answered by id), on its own connection.
export function rpc(sock: string, method: string, params: Record<string, unknown> = {}, ms = 10_000): Promise<Reply> {
  const id = `ds_${process.pid}_${++seq}`;
  return new Promise((resolve, reject) => {
    let buf = "", done = false;
    const c = createConnection(sock);
    const end = (err: Error | null, r?: Reply) => {
      if (done) return;
      done = true; clearTimeout(timer); c.destroy();
      if (err) reject(err); else resolve(r!);
    };
    const timer = setTimeout(() => end(new Error(`herdr: no answer to ${method} within ${ms} ms`)), ms);
    c.setEncoding("utf8");
    c.on("connect", () => c.write(`${JSON.stringify({ id, method, params })}\n`));
    c.on("data", (d: string) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m: { id?: string } & Reply;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === id) return end(null, { result: m.result, error: m.error });
      }
    });
    c.on("error", (e) => end(new Error(`herdr: ${method}: ${e.message}`)));
    c.on("close", () => end(new Error(`herdr: the socket closed before answering ${method}`)));
  });
}

// ---- pure mappings (exported for the unit tests) ---------------------------------------------------

const KEY_NAMES: Record<string, string> = {
  Enter: "enter", Escape: "esc", Tab: "tab", Backspace: "backspace",
  Up: "up", Down: "down", Left: "left", Right: "right", "C-c": "ctrl+c", "C-d": "ctrl+d",
};
export const herdrKey = (k: Key): string => KEY_NAMES[k] ?? k;

export function agentState(status: unknown): AgentState {
  switch (status) {
    case "working": return "working";
    case "blocked": return "waiting";
    case "idle": case "done": return "idle";
    default: return "unknown";
  }
}

type Meta = { id: string; cwd: string; label: string; group: string | null; gen: string | null; at: number };

// Meta → tokens (ds_id, ds_n, ds_m0…), or null when it does not fit in one report.
export function metaTokens(m: Meta): Record<string, string> | null {
  const b = Buffer.from(JSON.stringify(m)).toString("base64url");
  const n = Math.ceil(b.length / TOKEN_MAX);
  if (n > META_PIECES) return null;
  const t: Record<string, string> = { ds_id: m.id, ds_n: String(n) };
  for (let i = 0; i < n; i++) t[`ds_m${i}`] = b.slice(i * TOKEN_MAX, (i + 1) * TOKEN_MAX);
  return t;
}

export function tokensMeta(t: Record<string, unknown> | undefined): Meta | null {
  if (!t || typeof t.ds_id !== "string") return null;
  const n = Number(t.ds_n);
  if (!Number.isInteger(n) || n < 1 || n > META_PIECES) return null;
  let b = "";
  for (let i = 0; i < n; i++) { const p = t[`ds_m${i}`]; if (typeof p !== "string") return null; b += p; }
  try {
    const m = JSON.parse(Buffer.from(b, "base64url").toString("utf8")) as Meta;
    return m && m.id === t.ds_id && typeof m.cwd === "string" && typeof m.label === "string" && typeof m.at === "number" ? m : null;
  } catch { return null; }
}

export const groupKey = (group: string | null): string =>
  group === null ? "none" : `g${createHash("sha256").update(group).digest("hex").slice(0, 32)}`;
const screenHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

// The last `lines` lines of a read, without the blank rows below the cursor.
export function tail(text: string, lines?: number): string {
  const ls = text.replace(/\s+$/, "").split("\n");
  return (lines === undefined ? ls : lines <= 0 ? [] : ls.slice(-lines)).join("\n");
}

// ---- the backend -----------------------------------------------------------------------------------

type Pane = { pane_id: string; tab_id: string; workspace_id: string; agent?: string | null; agent_status?: string; tokens?: Record<string, unknown> };
type Space = { workspace_id: string; tokens?: Record<string, unknown> };

const now = () => Math.floor(Date.now() / 1000);
const codeOf = (e: HerdrError): ErrorCode => (/not_found/.test(e.code) ? "not_found" : "failed");
const toTerminal = (m: Meta): Terminal => ({ id: m.id, cwd: m.cwd, label: m.label, group: m.group, parent: null, gen: m.gen, created_at: m.at });

class Refused extends Error { constructor(readonly code: ErrorCode, msg: string) { super(msg); } }

export type HerdrOptions = {
  timeoutMs?: number;       // per socket call (default 10000)
  submitDelayMs?: number;   // pause between the text and its Enter, for TUIs (default 100)
  settleMs?: number;        // the screen counts as settled once it is unchanged this long (default 200; 0 turns the submit checks off)
  settleCapMs?: number;     // the longest wait for a screen to settle (default 4000, scaled up for long text)
};

export function herdrBackend(sock: string, opts: HerdrOptions = {}): Backend {
  const ms = opts.timeoutMs ?? 10_000, submitDelay = opts.submitDelayMs ?? 100;
  const settleMs = opts.settleMs ?? 200, settleCap = opts.settleCapMs ?? 4000;
  let pinned: string | null = null;     // the server's version, once its protocol was checked

  const call = async (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const r = await rpc(sock, method, params, ms);
    if (r.error) throw new Refused(codeOf(r.error), `herdr ${method}: ${r.error.code}: ${r.error.message}`);
    return r.result ?? {};
  };
  const check = async (): Promise<string> => {
    if (pinned !== null) return pinned;
    const p = await call("ping");
    if (p.protocol !== HERDR_PROTOCOL)
      throw new Refused("failed", `herdr server ${String(p.version)} speaks protocol ${String(p.protocol)}; this adapter is pinned to ${HERDR_VERSION} (protocol ${HERDR_PROTOCOL})`);
    return (pinned = String(p.version));
  };
  const panes = async (): Promise<Pane[]> => ((await call("pane.list")).panes ?? []) as Pane[];
  const find = async (id: string): Promise<Pane> => {
    const p = (await panes()).find((x) => x.tokens?.ds_id === id);
    if (!p) throw new Refused("not_found", `no herdr terminal ${id}`);
    return p;
  };
  // The panes that are ours, each with the facts its tokens hold.
  const ours = async () => (await panes()).flatMap((p) => { const m = tokensMeta(p.tokens); return m ? [{ p, m }] : []; });
  const tokens = (pane_id: string, t: Record<string, string>) => call("pane.report_metadata", { pane_id, source: SOURCE, tokens: t });

  async function create(req: Request<"terminal.create">): Promise<Terminal> {
    const group = req.group ?? null;
    const meta: Meta = { id: `h-${randomBytes(8).toString("hex")}`, cwd: req.cwd, label: req.label, group, gen: req.env?.DS_GEN ?? null, at: now() };
    const mt = metaTokens(meta);
    if (!mt) throw new Refused("bad_request", "cwd, label and group are too long to keep in herdr's pane tokens");
    const g = groupKey(group);
    const spaces = ((await call("workspace.list")).workspaces ?? []) as Space[];
    const ws = spaces.find((w) => w.tokens?.ds_g === g);
    const env = req.env ?? {};
    let pane: string, tab: string;
    if (ws) {
      const r = await call("tab.create", { workspace_id: ws.workspace_id, cwd: req.cwd, env, label: req.label, focus: false });
      pane = (r.root_pane as Pane).pane_id; tab = (r.tab as { tab_id: string }).tab_id;
    } else {
      const r = await call("workspace.create", { cwd: req.cwd, env, label: group ?? "ds", focus: false });
      pane = (r.root_pane as Pane).pane_id; tab = (r.tab as { tab_id: string }).tab_id;
      const wid = (r.workspace as Space).workspace_id;
      try {
        await call("workspace.report_metadata", { workspace_id: wid, source: SOURCE, tokens: { ds_g: g } });
        await call("tab.rename", { tab_id: tab, label: req.label });
      } catch (e) { await call("workspace.close", { workspace_id: wid }).catch(() => {}); throw e; }
    }
    try { await tokens(pane, { ...mt, ds_oh: screenHash("") }); }
    catch (e) { await call("tab.close", { tab_id: tab }).catch(() => {}); throw e; }
    return toTerminal(meta);
  }

  // U32: no agent detected, and every foreground process is a shell, or there is none and no shell has started
  // yet (U32b). A read that fails says no, so the pane is listed and typed into as one with an agent.
  async function atShell(p: Pane): Promise<boolean> {
    if (p.agent) return false;
    try {
      const i = (await call("pane.process_info", { pane_id: p.pane_id })).process_info as
        { foreground_processes?: { name: string }[]; shell_pid?: number | null };
      const fg = i.foreground_processes ?? [];
      return fg.length ? fg.every((x) => isShell(x.name)) : i.shell_pid == null;
    } catch { return false; }
  }

  const listed = async (p: Pane, m: Meta): Promise<Terminal> => ({ ...toTerminal(m), ...((await atShell(p)) ? { at_shell: true } : {}) });
  const list = async (): Promise<Terminal[]> => Promise.all((await ours()).map(({ p, m }) => listed(p, m)));

  // A pane whose read fails keeps its place in the answer, with no text and no time.
  const observe = async (): Promise<Observed[]> => Promise.all((await ours()).map(async ({ p, m }) => {
    const [t, text] = await Promise.all([listed(p, m), visible(p).catch(() => null)]);
    const at = text === null ? null : await changedAt(p, text).catch(() => null);
    return { ...t, at, text, state: agentState(p.agent_status) };
  }));

  async function close(id: string): Promise<boolean> {
    const p = (await panes()).find((x) => x.tokens?.ds_id === id);
    if (!p) return false;
    try { await call("tab.close", { tab_id: p.tab_id }); return true; }
    catch (e) { if (e instanceof Refused && e.code === "not_found") return false; throw e; }
  }

  async function send(req: Request<"terminal.send">): Promise<void> {
    const p = await find(req.id);
    if (req.agent_only && await atShell(p)) throw new Refused("failed", `herdr ${req.id}: no agent in the pane (at a shell)`);
    if (req.keys) await call("pane.send_keys", { pane_id: p.pane_id, keys: req.keys.map(herdrKey) });
    else if (req.submit && req.text) await submit(req.id, p.pane_id, req.text);
    else if (req.submit) await call("pane.send_keys", { pane_id: p.pane_id, keys: ["enter"] });
    else await type(p.pane_id, req.text ?? "");
  }

  // Multi-line text must go in as a paste, or its first newline submits it (see the header).
  const type = (pane_id: string, text: string) =>
    call(text.includes("\n") ? "pane.send_input" : "pane.send_text", { pane_id, text });

  // tmux's submit steps (tmux.ts): an Enter sent together with the text arrives while a TUI is still taking
  // the text in as a paste, and can be dropped. The settle and the checks run only when a program's input box
  // shows before the text is typed; a shell (the start's launch line) gets the pause alone.
  async function submit(id: string, pane_id: string, text: string): Promise<void> {
    const screen = () => paneText(pane_id, { source: "visible" }).catch(() => null);
    const holds = async () => inputBoxHolds((await screen()) ?? "", text);
    const enter = () => call("pane.send_keys", { pane_id, keys: ["enter"] });
    // The screen has not changed for one settle interval, or `cap` ms went by.
    const settle = async (cap: number) => {
      const end = Date.now() + cap, every = Math.min(settleMs + Math.floor(text.length / 3), Math.max(settleMs, cap / 2)); // long text: a longer quiet
      let last = await screen();
      while (last !== null && Date.now() < end) {
        await Bun.sleep(every);
        const now = await screen();
        if (now === last) return;
        last = now;
      }
    };
    const before = settleMs > 0 ? await screen() : null;
    const check = before !== null && hasInputBox(before);
    // A retry whose text already sits in the input box presses Enter only, so it is never typed twice.
    if (!(check && inputBoxHolds(before, text))) await call("pane.send_input", { pane_id, text }); // no keys: Enter comes after the settle
    if (submitDelay > 0) await Bun.sleep(submitDelay);
    if (check) await settle(Math.min(settleCap + text.length, 30_000)); // a long paste is still being taken in
    await enter();
    if (!check) return;
    // The Enter may have come while the program was busy with the paste: look once, press again once.
    await settle(settleCap);
    if (!(await holds())) return;
    await enter();
    await settle(settleCap);
    if (await holds()) throw new Refused("failed", `herdr ${id}: typed but not submitted`);
  }

  async function read(req: Request<"terminal.read">): Promise<string> {
    const p = await find(req.id);
    if (req.screen) return visible(p, req.lines);
    return tail(await paneText(p.pane_id, { source: "recent", lines: Math.max(1, Math.min(req.lines ?? 200, 10_000)) }), req.lines);
  }
  const visible = async (p: Pane, lines?: number): Promise<string> => tail(await paneText(p.pane_id, { source: "visible" }), lines);

  // Read with styles (`format: "ansi"`; `strip_ansi: false` alone still answers plain text) so faint text
  // can be dropped. herdr ends those rows with CRLF.
  async function paneText(pane_id: string, params: Record<string, unknown>): Promise<string> {
    const r = (await call("pane.read", { pane_id, ...params, format: "ansi", strip_ansi: false })).read as { text?: string } | undefined;
    return plainScreen(r?.text ?? "").replace(/\r\n/g, "\n");
  }

  async function lastOutput(id: string): Promise<number | null> {
    const p = await find(id);
    return changedAt(p, await visible(p));
  }

  // When the pane's visible screen last changed: `text` against the hash its tokens hold, kept there when it differs.
  async function changedAt(p: Pane, text: string): Promise<number | null> {
    // Hashed without trailing blanks on any row, so a grey suggestion appearing or going is no output.
    const h = screenHash(text.replace(/[^\S\n]+$/gm, ""));
    if (p.tokens?.ds_oh !== h) {
      const at = now();
      await tokens(p.pane_id, { ds_oh: h, ds_oa: String(at) });
      return at;
    }
    const at = Number(p.tokens?.ds_oa);
    return Number.isFinite(at) && at > 0 ? at : null;
  }

  async function answer(op: Op, req: Request<Op>): Promise<Answer<Op>> {
    const version = await check();
    switch (op) {
      case "backend.info": return okAnswer("backend.info", { name: "herdr", version, capabilities: HERDR_CAPS });
      case "terminal.create": return okAnswer("terminal.create", { terminal: await create(req as Request<"terminal.create">) });
      case "worktree.parent": case "worktree.set_parent": return fail("unsupported", "herdr nests no worktrees");
      case "terminal.list": return okAnswer("terminal.list", { terminals: await list() });
      case "terminal.observe": return okAnswer("terminal.observe", { terminals: await observe() });
      case "terminal.close": return okAnswer("terminal.close", { closed: await close((req as Request<"terminal.close">).id) });
      case "terminal.send": await send(req as Request<"terminal.send">); return okAnswer("terminal.send", { delivery: "accepted" });
      case "terminal.read": return okAnswer("terminal.read", { text: await read(req as Request<"terminal.read">) });
      case "terminal.last_output": return okAnswer("terminal.last_output", { at: await lastOutput((req as Request<"terminal.last_output">).id) });
      case "agent.state": return okAnswer("agent.state", { state: agentState((await find((req as Request<"agent.state">).id)).agent_status) });
    }
    return fail("bad_request", `unknown op ${String(op)}`);
  }

  return {
    async call<O extends Op>(op: O, req: Request<O>): Promise<Answer<O>> {
      try { return (await answer(op, req as Request<Op>)) as Answer<O>; }
      catch (e) {
        if (e instanceof Refused) return fail(e.code, e.message) as Answer<O>;
        return fail("failed", e instanceof Error ? e.message : String(e)) as Answer<O>;
      }
    },
  };
}

// ---- the server ------------------------------------------------------------------------------------

export type HerdrServer = { handle: ServerHandle; socket: string; session: string; config: string };

// herdr's config for a loop-owned server: the loop resumes agents itself, nothing reaches the network
// on its own (no update or agent-manifest checks: the pinned release's detection only), no sound.
export function herdrConfig(shell?: string): string {
  return [
    "onboarding = false", "",
    "[session]", "resume_agents_on_restore = false", "",
    "[update]", "version_check = false", "manifest_check = false", "",
    "[ui.sound]", "enabled = false", "",
    ...(shell ? ["[terminal]", `default_shell = ${JSON.stringify(shell)}`, ""] : []),
  ].join("\n");
}

// True when a herdr server answers ping on the socket.
export async function herdrUp(sock: string): Promise<boolean> {
  try { return !!(await rpc(sock, "ping", {}, 2000)).result; } catch { return false; }
}

// The server on the socket when it speaks another protocol than ours (every call to it is refused), else null.
export async function herdrStray(sock: string): Promise<{ version: string; protocol: unknown } | null> {
  if (!existsSync(sock)) return null;
  try {
    const p = (await rpc(sock, "ping", {}, 2000)).result;
    return p && p.protocol !== HERDR_PROTOCOL ? { version: String(p.version), protocol: p.protocol } : null;
  } catch { return null; }
}

// Stop a project's loop-owned server, whichever release it runs: herdr's own `server.stop` on its socket (a detached
// server has no unit), then its server unit when it still listens. True once nothing listens.
export async function stopHerdr(stateRoot: string, project: string): Promise<boolean> {
  const { dir, socket } = herdrPlace(stateRoot, project);
  const gone = async (): Promise<boolean> => {
    for (let t = 0; t < 5000; t += 100) {
      if (await herdrAbsent(socket)) return true;
      await Bun.sleep(100);
    }
    return false;
  };
  await rpc(socket, "server.stop", {}, 5000).catch(() => {});
  if (await gone()) return true;
  const log = join(dir, "server.log");
  let pid = 0;
  try { pid = Number(readFileSync(`${log}.pid`, "utf8").trim()); } catch { /* not started as a unit */ }
  if (pid > 0 && serverAlive(pid)) await stopServer({ pid, via: "systemd", unit: unitName(serverName(project)), log });
  return gone();
}

// True only when no server listens on the socket: no socket file, or a connect refused or not found. A
// server that accepts but is slow to answer is not absent (a failed call to it stays failed).
export function herdrAbsent(sock: string, ms = 2000): Promise<boolean> {
  if (!existsSync(sock)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const c = createConnection(sock);
    const end = (v: boolean) => { clearTimeout(timer); c.destroy(); resolve(v); };
    const timer = setTimeout(() => end(false), ms);
    c.on("connect", () => end(false));
    c.on("error", (e: NodeJS.ErrnoException) => end(e.code === "ENOENT" || e.code === "ECONNREFUSED"));
  });
}

// Start a herdr server for the loop in `dir` (config.toml, herdr.sock, server.log), through
// server-unit.ts, and wait until it answers (a server already on the socket is refused; one that never
// answers is stopped). Its own session (`ds-<name>`) and socket keep it apart
// from any herdr the operator runs. `home` replaces HOME (and drops XDG_*) for the server and every
// pane in it: tests only. `shell` sets the panes' shell.
// `link`: link herdr's session folder to the new server (linkHerdrSession): a project's server only, not a probe.
export async function startHerdr(o: { bin: string; dir: string; name: string; home?: string; shell?: string; waitMs?: number; maxRuntimeS?: number; link?: boolean }): Promise<HerdrServer> {
  mkdirSync(o.dir, { recursive: true });
  const socket = join(o.dir, "herdr.sock"), config = join(o.dir, "config.toml"), log = join(o.dir, "server.log");
  if (Buffer.byteLength(socket) > 100) throw new Error(`herdr: socket path too long for a unix socket: ${socket}`);
  writeFileSync(config, herdrConfig(o.shell));
  const session = `ds-${o.name.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(defaultEnv())) {
    if (k.startsWith("HERDR_")) continue;
    if (o.home && k.startsWith("XDG_") && k !== "XDG_RUNTIME_DIR") continue;
    env[k] = v;
  }
  if (o.home) { mkdirSync(o.home, { recursive: true }); env.HOME = o.home; }
  Object.assign(env, { HERDR_CONFIG_PATH: config, HERDR_SOCKET_PATH: socket, HERDR_SESSION: session });
  if (await herdrUp(socket)) throw new Error(`herdr: a server already answers on ${socket}`);
  const handle = await startServer({ name: o.name, argv: [o.bin, "server"], log, cwd: o.dir, env, maxRuntimeS: o.maxRuntimeS });
  const wait = o.waitMs ?? 15_000;
  for (let t = 0; t < wait; t += 100) {
    if (await herdrUp(socket)) { if (o.link) await linkHerdrSession(o.dir, session, env); return { handle, socket, session, config }; }
    await Bun.sleep(100);
  }
  await stopServer(handle);
  throw new Error(`herdr: the server never answered on ${socket} (log ${log})`);
}

// herdr's own folder for a named session, as herdr 0.9.5 makes it: <XDG_CONFIG_HOME, else HOME/.config>/herdr/sessions/<name>.
// `herdr --session <name>` (and so `herdr --remote <host> --session <name>`) looks for the server's sockets there.
export function herdrSessionDir(session: string, env: Record<string, string | undefined> = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(env.HOME ?? "", ".config"), "herdr", "sessions", session);
}

// Point herdr's own session folder at the sockets of the server in `dir` (U33). The server listens on HERDR_SOCKET_PATH
// in `dir`, so without these links `herdr --session <session>` finds no server there and starts a second one, which
// restores the squad's layout from the shared session.json into new shells. A link is replaced when it points
// elsewhere or when nothing answers on the file in its place; a socket another server answers on is left alone.
// Best effort: a failure here never stops the server or a create.
export async function linkHerdrSession(dir: string, session: string, env: Record<string, string | undefined> = process.env): Promise<void> {
  try {
    const sdir = herdrSessionDir(session, env);
    for (const name of ["herdr.sock", "herdr-client.sock"]) {
      const target = join(dir, name), link = join(sdir, name);
      if (!existsSync(target)) continue;   // no socket: nothing is made, not even the folder
      mkdirSync(sdir, { recursive: true });
      let st: ReturnType<typeof lstatSync> | null = null;
      try { st = lstatSync(link); } catch { /* none yet */ }
      if (st?.isSymbolicLink() && readlinkSync(link) === target) continue;
      if (st && !st.isSymbolicLink() && !(await herdrAbsent(link))) continue;
      if (st) unlinkSync(link);
      symlinkSync(target, link);
    }
  } catch { /* best effort */ }
}

// herdr rebuilds the last layout when it starts, as new shells without our tokens: nothing lists them, so
// nothing would close them. Close each such pane (its tab; only the pane where one of ours shares the tab),
// then any workspace left with no pane. For a server just started only: on a running one an untokened pane
// can be a create still writing its tokens. A failure goes to the server's log and fails nothing.
export async function clearRestored(sock: string, dir: string): Promise<void> {
  const note = (what: string, e: unknown): void => {
    try { appendFileSync(join(dir, "server.log"), `ds: clearing restored shells: ${what}: ${e instanceof Error ? e.message : String(e)}\n`); }
    catch { /* nowhere to say it */ }
  };
  const ask = async (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const r = await rpc(sock, method, params);
    if (r.error) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.result ?? {};
  };
  const panes = async (): Promise<Pane[]> => ((await ask("pane.list")).panes ?? []) as Pane[];
  try {
    const all = await panes();
    const ours = new Set(all.filter((p) => p.tokens?.ds_id).map((p) => p.tab_id));
    const closed = new Set<string>();
    for (const p of all) {
      if (p.tokens?.ds_id || closed.has(p.tab_id)) continue;
      const shared = ours.has(p.tab_id);
      if (!shared) closed.add(p.tab_id);
      await (shared ? ask("pane.close", { pane_id: p.pane_id }) : ask("tab.close", { tab_id: p.tab_id })).catch((e) => note(p.pane_id, e));
    }
    const used = new Set((await panes()).map((p) => p.workspace_id));
    for (const w of ((await ask("workspace.list")).workspaces ?? []) as Space[]) {
      if (!used.has(w.workspace_id)) await ask("workspace.close", { workspace_id: w.workspace_id }).catch((e) => note(w.workspace_id, e));
    }
  } catch (e) { note("listing", e); }
}

// The user's login shell as the system has it, else $SHELL unless that is /bin/sh, else undefined (herdr's
// own choice). The server inherits the loop's environment, and under cron its SHELL is /bin/sh, which would
// start every pane without the user's profile. A shell that only refuses a login does not count.
export function loginShell(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
  run: (argv: string[]) => string = (argv) => Bun.spawnSync(argv, { timeout: 5000, stderr: "ignore" }).stdout.toString(),
): string | undefined {
  let found = "";
  try {
    const user = run(["id", "-un"]).trim();   // userInfo() reads $USER, which cron may not set
    found = platform === "darwin"
      ? /^UserShell:\s*(.+)$/m.exec(run(["dscl", ".", "-read", `/Users/${user}`, "UserShell"]))?.[1]?.trim() ?? ""
      : run(["getent", "passwd", user]).split("\n")[0].split(":")[6]?.trim() ?? "";
  } catch { /* no lookup tool: $SHELL */ }
  if (found.startsWith("/") && !/\/(nologin|false)$/.test(found)) return found;
  return env.SHELL && env.SHELL !== "/bin/sh" ? env.SHELL : undefined;
}

// ---- the loop's backend for a project (U16c) -------------------------------------------------------

// `ensureServer` starts the server when none answers (null: one already did); `server` is the last one
// this client started.
export type ProjectHerdr = Backend & { dir: string; socket: string; ensureServer(): Promise<HerdrServer | null>; server(): HerdrServer | null };

// A project's server name: its unit is ds-<this>.
const serverName = (project: string): string => `herdr-${project.replace(/[^A-Za-z0-9_.-]/g, "-")}`;

// Where a project's herdr server lives: its folder and socket (a short folder under the runtime dir when the socket
// path would pass 100 bytes) and its session name, as startHerdr makes it. `ds up`'s attach line uses it too.
export function herdrPlace(stateRoot: string, project: string): { dir: string; socket: string; session: string } {
  let dir = join(stateRoot, project, "loop", "herdr");
  if (Buffer.byteLength(join(dir, "herdr.sock")) > 100)
    dir = join(process.env.XDG_RUNTIME_DIR || tmpdir(), `ds-herdr-${createHash("sha256").update(dir).digest("hex").slice(0, 12)}`);
  return { dir, socket: join(dir, "herdr.sock"), session: `ds-herdr-${project.replace(/[^A-Za-z0-9_-]/g, "-")}` };
}

// The project's herdr backend, as the loop makes it (bin/loop/squad/contracts.ts): its server is the unit
// ds-herdr-<project>, its files (config.toml, herdr.sock, server.log) in <stateRoot>/<project>/loop/herdr/,
// or in a short folder under the runtime dir when that socket path would pass 100 bytes. The server is
// started on a terminal.create only, never by a read: with no server (herdrAbsent) a list is empty, a close closes
// nothing and any other op on a terminal is not_found. A server a previous loop process started is
// used as it is. A server this client starts runs the user's login shell (loginShell) and has the restored
// shells cleared (clearRestored). The binary is `bin`, else herdrBin(); `home`, `shell`, `lookupShell` and
// `maxRuntimeS` are for tests.
export function projectHerdr(project: string, o: { stateRoot: string; bin?: string; home?: string; shell?: string; lookupShell?: () => string | undefined; timeoutMs?: number; maxRuntimeS?: number }): ProjectHerdr {
  const { dir, socket, session } = herdrPlace(o.stateRoot, project);
  const fresh = () => herdrBackend(socket, { timeoutMs: o.timeoutMs });   // checks the server's protocol again
  let inner = fresh();
  let starting: Promise<HerdrServer | null> | null = null, last: HerdrServer | null = null;
  const linkEnv = o.home ? { HOME: o.home } : process.env;
  // A server a previous loop started (before an update) gets its session links now, not only on the next create.
  if (existsSync(socket)) void linkHerdrSession(dir, session, linkEnv);

  async function startIt(): Promise<HerdrServer | null> {
    if (!(await herdrAbsent(socket))) {   // one listens (a slow one too): the create goes to it
      await linkHerdrSession(dir, session, linkEnv);
      return null;
    }
    const bin = o.bin ?? herdrBin();
    if (!bin) throw new Error(`herdr: no herdr binary (DS_HERDR_BIN, the pinned ${HERDR_VERSION} install in ${herdrPinnedDir()} or herdr on PATH); install it with: bun bin/backend/herdr.ts install`);
    const shell = o.shell ?? (o.lookupShell ?? loginShell)();
    const s = await startHerdr({ bin, dir, name: serverName(project), home: o.home, shell, maxRuntimeS: o.maxRuntimeS, link: true });
    await clearRestored(s.socket, dir);
    inner = fresh();
    return (last = s);
  }
  // One start at a time: two creates racing on a dead socket start one server.
  const ensureServer = (): Promise<HerdrServer | null> => (starting ??= startIt().finally(() => { starting = null; }));

  return {
    dir, socket, ensureServer, server: () => last,
    async call<O extends Op>(op: O, req: Request<O>): Promise<Answer<O>> {
      if (op === "terminal.create") {
        try { await ensureServer(); } catch (e) { return fail("failed", e instanceof Error ? e.message : String(e)) as Answer<O>; }
        return inner.call(op, req);
      }
      const a = await inner.call(op, req);
      // Only a server that is not there reads as no terminals; a slow or failing one stays failed, so the
      // observer writes nothing rather than marking every member gone.
      if (a.ok || a.error.code !== "failed" || !(await herdrAbsent(socket))) return a;
      inner = fresh();
      if (op === "terminal.list") return okAnswer("terminal.list", { terminals: [] }) as Answer<O>;
      if (op === "terminal.observe") return okAnswer("terminal.observe", { terminals: [] }) as Answer<O>;
      if (op === "terminal.close") return okAnswer("terminal.close", { closed: false }) as Answer<O>;
      if (op === "backend.info") return a;
      return fail("not_found", `no herdr server on ${socket}`) as Answer<O>;
    },
  };
}

// Fetch the pinned herdr release binary into `dir` (sha256 checked), or say why not. DS_HERDR_BIN
// names a binary to use instead (its protocol is still checked on the first call); DS_HERDR_FETCH=0
// fetches nothing (a test then skips).
export async function fetchHerdr(dir: string, timeoutMs = 120_000): Promise<{ bin: string } | { skip: string }> {
  const given = process.env.DS_HERDR_BIN;
  if (given) return existsSync(given) ? { bin: given } : { skip: `DS_HERDR_BIN=${given} does not exist` };
  if (process.env.DS_HERDR_FETCH === "0") return { skip: "DS_HERDR_FETCH=0" };
  return downloadHerdr(dir, timeoutMs);
}

// Download the pinned release binary into `dir` as `herdr` (sha256 checked; a failed check writes nothing).
export async function downloadHerdr(dir: string, timeoutMs = 120_000): Promise<{ bin: string } | { skip: string }> {
  const a = ASSETS[`${process.platform}-${process.arch}`];
  if (!a) return { skip: `no pinned herdr ${HERDR_VERSION} binary for ${process.platform}-${process.arch}` };
  let bytes: Uint8Array;
  try {
    const r = await fetch(`${RELEASE}/${a.asset}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { skip: `fetching herdr ${HERDR_VERSION}: HTTP ${r.status}` };
    bytes = new Uint8Array(await r.arrayBuffer());
  } catch (e) { return { skip: `fetching herdr ${HERDR_VERSION}: ${e instanceof Error ? e.message : String(e)}` }; }
  const sum = createHash("sha256").update(bytes).digest("hex");
  if (sum !== a.sha256) return { skip: `herdr ${HERDR_VERSION} download has sha256 ${sum}, expected ${a.sha256}` };
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, "herdr"), part = `${bin}.part`;
  writeFileSync(part, bytes);
  chmodSync(part, 0o755);
  renameSync(part, bin);
  return { bin };
}

if (import.meta.main) {
  const [cmd, bin, dir, name, home] = process.argv.slice(2);
  if (cmd === "caller" && bin && dir && name) {
    const s = await startHerdr({ bin, dir, name, home, shell: "/bin/bash", maxRuntimeS: Number(process.env.DS_HERDR_MAX_RUNTIME_S) || undefined });
    const a = await herdrBackend(s.socket).call("terminal.create", { cwd: dir, env: { DS_GEN: "survivor" }, label: "survivor", group: "survive" });
    if (!a.ok) { console.error(`caller: ${a.error.message}`); process.exit(1); }
    console.log(`ready ${s.handle.pid} ${s.handle.via} ${a.terminal.id}`);
    setInterval(() => {}, 1 << 30); // stay up until killed
  } else if (cmd === "install") {
    const into = herdrPinnedDir(), have = join(into, "herdr");
    if (existsSync(have)) { console.log(`herdr ${HERDR_VERSION} is installed: ${have}`); process.exit(0); }
    const r = await downloadHerdr(into);
    if ("skip" in r) { console.error(`install: ${r.skip}`); process.exit(1); }
    console.log(`herdr ${HERDR_VERSION} installed: ${r.bin}`);
  } else if (cmd === "states" && bin && dir) {
    // The trial's sampler (docs/backends/trial-herdr.md): what herdr says each of a project's terminals is
    // doing, read only (no server is started).
    const [stateRoot, project] = [bin, dir];
    const b = projectHerdr(project, { stateRoot });
    const l = await b.call("terminal.list", {});
    if (!l.ok) { console.error(`states: ${l.error.message}`); process.exit(1); }
    for (const t of l.terminals) {
      const st = await b.call("agent.state", { id: t.id });
      console.log([new Date().toISOString(), t.id, `${t.group ?? "-"}/${t.label}`, t.gen ?? "-", st.ok ? st.state : `error ${st.error.code}`].join("\t"));
    }
  } else {
    console.error("usage: herdr.ts caller <bin> <dir> <name> [home] | herdr.ts install | herdr.ts states <state root> <project>");
    process.exit(2);
  }
}
