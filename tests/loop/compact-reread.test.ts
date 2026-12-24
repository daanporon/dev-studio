// After a compaction a role re-reads its instructions: the SessionStart hook clears the worktree's seen record and
// says so, and the loop's own wake:compact episode does the same for an agent with no hook (a wake:clear does not).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instructionsSeen } from "../../bin/commands/watch-ts.ts";
import { rereadLine } from "../../bin/commands/compact-reread-hook-ts.ts";
import { compactedNote } from "../../bin/commands/watch-ts.ts";
import { readNote } from "../../bin/lib/read-note.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";

const base = mkdtempSync(join(tmpdir(), "ds-compact-"));
const state = join(base, "state"), wt = join(base, "wt"), sub = join(wt, "src", "deep");
const cwd0 = process.cwd();
const keep: Record<string, string | undefined> = {};
const ENV = ["DS_STATE_ROOT", "DS_MEMBER", "DS_INSTR_SEEN", "DS_INSTR_ROOT", "DS_INSTR_FILES", "PWD", "DS_LOOP_CHILD"];
let store: Store;
const at = (dir: string) => { process.env.PWD = dir; process.chdir(dir); };
const episode = (kind: string, started: number, subject = `repo::${wt}`, st = "sent") =>
  store.upsert("episodes", { project: "fx", subject, kind }, { state: st, started_at: started, observed_at: started, source: "test" });
const touchSeen = (secs: number) => {   // age the seen record
  const f = join(base, "seen", require("node:fs").readdirSync(join(base, "seen"))[0]);
  utimesSync(f, secs, secs);
};

beforeAll(() => {
  for (const k of ENV) { keep[k] = process.env[k]; delete process.env[k]; }
  mkdirSync(sub, { recursive: true });
  execFileSync("git", ["init", "-q", wt]);
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, ".loop-migrated"), "");
  store = open(state);
  writeFileSync(join(base, "role.md"), "v1\n");
  Object.assign(process.env, { DS_STATE_ROOT: state, DS_INSTR_SEEN: join(base, "seen"), DS_INSTR_FILES: join(base, "role.md") });
});
afterAll(() => {
  for (const k of ENV) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; }
  process.chdir(cwd0); store.close(); rmSync(base, { recursive: true, force: true });
});

describe("the compaction hook", () => {
  test("clears the seen record, from a subfolder too, and prints the re-read line", () => {
    at(sub);
    expect(instructionsSeen(state)).toBe("changed");
    expect(instructionsSeen(state)).toBe("unchanged");
    const hook = join(import.meta.dir, "..", "..", "bin", "hooks", "compact-reread-hook.sh");
    const out = execFileSync(hook, ["thinker-x"], { input: JSON.stringify({ hook_event_name: "SessionStart", source: "compact", cwd: wt }),
      env: { ...process.env, DS_STATE_ROOT: state, DS_INSTR_SEEN: join(base, "seen") }, encoding: "utf8" });
    expect(out).toContain("re-read ~/.dev-studio/AGENTS.md, ~/.dev-studio/roles/thinker.md");
    expect(instructionsSeen(state)).toBe("compacted");
    expect(instructionsSeen(state)).toBe("unchanged");
  });
  test("a watch tick that reports a compaction says how to read; another tick does not", () => {
    expect(compactedNote("compacted", state)).toContain(readNote("claude"));
    expect(compactedNote("changed", state)).toBe("");
  });
  test("that line is the one for the worktree's own agent", () => {
    at(sub);
    store.db.query("INSERT INTO members (project, squad, role, suffix, wt, agent, observed_at, updated_at) VALUES ('fx', 'demo', 'builder', 'u1', ?, 'codex', 1, 1)").run(`repo::${wt}`);
    expect(compactedNote("compacted", state)).toContain(readNote("codex"));
    store.db.query("DELETE FROM members").run();
  });
  test("the line names the Studio's file and a journal for the roles that keep one", () => {
    expect(rereadLine("studio")).toContain("studio/studio.md");
    expect(rereadLine("lead")).toContain("journal");
    expect(rereadLine("tester")).not.toContain("journal");
  });
});

describe("the wake:compact backstop", () => {
  test("a compaction newer than the seen record reads as compacted, once", () => {
    at(sub);
    instructionsSeen(state);
    touchSeen(1000);
    episode("wake:compact", 2000);
    expect(instructionsSeen(state)).toBe("compacted");
    expect(instructionsSeen(state)).toBe("unchanged");
  });
  test("a wake:clear, an unsent poke or an older compaction does not count", () => {
    at(sub);
    store.db.run("DELETE FROM episodes");
    instructionsSeen(state);
    touchSeen(1000);
    episode("wake:clear", 5000);
    expect(instructionsSeen(state)).toBe("unchanged");
    episode("wake:compact", 5000, `repo::${wt}`, "unsent");
    expect(instructionsSeen(state)).toBe("unchanged");
    episode("wake:compact", 500, `repo::${wt}`, "sent");
    expect(instructionsSeen(state)).toBe("unchanged");
    episode("wake:compact", 5000, "repo::/elsewhere");
    expect(instructionsSeen(state)).toBe("unchanged");
  });
  test("no loop.db means no backstop, not an error", () => {
    rmSync(join(state, ".loop-migrated"));
    at(sub);
    instructionsSeen(state);
    touchSeen(1000);
    expect(instructionsSeen(state)).toBe("unchanged");
  });
});
