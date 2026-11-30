// agent-accounts-darwin.test.ts — the agent walk on macOS (U31): agentAccounts reads its process table from the
// U27 reader (one `ps -ax`, the batched `lsof`, one batched `ps -E` for this uid's agents) and prints the same
// main and sub lines as on Linux; a reader that cannot answer makes the verb print nothing and exit 1.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentAccounts, AgentWalkUnknown, claudeFlags, VERBS, type Ctx } from "../../bin/backend/orca.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { useDarwin } from "../../bin/loop/io/proc.ts";
import { DarwinProc, type Runner } from "../../bin/loop/io/proc-darwin.ts";

const ROOT = "agent-walk-darwin";
const BOOT = Math.floor(new Date(2026, 10, 30, 8, 0, 0).getTime() / 1000);   // Mon Nov 30 08:00:00 2026, local
const ME = process.getuid!(), OTHER = ME + 1;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => useDarwin(ROOT, null));
afterAll(() => { for (const s of stores) s.close(); for (const d of temps) rmSync(d, { recursive: true, force: true }); });

// A BSD ps line: the fixed columns, then UCOMM padded to its 16 characters, then ARGS.
const HEAD = "  PID  PPID  PGID  RUID STAT    RSS      TIME STARTED                  UCOMM            ARGS";
type P = { pid: number; ppid: number; uid?: number; rss?: number; at?: string; comm: string; args: string; cwd?: string; env?: string };
const row = (p: P) => `${String(p.pid).padStart(5)} ${String(p.ppid).padStart(5)} ${String(p.pid).padStart(5)} ${String(p.uid ?? ME).padStart(5)} ${"S".padEnd(4)} ${String(p.rss ?? 1024).padStart(6)} ${"0:01.00".padStart(9)} ${(p.at ?? "Mon Nov 30 09:00:00 2026").padEnd(24)} ${p.comm.padEnd(16)} ${p.args}`;

const SIDE = "/Users/me/side logins/s1";   // a listed side login, with a space in its path
const ENV = "PATH=/usr/bin:/bin HOME=/Users/me";
const TABLE: P[] = [
  { pid: 1, ppid: 0, uid: 0, comm: "launchd", args: "/sbin/launchd" },
  // Builder b1 on the system login: a native claude runs its versioned binary, so ucomm is the version.
  { pid: 200, ppid: 1, comm: "zsh", args: "-zsh", cwd: "/Users/me/wt/b1" },
  { pid: 201, ppid: 200, rss: 524288, at: "Mon Nov 30 09:17:05 2026", comm: "2.1.30", args: `claude --model opus --settings {"hooks": {"Stop": [{"command": "bash /x/gate.sh -p"}]}} --effort high read the brief, then mkdir -p out`, cwd: "/Users/me/wt/b1", env: ENV },
  { pid: 202, ppid: 201, comm: "claude", args: "claude -p --model haiku summarise", cwd: "/Users/me/wt/b1", env: ENV },
  { pid: 203, ppid: 201, comm: "claude", args: "claude --model sonnet", cwd: "/Users/me/wt/b1", env: ENV },
  // Builder b2 on the side login, with a codex exec under it (a sub line).
  { pid: 300, ppid: 1, comm: "zsh", args: "-zsh", cwd: "/Users/me/wt/b2" },
  { pid: 301, ppid: 300, rss: 2048, at: "Mon Nov 30 09:30:00 2026", comm: "claude", args: "/opt/homebrew/bin/claude --model sonnet", cwd: "/Users/me/wt/b2", env: `${ENV} CLAUDE_CONFIG_DIR=${SIDE}/` },
  { pid: 302, ppid: 301, comm: "codex", args: "codex exec --model gpt-5 review", cwd: "/Users/me/wt/b2", env: ENV },
  // A codex Orca launched with its own home: the default login.
  { pid: 400, ppid: 1, rss: 4096, at: "Mon Nov 30 10:00:00 2026", comm: "codex", args: "codex --model gpt-5", cwd: "/Users/me/wt/c", env: `${ENV} CODEX_HOME=/Users/me/orca-codex ORCA_CODEX_HOME=/Users/me/orca-codex` },
  // Another user's agents: no environment to read, so the claude is skipped and the codex is its default login.
  { pid: 500, ppid: 1, uid: OTHER, comm: "claude", args: "claude", cwd: "/Users/other/wt", env: ENV },
  { pid: 501, ppid: 1, uid: OTHER, rss: 100, at: "Mon Nov 30 11:00:00 2026", comm: "codex", args: "codex", cwd: "/Users/other/cx", env: ENV },
  // Not agents.
  { pid: 600, ppid: 1, comm: "node", args: "node /Users/me/wt/b1/server.js", cwd: "/Users/me/wt/b1" },
];
const byPid = new Map(TABLE.map((p) => [p.pid, p]));
const pidsOf = (cmd: string[]) => cmd[cmd.indexOf("-p") + 1].split(",").map(Number);
const pidLine = (pid: number, text: string) => `${String(pid).padStart(5)} ${text}`;

