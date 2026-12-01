// start-failed.test.ts — U270: keepStartFailed turns each `orca adapter: start_failed <json>` line into one
// start_failed event and leaves a pointer to it in the answer. Uses a temp store, never the live state.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Store } from "../../bin/loop/core/store.ts";
import { keepStartFailed, START_FAILED } from "../../bin/loop/squad/start-failed.ts";

const tmps: string[] = [];
const stores: Store[] = [];
let store: Store;
const who = { project: "p", squad: "sq", member: "builder-u1" };

beforeEach(() => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "ds-start-failed-")));
  tmps.push(d);
  store = open(d);
  stores.push(store);
});
afterAll(() => {
  for (const s of stores) s.close();
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

type Row = { project: string | null; squad: string | null; member: string | null; payload: string };
const events = () => store.db.query("SELECT project, squad, member, payload FROM events WHERE kind = 'start_failed' ORDER BY id").all() as Row[];
const doc = { failure: "claude did not start", worktree: "wt-1", account: "acc-1", screen: "last lines", orca: null };

describe("keepStartFailed", () => {
  test("an answer with no start_failed line comes back as the same object", () => {
    const o = { code: 1, out: "fine", err: "orca adapter: nothing here" };
    expect(keepStartFailed(store, o, who)).toBe(o);
    expect(events()).toHaveLength(0);
  });

  test("a line in err becomes one event and the failure's own line gains a pointer", () => {
    const err = `orca adapter: claude did not start\n${START_FAILED}${JSON.stringify(doc)}`;
    const r = keepStartFailed(store, { code: 1, out: "o", err }, who);
    const ev = events();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ project: "p", squad: "sq", member: "builder-u1" });
    expect(JSON.parse(ev[0].payload)).toEqual({ worktree: "wt-1", account: "acc-1", failure: "claude did not start", screen: "last lines", orca: null, load1: null });
    const id = (store.db.query("SELECT id FROM events WHERE kind = 'start_failed'").get() as { id: number }).id;
    expect(r.err).toBe(`orca adapter: claude did not start (screen in event start_failed ${id})`);
    expect(r.out).toBe("o");
    expect(r.code).toBe(1);
  });

  test("with no matching failure line a pointer line is appended", () => {
    const err = `something else\n${START_FAILED}${JSON.stringify(doc)}`;
    const r = keepStartFailed(store, { code: 1, out: "", err }, who);
    const id = (store.db.query("SELECT id FROM events WHERE kind = 'start_failed'").get() as { id: number }).id;
    expect(r.err).toBe(`something else\norca adapter: (screen in event start_failed ${id})`);
  });

  test("an empty failure appends a pointer line", () => {
    const err = `orca adapter: \n${START_FAILED}${JSON.stringify({ ...doc, failure: "" })}`;
    const r = keepStartFailed(store, { code: 1, out: "", err }, who);
    const id = (store.db.query("SELECT id FROM events WHERE kind = 'start_failed'").get() as { id: number }).id;
    expect(r.err).toBe(`orca adapter: \norca adapter: (screen in event start_failed ${id})`);
    expect(JSON.parse(events()[0].payload).failure).toBe("");
  });

  test("a line with bad JSON is left as it is and makes no event", () => {
    const err = `${START_FAILED}{not json`;
    const r = keepStartFailed(store, { code: 1, out: "", err }, who);
    expect(r.err).toBe(err);
    expect(events()).toHaveLength(0);
  });

  test("a line in out is handled the same way", () => {
    const out = `orca adapter: claude did not start\n${START_FAILED}${JSON.stringify(doc)}`;
    const r = keepStartFailed(store, { code: 0, out, err: "" }, who);
    const id = (store.db.query("SELECT id FROM events WHERE kind = 'start_failed'").get() as { id: number }).id;
    expect(events()).toHaveLength(1);
    expect(r.out).toBe(`orca adapter: claude did not start (screen in event start_failed ${id})`);
    expect(r.err).toBe("");
  });

  test("load1 is the local machine sample's when there is one", () => {
    store.db.run("INSERT INTO observed_machine (host, load1, observed_at) VALUES ('local', 3.5, 100)");
    store.db.run("INSERT INTO observed_machine (host, load1, observed_at) VALUES ('other', 9, 200)");
    keepStartFailed(store, { code: 1, out: "", err: `${START_FAILED}${JSON.stringify(doc)}` }, who);
    expect(JSON.parse(events()[0].payload).load1).toBe(3.5);
  });
});
