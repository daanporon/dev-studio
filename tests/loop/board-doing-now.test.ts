// The "doing now" line on a Crew row: built from a temp store's made-up chat rows, then mounted on the real page.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBoard } from "../../bin/board/board-data.ts";
import { open } from "../../bin/loop/core/store.ts";
import { importConfig } from "../../bin/loop/db/import-config.ts";
import { mount, until } from "./board-mount";

const REPO = join(import.meta.dir, "..", "..");
const NOW = Math.floor(Date.now() / 1000);
const roots: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const say = (text: string, at = NOW - 300) => ({ role: "assistant", text, at });
const tool = { role: "assistant", text: "Bash: bun test", at: NOW - 10, tool: "Bash" };
const LONG = "Now " + "really ".repeat(30) + "done";

type Chat = { state?: string; turns?: any[]; source?: string; gone_at?: number | null };
function board(chat: Chat): any {
  for (const k of Object.keys(process.env)) if (/^(DS_|ORCA_)/.test(k)) delete process.env[k];
  const root = mkdtempSync(join(tmpdir(), "doing-now-")); roots.push(root);
  const conv = mkdtempSync(join(tmpdir(), "doing-now-conv-")); roots.push(conv);
  cpSync(join(REPO, "conventions"), conv, { recursive: true });
  mkdirSync(join(root, "p", "squads"), { recursive: true });
  const s = open(root);
  importConfig(s, root, conv);
  s.upsert("projects", { label: "p" }, { observed_at: NOW });
  const wt = "local::/w/u1";
  const unit = { slug: "u1", status: "dispatched", builder_wt: wt, title: "Made-up unit title" };
  const doc = { topic: "one", members: [{ role: "builder", suffix: "u1", wt }], units: [unit], waiting_on_you: [] };
  s.upsert("squads", { project: "p", topic: "one" }, { status: "running", doc, observed_at: NOW, updated_at: NOW });
  s.upsert("members", { id: 1 }, { project: "p", squad: "one", role: "builder", suffix: "u1", wt, want: "running", doc: { role: "builder", suffix: "u1" }, status: "running", observed_at: NOW, updated_at: NOW });
  s.upsert("units", { project: "p", squad: "one", slug: "u1" }, { status: "dispatched", builder_wt: wt, doc: unit, tier: "standard", ord: 1, observed_at: NOW, updated_at: NOW });
  s.upsert("observed_workers", { project: "p", wt }, { observed_at: NOW, state: chat.state ?? "working" });
  s.upsert("observed_chat", { project: "p", wt }, { agent: "claude", source: chat.source ?? "transcript", turns: JSON.stringify(chat.turns ?? []), updated_at: NOW, gone_at: chat.gone_at ?? null });
  return buildBoard("p", "", root);
}
const builder = (b: any) => b.squads.find((q: any) => q.topic === "one").members.find((m: any) => m.role === "builder");

test("a working member carries the first sentence of its newest plain message, its time and its unit", () => {
  const m = builder(board({ turns: [say("Older message.", NOW - 900), say("I am **reading** board-data.ts now. Then more."), tool, { role: "user", text: "Carry on.", at: NOW - 5 }] }));
  expect(m.state).toBe("working");
  expect(m.doing).toEqual({ text: "I am reading board-data.ts now.", at: NOW - 300, unit: "Made-up unit title" });
});

test("a tool-only turn is never the line", () => {
  expect(builder(board({ turns: [tool] })).doing).toBeUndefined();
});

for (const [name, text, line] of [
  ["a code fence's language is not the line", "```bash\nbun test\n```\nRan it.", "bun test"],
  ["an abbreviation does not end the sentence", "Checking the callers, e.g. the chat panel. Then more.", "Checking the callers, e.g. the chat panel."],
]) test(name, () => expect(builder(board({ turns: [say(text)] })).doing.text).toBe(line));

test("a sentence over 120 characters is cut to 120", () => {
  const text = builder(board({ turns: [say(LONG)] })).doing.text;
  expect(Array.from(text).length).toBeLessThanOrEqual(120);
  expect(text.endsWith("…")).toBe(true);
  expect(LONG.startsWith(text.slice(0, -1))).toBe(true);
});

for (const [name, chat] of [
  ["an idle member", { state: "idle" }],
  ["an ended chat", { gone_at: NOW }],
  ["a screen tail", { source: "screen" }],
] as [string, Chat][]) test(`${name} has no line`, () => {
  expect(builder(board({ turns: [say("I am reading.")], ...chat })).doing).toBeUndefined();
});

async function lines(b: any): Promise<string[]> {
  const r = await mount({ ...b, page_version: "v1" }, false);
  const w = r.window, doc = w.document;
  try {
    (await until(() => doc.querySelector(".row.squad"))).dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    await until(() => doc.querySelectorAll(".crew .m:not(.head)").length);
    expect(r.errors).toEqual([]);
    return [...doc.querySelectorAll(".crew .m .activity.doing")].map((e: any) => e.textContent);
  } finally { await w.happyDOM.close(); }
}

test("the Crew row shows the unit title, the sentence and its age", async () => {
  expect(await lines(board({ turns: [say("I am reading the code.")] }))).toEqual(["Made-up unit titleI am reading the code.5m ago"]);
});

test("an idle member's Crew row shows no line", async () => {
  expect((await lines(board({ state: "idle", turns: [say("I am reading the code.")] }))).length).toBe(0);
});