type Fail = "ps" | "lsof" | "ps-E" | "sysctl";
function runner(fail: Fail[] = []): { run: Runner; calls: string[][] } {
  const calls: string[][] = [];
  const run: Runner = (cmd) => {
    calls.push(cmd);
    const env = cmd.includes("-E");
    const key: Fail = cmd[0] === "ps" && env ? "ps-E" : (cmd[0] as Fail);
    if (fail.includes(key)) return { code: null, out: "" };
    if (cmd[0] === "sysctl") return { code: 0, out: `{ sec = ${BOOT}, usec = 0 } Mon Nov 30 08:00:00 2026\n` };
    if (cmd[0] === "lsof") return { code: 1, out: TABLE.filter((p) => p.cwd).flatMap((p) => [`p${p.pid}`, "fcwd", "tDIR", `n${p.cwd}`]).join("\n") + "\n" };
    if (cmd[0] === "ps" && cmd.includes("-ax")) return { code: 0, out: [HEAD, ...TABLE.map(row)].join("\n") + "\n" };
    if (cmd[0] === "ps") {
      // ps -E shows the environment of this user's processes only.
      const lines = pidsOf(cmd).flatMap((pid) => {
        const p = byPid.get(pid);
        if (!p) return [];
        return [pidLine(pid, env && p.env && (p.uid ?? ME) === ME ? `${p.args} ${p.env}` : p.args)];
      });
      return { code: 0, out: lines.join("\n") + "\n" };
    }
    return { code: 127, out: "" };
  };
  return { run, calls };
}

function rig(fail: Fail[] = []) {
  const d = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "zzaw-"));
  temps.push(d);
  const home = join(d, "home"), state = join(d, "state");
  mkdirSync(join(home, ".claude"), { recursive: true });
  const s = open(state);
  stores.push(s);
  s.db.run("INSERT INTO accounts (agent, account, label, config_dir, source, login_id, orca_listed, observed_at) VALUES ('claude', 'side1', 'side@example.com', ?, 'ds', 'uuid-side', 0, 1)", [SIDE]);
  const r = runner(fail);
  useDarwin(ROOT, new DarwinProc({ run: r.run }));
  const env = { HOME: home, DS_STATE_ROOT: state, DS_ORCA_DATA: join(d, "orca"), DS_CLAUDE_HOME: join(home, ".claude"), DS_PROC: ROOT } as Record<string, string>;
  return { env, calls: r.calls };
}
const epoch = (s: string) => {
  const [, , mon, day, hms, year] = /^(\w+) (\w+) (\d+) ([\d:]+) (\d+)$/.exec(s)!;
  const [h, m, sec] = hms.split(":").map(Number);
  return Math.floor(new Date(Number(year), ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(mon), Number(day), h, m, sec).getTime() / 1000);
};
async function verb(env: Record<string, string>): Promise<{ code: number; out: string; err: string }> {
  let out = "", err = "";
  const sink = (b: string | Uint8Array) => typeof b === "string" ? b : Buffer.from(b).toString("latin1");
  const ctx: Ctx = { env, out: (b) => { out += sink(b); }, err: (b) => { err += sink(b); }, stdin: "ignore" };
  const code = await VERBS["agent-accounts"](ctx, []);
  return { code, out, err };
}

