// unit-holds.test.ts — ds-feedback-triage-plan U9: a running hold that names an outside PR is watched by the
// github observer, and released (with one message to the Lead) once that PR merges; a closed PR or a hold
// with no PR stays until the Lead releases it by hand.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import { importJson } from "../../bin/loop/db/import-json.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";
import { since } from "../../bin/loop/core/events.ts";
import { targets } from "../../bin/loop/observers/github.ts";
import unitHolds from "../../bin/loop/reconcilers/unit-holds.ts";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "loop", "state");
const T = 1_800_000_000;
const temps: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

// The fixture state with one unit dispatched and held on `hold`.
function held(hold: Row): { s: Store; id: number; squad: string; slug: string } {
  const root = mkdtempSync(join(tmpdir(), "zzloop-")); temps.push(root);
  cpSync(FIXTURE, root, { recursive: true });
  const s = open(root); stores.push(s);
  importJson(s);
  const u = s.db.query("SELECT id, squad, slug FROM units WHERE project = 'fx' ORDER BY id LIMIT 1").get() as Row;
  s.db.run("UPDATE units SET status = 'dispatched', doc = ? WHERE id = ?", [JSON.stringify({ running_hold: hold }), Number(u.id)]);
  return { s, id: Number(u.id), squad: String(u.squad), slug: String(u.slug) };
}
const run = (s: Store, now = T) => unitHolds.run({ store: s, project: "fx", now } as TickCtx);
const doc = (s: Store, id: number) => JSON.parse(String((s.db.query("SELECT doc FROM units WHERE id = ?").get(id) as Row).doc));
const outside = (s: Store, state: string) => s.upsert("observed_prs", { project: "fx", ref: "acme/up#3" }, { pr: 3, repo: "acme/up", state, observed_at: T });
const leadMail = (s: Store) => s.db.query("SELECT subject, body FROM messages WHERE project = 'fx' AND to_role = 'lead'").all() as Row[];

test("the github observer watches a running hold's outside PR", () => {
  const { s } = held({ why: "upstream fix", pr: "acme/up#3" });
  s.upsert("observed_github", { repo: "acme/up" }, { ok_at: T, observed_at: T });
  const t = targets(s, T, () => null);
  expect(t.repos.get("acme/up")?.has("fx")).toBe(true);
  expect(t.lookup.has("fx|acme/up#3")).toBe(true);
  expect(t.tracked.get("acme/up")).toContain(3);
  outside(s, "MERGED");
  expect(targets(s, T + 60, () => null).lookup.has("fx|acme/up#3")).toBe(false);
});

test("the outside PR merging releases the hold once and tells the Lead", () => {
  const { s, id, squad, slug } = held({ why: "upstream fix", pr: "acme/up#3" });
  expect(run(s)).toEqual([]);
  outside(s, "OPEN");
  run(s, T + 30);
  expect(doc(s, id).running_hold).toEqual({ why: "upstream fix", pr: "acme/up#3" });
  outside(s, "MERGED");
  run(s, T + 60);
  expect(doc(s, id).running_hold).toBeUndefined();
  expect(since(s, 0, { kinds: ["unit_hold_released"] }).map((e) => [e.squad, JSON.parse(String(e.payload))])).toEqual([[squad, { unit: slug, pr: "acme/up#3", why: "upstream fix" }]]);
  expect(leadMail(s)).toEqual([{ subject: `Hold released: ${slug}`, body: expect.stringContaining("acme/up#3 merged") }]);
  run(s, T + 90);
  expect(since(s, 0, { kinds: ["unit_hold_released"] })).toHaveLength(1);
  expect(leadMail(s)).toHaveLength(1);
});

test("a closed outside PR, or a hold with no PR, stays until released by hand", () => {
  const a = held({ why: "upstream fix", pr: "acme/up#3" });
  outside(a.s, "CLOSED");
  run(a.s);
  expect(doc(a.s, a.id).running_hold).toEqual({ why: "upstream fix", pr: "acme/up#3" });
  const b = held({ why: "operator hold" });
  run(b.s);
  expect(doc(b.s, b.id).running_hold).toEqual({ why: "operator hold" });
  expect(leadMail(a.s)).toEqual([]);
});

test("a hold with an end time stays before it and is released once, with one Lead message, after it", () => {
  const { s, id, squad, slug } = held({ why: "merge at end of day", until: T + 600 });
  run(s, T + 300);
  expect(doc(s, id).running_hold).toEqual({ why: "merge at end of day", until: T + 600 });
  expect(leadMail(s)).toHaveLength(0);
  run(s, T + 601);
  expect(doc(s, id).running_hold).toBeUndefined();
  expect(since(s, 0, { kinds: ["unit_hold_released"] }).map((e) => [e.squad, JSON.parse(String(e.payload))])).toEqual([[squad, { unit: slug, why: "merge at end of day", reason: "time" }]]);
  const mail = leadMail(s);
  expect(mail).toHaveLength(1);
  expect(mail[0].body).toContain(`The hold on ${slug} (merge at end of day) ended at`);
  expect(mail[0].body).toContain("usual pokes start again now");
  run(s, T + 700);
  expect(leadMail(s)).toHaveLength(1);
  expect(since(s, 0, { kinds: ["unit_hold_released"] })).toHaveLength(1);
});
test("the end-time message says so when the Builder gave up its seat, not when somebody paused it", () => {
  const body = (pause: Row | null) => {
    const { s, squad, slug } = held({ why: "later", until: T + 10 });
    s.upsert("members", { project: "fx", squad, role: "builder", suffix: slug }, { wt: "wt-held", status: "running", observed_at: T, updated_at: T });
    if (pause) s.pause({ scope: "member", project: "fx", squad, role: "builder", suffix: slug }, pause.source ? { ...pause, prerequisites: [{ kind: "hold", project: "fx", squad, slug, why: "later" }] } as never : {});
    run(s, T + 20);
    return String(leadMail(s)[0].body);
  };
  expect(body({ source: "dependency", by: "wait-on" })).toContain("Its Builder gave up its seat to another unit; the loop starts it again when a seat is free.");
  expect(body({})).not.toContain("gave up its seat");
  expect(body(null)).not.toContain("gave up its seat");
});
test("the end-time message names the PR's blockers", () => {
  const { s, id } = held({ why: "later", until: T + 10 });
  s.db.run("UPDATE units SET doc = ? WHERE id = ?", [JSON.stringify({ pr: "41", running_hold: { why: "later", until: T + 10 } }), id]);
  s.upsert("observed_prs", { project: "fx", ref: "acme/up#41" }, { pr: 41, repo: "acme/up", state: "OPEN", reasons: JSON.stringify("threads:6,conflicting"), observed_at: T });
  run(s, T + 20);
  expect(leadMail(s)[0].body).toContain("#41 open with threads, conflicting");
});
