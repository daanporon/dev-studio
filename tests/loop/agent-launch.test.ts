// agent-launch.test.ts — orca-backend-alternatives U29: one launch line per agent, for Orca and every contract
// backend (bin/loop/drivers/agent-launch.ts, drivers/contract.ts, bin/backend/launch-lines.ts). Orca's line for
// Codex is compared with the text the adapter typed before U29; the contract driver starts a Codex and a Muse
// through a fake contract seat, which records the line it would type.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentLine, needsTrust, trustFolder } from "../../bin/loop/drivers/agent-launch.ts";
import { agentLogin, contract } from "../../bin/loop/drivers/contract.ts";
import { findKind } from "../../bin/lib/account-kinds/index.ts";
import { open } from "../../bin/loop/core/store.ts";
import type { ContractSeat, Member, Seat, StartMeta } from "../../bin/loop/drivers/types.ts";
import { onTestEnd, tempRoot } from "./temp-roots.ts";

const codex = findKind("codex")!, muse = findKind("muse")!;

describe("Orca's line (bin/backend/orca.ts agentTab) is the text it typed before U29", () => {
  // The adapter's line before U29: `env <VAR>=<dir> <command…>`, each word through bash's printf %q.
  test("codex on a ds account, with and without an effort", () => {
    expect(agentLine({ kind: codex, folder: "/st/codex-work", model: "gpt-x", effort: "high", utf8: true }))
      .toBe("env CODEX_HOME=/st/codex-work codex -c disable_paste_burst=true --dangerously-bypass-approvals-and-sandbox --model gpt-x -c model_reasoning_effort=high");
    expect(agentLine({ kind: codex, folder: "/st/codex-work", model: "gpt-x", effort: "", utf8: true }))
      .toBe("env CODEX_HOME=/st/codex-work codex -c disable_paste_burst=true --dangerously-bypass-approvals-and-sandbox --model gpt-x");
  });
  test("a folder with a space or a non-ASCII name is quoted as before, in either locale", () => {
    expect(agentLine({ kind: codex, folder: "/st/my codex", model: "gpt-6-sol", effort: "", utf8: true }))
      .toBe("env CODEX_HOME=/st/my\\ codex codex -c disable_paste_burst=true --dangerously-bypass-approvals-and-sandbox --model gpt-6-sol");
    expect(agentLine({ kind: codex, folder: "/st/é", model: "gpt-6-sol", effort: "", utf8: false }))
      .toStartWith("env CODEX_HOME=$'/st/\\303\\251' codex ");
  });
  test("muse has no folder variable: only its own login, no account folder", () => {
    expect(agentLine({ kind: muse, folder: null, model: "muse-spark-1.3", effort: "high", utf8: true }))
      .toBe("env muse --trust-workspace --yolo --model muse-spark-1.3 --reasoning-effort high");
    expect(() => agentLine({ kind: muse, folder: "/st/muse-b", model: "muse-spark-1.3", effort: "", utf8: true })).toThrow("no folder variable");
    expect(() => agentLine({ kind: { agent: "gemini", envVar: null }, folder: null, model: "x", effort: "", utf8: true })).toThrow("no launch command");
  });
});

describe("a contract backend's line", () => {
  test("exec, the login folder, the identity, the path gates, the flags and the brief last", () => {
    expect(agentLine({ kind: codex, folder: "/st/codex-work", model: "gpt-x", effort: "high", gates: "/ds/bin/hooks/path-gates",
      identity: { member: "7", wt: "local::/w/a", gen: "g-1" }, args: ["do the unit"], utf8: true, exec: true }))
      .toBe("exec env CODEX_HOME=/st/codex-work DS_MEMBER=7 DS_WT=local::/w/a DS_GEN=g-1 PATH=/ds/bin/hooks/path-gates:\"$PATH\" "
        + "codex -c disable_paste_burst=true --dangerously-bypass-approvals-and-sandbox --model gpt-x -c model_reasoning_effort=high do\\ the\\ unit");
    expect(agentLine({ kind: muse, folder: null, model: "muse-spark-1.3", effort: "-", gates: "/g", args: ["go"], utf8: true, exec: true }))
      .toBe("exec env PATH=/g:\"$PATH\" muse --trust-workspace --yolo --model muse-spark-1.3 go");
  });
  test("a pick that names no model or effort (`-`) leaves the flag out", () => {
    expect(agentLine({ kind: codex, folder: null, model: "-", effort: "-", utf8: true, exec: true }))
      .toBe("exec env codex -c disable_paste_burst=true --dangerously-bypass-approvals-and-sandbox");
  });
});