describe("agent-accounts on macOS (U31)", () => {
  test("main and sub lines from one ps scan, lsof's cwd and this uid's environment", () => {
    const r = rig();
    expect(agentAccounts(r.env).split("\n").filter(Boolean)).toEqual([
      // A versioned claude (ucomm "2.1.30", argv[0] claude) on the system login; the -p words in its --settings
      // JSON and its brief are not its flags.
      `/Users/me/wt/b1\tmain\tclaude\topus\tsystem\thigh\t201\t${epoch("Mon Nov 30 09:17:05 2026")}\t524288`,
      "/Users/me/wt/b1\tsub\tclaude\thaiku\tsystem",            // claude -p under it; the plain claude (203) is skipped
      `/Users/me/wt/b2\tmain\tclaude\tsonnet\tside1\t-\t301\t${epoch("Mon Nov 30 09:30:00 2026")}\t2048`,
      "/Users/me/wt/b2\tsub\tcodex\tgpt-5\tdefault",             // codex exec: always a sub line
      `/Users/me/wt/c\tmain\tcodex\tgpt-5\tdefault\t-\t400\t${epoch("Mon Nov 30 10:00:00 2026")}\t4096`,
      `/Users/other/cx\tmain\tcodex\t-\tdefault\t-\t501\t${epoch("Mon Nov 30 11:00:00 2026")}\t100`,
    ]);
  });

  test("ps -ax runs once per walk, and the environment comes in one batched ps -E for this uid's agents", () => {
    const r = rig();
    agentAccounts(r.env);
    const ps = r.calls.filter((c) => c[0] === "ps");
    expect(ps.filter((c) => c.includes("-ax"))).toHaveLength(1);
    const e = ps.filter((c) => c.includes("-E"));
    expect(e).toHaveLength(1);
    expect(pidsOf(e[0])).toEqual([201, 202, 203, 301, 302, 400]);
    expect(ps.filter((c) => !c.includes("-ax") && !c.includes("-E"))).toHaveLength(1);   // the argv prefix to cut
  });

  for (const f of ["ps", "lsof", "ps-E", "sysctl"] as Fail[]) {
    test(`a ${f} that does not answer: unknown, and the verb prints nothing and exits 1`, async () => {
      const r = rig([f]);
      expect(() => agentAccounts(r.env)).toThrow(AgentWalkUnknown);
      const v = await verb(r.env);
      expect(v).toMatchObject({ code: 1, out: "" });
      expect(v.err).toContain("agent-accounts:");
    });
  }

  test("the verb prints the lines and exits 0 when the reader answers", async () => {
    const v = await verb(rig().env);
    expect(v.code).toBe(0);
    expect(v.out.split("\n").filter((l) => l.includes("\tmain\t"))).toHaveLength(4);
  });
});

describe("claudeFlags: a macOS claude's word-split argv, cut before the brief (U31)", () => {
  test("flags and their values stay; a --settings JSON and the positional brief go", () => {
    expect(claudeFlags(["claude", "--model", "opus", "--settings", '{"a":', '"b', '-p"}', "--effort", "high", "mkdir", "-p", "x"]))
      .toEqual(["claude", "--model", "opus", "--settings", "--effort", "high"]);
    expect(claudeFlags(["claude", "-p", "--model", "haiku", "summarise", "this"])).toEqual(["claude", "-p", "--model", "haiku"]);
    expect(claudeFlags(["claude", "--model=sonnet", "--dangerously-skip-permissions", "go", "-p"])).toEqual(["claude", "--model=sonnet", "--dangerously-skip-permissions"]);
  });
});
