// Every start, restart and after-compaction text says how to read the instruction files, per agent.
import { describe, expect, test } from "bun:test";
import claude, { resumeSpec } from "../../bin/loop/drivers/claude.ts";
import codex from "../../bin/loop/drivers/codex.ts";
import muse from "../../bin/loop/drivers/muse.ts";
import { contract } from "../../bin/loop/drivers/contract.ts";
import type { Seat, StartMeta } from "../../bin/loop/drivers/types.ts";
import { handoff } from "../../bin/loop/squad/handoff.ts";
import { roleSpec } from "../../bin/loop/reconcilers/requests.ts";
import { leadPrompt } from "../../bin/loop/fulfil/squad.ts";
import { rereadLine } from "../../bin/commands/compact-reread-hook-ts.ts";
import { roleBrief } from "../../bin/lib/lib.ts";
import { PARALLEL_NOTE, readNote } from "../../bin/lib/read-note.ts";

const member = { project: "fx", squad: "demo", role: "builder", suffix: "u1", model: "m", account: "a", wt: "local::/wt", effort: null } as never;
const count = (s: string, t: string) => s.split(t).length - 1;

// What the backend is handed: the prompt of a worker-start through the agent's own driver.
async function started(driver: typeof claude, prompt: string): Promise<string> {
  let sent = "";
  const seat = { squad: { run_id: "run_1" }, call: async (_op: string, args: string[]) => { sent = args[2]; return { code: 0, out: "", err: "" }; } } as unknown as Seat;
  await driver.make(seat).start(member, "m", null, prompt);
  return sent;
}

const texts: Record<string, string> = {
  "default worker": roleSpec("fx", "builder", "demo", "run_1", "/s.json"),
  "Lead": leadPrompt({ root: "/srv/state" } as never, { project: "fx", topic: "demo" }),
  "restart": handoff(member, { why: "model", model: "m" }).context,
  "account move": handoff(member, { why: "limit", model: "m", account: "b" }).context,
};

describe("the read instruction", () => {
  test("the Claude and Codex lines differ, and only Claude's names the Read tool", () => {
    expect(readNote("claude")).toContain("Read tool, `offset` 1 and `limit` 1000, not `cat`");
    expect(readNote("codex")).toContain("sed -n");
    expect(readNote("codex")).not.toContain("Read tool");
    expect(readNote("muse")).not.toContain("Read tool");
    expect(readNote(null)).toBe(readNote("claude"));
  });
  for (const [agent, driver] of [["claude", claude], ["codex", codex], ["muse", muse]] as const) {
    for (const [name, text] of Object.entries(texts)) {
      test(`${agent}: the ${name} start text carries it once`, async () => {
        const sent = await started(driver, text);
        expect(count(sent, readNote(agent))).toBe(1);
        expect(count(sent, PARALLEL_NOTE)).toBe(1);
        expect(await started(driver, sent)).toBe(sent); // a replayed start adds no second line
      });
    }
    test(`${agent}: the compacted text carries it`, () => {
      expect(rereadLine("lead", agent)).toContain(readNote(agent));
    });
  }
  // tmux, herdr and orca-lite start through the contract driver, not startVia.
  test("a contract backend's start carries it too", async () => {
    let meta: StartMeta | null = null;
    const seat = { squad: { project: "fx", topic: "demo", lead_wt: null }, contract: { backend: "tmux", host: null, caps: { parents: "none" },
      worktree: async () => ({ ok: true, path: import.meta.dir }), settings: () => [],
      start: async (_req: unknown, m: StartMeta) => { meta = m; return { ok: true }; } } } as unknown as Seat;
    const r = await contract.make(seat).start({ project: "fx", squad: "demo", role: "builder", suffix: "u1", wt: null, agent: "codex", effort: null } as never, "m", null, texts["default worker"]);
    expect(r).toMatchObject({ ok: true });
    expect(count(meta!.prompt, readNote("codex"))).toBe(1);
    expect(meta!.line).toContain("cut."); // the launch line carries the same text
  });
  test("a Claude restart that keeps the conversation, and the worktree's role brief", () => {
    expect(resumeSpec("lead", "run_1")).toContain(readNote("claude"));
    expect(roleBrief("builder")).toContain(readNote("claude"));
  });
});
