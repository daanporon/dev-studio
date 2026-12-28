// refusal-card.test.ts — U9: a "Loop action refused" card for a one-off request (subject req:<id>) clears when
// its squad is done or closed, or the unit it names is done, and its refusals row ends with it.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { alertGone } from "../../bin/loop/reconcilers/alerts.ts";

const T = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function setup(squad: string, unit: string, kind = "finish-unit") {
  const d = mkdtempSync(join(tmpdir(), "zzrfc-")); temps.push(d);
  const s = open(d); stores.push(s);
  s.db.run("INSERT INTO squads (project, topic, status, observed_at, updated_at) VALUES ('p', 'sq', ?, ?, ?)", [squad, T, T]);
  s.db.run("INSERT INTO units (project, squad, slug, status, plan_unit, observed_at, updated_at) VALUES ('p', 'sq', 'u1', ?, 'U1', ?, ?)", [unit, T, T]);
  const id = Number(s.db.run("INSERT INTO requests (project, squad, kind, key, payload, requested_by, created_at, done_at) VALUES ('p', 'sq', ?, ?, '{}', 'finish-unit', 1, 2)",
    [kind, `${kind}:p/sq/u1@abc`]).lastInsertRowid);
  const subject = `req:${id}`;
  s.db.run("INSERT INTO refusals (project, subject, fingerprint, kind, class, text, first_at, last_at, count) VALUES ('p', ?, 'fp', ?, 'permanent', 'not on a branch', ?, ?, 1)", [subject, kind, T, T]);
  const card: Row = { id: "refusal.x", asker: "sweep", kind: "loop_refusal", subject, fingerprint: "fp", squad: "sq" };
  return { s, card, subject, id };
}
const stands = (s: Store, subject: string) => !!s.db.query("SELECT 1 FROM refusals WHERE project = 'p' AND subject = ?").get(subject);

test("a req: refusal card stays while its squad runs and its unit is open", () => {
  const { s, card, subject } = setup("running", "dispatched");
  expect(alertGone(s, "p", card, T)).toBe(false);
  expect(stands(s, subject)).toBe(true);
});
test.each(["done", "closed", "gone"])("it clears when its squad is %s, and its refusals row ends", (st) => {
  const { s, card, subject } = setup(st, "dispatched");
  expect(alertGone(s, "p", card, T)).toBe("its squad is done or closed");
  expect(stands(s, subject)).toBe(false);
});
test("it clears when its squad is gone from the table", () => {
  const { s, card } = setup("running", "dispatched");
  s.db.run("DELETE FROM squads");
  expect(alertGone(s, "p", card, T)).toBe("its squad is done or closed");
});
test("it clears when the unit its finish-unit names is done", () => {
  const { s, card, subject } = setup("running", "done");
  expect(alertGone(s, "p", card, T)).toBe("its unit is done");
  expect(stands(s, subject)).toBe(false);
});
test("a non-req: refusal keeps today's rule: stays while its row stands", () => {
  const { s, card } = setup("done", "done");
  s.db.run("UPDATE refusals SET subject = 'start:sq'");
  expect(alertGone(s, "p", { ...card, subject: "start:sq" }, T)).toBe(false);
  s.db.run("DELETE FROM refusals");
  expect(alertGone(s, "p", { ...card, subject: "start:sq" }, T)).toBe("the refusal no longer stands");
});

// A refused poke is never sent again: its card ends once the poke no longer matters.
function pokeSetup(subject = "/wt|wake:msg", over: { text?: string; episode?: string | null; handle?: string | null; member?: boolean } = {}) {
  const { s } = setup("running", "dispatched");
  s.db.run("DELETE FROM refusals");
  if (over.member !== false) s.db.run("INSERT INTO members (project, squad, ord, wt, role, suffix, status, handle, observed_at, updated_at) VALUES ('p', 'sq', 0, '/wt', 'builder', '', 'running', ?, ?, ?)", [over.handle ?? null, T, T]);
  s.db.run("INSERT INTO refusals (project, squad, member, subject, fingerprint, kind, class, text, first_at, last_at, count) VALUES ('p', 'sq', '/wt', ?, 'fp', 'poke', 'permanent', ?, ?, ?, 5)",
    [subject, over.text ?? "poke /wt: not sent", T, T]);
  if (over.episode !== null) s.db.run("INSERT INTO episodes (project, subject, kind, episode_key, state, source, observed_at) VALUES ('p', ?, 'action:poke', ?, 'failed', 'loop', ?)", [subject, over.episode ?? "msg:sq/builder:2#1", T]);
  const card: Row = { id: "refusal.x", asker: "sweep", kind: "loop_refusal", subject, fingerprint: "fp", squad: "sq" };
  return { s, card, gone: () => alertGone(s, "p", card, T + 100) };
}
const message = (s: Store, id: number, read: number | null) =>
  s.db.run("INSERT INTO messages (id, key, project, squad, to_role, to_suffix, from_role, kind, subject, body, sent_at, read_at) VALUES (?, ?, 'p', 'sq', 'builder', '', 'lead', 'status', 's', 'b', ?, ?)", [id, `k${id}`, T, read]);
const worker = (s: Store, startedAt: number) => {
  s.db.run("INSERT INTO observed_workers (project, wt, state, started_at, observed_at) VALUES ('p', '/wt', 'idle', ?, ?)", [startedAt, T]);
};

