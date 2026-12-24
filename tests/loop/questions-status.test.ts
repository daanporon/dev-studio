// questions-status.test.ts — the squad's status follows its operator questions (messages/questions.ts): the last
// answer ends waiting-on-you, whoever gave it, and an answer that never landed brings it back.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { answer, open as ask, reopen } from "../../bin/loop/messages/questions.ts";

const roots: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
function rig(status: string) {
  const root = mkdtempSync(join(tmpdir(), "zzqstatus-")); roots.push(root);
  const s = open(root); stores.push(s);
  s.upsert("projects", { label: "p" }, { observed_at: 1 });
  for (const topic of ["one", "two"]) s.upsert("squads", { project: "p", topic }, { status, observed_at: 1, updated_at: 1 });
  return s;
}
const status = (s: Store, topic = "one") => s.get("squads", { project: "p", topic })?.status;
const q = (id: string, blocking = true) => ({ id, asker: "lead", blocking, question: `${id}?`, since: "2026-12-24T08:00:00Z" });

test("only the last answer ends waiting-on-you, and only for its own squad", () => {
  const s = rig("waiting-on-you");
  ask(s, "p", "one", q("a")); ask(s, "p", "one", q("b"));
  answer(s, "p", "one", "a", "yes", "board");
  expect(status(s)).toBe("waiting-on-you");
  answer(s, "p", "one", "b", "yes", "board");
  expect(status(s)).toBe("running");
  expect(status(s, "two")).toBe("waiting-on-you");
});

test("a blocked and a suspended squad keep their status when the last question is answered", () => {
  for (const st of ["blocked", "suspended"]) {
    const s = rig(st);
    ask(s, "p", "one", q("a"));
    answer(s, "p", "one", "a", "yes", "board");
    expect(status(s)).toBe(st);
  }
});

test("a blocking question whose answer never landed puts the squad back on waiting-on-you; others change nothing", () => {
  const s = rig("waiting-on-you");
  ask(s, "p", "one", q("a"));
  answer(s, "p", "one", "a", "yes", "board");
  expect(reopen(s, "p", "one", "a")).toBe(true);
  expect(status(s)).toBe("waiting-on-you");

  const soft = rig("running");
  ask(soft, "p", "one", q("a", false));
  answer(soft, "p", "one", "a", "yes", "board");
  expect(reopen(soft, "p", "one", "a")).toBe(true);
  expect(status(soft)).toBe("running");

  const blocked = rig("blocked");
  ask(blocked, "p", "one", q("a"));
  answer(blocked, "p", "one", "a", "yes", "board");
  expect(reopen(blocked, "p", "one", "a")).toBe(true);
  expect(status(blocked)).toBe("blocked");
});