describe("the trust step", () => {
  test("codex: the worktree trusted once in config.toml; muse needs none", () => {
    const d = tempRoot("agent-launch-trust-");
    writeFileSync(join(d, "config.toml"), "model = \"gpt-x\"");
    expect(needsTrust("codex")).toBe(true);
    expect(trustFolder("codex", d, "/w/a")).toBe(true);
    expect(trustFolder("codex", d, "/w/a")).toBe(true);
    expect(readFileSync(join(d, "config.toml"), "utf8")).toBe("model = \"gpt-x\"\n\n[projects.\"/w/a\"]\ntrust_level = \"trusted\"\n");
    expect(needsTrust("muse")).toBe(false);
    expect(trustFolder("muse", d, "/w/a")).toBe(true);
    expect(trustFolder("codex", join(d, "missing"), "/w/a")).toBe(false);
  });
});

// The contract driver through a fake seat: each start's request and meta, as the backend gets them.
describe("the contract driver starts a Codex and a Muse (tmux, herdr, orca-lite)", () => {
  let root = "", home = "", saved: Record<string, string | undefined> = {};
  const KEYS = ["DS_STATE_ROOT", "HOME", "CODEX_HOME", "XDG_CONFIG_HOME"];
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    root = tempRoot("agent-launch-state-"); home = tempRoot("agent-launch-home-");
    process.env.DS_STATE_ROOT = root; process.env.HOME = home;
    delete process.env.CODEX_HOME; delete process.env.XDG_CONFIG_HOME;
    mkdirSync(join(home, ".codex"));
    const s = open(root); onTestEnd(() => s.close());
    mkdirSync(join(root, "codex-work"));
    s.db.run("INSERT INTO accounts (agent, account, label, source, config_dir, is_default, observed_at) VALUES ('codex', 'work', 'Work', 'ds', ?, 0, 0)", [join(root, "codex-work")]);
  });
  afterEach(() => { for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });

  function seat(backend: string, host?: string) {
    const starts: { req: Record<string, unknown>; meta: StartMeta }[] = [];
    const c = {
      backend, provider: "git", caps: { parents: backend === "herdr" ? "groups" : "none" }, ...(host ? { host } : {}),
      start: async (req: Record<string, unknown>, meta: StartMeta) => { starts.push({ req, meta }); return { ok: true, terminal: { id: "t1" } }; },
      close: async () => ({ ok: true }),
      ask: async () => ({ ok: true, terminals: [] }),
      worktree: async () => ({ ok: true, path: wtPath }),
      settings: () => ["--settings", "{}"],
    } as unknown as ContractSeat;
    const s: Seat = { squad: { project: "p", topic: "t", repo: null, lead_wt: null } as Seat["squad"], call: async () => ({ code: 1, out: "", err: "" }),
      send: async () => ({ code: 1, out: "", err: "" }), contract: c };
    return { driver: contract.make(s), starts };
  }
  let wtPath = "";
  const member = (agent: string, account: string | null, wt: string | null = null): Member =>
    ({ id: 1, project: "p", squad: "t", wt, role: "builder", suffix: "", agent, model: null, effort: "high", account });

  for (const backend of ["tmux", "herdr", "orca-lite"]) {
    test(`${backend}: codex on a ds account and on its own login, muse on its own; each records its agent and line`, async () => {
      wtPath = tempRoot("agent-launch-wt-");
      const { driver, starts } = seat(backend);
      expect(await driver.start(member("codex", "work"), "gpt-x", "work", "brief")).toEqual({ ok: true, wt: `local::${wtPath}` });
      expect(starts[0].meta).toMatchObject({ launch: "fresh", agent: "codex", model: "gpt-x", effort: "high", account: "work" });
      expect(starts[0].meta.line).toStartWith(`exec env CODEX_HOME=${join(root, "codex-work")} PATH=`);
      expect(starts[0].meta.line).toContain("codex -c disable_paste_burst=true --dangerously-bypass-approvals-and-sandbox --model gpt-x -c model_reasoning_effort=high brief\\ Read\\ ");
      expect(readFileSync(join(root, "codex-work", "config.toml"), "utf8")).toContain(`[projects."${wtPath}"]`);
      expect(await driver.start(member("codex", null), "gpt-x", null, "brief")).toMatchObject({ ok: true });
      expect(starts[1].meta.line).not.toContain("CODEX_HOME=");
      expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toContain(`[projects."${wtPath}"]`);
      expect(await driver.start(member("muse", "default"), "muse-spark-1.3", "default", "brief")).toMatchObject({ ok: true });
      expect(starts[2].meta).toMatchObject({ agent: "muse", model: "muse-spark-1.3" });
      expect(starts[2].meta.line).toMatch(/^exec env PATH=\S+ muse --trust-workspace --yolo --model muse-spark-1\.3 --reasoning-effort high brief\\ Read\\ /);
      expect(starts[2].req).not.toHaveProperty("env");
      if (backend === "herdr") expect(starts[2].req).toMatchObject({ group: "t" });
    });
  }

  test("refused with a reason, nothing started: muse on another account, a codex account with no folder, an agent with no line", async () => {
    wtPath = tempRoot("agent-launch-wt-");
    const { driver, starts } = seat("tmux");
    expect(await driver.start(member("muse", "other"), "muse-spark-1.3", "other", "b"))
      .toEqual({ ok: false, error: "muse has no folder variable, so only its own login can be launched, not account other" });
    expect(await driver.start(member("codex", "gone"), "gpt-x", "gone", "b")).toMatchObject({ ok: false, error: expect.stringContaining("no codex home for account gone") });
    expect(await driver.start(member("gemini", null), "pro", null, "b")).toEqual({ ok: false, error: "agent gemini has no launch line" });
    expect(starts).toEqual([]);
  });

  test("a restart of a Codex or Muse starts fresh: the driver refuses to resume it", async () => {
    wtPath = tempRoot("agent-launch-wt-");
    const { driver, starts } = seat("tmux");
    for (const agent of ["codex", "muse"])
      expect(await driver.resume({ ...member(agent, null, `local::${wtPath}`), model: "m" })).toEqual({ ok: false, error: `${agent} restarts start fresh from the squad state` });
    expect(starts).toEqual([]);
  });

  test("on a side host: muse on that host's own login; codex refused, its trust step runs on this host only", async () => {
    const { driver, starts } = seat("tmux", "far");
    const m = (agent: string, acct: string | null) => member(agent, acct, "far::/w/side");
    expect(await driver.start(m("muse", null), "muse-spark-1.3", null, "b")).toEqual({ ok: true, wt: "far::/w/side" });
    expect(starts[0].meta.line).toContain(" muse --trust-workspace --yolo --model muse-spark-1.3");
    expect(await driver.start(m("codex", null), "gpt-x", null, "b"))
      .toEqual({ ok: false, error: "agent codex cannot start on host far: its folder-trust step runs on this host only" });
    expect(agentLogin("muse", "other", "far")).toEqual({ error: "account other of muse cannot start on host far: only muse's own login there" });
    expect(starts).toHaveLength(1);
  });
});