test("a poke whose terminal is gone keeps its card while nothing replaced it and its message is unread", () => {
  const { s, gone } = pokeSetup();
  message(s, 2, null);
  expect(gone()).toBe(false);
  expect(stands(s, "/wt|wake:msg")).toBe(true);
});
test("a poke card ends once its messages are read, not while an earlier one of them is unread", () => {
  const { s, gone } = pokeSetup();
  message(s, 1, null); message(s, 2, T);
  expect(gone()).toBe(false);
  s.db.run("UPDATE messages SET read_at = ? WHERE id = 1", [T]);
  expect(gone()).toBe("its message was handled");
  expect(stands(s, "/wt|wake:msg")).toBe(false);
});
test("a poke card ends when its member has a newer terminal", () => {
  const { s, gone } = pokeSetup();
  message(s, 2, null);
  worker(s, T - 50);
  expect(gone()).toBe(false);
  s.db.run("UPDATE observed_workers SET started_at = ?", [T + 50]);
  expect(gone()).toBe("its member has a newer terminal");
});
test("a Studio poke card ends when the Studio's terminal changed", () => {
  const { s, gone } = pokeSetup("/wt|wake:msg", { text: "poke-terminal term_1: not sent", handle: "term_1" });
  message(s, 2, null);
  expect(gone()).toBe(false);
  s.db.run("UPDATE members SET handle = 'term_2'");
  expect(gone()).toBe("its member has a newer terminal");
});
test.each(["status = 'gone'", "status = 'closed'", "want = 'gone'"])("a poke card ends when its member is gone (%s)", (set) => {
  const { s, gone } = pokeSetup();
  message(s, 2, null);
  s.db.run(`UPDATE members SET ${set}`);
  expect(gone()).toBe("its member is gone");
});
test("a row left from before, with no member and no claim row, ends on the first pass", () => {
  expect(pokeSetup("/wt|wake:msg", { member: false, episode: null }).gone()).toBe("its member is gone");
});
// The wake row as wake() writes it: poking, not ended.
const wakeRow = (s: Store, reason: string, episode: string, state = "poking") =>
  s.db.run("INSERT INTO episodes (project, subject, kind, episode_key, state, source, observed_at) VALUES ('p', '/wt', ?, ?, ?, 'loop', ?)", [`wake:${reason}`, episode, state, T]);
test.each(["poking", "capped", "unsent"])("another wake's card stays while its episode is the same (%s)", (state) => {
  const { s, gone } = pokeSetup("/wt|wake:pr", { episode: "pr:abc#1" });
  wakeRow(s, "pr", "abc", state);
  expect(gone()).toBe(false);
});
test("a chase poke card ends once the messages that had reached the member are read", () => {
  const { s, gone } = pokeSetup("/wt|wake:msg-chase", { episode: "msg-chase:sq/builder:1#1" });
  message(s, 1, T); message(s, 2, null); message(s, 3, null);
  s.db.run("UPDATE messages SET delivered_at = ? WHERE id = 2", [T - 10]);
  s.db.run("UPDATE messages SET delivered_at = ? WHERE id = 3", [T + 10]);
  wakeRow(s, "msg-chase", "sq/builder:1");
  expect(gone()).toBe(false);
  s.db.run("UPDATE messages SET read_at = ? WHERE id = 2", [T]);
  expect(gone()).toBe("its message was handled");
});
test("a reload poke card ends once the reload is acknowledged", () => {
  const { s, gone } = pokeSetup("/wt|wake:reload", { episode: "reload:reload:5#1" });
  wakeRow(s, "reload", "reload:5");
  s.db.run("UPDATE members SET reload_at = ?", [T]);
  expect(gone()).toBe(false);
  s.db.run("UPDATE members SET reloaded_at = ?", [T + 1]);
  expect(gone()).toBe("what it was about is handled");
});
test.each(["all-done", "retest-due"])("a %s poke card ends once the squad no longer asks for it", (reason) => {
  const { s, gone } = pokeSetup(`/wt|wake:${reason}`, { episode: `${reason}:e#1` });
  wakeRow(s, reason, "e");
  // The setup's one unit is still open: not all done, and no retest is due.
  expect(gone()).toBe("what it was about is handled");
});
test("an all-done poke card stays while every unit is still done", () => {
  const { s, gone } = pokeSetup("/wt|wake:all-done", { episode: "all-done:e#1" });
  wakeRow(s, "all-done", "e");
  s.db.run("UPDATE units SET status = 'done'");
  expect(gone()).toBe(false);
  s.db.run("UPDATE squads SET status = 'done'");
  expect(gone()).toBe("what it was about is handled");
});
test("another wake's card ends when the wake moved on to a new episode", () => {
  const { s, gone } = pokeSetup("/wt|wake:pr", { episode: "pr:abc#1" });
  s.db.run("INSERT INTO episodes (project, subject, kind, episode_key, state, source, observed_at) VALUES ('p', '/wt', 'wake:pr', 'def', 'poking', 'loop', ?)", [T]);
  expect(gone()).toBe("what it was about is handled");
});
test("a resent delivery's card stays until the poke was taken", () => {
  const { s, gone } = pokeSetup("deliver:7", { episode: null });
  s.db.run("INSERT INTO deliveries (id, project, member, kind, text, tries, state, at, verify_at) VALUES (7, 'p', '/wt', 'poke', 't', 2, 'escalated', ?, ?)", [T, T]);
  expect(gone()).toBe(false);
  s.db.run("UPDATE deliveries SET state = 'verified'");
  expect(gone()).toBe("the poke was taken");
});
