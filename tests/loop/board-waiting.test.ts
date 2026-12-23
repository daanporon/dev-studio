// A member that only waits: what the board calls it, first match wins (marks, Orca's own waiting, its turn, its job, its PR's checks).
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const WT = "local::/w/u1";
const roots: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const at = (ago: number) => new Date((NOW - ago) * 1000).toISOString();
const bash = (input: Record<string, unknown>, ago = 720) => JSON.stringify({ type: "assistant", timestamp: at(ago),
  message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { run_in_background: true, ...input } }] } });
const started = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "Command running in background with ID: b1" }] } });
const ended = JSON.stringify({ type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text: "done for now" }] } });
const job = (input: Record<string, unknown> = { command: "bun test", description: "the full test run" }) => [bash(input), started, ended];

type Case = { state?: string; lines?: string[]; checks?: boolean; gone?: boolean; unknown?: boolean; role?: string; dispatch?: string; startedAgo?: number; atPrompt?: boolean; red?: boolean };
function setup(c: Case) {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(tmpdir(), "waiting-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "waiting-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  const unit = { slug: "u1", status: "dispatched", builder_wt: WT, title: "t", ...(c.checks || c.red ? { pr: "7" } : {}) };
  const role = c.role ?? "builder";
  const doc = { topic: "one", members: [{ role, suffix: "u1", wt: WT }], units: [unit], waiting_on_you: [] };
  s.upsert("squads", { project: "p", topic: "one" }, { status: "running", doc, observed_at: NOW, updated_at: NOW });
  s.upsert("members", { id: 1 }, { project: "p", squad: "one", role, suffix: "u1", wt: WT, want: "running", doc: { role, suffix: "u1" }, status: "running", observed_at: NOW, updated_at: NOW });
  s.upsert("units", { project: "p", squad: "one", slug: "u1" }, { status: "dispatched", hold: 0, builder_wt: WT, doc: unit, tier: "standard", ord: 1, ...(c.checks || c.red ? { pr: "7" } : {}), observed_at: NOW, updated_at: NOW });
  if (!c.unknown) s.upsert("observed_workers", { project: "p", wt: WT }, { observed_at: NOW, state: c.state ?? "idle", ...(c.startedAgo === undefined ? {} : { started_at: NOW - c.startedAgo }), ...(c.gone ? { gone_at: NOW - 30 } : {}), ...(c.dispatch ? { dispatch: c.dispatch, dispatch_seen_at: NOW } : {}) });
  const path = join(root, "t.jsonl");
  if (c.lines) {
    writeFileSync(path, c.lines.join("\n") + "\n");
    s.upsert("observed_transcripts", { path }, { project: "p", wt: WT, mtime: NOW - 600, size: 1, observed_at: NOW });
    utimesSync(path, NOW - 600, NOW - 600);
  }
  if (c.checks) s.upsert("observed_prs", { project: "p", ref: "one/u1" }, { unit: "one/u1", pr: 7, state: "OPEN", reasons: JSON.stringify("checks-running"), doc: { file_at: NOW }, observed_at: NOW });
  if (c.red) s.upsert("observed_prs", { project: "p", ref: "one/u1" }, { unit: "one/u1", pr: 7, state: "OPEN", verdict: "blocked", reasons: JSON.stringify("checks-failed"), doc: { file_at: NOW }, observed_at: NOW });
  if (c.atPrompt) s.upsert("episodes", { project: "p", subject: "prompt:u1", kind: "at-prompt" }, { squad: "one", episode_key: `prompt|u1|${WT}`, started_at: NOW - 60, source: "loop", observed_at: NOW });
  return { root, s, path };
}
const read = (root: string) => (buildBoard("p", "", root) as any).squads[0].members[0];

const member = (c: Case) => read(setup(c).root);

test("its own job: kind, description and start", () => {
  expect(member({ lines: job() }).waiting).toEqual({ kind: "job", what: "the full test run", since: NOW - 720, pr: null });
});
test("a job with no description is still a job", () => {
  expect(member({ lines: job({ command: "bun test" }) }).waiting).toMatchObject({ kind: "job", what: "" });
});
test("its PR's checks run and it has no job", () => {
  expect(member({ lines: [ended], checks: true }).waiting).toEqual({ kind: "checks", what: "", since: null, pr: 7 });
});
test("the job wins over the checks", () => {
  expect(member({ lines: job(), checks: true }).waiting.kind).toBe("job");
});
test("turn ended, nothing running: no wait", () => {
  expect(member({ lines: [ended] }).waiting).toBeUndefined();
});
test("in its turn: no wait", () => {
  expect(member({ state: "working", lines: job(), checks: true }).waiting).toBeUndefined();
});
test("Orca's own waiting asks for input", () => {
  const m = member({ state: "waiting", lines: job() });
  expect(m.needs_input).toBe(true);
  expect(m.waiting).toBeUndefined();
});
test("a lavish poll is not a job", () => {
  expect(member({ lines: job({ command: "lavish-axi poll /tmp/page.html", description: "wait for the operator" }) }).waiting).toBeUndefined();
});
test("an older session's transcript says nothing", () => {
  expect(member({ lines: job(), startedAgo: 60 }).waiting).toBeUndefined();
});
for (const [name, c] of [["gone", { gone: true }], ["unknown", { unknown: true }]] as [string, Case][])
  test(`a ${name} member with a job open does not wait`, () => expect(member({ lines: job(), checks: true, ...c }).waiting).toBeUndefined());

test("a settled member with a job open does not wait", () => {
  const m = member({ role: "tester", dispatch: "completed", state: "done", lines: job() });
  expect(m.state).toBe("⚠ settled");
  expect(m.waiting).toBeUndefined();
});

test("a secret in the description is masked, one line, at most 80 characters, and the command never shows", () => {
  const token = "ghp_" + "a1B2".repeat(9);
  const m = member({ lines: job({ command: "run --hidden-flag", description: `push with ${token}\nthen ${"wait ".repeat(30)}` }) });
  expect(m.waiting.what.includes(token)).toBe(false);
  expect(m.waiting.what.includes("\n")).toBe(false);
  expect(m.waiting.what.length).toBeLessThanOrEqual(80);
  expect(JSON.stringify(m).includes("hidden-flag")).toBe(false);
});
test("a Builder at its prompt that Orca reads as working waits for its job", () => {
  const m = member({ state: "working", lines: job(), atPrompt: true });
  expect(m.at_prompt).toBeTruthy();
  expect(m.waiting.kind).toBe("job");
});
test("an unchanged transcript is not read again", () => {
  const t = setup({ lines: job() });
  expect(read(t.root).waiting.what).toBe("the full test run");
  const before = statSync(t.path);
  writeFileSync(t.path, job({ command: "bun test", description: "the fuss test run" }).join("\n") + "\n");
  utimesSync(t.path, before.atime, before.mtime);
  expect(statSync(t.path).size).toBe(before.size);
  expect(read(t.root).waiting.what).toBe("the full test run");
});

const squadLine = (c: Case): string | undefined => (buildBoard("p", "", setup(c).root) as any).squads[0].why;
const NO_PR = "u1's Builder is idle with no PR. The Lead has to act.";
test("squad line: none while the Builder waits for its own job with no PR", () => expect(squadLine({ lines: job() }) ?? "").toBe(""));
test("squad line: none while the Builder waits for its own job on a red PR", () => expect(squadLine({ lines: job(), red: true }) ?? "").toBe(""));
test("squad line: a Builder with nothing open, or blocked on input, still gives it", () => {
  expect(squadLine({ lines: [ended] })).toBe(NO_PR);
  expect(squadLine({ lines: [ended], red: true })).toContain("Its Builder is idle: the Lead has to act.");
  expect(squadLine({ state: "waiting", lines: job() })).toBe(NO_PR);
});

// What the page does with it: the face, the words and the mark.
const page = readFileSync(join(REPO, "web", "board.html"), "utf8");
const cut = (a: string, b: string) => page.slice(page.indexOf(a), page.indexOf(b, page.indexOf(a)));
const ui = new Function("STOP_WHY", "pauseLabel", "html", `${cut("function crewDot(", "\n}\n")}\n}\n
${cut("const userDot =", "// account-free-resets")}
${cut("const chatRobotFace =", "function ChatRobot(")}
${cut("const ROBOT = (() => {", "function CrewState(")}
return { ROBOT, userDot, crewDot, turnRuns, chatRobotFace, robotState, robotSay, waitLine, stateWord };`)({}, (x: string) => x, () => "");
const lead = { lead: { verdict: null } };
const waits = { role: "builder", state: "idle", waiting: { kind: "job", what: "the full test run", since: Math.floor(Date.now() / 1000) - 720, pr: null } };

test("page: a wait has its own face and words, on the row and in the chat", () => {
  expect(ui.robotState(lead, waits)).toBe("waiting");
  expect(ui.ROBOT.svg("builder", "waiting").split("rb-hoop").length - 1).toBe(2);
  expect(ui.robotSay(lead, waits)).toBe("waiting for its own job: the full test run · 12 min");
  expect(ui.waitLine(lead, waits)).toBe("waiting for its own job: the full test run · 12 min");
  expect(ui.chatRobotFace(lead, waits, false, false, false)).toEqual(["waiting", "Waiting for its own job: the full test run · 12 min"]);
  expect(ui.robotSay(lead, { ...waits, waiting: { kind: "checks", what: "", since: null, pr: 7 } })).toBe("waiting for the checks on PR #7");
  expect(ui.stateWord(waits)).toBe("waiting");
  expect(ui.stateWord({ state: "done" })).toBe("idle");
  expect(ui.robotSay(lead, { role: "thinker", state: "waiting" })).toBe("idle");
});
test("page: a mark comes before the wait, and Orca's own waiting is an amber mark", () => {
  expect(ui.robotState(lead, { ...waits, broken: true })).toBe("broken");
  expect(ui.crewDot(lead, { role: "lead", state: "waiting", needs_input: true })).toEqual({ cls: "warnd", why: "waiting for your input" });
});
test("page: a Builder at its prompt that waits is not shown as working", () => {
  expect(ui.turnRuns(true, { ...waits, at_prompt: { since: 1 } })).toBe(false);
  expect(ui.turnRuns(true, { at_prompt: { since: 1 } })).toBe(true);
});
test("page: an account's user blocked on input has the amber mark, not the waiting one", () => {
  expect(ui.userDot({ state: "waiting", needs_input: true })).toEqual({ cls: "warnd", why: "waiting for your input" });
  expect(ui.userDot({ state: "waiting" }).cls).toBe("waiting");
  expect(ui.userDot({ state: "working" }).cls).toBe("working spin");
});
