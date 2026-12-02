// question-threads U3: one reminder for a card the operator discussed in the asker's terminal, on a fixture store.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import alerts from "../../bin/loop/reconcilers/alerts.ts";
import discussed from "../../bin/loop/reconcilers/questions-discussed.ts";
import { discussedAt, open as ask } from "../../bin/loop/messages/questions.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";

const ASKED = "2026-11-30T10:00:00Z", T = Date.parse(ASKED) / 1000, WT = "wtLead";
let root: string, store: Store, tickNo = 0;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zzdisc-"));
  store = open(root);
  store.upsert("squads", { project: "p", topic: "t" }, { status: "running", updated_at: T, observed_at: T });
  store.db.run("INSERT INTO members (project, squad, role, suffix, wt, handle, status, ord, observed_at, updated_at) VALUES ('p', 't', 'lead', '', ?, 'h1', 'live', 0, ?, ?)", [WT, T, T]);
  member("idle");
});
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

const member = (state: string) => store.upsert("observed_workers", { project: "p", wt: WT }, { state, observed_at: T });
const turn = (role: string, at: number, extra: object = {}) => ({ role, text: "x", at, ...extra });
const op = (at = T + 60, text = "ok fix the releases") => turn("user", at, { text, from: "operator" });
const chat = (...turns: object[]) => store.upsert("observed_chat", { project: "p", wt: WT }, { turns: JSON.stringify(turns), updated_at: T });
const q = (id: string, over: object = {}) => ({ id, asker: "lead", card_wt: WT, title: `Title ${id}`, question: "Body", since: ASKED, ...over });
const add = (id: string, over: object = {}) => ask(store, "p", "t", q(id, over));
const ctx = (): TickCtx => ({ store, project: "p", tick: ++tickNo, now: T + 3600 + tickNo * 600, fired: [], poked: new Set() });
const run = () => discussed.run(ctx()) as any[];
const records = () => (store.db.query("SELECT subject, episode_key FROM episodes WHERE kind = 'question-discussed' ORDER BY subject").all() as any[]);

test("an operator turn after the asking and an idle member give one reminder and a record; the next tick gives none and no alert", () => {
  add("a"); chat(op(), turn("assistant", T + 90));
  const out = run();
  expect(out.map((a) => [a.kind, a.member, a.payload.reason])).toEqual([["poke", WT, "question-discussed"]]);
  const sf = join(root, "p", "squads", "t.json");
  expect(out[0].payload.text).toBe(`dev-studio loop: the operator talked with you after you asked a ("Title a"), and it is still open. ` +
    `Answered? act on it, then ~/.dev-studio/bin/role/squad-state.sh ${sf} resolve-question a --answer "<their answer>" --via terminal. ` +
    `Moved on? ask the next step with ~/.dev-studio/bin/role/ask-operator.sh ${sf} … --follows a --because "<what they said>", or re-ask under a. Still stands? leave it.`);
  expect(records()).toEqual([{ subject: "t/a", episode_key: String(T) }]);
  for (let i = 0; i < 8; i++) expect(run()).toEqual([]);
  expect((alerts.run(ctx()) as any[]).filter((a) => JSON.stringify(a).includes("Poke unanswered"))).toEqual([]);
});

test("two discussed questions on one card give one reminder naming both, then none", () => {
  add("b"); add("a"); chat(op(), turn("assistant", T + 90));
  const out = run();
  expect(out).toHaveLength(1);
  expect(out[0].payload.text).toContain('b ("Title b"), a ("Title a"), and they are still open');
  expect(out[0].payload.text).toContain("--follows <id>");
  expect(out[0].episode).toBe(`question-discussed:t:a,b@${T}#1`);
  expect(records().map((r) => r.subject)).toEqual(["t/a", "t/b"]);
  expect(run()).toEqual([]);
});

test("a busy member writes no record and gets the reminder once idle", () => {
  add("a"); chat(op(), turn("assistant", T + 90)); member("working");
  expect(run()).toEqual([]);
  expect(records()).toEqual([]);
  member("idle");
  expect(run()).toHaveLength(1);
});

test("a re-asked question can get one more, and a later question on the card is named alone", () => {
  add("a"); chat(op(), turn("assistant", T + 90));
  expect(run()).toHaveLength(1);
  add("b");
  const next = run();
  expect(next).toHaveLength(1);
  expect(next[0].payload.text).not.toContain('a ("Title a")');
  const again = T + 600;
  store.db.run("DELETE FROM questions");
  add("a", { since: new Date(again * 1000).toISOString() });
  expect(run()).toEqual([]);
  chat(op(again + 60), turn("assistant", again + 90));
  expect(run()).toHaveLength(1);
  expect(run()).toEqual([]);
});

test.each([
  ["no assistant turn after the operator's", {}, [op()]],
  ["an operator turn before the asking", {}, [op(T - 60), turn("assistant", T + 90)]],
  ["a turn with no time", {}, [turn("user", null as any, { from: "operator" }), turn("assistant", T + 90)]],
  ["a picker mirror", { source: "picker" }, [op(), turn("assistant", T + 90)]],
  ["a machine line", {}, [turn("user", T + 60, { text: "dev-studio board: the operator answered a" }), turn("assistant", T + 90)]],
  ["a loop asker", { asker: "loop" }, [op(), turn("assistant", T + 90)]],
  ["a sweep asker", { asker: "sweep" }, [op(), turn("assistant", T + 90)]],
  ["no card_wt", { card_wt: null }, [op(), turn("assistant", T + 90)]],
])("%s gives no reminder", (_name, over, turns) => {
  add("a", over); chat(...turns);
  expect(discussedAt(store, "p", q("a", over))).toBeNull();
  expect(run()).toEqual([]);
  expect(records()).toEqual([]);
});

test("discussedAt is the first operator turn the role replied to", () => {
  chat(op(T + 60), turn("assistant", T + 90), op(T + 120), turn("assistant", T + 130));
  expect(discussedAt(store, "p", q("a"))).toBe(T + 60);
});
