// contract-typed.test.ts — orca-backend-alternatives U36: picker answers and typed keys on a squad off Orca, on the
// rig of contract-rig.ts: a digit, free text + Enter and the permission picker (read from the screen) go through
// `terminal.read` / `terminal.send` once; a backend without keys, or a pane back at its shell, fails at once.
import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { answer, open as ask } from "../../bin/loop/messages/questions.ts";
import type { Row } from "../../bin/loop/core/store.ts";
import type { Capabilities } from "../../bin/backend/contract.ts";
import { cleanRigs, LONG, rig, SQ, startLead, term, type Rig } from "./contract-rig.ts";

afterEach(cleanRigs);

const RULE = "─".repeat(60), DASH = "╌".repeat(60);
const PROMPT = [RULE, " Bash command", " Push the branch", DASH, " git push origin work", DASH, "Do you want to proceed?",
  "❯ 1. Yes", "  2. No", " Esc to cancel · Tab to amend"];
const TID = "toolu_01typed";

type Sent = { id: string; text?: string; keys?: string[]; submit?: boolean; agent_only?: boolean };
async function up(caps: Partial<Capabilities> = {}) {
  const r = await rig(caps), m = await startLead(r);
  await r.tick(3);
  return { r, m, t: term(r, m) };
}
// What was typed into terminal `into` from call `n` on (the loop may start the member again in another one).
const sentSince = (r: Rig, n: number, into: string) => r.fake.calls.slice(n).filter((c) => c.op === "terminal.send" && (c.req as Sent).id === into).map((c) => {
  const { id: _, ...rest } = c.req as Sent;
  return rest;
});
// Files the request, runs the loop well past the retry delay, and reads back what was typed and how it ended.
async function file(r: Rig, m: Row, kind: "answer" | "keys", payload: Row) {
  const n = r.fake.calls.length, into = term(r, m).t.id;
  const id = Number(r.s.request(kind, payload, { project: "fx", squad: SQ, member: String(m.wt), by: "board" }).row.id);
  await r.tick(8);
  const row = r.s.db.query("SELECT result FROM requests WHERE id = ?").get(id) as Row;
  return { sent: sentSince(r, n, into), reads: r.fake.calls.slice(n).filter((c) => c.op === "terminal.read").map((c) => c.req as Row),
    result: JSON.parse(String(row.result ?? "null")) as Row };
}
async function reply(r: Rig, m: Row, ans: string, entry: Row = {}) {
  const t = join(r.d, "t.jsonl");
  writeFileSync(t, `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: TID, name: "Bash", input: { command: "git push origin work", description: "Push the branch" } }] } })}\n`);
  const choices = (entry.choices as Row[]) ?? [{ label: "Red" }, { label: "Blue" }];
  const e = { id: "picker-typed001", asker: "lead", blocking: true, question: "which?", since: "2026-11-26T15:00:00Z", source: "picker",
    tool_use_id: TID, transcript_path: t, card_wt: String(m.wt), choices, ...entry };
  const seq = ask(r.s, "fx", SQ, e);
  answer(r.s, "fx", SQ, e.id, ans, "board", seq);
  return file(r, m, "answer", { id: e.id, answer: ans, seq, card_wt: e.card_wt, via: "board", choices, transcript: t, tool_use_id: TID });
}
const permission = { picker_kind: "permission", picker_answerable: true, tool: "Bash", shown: "git push origin work", choices: [{ label: "Yes" }, { label: "No" }] };

describe("a picker answer on a contract squad", () => {
  test("an option presses its digit once, no Enter", async () => {
    const { r, m } = await up();
    const got = await reply(r, m, "Blue");
    expect(got.sent).toEqual([{ keys: ["2"], agent_only: true }]);
    expect(got.result).toMatchObject({ ok: true, picked: 2 });
  }, LONG);

  // "re" is inside the option "Red": the text is typed without a submit and Enter pressed on its own, so no
  // backend can take it for text already waiting in the agent's input box.
  test("free text presses the digit after the options, then types the text and Enter", async () => {
    const { r, m, t } = await up();
    const got = await reply(r, m, "re");
    expect(got.sent).toEqual([{ keys: ["3"], agent_only: true }, { text: "re", agent_only: true }, { keys: ["Enter"], agent_only: true }]);
    expect(t.lines.filter((l) => l === "$ 3re")).toHaveLength(1);
    expect(got.result).toMatchObject({ ok: true, picked: 3 });
  }, LONG);

  test("the permission picker is read from the screen, then its digit pressed", async () => {
    const { r, m, t } = await up();
    t.lines.push(...PROMPT);
    const got = await reply(r, m, "No", permission);
    expect(got.reads).toContainEqual({ id: t.t.id, screen: true });
    expect(got.sent).toEqual([{ keys: ["2"], agent_only: true }]);
    expect(got.result).toMatchObject({ ok: true, picked: 2, option: "No" });
  }, LONG);

  test("a backend without keys fails at once with why", async () => {
    const { r, m } = await up({ keys: "none" });
    const got = await reply(r, m, "Blue");
    expect(got.sent).toEqual([]);
    expect(got.result).toMatchObject({ ok: false });
    expect(String(got.result.error)).toContain("backend tmux cannot press keys");
  }, LONG);

  test("a pane back at its shell gets nothing typed and the answer fails with why, once", async () => {
    const { r, m, t } = await up();
    r.fake.toShell(t.t.id);
    const got = await reply(r, m, "Blue");
    expect(got.sent).toEqual([{ keys: ["2"], agent_only: true }]);
    expect(t.input).toBe("");
    expect(String(got.result.error)).toContain("back at its shell");
  }, LONG);
});

describe("typed keys on a contract squad", () => {
  test("text without Enter, then with it", async () => {
    const { r, m, t } = await up();
    const bare = await file(r, m, "keys", { text: "7" });
    expect(bare.sent).toEqual([{ text: "7", submit: false, agent_only: true }]);
    expect(t.input).toBe("7");
    const entered = await file(r, m, "keys", { text: "go", enter: true });
    expect(entered.sent).toEqual([{ text: "go", submit: true, agent_only: true }]);
    expect(t.lines.filter((l) => l === "$ 7go")).toHaveLength(1);
    expect([bare.result.ok, entered.result.ok]).toEqual([true, true]);
  }, LONG);

  test("a backend without keys fails at once with why", async () => {
    const { r, m } = await up({ keys: "none" });
    const got = await file(r, m, "keys", { text: "1" });
    expect(got.sent).toEqual([]);
    expect(String(got.result.error)).toContain("backend tmux cannot press keys");
  }, LONG);

  test("a pane back at its shell gets nothing typed and the request fails with why, once", async () => {
    const { r, m, t } = await up();
    r.fake.toShell(t.t.id);
    const got = await file(r, m, "keys", { text: "rm", enter: true });
    expect(got.sent).toEqual([{ text: "rm", submit: true, agent_only: true }]);
    expect(t.input).toBe("");
    expect(String(got.result.error)).toContain("back at its shell");
  }, LONG);
});
