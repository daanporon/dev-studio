// The project rules files (state/<project>/rules/): start specs and reloads name them, the instruction
// fingerprint covers them, and a project without them sees no change.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instructionsSeen } from "../../bin/commands/watch-ts.ts";
import { reloadText } from "../../bin/loop/core/decide.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { babysitPrompt } from "../../bin/loop/reconcilers/phases.ts";
import { roleSpec } from "../../bin/loop/reconcilers/requests.ts";
import { studioReloadText } from "../../bin/loop/reconcilers/studio.ts";
import { handoff, withRoleNotes } from "../../bin/loop/squad/handoff.ts";
import { studioPrompt } from "../../bin/loop/squad/studio.ts";

const base = mkdtempSync(join(tmpdir(), "ds-rules-"));
const state = join(base, "state"), rules = join(state, "fx", "rules");
const shared = join(rules, "AGENTS.md"), own = join(rules, "builder.md");
const NOTE = "Your project's rules: they win over the repo's and dev-studio's defaults.";
const count = (s: string, t: string) => s.split(t).length - 1;
const member = (project: string, host: string | null = null) => ({ project, squad: "demo", role: "builder", suffix: "", model: "m", account: "a", host }) as never;
const keep: Record<string, string | undefined> = {};
const ENV = ["DS_STATE_ROOT", "DS_MEMBER", "DS_INSTR_SEEN", "DS_INSTR_ROOT", "DS_INSTR_FILES"];
let store: Store;

beforeAll(() => {
  for (const k of ENV) { keep[k] = process.env[k]; delete process.env[k]; }
  process.env.DS_STATE_ROOT = state;
  mkdirSync(rules, { recursive: true });
  writeFileSync(shared, "shared v1\n");
  writeFileSync(own, "builder v1\n");
  store = open(state);
});
afterAll(() => {
  store.close();
  for (const k of ENV) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; }
  rmSync(base, { recursive: true, force: true });
});

describe("start specs", () => {
  const spec = (project: string) => roleSpec(project, "builder", "demo", "run_1", "/s.json", "", "", false, state);
  test("name both files, once, also after the handoff", () => {
    const s = spec("fx");
    expect(s).toContain(`${NOTE} Read them before you start: \`${shared}\`, \`${own}\`.`);
    expect(count(handoff(member("fx"), { why: "start", prompt: s }).context, NOTE)).toBe(1);
  });
  test("every restart brief names them", () => {
    for (const why of ["start", "model"] as const) expect(handoff(member("fx"), { why, model: "x", run: "r" }).context).toContain(own);
    expect(handoff(member("fx"), { why: "limit", account: "b", run: "r" }).context).toContain(own);
  });
  test("another role gets the shared file only", () => {
    const s = roleSpec("fx", "thinker", "demo", "run_1", "/s.json", "", "", false, state);
    expect(s).toContain(shared);
    expect(s).not.toContain(own);
  });
  test("a project without the folder gets the same bytes", () => {
    expect(spec("bare")).toBe(roleSpec("bare", "builder", "demo", "run_1", "/s.json", "", "", false, join(base, "nowhere")));
    expect(spec("bare")).not.toContain(NOTE);
    expect(withRoleNotes("builder", "go", { project: "bare" })).toBe(withRoleNotes("builder", "go"));
  });
  test("a side host's worker is given none of main's files", () => {
    expect(roleSpec("fx", "builder", "demo", "run_1", "fx/demo", "", "", true, state)).not.toContain(NOTE);
    expect(handoff(member("fx", "box"), { why: "start", run: "r" }).context).not.toContain(NOTE);
  });
});

describe("the Studio's first message", () => {
  test("names the shared file, and without the folder is unchanged", () => {
    expect(studioPrompt("/r", "fx", "/repo", join(state, "fx"))).toContain(`${NOTE} Read them before you start: \`${shared}\`.`);
    expect(studioPrompt("/r", "bare", "/repo", join(state, "bare"))).toBe("You are the Studio for project 'bare'. Read /r/studio/studio.md and follow it. Your project repo is '/repo' and your state is " + join(state, "bare") + ".");
  });
});

describe("reload", () => {
  test("a role's reload line names its files", () => {
    const t = reloadText(store, { project: "fx", squad: "demo", role: "builder", suffix: "" });
    expect(t).toContain(`your project's rules (\`${shared}\`, \`${own}\`)`);
    expect(reloadText(store, { project: "bare", squad: "demo", role: "builder", suffix: "" })).not.toContain("project's rules");
  });
  test("a side host's reload line names none", () => {
    expect(reloadText(store, { project: "fx", squad: "demo", role: "builder", suffix: "", host: "box" })).not.toContain("project's rules");
  });
  test("the Studio's names the shared file", () => {
    expect(studioReloadText(store, "fx")).toContain(`your project's rules (\`${shared}\`)`);
    expect(studioReloadText(store, "bare")).not.toContain("project's rules");
  });
});

describe("fingerprint", () => {
  test("an edit to either file reads as changed", () => {
    const tree = join(base, "tree");
    mkdirSync(join(tree, "roles"), { recursive: true });
    writeFileSync(join(tree, "AGENTS.md"), "a\n");
    writeFileSync(join(tree, "roles", "builder.md"), "b\n");
    Object.assign(process.env, { DS_INSTR_ROOT: tree, DS_INSTR_SEEN: join(base, "seen"), DS_MEMBER: "fx/demo/builder" });
    expect(instructionsSeen(state)).toBe("changed");
    expect(instructionsSeen(state)).toBe("unchanged");
    for (const f of [shared, own]) {
      writeFileSync(f, "v2\n");
      expect(instructionsSeen(state)).toBe("changed");
      expect(instructionsSeen(state)).toBe("unchanged");
    }
  });
});

describe("babysitter prompt", () => {
  test("noted findings follow the rules on findings", () => {
    const p = babysitPrompt(store, { project: "fx", squad: "demo", slug: "u1", pr: 3, url: null, branch: "b", base: "main", wt: "w", run: "r" });
    expect(p).toContain("follow the project's and the repo's rules on findings");
    expect(p).toContain("conventions/project-rules.md");
    expect(p).toContain('where they allow deferring one, which is also the default, copy it into the PR body under "Review notes (not fixed)"');
    expect(handoff(member("fx"), { why: "phase", prompt: p }).context).toContain(own);
  });
});
