// messages-finished-receiver.test.ts — squads-stuck-after-account-reset U3: a message to, or a restart wish
// for, a finished one-shot role gets one answer (the four-eyes-parity Tester: finished, then its account hit its limit).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type Row, type Store } from "../../bin/loop/core/store.ts";
import type { TickCtx } from "../../bin/loop/core/plugins.ts";
import messages from "../../bin/loop/reconcilers/messages.ts";
import { sendMessage } from "../../bin/loop/messages/messages.ts";

const T = 1_800_000_000, FIN = T - 3 * 86400;
const roots: string[] = [], stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) { try { s.close(); } catch { /* closed */ } }
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function rig(role: string, opts: { limitedUntil?: number; finished?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "zzfinrcv-")); roots.push(root);
  const s = open(root); stores.push(s);
  s.upsert("projects", { label: "p" }, { observed_at: 1 });
  s.upsert("squads", { project: "p", topic: "one" }, { repo: "path:/fake", status: "running", observed_at: 1, updated_at: 1 });
  s.upsert("members", { project: "p", squad: "one", role, suffix: "x" }, { wt: "wt_x", gen: "g1", want: "running", status: "running", limited_until: opts.limitedUntil ?? null, observed_at: 1, updated_at: 1 });
  s.upsert("observed_workers", { project: "p", wt: "wt_x" }, { state: "idle", presence: "running", dispatch: opts.finished === false ? null : "completed", observed_at: T });
  if (opts.finished !== false) s.db.run("INSERT INTO finishes (key, project, squad, member, wt, gen, outcome, body, at) VALUES ('k', 'p', 'one', ?, 'wt_x', 'g1', 'ok', 'done', ?)", [`p/one/${role}-x`, FIN]);
  return s;
}
const lead = { project: "p", squad: "one", role: "lead", suffix: "", member: "wt_lead" };
const tick = (s: Store, now = T) => messages.run({ store: s, project: "p", now, poked: new Set() } as unknown as TickCtx);
const toTester = (s: Store) => sendMessage(s, { to: { project: "p", squad: "one", role: "tester", suffix: "x" }, from: lead, subject: "retest", body: "please retest" }, T - 60).message.id;
const replies = (s: Store) => s.db.query("SELECT * FROM messages WHERE to_role = 'lead'").all() as Row[];

describe("a message or restart for a finished one-shot role", () => {
  test("a limited finished Tester: one reply names the finish time and the limit end, the row stays", () => {
    const s = rig("tester", { limitedUntil: T + 7200 }), id = toTester(s);
    tick(s); tick(s, T + 60);
    const r = replies(s);
    expect(r.length).toBe(1);
    expect(r[0].key).toBe(`finished-receiver:${id}`);
    expect(String(r[0].body)).toContain("finished at 2027-01-12");   // FIN, in UTC
    expect(String(r[0].body)).toContain("will not run again");
    expect(String(r[0].body)).toContain("usage limit until");
    expect(String(r[0].body)).toContain("Retest due");
    expect((s.get("messages", { id }) as Row).read_at).toBeNull();
  });

  test("not limited: the reply has no limit sentence", () => {
    const s = rig("tester");
    toTester(s); tick(s);
    expect(replies(s).length).toBe(1);
    expect(String(replies(s)[0].body)).not.toContain("usage limit");
  });

  test("a restart wish gets one reply and is cleared", () => {
    const s = rig("tester", { limitedUntil: T + 7200 });
    s.upsert("members", { project: "p", squad: "one", role: "tester", suffix: "x" }, { restart_at: T - 120, restart_mode: "idle", restart_by: "lead" });
    tick(s); tick(s, T + 60);
    const r = replies(s);
    expect(r.length).toBe(1);
    expect(String(r[0].body)).toContain("is not restarted");
    const m = s.get("members", { project: "p", squad: "one", role: "tester", suffix: "x" }) as Row;
    expect(m.restart_at).toBeNull();
  });

  test("a loop's own restart wish is left alone", () => {
    const s = rig("tester");
    s.upsert("members", { project: "p", squad: "one", role: "tester", suffix: "x" }, { restart_at: T - 120, restart_mode: "idle", restart_by: "loop" });
    tick(s);
    expect(replies(s).length).toBe(0);
  });

  test("a Tester that has not finished, and a Builder, get no reply", () => {
    const live = rig("tester", { finished: false });
    toTester(live); tick(live);
    expect(replies(live).length).toBe(0);
    const b = rig("builder");
    sendMessage(b, { to: { project: "p", squad: "one", role: "builder", suffix: "x" }, from: lead, subject: "hi", body: "hi" }, T - 60);
    tick(b);
    expect(replies(b).length).toBe(0);
  });
});
